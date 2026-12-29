// The paired-device file (VW-854). Every login, label and credential here is invented.
//
// MUTATIONS (paired-devices.test.mutations.json):
// - Ignoring the file mode fails "pairs no device when the file mode is ...".
// - Ignoring the login fails "refuses a stolen credential used from another login".
// - Ignoring the expiry fails "stops working after 90 days".
// - Removing an old lock file fails "is not taken from a holder that is still working ...".

import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PairedDevices } from '../paired-devices.js';
import { PAIRING_LIFETIME_MS } from '../pairing-lifetime.js';

const LOGIN = 'lifter@example.com';
const PHONE = { kind: 'phone', label: 'Example phone', login: LOGIN } as const;
const START = Date.parse('2026-01-01T00:00:00.000Z');

let dir: string;
let path: string;
let now: number;
let devices: PairedDevices;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-paired-'));
  path = join(dir, 'state', 'paired-devices.json');
  now = START;
  devices = new PairedDevices(path, () => now);
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  holderProcess?.kill('SIGKILL');
  holderProcess = undefined;
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** Rewrite the stored JSON in place, keeping its mode. */
function editFile(edit: (file: { version: number; devices: Record<string, unknown>[] }) => void) {
  const file = JSON.parse(readFileSync(path, 'utf8'));
  edit(file);
  writeFileSync(path, JSON.stringify(file));
}

/** Give the lock file the age at which a lock used to count as abandoned. */
function ageLockFile() {
  const longAgo = new Date(Date.now() - 60_000);
  utimesSync(`${path}.lock`, longAgo, longAgo);
}

const HOLDER_SCRIPT = `
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.argv[1]);
db.exec('BEGIN IMMEDIATE');
process.stdout.write('held');
setInterval(() => {}, 1000);
`;

let holderProcess: ChildProcess | undefined;

async function holdLockInAnotherProcess(lock: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['-e', HOLDER_SCRIPT, lock], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  holderProcess = child;
  await once(child.stdout, 'data');
  return child;
}

describe('pairing a device', () => {
  it('returns a credential that authenticates from the same login', () => {
    const { device, credential } = devices.pair(PHONE);
    expect(device).toEqual({
      id: expect.any(String),
      label: 'Example phone',
      kind: 'phone',
      createdAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-04-01T00:00:00.000Z',
    });
    expect(devices.authenticate(credential, LOGIN)).toEqual(device);
    expect(devices.list()).toEqual([device]);
  });

  it('keeps the devices already paired', () => {
    const phone = devices.pair(PHONE);
    const tablet = devices.pair({ ...PHONE, kind: 'ipad', label: 'Example tablet' });
    expect(devices.list()).toEqual([phone.device, tablet.device]);
    expect(phone.credential).not.toBe(tablet.credential);
  });

  it('writes owner-only files and leaves only an empty lock file beside them', () => {
    devices.pair(PHONE);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, 'state')).mode & 0o777).toBe(0o700);
    expect(readdirSync(join(dir, 'state')).sort()).toEqual([
      'paired-devices.json',
      'paired-devices.json.lock',
    ]);
    expect(statSync(`${path}.lock`)).toMatchObject({ size: 0 });
    expect(statSync(`${path}.lock`).mode & 0o777).toBe(0o600);
  });

  it.each(['', '   ', 'x'.repeat(41), 'two\nlines'])('refuses the label %j', (label) => {
    expect(() => devices.pair({ ...PHONE, label })).toThrow(RangeError);
    expect(existsSync(path)).toBe(false);
  });

  it('refuses an empty login', () => {
    expect(() => devices.pair({ ...PHONE, login: '' })).toThrow(RangeError);
  });
});

describe('authenticating', () => {
  it('refuses a stolen credential used from another login', () => {
    const { credential } = devices.pair(PHONE);
    expect(devices.authenticate(credential, 'guest@example.com')).toBeNull();
    expect(devices.authenticate(credential, '')).toBeNull();
  });

  it('refuses a wrong secret, a wrong id and a malformed credential', () => {
    const { device, credential } = devices.pair(PHONE);
    const secret = credential.slice(credential.indexOf('.') + 1);
    const other = '00000000-0000-4000-8000-000000000000';
    const wrong = [`${device.id}.wrong`, `${device.id}.`, device.id, `${other}.${secret}`, '.', ''];
    for (const attempt of wrong) expect(devices.authenticate(attempt, LOGIN)).toBeNull();
  });

  it('stops working after 90 days', () => {
    const { device, credential } = devices.pair(PHONE);
    now = START + PAIRING_LIFETIME_MS - 1;
    expect(devices.authenticate(credential, LOGIN)).toEqual(device);
    now += 1;
    expect(devices.authenticate(credential, LOGIN)).toBeNull();
    expect(devices.list()).toEqual([]);
  });

  it('accepts nothing that can be read from the file', () => {
    const { device, credential } = devices.pair(PHONE);
    const raw = readFileSync(path, 'utf8');
    expect(raw).not.toContain(credential.slice(credential.indexOf('.') + 1));
    expect(raw).not.toContain(LOGIN);
    const values = Object.values(JSON.parse(raw).devices[0]).map(String);
    for (const value of values) {
      expect(devices.authenticate(value, LOGIN)).toBeNull();
      expect(devices.authenticate(`${device.id}.${value}`, LOGIN)).toBeNull();
    }
  });
});

describe('revoking', () => {
  it('stops that device and leaves the others', () => {
    const phone = devices.pair(PHONE);
    const tablet = devices.pair({ ...PHONE, kind: 'ipad' });
    expect(devices.revoke(phone.device.id)).toBe(true);
    expect(devices.authenticate(phone.credential, LOGIN)).toBeNull();
    expect(devices.authenticate(tablet.credential, LOGIN)).toEqual(tablet.device);
    expect(devices.revoke(phone.device.id)).toBe(false);
  });

  it('takes effect in another instance that has already read the file', () => {
    const other = new PairedDevices(path, () => now);
    const { device, credential } = devices.pair(PHONE);
    expect(other.authenticate(credential, LOGIN)).toEqual(device);
    devices.revoke(device.id);
    expect(other.authenticate(credential, LOGIN)).toBeNull();
  });

  it('is not undone when another instance then pairs a device', () => {
    const other = new PairedDevices(path, () => now);
    const { device, credential } = devices.pair(PHONE);
    other.list();
    devices.revoke(device.id);
    const tablet = other.pair({ ...PHONE, kind: 'ipad' });
    expect(devices.list()).toEqual([tablet.device]);
    expect(devices.authenticate(credential, LOGIN)).toBeNull();
  });
});

describe('the lock on the file', () => {
  it('refuses a change while another process holds it, and not once that process dies', async () => {
    const { device } = devices.pair(PHONE);
    const holder = await holdLockInAnotherProcess(`${path}.lock`);
    expect(() => devices.revoke(device.id)).toThrow('another process is writing');
    expect(devices.list()).toEqual([device]);

    const exited = once(holder, 'exit');
    holder.kill('SIGKILL');
    await exited;
    expect(devices.revoke(device.id)).toBe(true);
  });

  it('is not held by an old file that a dead process left behind', () => {
    const { device } = devices.pair(PHONE);
    ageLockFile();
    expect(devices.revoke(device.id)).toBe(true);
  });

  it('is not taken from a holder that is still working, however old the file is', () => {
    const { device } = devices.pair(PHONE);
    const other = new PairedDevices(path, () => now);
    let refusal: unknown;
    // `slow` reads its clock while it holds the lock, so `other` runs inside its change.
    const slow = new PairedDevices(path, () => {
      ageLockFile();
      try {
        other.revoke(device.id);
      } catch (err) {
        refusal ??= err;
      }
      return now;
    });
    expect(slow.revoke(device.id)).toBe(true);
    expect(refusal).toEqual(new Error('paired-devices: another process is writing'));
  });
});

describe('a file that cannot be trusted', () => {
  it('pairs no device when there is no file, and says nothing', () => {
    expect(devices.list()).toEqual([]);
    expect(devices.authenticate('id.secret', LOGIN)).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(['640', '604', '620', '644', '666'])(
    'pairs no device when the file mode is %s',
    (mode) => {
      const { credential } = devices.pair(PHONE);
      chmodSync(path, parseInt(mode, 8));
      expect(devices.authenticate(credential, LOGIN)).toBeNull();
      expect(devices.list()).toEqual([]);
    },
  );

  it('pairs no device when the path is a symbolic link', () => {
    const { credential } = devices.pair(PHONE);
    renameSync(path, `${path}.moved`);
    symlinkSync(`${path}.moved`, path);
    expect(devices.authenticate(credential, LOGIN)).toBeNull();
  });

  it.each(['', '{', 'null', '[]', '{"version":1}', '{"version":1,"devices":[null]}'])(
    'pairs no device when the file holds %j',
    (content) => {
      devices.pair(PHONE);
      writeFileSync(path, content);
      expect(devices.list()).toEqual([]);
    },
  );

  it.each([
    ['id', 'has.dot'],
    ['label', 7],
    ['kind', 'watch'],
    ['createdAt', 'yesterday'],
    ['expiresAt', 'never'],
    ['secretSha256', 'abc'],
    ['loginSha256', undefined],
  ])('pairs no device when one entry has a bad %s', (field, value) => {
    const { credential } = devices.pair(PHONE);
    devices.pair(PHONE);
    editFile((file) => (file.devices[1][field] = value));
    expect(devices.authenticate(credential, LOGIN)).toBeNull();
  });

  it('pairs no device when the version is unknown or an id repeats', () => {
    devices.pair(PHONE);
    editFile((file) => file.devices.push(file.devices[0]));
    expect(devices.list()).toEqual([]);
    editFile((file) => {
      file.devices.pop();
      file.version = 2;
    });
    expect(devices.list()).toEqual([]);
  });

  it('is replaced by the next pairing without reviving its entries', () => {
    const old = devices.pair(PHONE);
    chmodSync(path, 0o644);
    const fresh = devices.pair(PHONE);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(devices.list()).toEqual([fresh.device]);
    expect(devices.authenticate(old.credential, LOGIN)).toBeNull();
  });

  it('is reported once, without quoting its content', () => {
    devices.pair(PHONE);
    writeFileSync(path, 'private-content');
    devices.list();
    devices.list();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.flat().join(' ')).toMatch(/malformed/);
    expect(warn.mock.calls.flat().join(' ')).not.toContain('private');
  });
});
