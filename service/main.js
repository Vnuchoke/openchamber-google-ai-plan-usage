// src/server.ts
import { timingSafeEqual } from "node:crypto";
import {
  createServer
} from "node:http";

// src/google-quota.ts
import { createHash } from "node:crypto";

// src/types.ts
var QUOTA_PROVIDER_WIRE_VERSION = 1;
var QUOTA_PROVIDER_METHOD = "usage.read";
var QUOTA_PROVIDER_PATH = "/quota";
var QUOTA_PROVIDER_ERROR_MESSAGE_MAX = 2e3;
var QUOTA_PROVIDER_LABEL_MAX = 128;
var QUOTA_PROVIDER_NAME_MAX = 128;
var QUOTA_PROVIDER_MODELS_MAX = 64;

// src/google-quota.ts
var GOOGLE_QUOTA_URL = "https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota";
var DEFAULT_USER_AGENT = "opencode/0.0.0";
var DEFAULT_TIMEOUT_MS = 5e3;
var DEFAULT_CACHE_TTL_MS = 6e4;
var GOOGLE_AI_ULTRA_PLAN_LABEL = "Google AI Ultra";
var TOKEN_EXPIRED_ERROR = "Google AI Ultra access token expired. Send a message on a Google AI Ultra model or reconnect in OpenCode to refresh it.";
var UNAVAILABLE_ERROR = "Google AI Ultra usage is temporarily unavailable.";
var RESERVED_SCHEMA_NAMES = /* @__PURE__ */ new Set(["__proto__", "constructor", "prototype"]);
var KNOWN_MODEL_DISPLAY_NAMES = /* @__PURE__ */ new Map([
  ["gemini-helium", "Gemini Helium"],
  ["gemini-4-hydrogen", "Gemini 4 Hydrogen"],
  ["gemini-4-neon", "Gemini 4 Neon"],
  ["gemini-4-carbon", "Gemini 4 Carbon"],
  ["gemini-3.5-flash-lite", "Gemini 3.5 Flash-Lite"],
  ["gemini-flash-lite-latest", "Gemini Flash-Lite"]
]);
function roundTenths(value) {
  const rounded = Math.round(value * 10) / 10;
  return rounded === 0 ? 0 : rounded;
}
function clampPercent(value) {
  return Math.min(100, Math.max(0, roundTenths(value)));
}
function truncate(value, maxLength) {
  return value.length <= maxLength ? value : value.slice(0, maxLength);
}
function sanitizeErrorMessage(message, accessToken) {
  let cleaned = message;
  if (accessToken.length > 0 && cleaned.includes(accessToken)) {
    cleaned = cleaned.split(accessToken).join("[redacted]");
  }
  cleaned = cleaned.replace(/\s+/g, " ").trim();
  if (cleaned.length === 0) {
    return "Failed to fetch Google AI Ultra usage.";
  }
  return truncate(cleaned, QUOTA_PROVIDER_ERROR_MESSAGE_MAX);
}
function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function resolveModelDisplayName(modelId) {
  const trimmed = modelId.trim();
  const mapped = KNOWN_MODEL_DISPLAY_NAMES.get(trimmed) ?? trimmed;
  const safe = RESERVED_SCHEMA_NAMES.has(mapped) ? `model:${mapped}` : mapped;
  return truncate(safe, QUOTA_PROVIDER_NAME_MAX);
}
function normalizeGoogleQuotaResponse(payload) {
  if (!isPlainObject(payload)) {
    return {
      ok: false,
      configured: true,
      error: UNAVAILABLE_ERROR,
      usage: null
    };
  }
  const raw = payload;
  if (typeof raw.remainingPercentage !== "number" || !Number.isFinite(raw.remainingPercentage)) {
    return {
      ok: false,
      configured: true,
      error: UNAVAILABLE_ERROR,
      usage: null
    };
  }
  const remainingPercent = clampPercent(raw.remainingPercentage);
  const usedPercent = clampPercent(100 - remainingPercent);
  const monthlyWindow = {
    usedPercent
  };
  if (typeof raw.resetTime === "string" && raw.resetTime.trim().length > 0) {
    const parsedResetAt = Date.parse(raw.resetTime);
    if (Number.isFinite(parsedResetAt) && parsedResetAt >= 0 && parsedResetAt <= Number.MAX_SAFE_INTEGER) {
      monthlyWindow.resetAt = Math.trunc(parsedResetAt);
    }
  }
  const usage = {
    windows: {
      monthly: monthlyWindow
    }
  };
  if (usedPercent > 0 && Array.isArray(raw.modelUsages)) {
    const entries = [];
    for (const item of raw.modelUsages) {
      if (!isPlainObject(item)) continue;
      const candidate = item;
      if (typeof candidate.modelId !== "string" || candidate.modelId.trim().length === 0) {
        continue;
      }
      if (typeof candidate.usedPercentage !== "number" || !Number.isFinite(candidate.usedPercentage) || candidate.usedPercentage < 0) {
        continue;
      }
      entries.push({
        modelId: candidate.modelId.trim(),
        share: candidate.usedPercentage
      });
    }
    entries.sort((a, b) => {
      if (b.share !== a.share) return b.share - a.share;
      return a.modelId.localeCompare(b.modelId);
    });
    const models = {};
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
        QUOTA_PROVIDER_LABEL_MAX
      );
      models[displayName] = {
        windows: {
          monthly: {
            usedPercent: null,
            valueLabel
          }
        }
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
    usage
  };
}
function hashAccessToken(accessToken) {
  return createHash("sha256").update(accessToken).digest("hex");
}
function createGoogleQuotaClient(options = {}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const endpoint = options.endpoint ?? GOOGLE_QUOTA_URL;
  let cache = null;
  return {
    clearCache() {
      cache = null;
    },
    async fetchUsage(accessToken) {
      const tokenHash = hashAccessToken(accessToken);
      const currentTime = now();
      if (cache !== null && cache.tokenHash === tokenHash && currentTime < cache.expiresAt) {
        return cache.data;
      }
      let response;
      try {
        response = await fetchImpl(endpoint, {
          method: "GET",
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${accessToken}`,
            "User-Agent": userAgent
          },
          signal: AbortSignal.timeout(timeoutMs)
        });
      } catch (error) {
        const isTimeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
        const message = isTimeout ? "Google AI Ultra usage request timed out." : sanitizeErrorMessage(
          `Failed to reach Google API: ${error instanceof Error ? error.message : String(error)}`,
          accessToken
        );
        return {
          ok: false,
          configured: true,
          error: message,
          usage: null
        };
      }
      if (response.status === 401) {
        await response.body?.cancel().catch(() => {
        });
        return {
          ok: false,
          configured: true,
          error: TOKEN_EXPIRED_ERROR,
          usage: null
        };
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {
        });
        return {
          ok: false,
          configured: true,
          error: sanitizeErrorMessage(
            `Google API returned HTTP ${response.status}.`,
            accessToken
          ),
          usage: null
        };
      }
      let payload;
      try {
        payload = await response.json();
      } catch {
        return {
          ok: false,
          configured: true,
          error: "Google API returned invalid JSON.",
          usage: null
        };
      }
      const normalized = normalizeGoogleQuotaResponse(payload);
      if (normalized.ok) {
        cache = {
          tokenHash,
          expiresAt: now() + cacheTtlMs,
          data: normalized
        };
      }
      return normalized;
    }
  };
}

// src/server.ts
var PROVIDER_ID = "google-ai-plan";
var DEFAULT_MAX_BODY_BYTES = 128 * 1024;
function isPlainObject2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isAuthorized(authHeader, expectedToken) {
  if (!authHeader || expectedToken.length === 0) return false;
  const expected = `Bearer ${expectedToken}`;
  const actualBuf = Buffer.from(authHeader, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}
function readQuotaProviderRequest(rawBody) {
  let parsed;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (!isPlainObject2(parsed)) return null;
  const { v, requestId, method, provider, input } = parsed;
  if (v !== QUOTA_PROVIDER_WIRE_VERSION) return null;
  if (typeof requestId !== "string" || requestId.length === 0) return null;
  if (typeof provider !== "string" || provider.length === 0) return null;
  if (method !== QUOTA_PROVIDER_METHOD) return null;
  if (!isPlainObject2(input)) return null;
  const { credentials } = input;
  if (!isPlainObject2(credentials)) return null;
  for (const value of Object.values(credentials)) {
    if (!isPlainObject2(value)) return null;
  }
  return {
    v: QUOTA_PROVIDER_WIRE_VERSION,
    requestId,
    method: QUOTA_PROVIDER_METHOD,
    provider,
    input: {
      credentials
    }
  };
}
var PayloadTooLargeError = class extends Error {
  constructor() {
    super("Request body too large");
    this.name = "PayloadTooLargeError";
  }
};
async function readBody(req, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    total += buf.length;
    if (total > maxBytes) {
      throw new PayloadTooLargeError();
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}
function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store"
  });
  res.end(payload);
}
function extractOAuthAccessToken(credentials) {
  if (!Object.hasOwn(credentials, PROVIDER_ID)) return null;
  const entry = credentials[PROVIDER_ID];
  if (!isPlainObject2(entry)) return null;
  if (entry.type !== "oauth") return null;
  if (typeof entry.access !== "string") return null;
  const trimmed = entry.access.trim();
  return trimmed.length > 0 ? trimmed : null;
}
function createQuotaServer(options) {
  const { token: token2, maxBodyBytes = DEFAULT_MAX_BODY_BYTES, ...clientOptions } = options;
  const client = createGoogleQuotaClient(clientOptions);
  return createServer((req, res) => {
    handleRequest(req, res).catch(() => {
      if (!res.headersSent) {
        sendJson(res, 500, {
          ok: false,
          error: { message: "Internal server error" }
        });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });
  async function handleRequest(req, res) {
    if (!isAuthorized(req.headers.authorization, token2)) {
      sendJson(res, 401, { ok: false, error: { message: "Unauthorized" } });
      return;
    }
    let pathname;
    try {
      pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    } catch {
      sendJson(res, 400, { ok: false, error: { message: "Invalid request URL" } });
      return;
    }
    if (req.method === "GET" && pathname === "/health") {
      sendJson(res, 200, { ok: true });
      return;
    }
    if (req.method === "POST" && pathname === QUOTA_PROVIDER_PATH) {
      let rawBody;
      try {
        rawBody = await readBody(req, maxBodyBytes);
      } catch (error) {
        if (error instanceof PayloadTooLargeError) {
          res.setHeader("connection", "close");
          sendJson(res, 413, {
            ok: false,
            error: { message: "Request body too large" }
          });
          return;
        }
        sendJson(res, 400, {
          ok: false,
          error: { message: "Failed to read request body" }
        });
        return;
      }
      const parsed = readQuotaProviderRequest(rawBody);
      if (!parsed) {
        sendJson(res, 400, {
          ok: false,
          error: { message: "Invalid quota provider request" }
        });
        return;
      }
      const accessToken = extractOAuthAccessToken(parsed.input.credentials);
      if (!accessToken) {
        const notConfigured = {
          ok: true,
          data: {
            ok: false,
            configured: false,
            error: "Not configured",
            usage: null
          }
        };
        sendJson(res, 200, notConfigured);
        return;
      }
      const data = await client.fetchUsage(accessToken);
      const result = { ok: true, data };
      sendJson(res, 200, result);
      return;
    }
    sendJson(res, 404, { ok: false, error: { message: "Not found" } });
  }
}

// src/main.ts
function parsePort(raw) {
  const port2 = Number(raw);
  if (!Number.isInteger(port2) || port2 < 1 || port2 > 65535) {
    throw new Error(
      "OPENCHAMBER_SERVICE_PORT must be a valid TCP port (1-65535)"
    );
  }
  return port2;
}
function parseToken(raw) {
  if (!raw || raw.trim().length === 0) {
    throw new Error("OPENCHAMBER_SERVICE_TOKEN is required");
  }
  return raw;
}
var port = parsePort(process.env.OPENCHAMBER_SERVICE_PORT);
var token = parseToken(process.env.OPENCHAMBER_SERVICE_TOKEN);
var server = createQuotaServer({ token });
var closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => {
    process.exit(0);
  }, 2e3).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
server.listen(port, "127.0.0.1");
