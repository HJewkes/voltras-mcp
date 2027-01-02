// End-to-end lifecycle tests for the compiled server binary — VMCP-01.25
// (F11). Claude Code reloads of the MCP server can abandon the stdio pipe
// rather than close it cleanly; before this fix the old process stayed
// alive holding the dashboard port. These tests spawn the actual bin.js
// against the mock adapter and assert that:
//
//   1. SIGTERM triggers a clean exit (code 0) within 2s, even when the
//      dashboard sidecar is up.
//   2. Closing the child's stdin (the EOF path) triggers the same exit.
//   3. SIGTERM exits cleanly even when the dashboard is disabled
//      (`VMCP_DASHBOARD_PORT=off`) — the shutdown hook must be installed
//      regardless of dashboard state.
//
// We spawn the compiled binary (not the TS source) because the fix lives
// in process-wide signal/stdin handlers — in-process mocking would defeat
// the test. The mock adapter keeps spawn-time bootstrap fast and avoids
// touching real BLE.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

import type { SnapshotResponse } from '../dashboard/read-models/index.js';
import { PairedDevices } from '../dashboard/remote/paired-devices.js';
import type { DevicesReply } from '../dashboard/remote/pairing-routes.js';
import { WRITE_TOKEN_HEADER } from '../dashboard/write-guard.js';
import { UnitOwner } from '../state/unit-owner.js';
import { openTestStore } from '../store/__tests__/open-test-store.js';
import {
  BIN_PATH,
  BOUND_STDIO,
  boundArgs,
  freePort,
  REPO_ROOT,
  spawnNode,
  spawnServer,
  stopServers,
} from './fixtures/server-process.js';

// Generous-but-bounded wall-clock budget. The fix's hard-timeout fallback
// inside `installShutdownHook` is 2s, so 4s here lets us distinguish
// "clean exit" from "hard-timeout exit" (which would surface as code 1).
const EXIT_TIMEOUT_MS = 4000;

interface ExitResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  durationMs: number;
}

/** Resolve when the child fires `exit`, or reject after `EXIT_TIMEOUT_MS`. */
function waitForExit(child: ChildProcessWithoutNullStreams): Promise<ExitResult> {
  const start = Date.now();
  return new Promise((resolveExit, rejectExit) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      rejectExit(new Error(`child did not exit within ${EXIT_TIMEOUT_MS}ms`));
    }, EXIT_TIMEOUT_MS);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolveExit({ code, signal, durationMs: Date.now() - start });
    });
  });
}

/** Wait until the server has emitted the `voltras-mcp ready` signal on
 *  stderr (logger output), which `runServer` writes after the shutdown
 *  hook is armed. Watching the SDK's stdout `tools/list_changed` stream
 *  is too eager — those fire during placeholder registration before
 *  bootstrap (and the shutdown hook) is done. */
function waitForReady(child: ChildProcessWithoutNullStreams): Promise<void> {
  return new Promise((resolveReady, rejectReady) => {
    let buf = '';
    const timer = setTimeout(
      () => rejectReady(new Error('server did not emit ready signal')),
      8000,
    );
    const onExit = (): void => {
      clearTimeout(timer);
      rejectReady(new Error(`server ended before it was ready: ${buf}`));
    };
    const onData = (chunk: Buffer): void => {
      buf += chunk.toString('utf8');
      if (/voltras-mcp (serve )?ready/.test(buf)) {
        clearTimeout(timer);
        child.stderr.off('data', onData);
        child.off('close', onExit);
        resolveReady();
      }
    };
    child.stderr.on('data', onData);
    child.once('close', onExit);
  });
}

// `tsc` + the SPA typecheck take ~4s unloaded, but this hook runs in a worker
// while the rest of the suite saturates CI's 2 vCPUs, so it routinely exceeds
// vitest's 10s default and fails the whole job (main was red from 2026-09-09).
const BUILD_HOOK_TIMEOUT_MS = 180_000;

describe('server lifecycle (VMCP-01.25 / F11)', () => {
  beforeAll(() => {
    if (!existsSync(BIN_PATH)) {
      // Build once if dist is missing — this happens on fresh checkouts
      // and in CI, whose `test` job runs `npm test` without `npm run build`.
      const result = spawnSync('npm', ['run', 'build'], {
        cwd: REPO_ROOT,
        stdio: 'inherit',
      });
      if (result.status !== 0) {
        throw new Error('failed to build the server before lifecycle tests');
      }
    }
  }, BUILD_HOOK_TIMEOUT_MS);

  afterEach(stopServers);

  it('exits cleanly on SIGTERM within 2s (with dashboard sidecar up)', async () => {
    // Port 0 lets the OS pick a free port — avoids collisions across
    // concurrent test workers.
    const child = spawnServer({ VMCP_DASHBOARD_PORT: '0' });
    await waitForReady(child);
    child.kill('SIGTERM');
    const result = await waitForExit(child);
    expect(result.code).toBe(0);
    expect(result.durationMs).toBeLessThan(2000);
  });

  it('exits cleanly on SIGTERM with a bad remote host configured', async () => {
    const child = spawnServer({
      VMCP_DASHBOARD_PORT: await freePort(),
      VMCP_REMOTE_HOST: 'https://mac.example.ts.net',
    });
    await waitForReady(child);
    child.kill('SIGTERM');
    expect((await waitForExit(child)).code).toBe(0);
  });

  it('exits cleanly when stdin closes (EOF path)', async () => {
    const child = spawnServer({ VMCP_DASHBOARD_PORT: '0' });
    await waitForReady(child);
    // Closing the write side of the child's stdin is what Claude Code's
    // graceful shutdown does; before the fix the server ignored this
    // because the SDK's stdio transport doesn't end the process on EOF.
    child.stdin.end();
    const result = await waitForExit(child);
    expect(result.code).toBe(0);
    expect(result.durationMs).toBeLessThan(2000);
  });

  it('exits cleanly on SIGTERM with the dashboard disabled (VMCP_DASHBOARD_PORT=off)', async () => {
    // This is the explicit regression case: before the fix, the shutdown
    // hook was only installed when `dashboardHandle !== undefined`, so a
    // server started with the dashboard disabled would not exit on
    // SIGTERM at all (until the SDK's default signal handling killed it).
    const child = spawnServer({ VMCP_DASHBOARD_PORT: 'off' });
    await waitForReady(child);
    child.kill('SIGTERM');
    const result = await waitForExit(child);
    expect(result.code).toBe(0);
    expect(result.durationMs).toBeLessThan(2000);
  });

  it('refuses to replay a stored moment against a real adapter (VW-1060)', async () => {
    const child = spawnServer({
      VOLTRA_ADAPTER: 'node',
      VMCP_REPLAY_AT: '2026-01-05T10:00:00Z',
      VMCP_DASHBOARD_PORT: 'off',
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    const result = await waitForExit(child);
    expect(result.code).toBe(1);
    expect(stderr).toContain('Set VOLTRA_ADAPTER=mock');
  });

  it('replays on a copy, serves it, and opens no port for paired devices (VW-1141)', async () => {
    const home = mkdtempSync(join(tmpdir(), 'vmcp-replay-spawn-'));
    const dbPath = join(home, 'store.sqlite');
    const store = openTestStore({ path: dbPath });
    await store.putSession({ id: 'past', startedAt: '2026-01-05T10:00:00.000Z' });
    await store.close();
    const child = spawnServer({
      HOME: home,
      TMPDIR: home,
      VMCP_DB_PATH: dbPath,
      VMCP_REPLAY_AT: '2026-01-05T10:00:00Z',
      VMCP_REMOTE_HOST: 'wall.example.ts.net',
      VMCP_DASHBOARD_PORT: await freePort(),
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    await waitForReady(child);
    const url = /http:\/\/[\d.]+:\d+/.exec(stderr)![0];
    const snapshot = (await (await fetch(`${url}/api/snapshot`)).json()) as SnapshotResponse;
    child.kill('SIGTERM');
    const result = await waitForExit(child);

    expect(snapshot.replay?.at).toBe('2026-01-05T10:00:00.000Z');
    expect(snapshot.session?.sessionId).toBe('past');
    expect(stderr).not.toContain('remote access listening');
    expect(result.code).toBe(0);
    // Its copy is gone, and it left no journal, binding or paired-device file.
    expect(readdirSync(home)).toEqual(['store.sqlite']);
    rmSync(home, { recursive: true, force: true });
  });

  // Fails when `runServer` builds the pairing list from `config` instead of `state.config`.
  // It runs `dist`, so rebuild before trying that.
  it('cannot pair or revoke a real phone from the page of a replay (VW-854)', async () => {
    const home = mkdtempSync(join(tmpdir(), 'vmcp-replay-pairing-'));
    const dbPath = join(home, 'store.sqlite');
    await openTestStore({ path: dbPath }).close();
    const realFile = join(home, '.voltras', 'paired-devices.json');
    const { device } = new PairedDevices(realFile).pair({
      kind: 'phone',
      label: 'Phone',
      login: 'owner@example.com',
    });
    const before = readFileSync(realFile, 'utf8');
    const child = spawnServer({
      HOME: home,
      TMPDIR: home,
      VMCP_DB_PATH: dbPath,
      VMCP_REPLAY_AT: '2026-01-05T10:00:00Z',
      VMCP_REMOTE_HOST: 'mac.example.ts.net',
      VMCP_DASHBOARD_PORT: await freePort(),
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    try {
      await waitForReady(child);
      const url = /http:\/\/[\d.]+:\d+/.exec(stderr)![0];
      const { token } = (await (await fetch(`${url}/api/bootstrap`)).json()) as { token: string };
      const write = (method: string, path: string, body: object): Promise<Response> =>
        fetch(`${url}${path}`, {
          method,
          headers: { origin: url, 'content-type': 'application/json', [WRITE_TOKEN_HEADER]: token },
          body: JSON.stringify(body),
        });

      const listed = (await (await fetch(`${url}/api/devices`)).json()) as DevicesReply;
      const made = await write('POST', '/api/devices/code', { kind: 'phone' });
      const revoked = await write('DELETE', `/api/devices/${device.id}`, {});

      expect(listed.devices).toEqual([]);
      expect(listed.remoteAccess).toEqual({ listening: false, reason: 'not_configured' });
      expect([made.status, revoked.status]).toEqual([409, 404]);
      expect(readFileSync(realFile, 'utf8')).toBe(before);
    } finally {
      child.kill('SIGTERM');
      await waitForExit(child);
      rmSync(home, { recursive: true, force: true });
    }
  });

  // Fails when `runServer` stops wiring the control level into the dashboard. It runs `dist`.
  it.each([
    [undefined, { error: 'control_off' }],
    ['release', { ok: false, sides: [] }],
  ])('answers a release with VMCP_DASHBOARD_CONTROL=%s (VW-848)', async (level, answer) => {
    const child = spawnServer({
      VMCP_DASHBOARD_PORT: await freePort(),
      ...(level === undefined ? {} : { VMCP_DASHBOARD_CONTROL: level }),
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    try {
      await waitForReady(child);
      const url = /http:\/\/[\d.]+:\d+/.exec(stderr)![0];
      const { token } = (await (await fetch(`${url}/api/bootstrap`)).json()) as { token: string };
      const reply = await fetch(`${url}/api/control/release-load`, {
        method: 'POST',
        headers: { origin: url, 'content-type': 'application/json', [WRITE_TOKEN_HEADER]: token },
        body: '{}',
      });
      expect(await reply.json()).toMatchObject(answer);
    } finally {
      child.kill('SIGTERM');
      await waitForExit(child);
    }
  });

  // These run `dist`, so rebuild before trying a change to `serve.ts`.
  describe('voltras-mcp serve (VW-1279)', () => {
    let home: string;
    beforeEach(() => (home = mkdtempSync(join(tmpdir(), 'vmcp-serve-spawn-'))));
    afterEach(async () => {
      await stopServers();
      rmSync(home, { recursive: true, force: true });
    });

    const spawnServe = (port: string, env: Record<string, string> = {}) =>
      spawnServer({ HOME: home, VMCP_DASHBOARD_PORT: port, ...env }, ['serve']);
    const claimUnits = (): void => {
      const owner = new UnitOwner(join(home, '.voltras', 'unit-owner.lock'), 'session');
      try {
        owner.claim();
      } finally {
        owner.release();
      }
    };

    it('frees the units when it is killed', async () => {
      const child = spawnServe(await freePort());
      await waitForReady(child);
      expect(claimUnits).toThrow(`\`voltras-mcp serve\` (process ${String(child.pid)}`);
      child.kill('SIGKILL');
      expect((await waitForExit(child)).signal).toBe('SIGKILL');
      expect(claimUnits).not.toThrow();
    });

    it('runs on when stdin closes, and stops cleanly on SIGTERM', async () => {
      const port = await freePort();
      const child = spawnServe(port);
      await waitForReady(child);
      child.stdin.end();
      await new Promise((r) => setTimeout(r, 300));
      expect((await fetch(`http://127.0.0.1:${port}/api/health`)).status).toBe(200);
      child.kill('SIGTERM');
      expect((await waitForExit(child)).code).toBe(0);
    });

    it('exits with a plain message when its port is off', async () => {
      const child = spawnServe('off');
      let stderr = '';
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
      expect((await waitForExit(child)).code).toBe(1);
      expect(stderr).toContain('needs a fixed dashboard port');
      expect(stderr).not.toContain('    at ');
    });

    it('exits when its port is taken', async () => {
      const port = await freePort();
      const first = spawnServe(port);
      await waitForReady(first);
      const second = spawnServe(port, { HOME: join(home, 'other') });
      let stderr = '';
      second.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
      expect((await waitForExit(second)).code).toBe(1);
      expect(stderr).toContain(`Port ${port} is already in use`);
      first.kill('SIGTERM');
      await waitForExit(first);
    });

    // A closed terminal also takes the pipe the server logs to.
    it.each(['serve', 'session'])(
      'ends cleanly when the terminal of a %s closes (VW-1281)',
      async (kind) => {
        const env = { HOME: home, VMCP_DASHBOARD_PORT: await freePort() };
        const child = spawnServer(env, kind === 'serve' ? ['serve'] : []);
        await waitForReady(child);
        child.stderr.destroy();
        child.kill('SIGHUP');
        expect(await waitForExit(child)).toMatchObject({ code: 0, signal: null });
      },
    );

    it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
      'finishes the first stop when a second %s comes during it (VW-1281)',
      async (signal) => {
        const child = spawnServe(await freePort());
        await waitForReady(child);
        child.kill(signal);
        await new Promise((r) => setTimeout(r, 100));
        child.kill(signal);
        expect(await waitForExit(child)).toMatchObject({ code: 0, signal: null });
      },
    );

    it('leaves no server behind a test that did not stop it', async () => {
      const child = spawnServe(await freePort());
      await waitForReady(child);

      await stopServers();

      expect(child.signalCode).toBe('SIGKILL');
    });

    it('leaves no server behind a runner that is killed', async () => {
      const env = { HOME: home, VMCP_DASHBOARD_PORT: await freePort() };
      const runner = spawnRunner(env);
      const [line] = (await once(createInterface({ input: runner.stdout }), 'line')) as [string];
      const pid = Number(line);
      expect(isRunning(pid)).toBe(true);

      runner.kill('SIGKILL');

      await vi.waitFor(() => expect(isRunning(pid)).toBe(false), { timeout: 3000 });
    });
  });

  // Runs `dist` too.
  it('after a kill with a load on, serve says so and does not stop unasked (VW-1281)', async () => {
    const home = mkdtempSync(join(tmpdir(), 'vmcp-load-memory-'));
    const port = await freePort();
    const env = {
      HOME: home,
      VMCP_DB_PATH: join(home, 'store.sqlite'),
      VMCP_DASHBOARD_PORT: port,
    };
    const loaded = spawnServer({ ...env, VMCP_DASHBOARD_PORT: 'off' });
    await loadPracticeUnit(loaded, 40);
    loaded.kill('SIGKILL');
    await waitForExit(loaded);

    const serve = spawnServer(env, ['serve']);
    try {
      await waitForReady(serve);
      const page = await fetch(`http://127.0.0.1:${port}/api/snapshot`);
      const snapshot = (await page.json()) as SnapshotResponse;
      expect(snapshot.rememberedLoads).toMatchObject([{ side: 'left', weightLbs: 40 }]);
      expect(snapshot.mayBeLoaded).toBe(true);

      const refused = await runStopCommand(env, []);
      expect(refused).toMatchObject({ code: 1 });
      expect(refused.stderr).toContain('The left unit may be loaded');
      expect(serve.exitCode).toBeNull();

      const [stopped, ended] = await Promise.all([
        runStopCommand(env, ['--leave-weight-on']),
        waitForExit(serve),
      ]);
      expect(stopped).toMatchObject({ code: 0 });
      expect(stopped.stdout).toContain('The weight may still be on.');
      expect(ended.code).toBe(0);
    } finally {
      serve.kill('SIGKILL');
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000);
});

/** A test runner in small: it starts `serve`, and prints its process id once it is ready. */
function spawnRunner(env: Record<string, string>) {
  const script = `
    const [args, stdio] = JSON.parse(process.argv[1]);
    const serve = require('node:child_process').spawn(process.execPath, args, { stdio });
    serve.stderr.on('data', (text) => /serve ready/.test(text) && console.log(serve.pid));`;
  const serve = JSON.stringify([boundArgs([BIN_PATH, 'serve']), BOUND_STDIO]);
  return spawnNode(['-e', script, serve], env);
}

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

async function runStopCommand(env: Record<string, string>, args: string[]) {
  const child = spawnServer(env, ['stop', ...args]);
  let [stdout, stderr] = ['', ''];
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
  const { code } = await waitForExit(child);
  return { code, stdout, stderr };
}

/** As Claude would: connect the practice unit on the left and give it a weight. */
async function loadPracticeUnit(child: ChildProcessWithoutNullStreams, lbs: number): Promise<void> {
  const answers = new Map<number, (result: ToolAnswer) => void>();
  createInterface({ input: child.stdout }).on('line', (line) => {
    const { id, result } = JSON.parse(line) as { id?: number; result?: ToolAnswer };
    if (id !== undefined && result !== undefined) answers.get(id)?.(result);
  });
  let lastId = 0;
  const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const request = (method: string, params: object) =>
    new Promise<ToolAnswer>((resolveAnswer) => {
      lastId += 1;
      answers.set(lastId, resolveAnswer);
      send({ jsonrpc: '2.0', id: lastId, method, params });
    });
  const call = async (name: string, args: object) => {
    const { isError, content } = await request('tools/call', { name, arguments: args });
    expect(isError, `${name}: ${content[0]?.text}`).toBeFalsy();
  };

  const ready = waitForReady(child);
  const clientInfo = { name: 'lifecycle-test', version: '0' };
  await request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  await ready;
  await call('device.scan', { timeoutMs: 1000 });
  await call('device.connect', { deviceId: 'mock-voltra-001', slot: 'left' });
  await call('device.set_weight', { lbs, slot: 'left' });
  await call('session.start', { exerciseName: 'Cable Row', slot: 'left' });
  await call('set.start', { slot: 'left' });
}

interface ToolAnswer {
  isError?: boolean;
  content: { text: string }[];
}
