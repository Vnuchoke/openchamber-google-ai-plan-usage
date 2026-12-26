import { timingSafeEqual } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import {
  createGoogleQuotaClient,
  type GoogleQuotaClientOptions,
} from './google-quota.ts';
import {
  QUOTA_PROVIDER_METHOD,
  QUOTA_PROVIDER_PATH,
  QUOTA_PROVIDER_WIRE_VERSION,
  type QuotaProviderCredential,
  type QuotaProviderRequest,
  type QuotaProviderResult,
} from './types.ts';

export const PROVIDER_ID = 'google-ai-plan';
export const DEFAULT_MAX_BODY_BYTES = 128 * 1024;

export interface QuotaServerOptions extends GoogleQuotaClientOptions {
  token: string;
  maxBodyBytes?: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAuthorized(
  authHeader: string | undefined,
  expectedToken: string,
): boolean {
  if (!authHeader || expectedToken.length === 0) return false;
  const expected = `Bearer ${expectedToken}`;
  const actualBuf = Buffer.from(authHeader, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}

export function readQuotaProviderRequest(
  rawBody: string,
): QuotaProviderRequest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return null;
  }

  if (!isPlainObject(parsed)) return null;

  const { v, requestId, method, provider, input } = parsed;
  if (v !== QUOTA_PROVIDER_WIRE_VERSION) return null;
  if (typeof requestId !== 'string' || requestId.length === 0) return null;
  if (typeof provider !== 'string' || provider.length === 0) return null;
  if (method !== QUOTA_PROVIDER_METHOD) return null;
  if (!isPlainObject(input)) return null;

  const { credentials } = input;
  if (!isPlainObject(credentials)) return null;

  for (const value of Object.values(credentials)) {
    if (!isPlainObject(value)) return null;
  }

  return {
    v: QUOTA_PROVIDER_WIRE_VERSION,
    requestId,
    method: QUOTA_PROVIDER_METHOD,
    provider,
    input: {
      credentials: credentials as Record<string, QuotaProviderCredential>,
    },
  };
}

class PayloadTooLargeError extends Error {
  constructor() {
    super('Request body too large');
    this.name = 'PayloadTooLargeError';
  }
}

async function readBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    total += buf.length;
    if (total > maxBytes) {
      throw new PayloadTooLargeError();
    }
    chunks.push(buf);
  }

  return Buffer.concat(chunks).toString('utf8');
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

function extractOAuthAccessToken(
  credentials: Record<string, QuotaProviderCredential>,
): string | null {
  if (!Object.hasOwn(credentials, PROVIDER_ID)) return null;
  const entry = credentials[PROVIDER_ID];
  if (!isPlainObject(entry)) return null;
  if (entry.type !== 'oauth') return null;
  if (typeof entry.access !== 'string') return null;
  const trimmed = entry.access.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function createQuotaServer(options: QuotaServerOptions): Server {
  const { token, maxBodyBytes = DEFAULT_MAX_BODY_BYTES, ...clientOptions } =
    options;
  const client = createGoogleQuotaClient(clientOptions);

  return createServer((req, res) => {
    handleRequest(req, res).catch(() => {
      if (!res.headersSent) {
        sendJson(res, 500, {
          ok: false,
          error: { message: 'Internal server error' },
        });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  async function handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    if (!isAuthorized(req.headers.authorization, token)) {
      sendJson(res, 401, { ok: false, error: { message: 'Unauthorized' } });
      return;
    }

    let pathname: string;
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    } catch {
      sendJson(res, 400, { ok: false, error: { message: 'Invalid request URL' } });
      return;
    }

    if (req.method === 'GET' && pathname === '/health') {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'POST' && pathname === QUOTA_PROVIDER_PATH) {
      let rawBody: string;
      try {
        rawBody = await readBody(req, maxBodyBytes);
      } catch (error) {
        if (error instanceof PayloadTooLargeError) {
          res.setHeader('connection', 'close');
          sendJson(res, 413, {
            ok: false,
            error: { message: 'Request body too large' },
          });
          return;
        }
        sendJson(res, 400, {
          ok: false,
          error: { message: 'Failed to read request body' },
        });
        return;
      }

      const parsed = readQuotaProviderRequest(rawBody);
      if (!parsed) {
        sendJson(res, 400, {
          ok: false,
          error: { message: 'Invalid quota provider request' },
        });
        return;
      }

      const accessToken = extractOAuthAccessToken(parsed.input.credentials);
      if (!accessToken) {
        const notConfigured: QuotaProviderResult = {
          ok: true,
          data: {
            ok: false,
            configured: false,
            error: 'Not configured',
            usage: null,
          },
        };
        sendJson(res, 200, notConfigured);
        return;
      }

      const data = await client.fetchUsage(accessToken);
      const result: QuotaProviderResult = { ok: true, data };
      sendJson(res, 200, result);
      return;
    }

    sendJson(res, 404, { ok: false, error: { message: 'Not found' } });
  }
}
