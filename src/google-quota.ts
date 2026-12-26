import { createHash } from 'node:crypto';
import {
  QUOTA_PROVIDER_ERROR_MESSAGE_MAX,
  QUOTA_PROVIDER_LABEL_MAX,
  QUOTA_PROVIDER_MODELS_MAX,
  QUOTA_PROVIDER_NAME_MAX,
  type GoogleModelUsageRaw,
  type GooglePerUserQuotaResponseRaw,
  type QuotaProviderModelUsage,
  type QuotaProviderUsage,
  type QuotaProviderUsageData,
  type QuotaProviderWindow,
} from './types.ts';

export const GOOGLE_QUOTA_URL =
  'https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota';
export const DEFAULT_USER_AGENT = 'opencode/0.0.0';
export const DEFAULT_TIMEOUT_MS = 5_000;
export const DEFAULT_CACHE_TTL_MS = 60_000;
export const GOOGLE_AI_ULTRA_PLAN_LABEL = 'Google AI Ultra';

export const TOKEN_EXPIRED_ERROR =
  'Google AI Ultra access token expired. Send a message on a Google AI Ultra model or reconnect in OpenCode to refresh it.';
export const UNAVAILABLE_ERROR =
  'Google AI Ultra usage is temporarily unavailable.';

const RESERVED_SCHEMA_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

const KNOWN_MODEL_DISPLAY_NAMES: ReadonlyMap<string, string> = new Map([
  ['gemini-helium', 'Gemini Helium'],
  ['gemini-4-hydrogen', 'Gemini 4 Hydrogen'],
  ['gemini-4-neon', 'Gemini 4 Neon'],
  ['gemini-4-carbon', 'Gemini 4 Carbon'],
  ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite'],
  ['gemini-flash-lite-latest', 'Gemini Flash-Lite'],
]);

export interface GoogleQuotaClientOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  userAgent?: string;
  timeoutMs?: number;
  cacheTtlMs?: number;
  endpoint?: string;
}

export interface GoogleQuotaClient {
  fetchUsage(accessToken: string): Promise<QuotaProviderUsageData>;
  clearCache(): void;
}

function roundTenths(value: number): number {
  const rounded = Math.round(value * 10) / 10;
  return rounded === 0 ? 0 : rounded;
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, roundTenths(value)));
}

function truncate(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : value.slice(0, maxLength);
}

function sanitizeErrorMessage(message: string, accessToken: string): string {
  let cleaned = message;
  if (accessToken.length > 0 && cleaned.includes(accessToken)) {
    cleaned = cleaned.split(accessToken).join('[redacted]');
  }
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  if (cleaned.length === 0) {
    return 'Failed to fetch Google AI Ultra usage.';
  }
  return truncate(cleaned, QUOTA_PROVIDER_ERROR_MESSAGE_MAX);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function resolveModelDisplayName(modelId: string): string {
  const trimmed = modelId.trim();
  const mapped = KNOWN_MODEL_DISPLAY_NAMES.get(trimmed) ?? trimmed;
  const safe = RESERVED_SCHEMA_NAMES.has(mapped) ? `model:${mapped}` : mapped;
  return truncate(safe, QUOTA_PROVIDER_NAME_MAX);
}

export function normalizeGoogleQuotaResponse(
  payload: unknown,
): QuotaProviderUsageData {
  if (!isPlainObject(payload)) {
    return {
      ok: false,
      configured: true,
      error: UNAVAILABLE_ERROR,
      usage: null,
    };
  }

  const raw = payload as GooglePerUserQuotaResponseRaw;
  if (
    typeof raw.remainingPercentage !== 'number' ||
    !Number.isFinite(raw.remainingPercentage)
  ) {
    return {
      ok: false,
      configured: true,
      error: UNAVAILABLE_ERROR,
      usage: null,
    };
  }

  const remainingPercent = clampPercent(raw.remainingPercentage);
  const usedPercent = clampPercent(100 - remainingPercent);

  const monthlyWindow: QuotaProviderWindow = {
    usedPercent,
  };

  if (typeof raw.resetTime === 'string' && raw.resetTime.trim().length > 0) {
    const parsedResetAt = Date.parse(raw.resetTime);
    if (
      Number.isFinite(parsedResetAt) &&
      parsedResetAt >= 0 &&
      parsedResetAt <= Number.MAX_SAFE_INTEGER
    ) {
      monthlyWindow.resetAt = Math.trunc(parsedResetAt);
    }
  }

  const usage: QuotaProviderUsage = {
    windows: {
      monthly: monthlyWindow,
    },
  };

  if (usedPercent > 0 && Array.isArray(raw.modelUsages)) {
    const entries: Array<{ modelId: string; share: number }> = [];
    for (const item of raw.modelUsages) {
      if (!isPlainObject(item)) continue;
      const candidate = item as GoogleModelUsageRaw;
      if (
        typeof candidate.modelId !== 'string' ||
        candidate.modelId.trim().length === 0
      ) {
        continue;
      }
      if (
        typeof candidate.usedPercentage !== 'number' ||
        !Number.isFinite(candidate.usedPercentage) ||
        candidate.usedPercentage < 0
      ) {
        continue;
      }
      entries.push({
        modelId: candidate.modelId.trim(),
        share: candidate.usedPercentage,
      });
    }

    entries.sort((a, b) => {
      if (b.share !== a.share) return b.share - a.share;
      return a.modelId.localeCompare(b.modelId);
    });

    const models: Record<string, QuotaProviderModelUsage> = {};
    let count = 0;
    for (const entry of entries) {
      if (count >= QUOTA_PROVIDER_MODELS_MAX) break;
      const displayName = resolveModelDisplayName(entry.modelId);
      if (displayName.length === 0 || Object.hasOwn(models, displayName)) {
        continue;
      }
      const share = clampPercent(entry.share);
      const valueLabel = truncate(
        `${share}% of usage`,
        QUOTA_PROVIDER_LABEL_MAX,
      );
      models[displayName] = {
        windows: {
          monthly: {
            usedPercent: null,
            valueLabel,
          },
        },
      };
      count += 1;
    }

    if (count > 0) {
      usage.models = models;
    }
  }

  return {
    ok: true,
    configured: true,
    planLabel: truncate(GOOGLE_AI_ULTRA_PLAN_LABEL, QUOTA_PROVIDER_LABEL_MAX),
    usage,
  };
}

interface CacheEntry {
  tokenHash: string;
  expiresAt: number;
  data: QuotaProviderUsageData;
}

function hashAccessToken(accessToken: string): string {
  return createHash('sha256').update(accessToken).digest('hex');
}

export function createGoogleQuotaClient(
  options: GoogleQuotaClientOptions = {},
): GoogleQuotaClient {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const endpoint = options.endpoint ?? GOOGLE_QUOTA_URL;

  let cache: CacheEntry | null = null;

  return {
    clearCache() {
      cache = null;
    },

    async fetchUsage(accessToken: string): Promise<QuotaProviderUsageData> {
      const tokenHash = hashAccessToken(accessToken);
      const currentTime = now();
      if (
        cache !== null &&
        cache.tokenHash === tokenHash &&
        currentTime < cache.expiresAt
      ) {
        return cache.data;
      }

      let response: Response;
      try {
        response = await fetchImpl(endpoint, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${accessToken}`,
            'User-Agent': userAgent,
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        const isTimeout =
          error instanceof Error &&
          (error.name === 'TimeoutError' || error.name === 'AbortError');
        const message = isTimeout
          ? 'Google AI Ultra usage request timed out.'
          : sanitizeErrorMessage(
              `Failed to reach Google API: ${error instanceof Error ? error.message : String(error)}`,
              accessToken,
            );
        return {
          ok: false,
          configured: true,
          error: message,
          usage: null,
        };
      }

      if (response.status === 401) {
        await response.body?.cancel().catch(() => {});
        return {
          ok: false,
          configured: true,
          error: TOKEN_EXPIRED_ERROR,
          usage: null,
        };
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        return {
          ok: false,
          configured: true,
          error: sanitizeErrorMessage(
            `Google API returned HTTP ${response.status}.`,
            accessToken,
          ),
          usage: null,
        };
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        return {
          ok: false,
          configured: true,
          error: 'Google API returned invalid JSON.',
          usage: null,
        };
      }

      const normalized = normalizeGoogleQuotaResponse(payload);
      if (normalized.ok) {
        cache = {
          tokenHash,
          expiresAt: now() + cacheTtlMs,
          data: normalized,
        };
      }
      return normalized;
    },
  };
}
