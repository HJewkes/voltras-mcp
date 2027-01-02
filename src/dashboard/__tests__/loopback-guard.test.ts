// The loopback port refuses foreign-host and proxied requests, reads included
// (VW-854). Real HTTP against the real server; the read walk is built from the
// routes `server.ts` declares, so a new route is covered without editing this.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { fileURLToPath } from 'node:url';

import {
  startDashboardServer,
  type DashboardServerHandle,
  type DashboardServerState,
} from '../server.js';
import { WRITE_TOKEN_HEADER } from '../write-guard.js';

const SERVER_SOURCE = readFileSync(fileURLToPath(new URL('../server.ts', import.meta.url)), 'utf8');

/** Paths matched by a pattern or constant rather than an exact literal. */
const NON_LITERAL_READS = ['/app', '/app/', '/app/assets/x.js', '/api/session-summary/latest'];

const READS = [
  ...new Set([
    ...[...SERVER_SOURCE.matchAll(/pathname === '(\/[^']*)'/g)].map((match) => match[1]),
    ...NON_LITERAL_READS,
  ]),
];

const WRITES = [
  ['POST', '/api/actions/bodyweight.log'],
  ['POST', '/api/plan/programs'],
  ['POST', '/api/rest/extend'],
  ['POST', '/api/rest/skip'],
  ['PATCH', '/api/plan/exercises/x'],
  ['DELETE', '/api/plan/exercises/x'],
] as const;

const PROXY_HEADERS = [
  ['x-forwarded-for', '100.64.0.1'],
  ['x-forwarded-host', '127.0.0.1:7723'],
  ['x-forwarded-proto', 'https'],
  ['tailscale-user-login', 'someone@example.com'],
  ['tailscale-funnel-request', '?1'],
  ['x-forwarded-for', ''],
  ['forwarded', 'for=100.64.0.1;host=127.0.0.1;proto=https'],
  ['forwarded', ''],
  ['via', '1.1 proxy.example'],
  ['via', ''],
] as const;

let handle: DashboardServerHandle | undefined;

afterEach(async () => {
  await handle?.close();
  handle = undefined;
});

function makeState(): DashboardServerState {
  return {
    slots: new Map(),
    store: { listSessions: vi.fn(async () => []), getSetsForSession: vi.fn(async () => []) },
  };
}

async function start(): Promise<DashboardServerHandle> {
  handle = await startDashboardServer({ port: 0, state: makeState() });
  return handle;
}

interface Reply {
  status: number;
  body: string;
}

/** Resolves on the first bytes, because `/api/stream` never ends. */
function send(
  port: number,
  path: string,
  headers: Record<string, string> = {},
  method = 'GET',
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const reply = (body: string): void => {
        resolve({ status: res.statusCode ?? 0, body });
        res.destroy();
      };
      res.once('data', (chunk: Buffer) => reply(chunk.toString('utf8')));
      res.once('end', () => reply(''));
    });
    req.on('error', reject);
    req.end();
  });
}

function writeHeaders({ port, writeToken }: DashboardServerHandle): Record<string, string> {
  return {
    origin: `http://127.0.0.1:${port}`,
    'content-type': 'application/json',
    [WRITE_TOKEN_HEADER]: writeToken,
  };
}

describe('loopback port, reads', () => {
  it('walks the stream, the page, its assets and bootstrap', () => {
    for (const path of ['/', '/app', '/app/assets/x.js', '/api/stream', '/api/bootstrap']) {
      expect(READS).toContain(path);
    }
  });

  it.each(READS)('answers a direct loopback request for %s', async (path) => {
    const { port } = await start();
    expect((await send(port, path)).status).not.toBe(403);
  });

  it.each(READS)('refuses a foreign Host on %s', async (path) => {
    const { port, writeToken } = await start();
    const reply = await send(port, path, { host: 'rebound.example' });
    expect(reply.status).toBe(403);
    expect(JSON.parse(reply.body)).toMatchObject({ error: 'foreign_host' });
    expect(reply.body).not.toContain(writeToken);
  });

  it.each(READS)('refuses a forwarded request with a loopback Host on %s', async (path) => {
    const { port, writeToken } = await start();
    const headers = { host: '127.0.0.1:7723', 'x-forwarded-for': '100.64.0.1' };
    const reply = await send(port, path, headers);
    expect(reply.status).toBe(403);
    expect(JSON.parse(reply.body)).toMatchObject({ error: 'proxied_request' });
    expect(reply.body).not.toContain(writeToken);
  });

  it.each(PROXY_HEADERS)('refuses a read carrying %s: "%s"', async (name, value) => {
    const { port } = await start();
    const reply = await send(port, '/api/snapshot', { [name]: value });
    expect(reply.status).toBe(403);
    expect(JSON.parse(reply.body)).toMatchObject({ error: 'proxied_request' });
  });

  it.each(['127.0.0.1:7723', 'localhost', 'LOCALHOST:7723', '[::1]:7723'])(
    'answers a read addressed to %s',
    async (host) => {
      const { port } = await start();
      expect((await send(port, '/api/snapshot', { host })).status).toBe(200);
    },
  );

  it('refuses a foreign Host before it names an unsupported method', async () => {
    const { port } = await start();
    expect((await send(port, '/', { host: 'rebound.example' }, 'PUT')).status).toBe(403);
  });
});

describe('loopback port, writes', () => {
  it.each(WRITES)('refuses a forwarded %s %s that is otherwise valid', async (method, path) => {
    const started = await start();
    const valid = writeHeaders(started);
    expect((await send(started.port, path, valid, method)).status).toBe(501);

    const forwarded = { ...valid, 'x-forwarded-for': '100.64.0.1' };
    const reply = await send(started.port, path, forwarded, method);
    expect(reply.status).toBe(403);
    expect(JSON.parse(reply.body)).toMatchObject({ error: 'proxied_request' });
  });

  it.each(PROXY_HEADERS)('refuses a write carrying %s: "%s"', async (name, value) => {
    const started = await start();
    const headers = { ...writeHeaders(started), [name]: value };
    const reply = await send(started.port, '/api/plan/programs', headers, 'POST');
    expect(reply.status).toBe(403);
    expect(JSON.parse(reply.body)).toMatchObject({ error: 'proxied_request' });
  });

  it('answers 405, not 404, for a DELETE to an action', async () => {
    const started = await start();
    const path = '/api/actions/bodyweight.log';
    expect((await send(started.port, path, writeHeaders(started), 'DELETE')).status).toBe(405);
  });
});
