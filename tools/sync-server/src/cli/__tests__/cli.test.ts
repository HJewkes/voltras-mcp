import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type DeviceCredential } from '../../../../../src/sync/device-auth.js';
import { SYNC_PATHS } from '../../../../../src/sync/protocol.js';
import { bundleScript } from '../../__tests__/bundle.js';
import { NAS_MARKER } from '../../backup/nas.js';
import { call, HOST, LOGIN } from '../../http/__tests__/http-client.js';
import { openVersionsDatabase } from '../../versions/database.js';
import { runCommand } from '../commands.js';

const MAIN = fileURLToPath(new URL('../main.ts', import.meta.url));
const PROCESS_TIMEOUT_MS = 60_000;

let folder: string;
let env: Record<string, string>;
let children: ChildProcess[];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'sync-cli-'));
  children = [];
  env = {
    SYNC_SERVER_DB_PATH: join(folder, 'sync.sqlite'),
    SYNC_SERVER_PORT: '0',
    SYNC_SERVER_HOST: HOST,
    SYNC_SERVER_LOGIN: LOGIN,
    SYNC_SERVER_COPIES_DIR: join(folder, 'copies'),
  };
});

afterEach(() => {
  for (const child of children) child.kill('SIGKILL');
  rmSync(folder, { recursive: true, force: true });
});

async function run(...args: string[]): Promise<{ code: number; printed: string }> {
  const lines: string[] = [];
  const now = (): Date => new Date();
  const code = await runCommand(args, { env, now, print: (line) => void lines.push(line) });
  return { code, printed: lines.join('\n') };
}

describe('the commands', () => {
  it.each([
    [['pair', '--label', 'iPad'], 'start the server once'],
    [['devices'], 'start the server once'],
  ])('%j does not make a new file when the path is wrong', async (args, message) => {
    const { code, printed } = await run(...args);
    expect([code, printed]).toEqual([2, expect.stringContaining(message)]);
    expect(existsSync(env['SYNC_SERVER_DB_PATH']!)).toBe(false);
  });

  it.each([
    [[], 'usage'],
    [['pear'], 'usage'],
    [['pair'], '--label'],
    [['pair', '--label', ''], 'a device label is'],
    [['pair', '--lable', 'iPad'], '--lable'],
    [['revoke'], 'one device id'],
    [['serve', 'now'], 'now'],
    [['restore', 'copy'], '--to'],
  ])('%j explains itself', async (args, message) => {
    openVersionsDatabase(env['SYNC_SERVER_DB_PATH']!).close();
    const { code, printed } = await run(...args);
    expect([code, printed]).toEqual([2, expect.stringContaining(message)]);
  });

  it.each([
    ['SYNC_SERVER_PORT', '70000'],
    ['SYNC_SERVER_PORT', ''],
    ['SYNC_SERVER_HOST', '0.0.0.0'],
    ['SYNC_SERVER_HOST', ''],
    ['SYNC_SERVER_LOGIN', ' '],
    ['SYNC_SERVER_COPIES_DIR', ''],
  ])('serve does not start with %s set to %j', async (name, value) => {
    env[name] = value;
    const { code, printed } = await run('serve');
    expect([code, printed]).toEqual([2, expect.stringContaining(name)]);
    expect(existsSync(env['SYNC_SERVER_DB_PATH']!)).toBe(false);
  });

  it('say so when there is no such device to revoke', async () => {
    openVersionsDatabase(env['SYNC_SERVER_DB_PATH']!).close();
    expect(await run('devices')).toEqual({ code: 0, printed: 'No device has been paired.' });
    expect(await run('revoke', 'nobody')).toMatchObject({ code: 1 });
  });
});

describe('copies from the command line', () => {
  it('makes a key, sends a copy, and restores it beside the file in use', async () => {
    const nas = join(folder, 'nas');
    mkdirSync(nas);
    env['SYNC_SERVER_NAS_DIR'] = nas;
    env['SYNC_SERVER_NAS_KEY_PATH'] = join(folder, 'copy.key');
    openVersionsDatabase(env['SYNC_SERVER_DB_PATH']!).close();

    const noKey = await run('copy');
    expect(noKey).toEqual({ code: 1, printed: expect.stringContaining('key file cannot be read') });
    expect(noKey.printed).toMatch(/Nightly copy: 0 hours old/);
    expect((await run('make-key')).printed).toContain('second copy');
    expect((await run('make-key')).code).toBe(2);
    expect((await run('copy')).printed).toContain(NAS_MARKER);
    writeFileSync(join(nas, NAS_MARKER), '');
    expect(await run('copy')).toMatchObject({ code: 0 });

    const [sent] = readdirSync(nas).filter((name) => name.endsWith('.enc'));
    const target = join(folder, 'restored.sqlite');
    expect(await run('restore', join(nas, sent!), '--to', target)).toMatchObject({ code: 0 });
    expect(await run('restore', join(nas, sent!), '--to', target)).toEqual({
      code: 2,
      printed: expect.stringContaining('needs a new one'),
    });
  });

  it('refuses to keep copies in the folder of the server file, even through a link', async () => {
    symlinkSync(folder, join(folder, 'link'));
    for (const copies of [folder, join(folder, 'link')]) {
      env['SYNC_SERVER_COPIES_DIR'] = copies;
      expect(await run('serve')).toEqual({
        code: 2,
        printed: expect.stringContaining('SYNC_SERVER_COPIES_DIR'),
      });
    }
  });
});

describe('a running server', () => {
  it(
    'takes a code from another process, serves the device, refuses it once revoked, and stops',
    async () => {
      const script = await bundleScript(MAIN, folder);
      const server = spawn(process.execPath, [script, 'serve'], {
        env: { ...process.env, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      children.push(server);
      const printed = text(server.stdout);
      const logged: string[] = [];
      const lines = createInterface(server.stderr);
      lines.on('line', (line) => logged.push(line));
      const port = (): number | undefined =>
        logged
          .filter((line) => line.startsWith('{'))
          .map((line) => JSON.parse(line) as { event: string; port: number })
          .find(({ event }) => event === 'listening')?.port;
      await expect.poll(port, { timeout: 30_000 }).toBeGreaterThan(0);

      await expect.poll(() => logged.join(), { timeout: 30_000 }).toContain('copy_made');
      const code = /: (\S+)/.exec((await run('pair', '--label', 'Made-up iPad')).printed)![1]!;
      const paired = await call(port()!, { path: SYNC_PATHS.pair, body: { code } });
      const as = paired.json as DeviceCredential;
      const status = { path: SYNC_PATHS.status, as };
      expect(await call(port()!, status)).toMatchObject({
        status: 200,
        json: { nightlyCopyAgeSec: expect.any(Number), nasCopyAgeSec: null },
      });
      expect((await run('devices')).printed).toMatch(`${as.deviceId}  Made-up iPad  paired `);

      expect((await run('revoke', as.deviceId)).code).toBe(0);
      expect((await call(port()!, status)).status).toBe(401);
      expect((await run('devices')).printed).toContain('revoked');

      server.kill('SIGTERM');
      expect(await once(server, 'exit')).toEqual([0, null]);
      expect(await printed).toBe('');
      const log = logged.join('\n');
      expect(log).toContain('"event":"stopped"');
      for (const secret of [code, code.replace('-', ''), as.deviceKey, 'Made-up', LOGIN, HOST]) {
        expect(log).not.toContain(secret);
      }
    },
    PROCESS_TIMEOUT_MS,
  );

  it('does not open a file that is not its own', async () => {
    writeFileSync(env['SYNC_SERVER_DB_PATH']!, 'made-up text that is no database'.repeat(40));
    await expect(run('serve')).rejects.toThrow('not a database');
  });
});
