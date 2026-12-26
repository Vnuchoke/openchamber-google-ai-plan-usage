import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_USER_AGENT,
  GOOGLE_QUOTA_URL,
  TOKEN_EXPIRED_ERROR,
  UNAVAILABLE_ERROR,
  createGoogleQuotaClient,
  normalizeGoogleQuotaResponse,
} from '../src/google-quota.ts';

const RESERVED_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
const ALLOWED_DATA_KEYS = new Set(['ok', 'configured', 'error', 'planLabel', 'usage']);
const ALLOWED_USAGE_KEYS = new Set(['windows', 'models']);
const ALLOWED_WINDOW_KEYS = new Set([
  'usedPercent',
  'windowSeconds',
  'resetAt',
  'valueLabel',
  'creditsUsed',
]);

function assertStrictQuotaUsageData(data) {
  assert.equal(typeof data, 'object');
  assert.notEqual(data, null);
  for (const key of Object.keys(data)) {
    assert.ok(ALLOWED_DATA_KEYS.has(key), `unexpected top-level key: ${key}`);
  }
  assert.equal(typeof data.ok, 'boolean');
  assert.equal(typeof data.configured, 'boolean');

  if ('error' in data) {
    assert.equal(typeof data.error, 'string');
    assert.ok(data.error.length >= 1 && data.error.length <= 2000);
  }
  if ('planLabel' in data && data.planLabel !== null) {
    assert.equal(typeof data.planLabel, 'string');
    assert.ok(data.planLabel.length <= 128);
  }

  if (data.usage === null) return;
  assert.equal(typeof data.usage, 'object');
  for (const key of Object.keys(data.usage)) {
    assert.ok(ALLOWED_USAGE_KEYS.has(key), `unexpected usage key: ${key}`);
  }
  assertStrictWindows(data.usage.windows);

  if ('models' in data.usage) {
    const modelEntries = Object.entries(data.usage.models);
    assert.ok(modelEntries.length <= 64, 'at most 64 models');
    for (const [modelName, modelObj] of modelEntries) {
      assert.ok(modelName.length >= 1 && modelName.length <= 128);
      assert.ok(!RESERVED_NAMES.has(modelName), `reserved model name: ${modelName}`);
      assert.deepEqual(Object.keys(modelObj), ['windows']);
      assertStrictWindows(modelObj.windows);
    }
  }
}

function assertStrictWindows(windows) {
  const entries = Object.entries(windows);
  assert.ok(entries.length <= 32, 'at most 32 windows');
  for (const [name, win] of entries) {
    assert.ok(name.length >= 1 && name.length <= 128);
    assert.ok(!RESERVED_NAMES.has(name));
    for (const key of Object.keys(win)) {
      assert.ok(ALLOWED_WINDOW_KEYS.has(key), `unexpected window key: ${key}`);
    }
    if (win.usedPercent !== null) {
      assert.equal(typeof win.usedPercent, 'number');
      assert.ok(Number.isFinite(win.usedPercent) && win.usedPercent >= 0);
    }
    if ('resetAt' in win && win.resetAt !== null) {
      assert.equal(typeof win.resetAt, 'number');
      assert.ok(
        Number.isInteger(win.resetAt) &&
          win.resetAt >= 0 &&
          win.resetAt <= Number.MAX_SAFE_INTEGER,
      );
    }
    if ('valueLabel' in win && win.valueLabel !== null) {
      assert.equal(typeof win.valueLabel, 'string');
      assert.ok(win.valueLabel.length <= 128);
    }
  }
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('successful Google API response normalizes monthly window, resetAt, sorted models and headers', async () => {
  const calls = [];
  const client = createGoogleQuotaClient({
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return jsonResponse({
        remainingPercentage: 90.24,
        resetTime: '2026-05-01T00:00:00Z',
        modelUsages: [
          { modelId: 'gemini-3.5-flash-lite', usedPercentage: 12.34 },
          { modelId: 'gemini-4-neon', usedPercentage: 70.06 },
          { modelId: 'gemini-future-ultra', usedPercentage: 17.6 },
        ],
      });
    },
  });

  const data = await client.fetchUsage('tok-secret-123');
  assertStrictQuotaUsageData(data);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, GOOGLE_QUOTA_URL);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers.Accept, 'application/json');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer tok-secret-123');
  assert.equal(calls[0].init.headers['User-Agent'], DEFAULT_USER_AGENT);
  assert.equal(calls[0].init.headers.DPoP, undefined);
  assert.ok(calls[0].init.signal instanceof AbortSignal);

  assert.deepEqual(data, {
    ok: true,
    configured: true,
    planLabel: 'Google AI Ultra',
    usage: {
      windows: {
        monthly: {
          usedPercent: 9.8,
          resetAt: Date.parse('2026-05-01T00:00:00Z'),
        },
      },
      models: {
        'Gemini 4 Neon': {
          windows: {
            monthly: { usedPercent: null, valueLabel: '70.1% of usage' },
          },
        },
        'gemini-future-ultra': {
          windows: {
            monthly: { usedPercent: null, valueLabel: '17.6% of usage' },
          },
        },
        'Gemini 3.5 Flash-Lite': {
          windows: {
            monthly: { usedPercent: null, valueLabel: '12.3% of usage' },
          },
        },
      },
    },
  });
  assert.deepEqual(Object.keys(data.usage.models), [
    'Gemini 4 Neon',
    'gemini-future-ultra',
    'Gemini 3.5 Flash-Lite',
  ]);
});

test('usedPercent === 0 omits usage.models even when modelUsages is non-empty', () => {
  const data = normalizeGoogleQuotaResponse({
    remainingPercentage: 100,
    resetTime: '2026-06-01T00:00:00Z',
    modelUsages: [{ modelId: 'gemini-4-neon', usedPercentage: 100 }],
  });
  assertStrictQuotaUsageData(data);
  assert.equal(data.ok, true);
  assert.equal(data.usage.windows.monthly.usedPercent, 0);
  assert.equal('models' in data.usage, false);
});

test('missing or invalid remainingPercentage and empty {} never return 0% or 100%', () => {
  for (const payload of [
    {},
    null,
    [],
    { remainingPercentage: null },
    { remainingPercentage: '90' },
    { remainingPercentage: Number.NaN },
    { remainingPercentage: Number.POSITIVE_INFINITY },
  ]) {
    const data = normalizeGoogleQuotaResponse(payload);
    assertStrictQuotaUsageData(data);
    assert.deepEqual(data, {
      ok: false,
      configured: true,
      error: UNAVAILABLE_ERROR,
      usage: null,
    });
  }
});

test('HTTP 401 returns expired token error with configured: true and is not cached', async () => {
  let count = 0;
  let nowMs = 1_000;
  const client = createGoogleQuotaClient({
    now: () => nowMs,
    fetchImpl: async () => {
      count += 1;
      return new Response('Unauthorized', { status: 401 });
    },
  });

  const first = await client.fetchUsage('expired-token');
  const second = await client.fetchUsage('expired-token');
  assertStrictQuotaUsageData(first);
  assert.equal(count, 2, '401 errors must not be cached');
  assert.deepEqual(first, {
    ok: false,
    configured: true,
    error: TOKEN_EXPIRED_ERROR,
    usage: null,
  });
  assert.deepEqual(second, first);
});

test('HTTP 403, 429, 500, invalid JSON, timeout and network errors do not leak token and are not cached', async () => {
  const secret = 'ya29.super-secret-token-value';

  for (const status of [403, 429, 500]) {
    let calls = 0;
    const client = createGoogleQuotaClient({
      fetchImpl: async () => {
        calls += 1;
        return new Response(`error with ${secret}`, { status });
      },
    });
    const r1 = await client.fetchUsage(secret);
    const r2 = await client.fetchUsage(secret);
    assertStrictQuotaUsageData(r1);
    assert.equal(calls, 2, `HTTP ${status} must not be cached`);
    assert.equal(r1.ok, false);
    assert.equal(r1.configured, true);
    assert.equal(r1.usage, null);
    assert.ok(r1.error.includes(String(status)));
    assert.equal(r1.error.includes(secret), false);
    assert.deepEqual(r2, r1);
  }

  {
    let calls = 0;
    const client = createGoogleQuotaClient({
      fetchImpl: async () => {
        calls += 1;
        return new Response('not-json', { status: 200 });
      },
    });
    const r = await client.fetchUsage(secret);
    await client.fetchUsage(secret);
    assertStrictQuotaUsageData(r);
    assert.equal(calls, 2);
    assert.equal(r.ok, false);
    assert.equal(r.configured, true);
    assert.equal(r.usage, null);
  }

  {
    let calls = 0;
    const client = createGoogleQuotaClient({
      fetchImpl: async () => {
        calls += 1;
        const err = new Error(`Request aborted for ${secret}`);
        err.name = 'TimeoutError';
        throw err;
      },
    });
    const r = await client.fetchUsage(secret);
    await client.fetchUsage(secret);
    assertStrictQuotaUsageData(r);
    assert.equal(calls, 2);
    assert.equal(r.ok, false);
    assert.equal(r.configured, true);
    assert.match(r.error, /timed out/i);
    assert.equal(r.error.includes(secret), false);
  }

  {
    let calls = 0;
    const client = createGoogleQuotaClient({
      fetchImpl: async () => {
        calls += 1;
        throw new Error(`ECONNREFUSED using ${secret}`);
      },
    });
    const r = await client.fetchUsage(secret);
    await client.fetchUsage(secret);
    assertStrictQuotaUsageData(r);
    assert.equal(calls, 2);
    assert.equal(r.ok, false);
    assert.equal(r.configured, true);
    assert.equal(r.error.includes(secret), false);
    assert.match(r.error, /\[redacted\]/);
  }
});

test('in-memory cache hits within 60s, expires after 60s, and invalidates on token change', async () => {
  let nowMs = 10_000;
  let calls = 0;
  let failNext = false;
  const client = createGoogleQuotaClient({
    now: () => nowMs,
    fetchImpl: async (_url, init) => {
      calls += 1;
      if (failNext) {
        failNext = false;
        return new Response('boom', { status: 500 });
      }
      const auth = init.headers.Authorization;
      const remaining = auth === 'Bearer token-a' ? 80 - calls : 50;
      return jsonResponse({ remainingPercentage: remaining });
    },
  });

  const first = await client.fetchUsage('token-a');
  assert.equal(calls, 1);
  assert.equal(first.usage.windows.monthly.usedPercent, 21);

  nowMs += 59_999;
  const cached = await client.fetchUsage('token-a');
  assert.equal(calls, 1, 'should reuse cached value within 60s');
  assert.deepEqual(cached, first);

  nowMs += 1;
  const refreshed = await client.fetchUsage('token-a');
  assert.equal(calls, 2, 'should re-fetch at 60s TTL expiry');
  assert.equal(refreshed.usage.windows.monthly.usedPercent, 22);

  const otherToken = await client.fetchUsage('token-b');
  assert.equal(calls, 3, 'token change must bypass cache immediately');
  assert.equal(otherToken.usage.windows.monthly.usedPercent, 50);

  const otherTokenCached = await client.fetchUsage('token-b');
  assert.equal(calls, 3, 'second call with token-b should hit updated cache');
  assert.deepEqual(otherTokenCached, otherToken);

  nowMs += 60_000;
  failNext = true;
  const failedRefresh = await client.fetchUsage('token-b');
  assert.equal(calls, 4);
  assert.equal(failedRefresh.ok, false);

  const recoveredAfterFailure = await client.fetchUsage('token-b');
  assert.equal(calls, 5, 'failed refresh after TTL expiry must not be cached');
  assert.equal(recoveredAfterFailure.ok, true);
});

test('enforces strict schema limits on model count (<=64), key length (<=128), reserved names, and resetTime validity', () => {
  const manyModels = Array.from({ length: 80 }, (_, i) => ({
    modelId: `model-${i}-${'m'.repeat(150)}`,
    usedPercentage: 80 - i,
  }));
  manyModels.unshift(
    { modelId: '__proto__', usedPercentage: 99 },
    { modelId: 'constructor', usedPercentage: 98 },
    { modelId: 'prototype', usedPercentage: 97 },
  );

  const data = normalizeGoogleQuotaResponse({
    remainingPercentage: 40,
    resetTime: 'not-a-date',
    modelUsages: manyModels,
  });

  assertStrictQuotaUsageData(data);
  assert.equal(data.ok, true);
  assert.equal('resetAt' in data.usage.windows.monthly, false);
  assert.equal(Object.keys(data.usage.models).length, 64);
  assert.ok(Object.hasOwn(data.usage.models, 'model:__proto__'));
  assert.ok(Object.hasOwn(data.usage.models, 'model:constructor'));
  assert.ok(Object.hasOwn(data.usage.models, 'model:prototype'));
});
