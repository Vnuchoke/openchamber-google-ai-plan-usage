import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundlePath = path.join(rootDir, 'service', 'main.js');

async function getFreePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      server.close((err) => (err ? reject(err) : resolve(addr.port)));
    });
  });
}

async function waitForHealth(url, token, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 200) return res;
    } catch {
      // Server not ready yet
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

test('built service/main.js boots cleanly as a host subprocess and serves /health and /quota', async () => {
  assert.ok(fs.existsSync(bundlePath), 'service/main.js must exist');

  const port = await getFreePort();
  const token = 'smoke-test-token';
  const baseUrl = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, [bundlePath], {
    env: {
      PATH: process.env.PATH ?? '',
      OPENCHAMBER_SERVICE_PORT: String(port),
      OPENCHAMBER_SERVICE_TOKEN: token,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });

  try {
    const health = await waitForHealth(`${baseUrl}/health`, token);
    assert.deepEqual(await health.json(), { ok: true });

    const unauth = await fetch(`${baseUrl}/health`);
    assert.equal(unauth.status, 401);

    const quotaRes = await fetch(`${baseUrl}/quota`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        v: 1,
        requestId: 'smoke-1',
        method: 'usage.read',
        provider: 'ext-google-ai-plan',
        input: { credentials: {} },
      }),
    });
    assert.equal(quotaRes.status, 200);
    assert.deepEqual(await quotaRes.json(), {
      ok: true,
      data: {
        ok: false,
        configured: false,
        error: 'Not configured',
        usage: null,
      },
    });
  } finally {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    await exited;
  }

  assert.equal(stderr, '', `unexpected stderr from service/main.js: ${stderr}`);
});
