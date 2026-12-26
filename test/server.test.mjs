import test from 'node:test';
import assert from 'node:assert/strict';

import { createQuotaServer } from '../src/server.ts';
import { TOKEN_EXPIRED_ERROR } from '../src/google-quota.ts';

async function startTestServer(options) {
  const server = createQuotaServer(options);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    baseUrl,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function validQuotaPayload(credentials) {
  return {
    v: 1,
    requestId: 'req-1',
    method: 'usage.read',
    provider: 'ext-google-ai-plan',
    input: { credentials },
  };
}

test('GET /health enforces Bearer authorization and returns 200 on valid token', async () => {
  let googleCalls = 0;
  const { baseUrl, close } = await startTestServer({
    token: 'service-secret',
    fetchImpl: async () => {
      googleCalls += 1;
      return new Response('{}', { status: 200 });
    },
  });

  try {
    const noAuth = await fetch(`${baseUrl}/health`);
    assert.equal(noAuth.status, 401);

    const wrongAuth = await fetch(`${baseUrl}/health`, {
      headers: { Authorization: 'Bearer wrong-token' },
    });
    assert.equal(wrongAuth.status, 401);

    const ok = await fetch(`${baseUrl}/health`, {
      headers: { Authorization: 'Bearer service-secret' },
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { ok: true });
    assert.equal(googleCalls, 0);
  } finally {
    await close();
  }
});

test('POST /quota rejects unauthorized requests and malformed payloads without calling Google API', async () => {
  let googleCalls = 0;
  const { baseUrl, close } = await startTestServer({
    token: 'service-secret',
    maxBodyBytes: 512,
    fetchImpl: async () => {
      googleCalls += 1;
      return new Response('{}', { status: 200 });
    },
  });

  const authHeaders = {
    Authorization: 'Bearer service-secret',
    'Content-Type': 'application/json',
  };

  try {
    const noAuth = await fetch(`${baseUrl}/quota`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validQuotaPayload({})),
    });
    assert.equal(noAuth.status, 401);

    const unauth = await fetch(`${baseUrl}/quota`, {
      method: 'POST',
      headers: { Authorization: 'Bearer bad' },
      body: JSON.stringify(validQuotaPayload({})),
    });
    assert.equal(unauth.status, 401);

    const invalidBodies = [
      '{not-json',
      JSON.stringify({ ...validQuotaPayload({}), v: 2 }),
      JSON.stringify({ ...validQuotaPayload({}), method: 'other.read' }),
      JSON.stringify({ v: 1, requestId: 'req-1', method: 'usage.read', provider: 'ext-google-ai-plan', input: {} }),
      JSON.stringify({ ...validQuotaPayload({ 'google-ai-plan': 'not-an-object' }) }),
    ];

    for (const body of invalidBodies) {
      const res = await fetch(`${baseUrl}/quota`, {
        method: 'POST',
        headers: authHeaders,
        body,
      });
      assert.equal(res.status, 400, `expected 400 for body: ${body}`);
      const json = await res.json();
      assert.equal(json.ok, false);
    }

    const tooLarge = await fetch(`${baseUrl}/quota`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ padding: 'x'.repeat(1024) }),
    });
    assert.equal(tooLarge.status, 413);

    const notFound = await fetch(`${baseUrl}/unknown`, {
      headers: { Authorization: 'Bearer service-secret' },
    });
    assert.equal(notFound.status, 404);

    assert.equal(googleCalls, 0);
  } finally {
    await close();
  }
});

test('POST /quota returns configured: false when google-ai-plan OAuth token is absent or invalid', async () => {
  let googleCalls = 0;
  const { baseUrl, close } = await startTestServer({
    token: 'service-secret',
    fetchImpl: async () => {
      googleCalls += 1;
      return new Response('{}', { status: 200 });
    },
  });

  const cases = [
    {},
    { 'google-ai-plan': { type: 'api', key: 'AIza-key' } },
    { 'google-ai-plan': { type: 'oauth', access: '   ' } },
  ];

  try {
    for (const credentials of cases) {
      const res = await fetch(`${baseUrl}/quota`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer service-secret',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(validQuotaPayload(credentials)),
      });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), {
        ok: true,
        data: {
          ok: false,
          configured: false,
          error: 'Not configured',
          usage: null,
        },
      });
    }
    assert.equal(googleCalls, 0);
  } finally {
    await close();
  }
});

test('POST /quota returns normalized usage on Google 200 and expired-token state on Google 401', async () => {
  const { baseUrl, close } = await startTestServer({
    token: 'service-secret',
    fetchImpl: async (_url, init) => {
      if (init.headers.Authorization === 'Bearer expired-tok') {
        return new Response('Unauthorized', { status: 401 });
      }
      return new Response(
        JSON.stringify({
          remainingPercentage: 84.5,
          resetTime: '2026-07-01T00:00:00Z',
          modelUsages: [
            { modelId: 'gemini-4-neon', usedPercentage: 65 },
            { modelId: 'gemini-4-carbon', usedPercentage: 35 },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });

  try {
    const successRes = await fetch(`${baseUrl}/quota`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer service-secret',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(
        validQuotaPayload({
          'google-ai-plan': { type: 'oauth', access: 'valid-tok' },
        }),
      ),
    });
    assert.equal(successRes.status, 200);
    assert.deepEqual(await successRes.json(), {
      ok: true,
      data: {
        ok: true,
        configured: true,
        planLabel: 'Google AI Ultra',
        usage: {
          windows: {
            monthly: {
              usedPercent: 15.5,
              resetAt: Date.parse('2026-07-01T00:00:00Z'),
            },
          },
          models: {
            'Gemini 4 Neon': {
              windows: {
                monthly: { usedPercent: null, valueLabel: '65% of usage' },
              },
            },
            'Gemini 4 Carbon': {
              windows: {
                monthly: { usedPercent: null, valueLabel: '35% of usage' },
              },
            },
          },
        },
      },
    });

    const expiredRes = await fetch(`${baseUrl}/quota`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer service-secret',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(
        validQuotaPayload({
          'google-ai-plan': { type: 'oauth', access: 'expired-tok' },
        }),
      ),
    });
    assert.equal(expiredRes.status, 200);
    assert.deepEqual(await expiredRes.json(), {
      ok: true,
      data: {
        ok: false,
        configured: true,
        error: TOKEN_EXPIRED_ERROR,
        usage: null,
      },
    });
  } finally {
    await close();
  }
});
