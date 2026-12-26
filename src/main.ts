import { createQuotaServer } from './server.ts';

function parsePort(raw: string | undefined): number {
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(
      'OPENCHAMBER_SERVICE_PORT must be a valid TCP port (1-65535)',
    );
  }
  return port;
}

function parseToken(raw: string | undefined): string {
  if (!raw || raw.trim().length === 0) {
    throw new Error('OPENCHAMBER_SERVICE_TOKEN is required');
  }
  return raw;
}

const port = parsePort(process.env.OPENCHAMBER_SERVICE_PORT);
const token = parseToken(process.env.OPENCHAMBER_SERVICE_TOKEN);

const server = createQuotaServer({ token });

let closing = false;
function shutdown(): void {
  if (closing) return;
  closing = true;
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => {
    process.exit(0);
  }, 2_000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(port, '127.0.0.1');
