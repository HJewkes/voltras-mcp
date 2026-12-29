// The devices the owner has paired with this server (VW-854).
//
// One owner-only JSON file. It holds SHA-256 digests, never a secret or a login: a fast
// hash is enough for a secret that is 256 random bits.
//
// The file is read on every call rather than cached, so a revoke made by another server
// process takes effect on the next request. A file that is missing, malformed, or open to
// other accounts means NO device is paired. The next pairing replaces such a file.
//
// Nothing here logs or throws a secret, a login or any file content.

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';

import { log } from '../../logger.js';

/** How long a pairing lasts. */
export const PAIRING_LIFETIME_MS = 90 * 24 * 60 * 60 * 1000;

export const DEVICE_LABEL_MAX_LENGTH = 40;

const DEVICE_KINDS = ['phone', 'ipad'] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

/** A paired device as the rest of the server sees it: no digests. */
export interface PairedDevice {
  id: string;
  label: string;
  kind: DeviceKind;
  /** ISO-8601. */
  createdAt: string;
  /** ISO-8601. */
  expiresAt: string;
}

export interface NewPairing {
  device: PairedDevice;
  /** `<id>.<secret>`, for the device's cookie. This is its only copy. Never log it. */
  credential: string;
}

interface StoredDevice extends PairedDevice {
  secretSha256: string;
  loginSha256: string;
}

const FILE_VERSION = 1;
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const OTHER_ACCOUNTS = 0o077;
const SECRET_BYTES = 32;

const LOCK_WAIT_MS = 1000;
const LOCK_POLL_MS = 10;
/** A lock this old was left by a process that died holding it. */
const LOCK_STALE_MS = 10_000;

export class PairedDevices {
  private lastProblem: string | null = null;
  /** Kept out of the file: writing it could restore a device another process had revoked. */
  private readonly lastSeen = new Map<string, number>();

  constructor(
    private readonly path: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** Pair a device for the login it arrived with. Throws if the file cannot be written. */
  pair(input: { kind: DeviceKind; label: string; login: string }): NewPairing {
    assertDeviceLabel(input.label);
    if (input.login === '') throw new RangeError('a pairing needs a login');
    const secret = randomBytes(SECRET_BYTES).toString('base64url');
    const createdAtMs = this.now();
    const stored: StoredDevice = {
      id: randomUUID(),
      label: input.label,
      kind: input.kind,
      createdAt: new Date(createdAtMs).toISOString(),
      expiresAt: new Date(createdAtMs + PAIRING_LIFETIME_MS).toISOString(),
      secretSha256: sha256(secret).toString('hex'),
      loginSha256: sha256(input.login).toString('hex'),
    };
    this.withLock(() => this.write([...this.current(), stored]));
    return { device: withoutDigests(stored), credential: `${stored.id}.${secret}` };
  }

  /** The paired device this credential and login belong to, or `null`. */
  authenticate(credential: string, login: string): PairedDevice | null {
    const dot = credential.indexOf('.');
    if (dot === -1) return null;
    const id = credential.slice(0, dot);
    const device = this.current().find((entry) => entry.id === id);
    if (device === undefined) return null;
    const secretOk = digestMatches(credential.slice(dot + 1), device.secretSha256);
    const loginOk = digestMatches(login, device.loginSha256);
    if (!secretOk || !loginOk) return null;
    this.lastSeen.set(id, this.now());
    return withoutDigests(device);
  }

  /** Every device whose pairing has not expired. */
  list(): PairedDevice[] {
    return this.current().map(withoutDigests);
  }

  /** ISO-8601 of the last request this process accepted from a device, or `null`. */
  lastSeenAt(id: string): string | null {
    const seen = this.lastSeen.get(id);
    return seen === undefined ? null : new Date(seen).toISOString();
  }

  /** Remove a device. False when it was not paired. Throws if the file cannot be written. */
  revoke(id: string): boolean {
    return this.withLock(() => {
      const devices = this.current();
      const kept = devices.filter((device) => device.id !== id);
      if (kept.length === devices.length) return false;
      this.write(kept);
      this.lastSeen.delete(id);
      return true;
    });
  }

  private current(): StoredDevice[] {
    const now = this.now();
    return this.read().filter((device) => now < Date.parse(device.expiresAt));
  }

  private read(): StoredDevice[] {
    const result = readDevicesFile(this.path);
    const problem = 'problem' in result ? result.problem : null;
    // Once per change of state: this runs on every remote request.
    if (problem !== null && problem !== this.lastProblem) {
      log.warn(`paired-devices: ${problem}; no device is paired`);
    }
    this.lastProblem = problem;
    return 'devices' in result ? result.devices : [];
  }

  private write(devices: StoredDevice[]): void {
    const tmp = `${this.path}.${randomUUID()}.tmp`;
    try {
      const fd = openSync(tmp, 'wx', FILE_MODE);
      try {
        writeFileSync(fd, `${JSON.stringify({ version: FILE_VERSION, devices }, null, 2)}\n`);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, this.path);
    } finally {
      rmSync(tmp, { force: true });
    }
  }

  /**
   * Hold a lock file across a read and the write that depends on it. Without it, a pairing
   * in one process could write back a device that another had just revoked.
   */
  private withLock<T>(change: () => T): T {
    mkdirSync(dirname(this.path), { recursive: true, mode: DIR_MODE });
    const lock = `${this.path}.lock`;
    acquireLock(lock);
    try {
      return change();
    } finally {
      rmSync(lock, { force: true });
    }
  }
}

/** Throws unless `label` is a short, printable, non-blank name. */
export function assertDeviceLabel(label: string): void {
  if (isDeviceLabel(label)) return;
  throw new RangeError(`a device label is 1 to ${DEVICE_LABEL_MAX_LENGTH} printable characters`);
}

function isDeviceLabel(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    value.length <= DEVICE_LABEL_MAX_LENGTH &&
    !/\p{C}/u.test(value)
  );
}

function acquireLock(lock: string): void {
  // Wall clock, not the injected one: this compares against file times and real waiting.
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      closeSync(openSync(lock, 'wx', FILE_MODE));
      return;
    } catch (err) {
      if (errorCode(err) !== 'EEXIST') throw err;
    }
    if (isStale(lock)) rmSync(lock, { force: true });
    else if (Date.now() >= deadline) throw new Error('paired-devices: another process is writing');
    else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_POLL_MS);
  }
}

function isStale(lock: string): boolean {
  const stats = statSync(lock, { throwIfNoEntry: false });
  return stats !== undefined && Date.now() - stats.mtimeMs > LOCK_STALE_MS;
}

type ReadResult = { devices: StoredDevice[] } | { problem: string };

function readDevicesFile(path: string): ReadResult {
  let fd: number;
  try {
    // O_NONBLOCK so a named pipe left at this path cannot hang the server.
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return { devices: [] };
    return { problem: `the file cannot be opened (${errorCode(err)})` };
  }
  try {
    // Checked on the open descriptor, so the file read is the file that was checked.
    const stats = fstatSync(fd);
    if (!stats.isFile()) return { problem: 'the path is not a regular file' };
    if (stats.uid !== process.getuid?.()) return { problem: 'the file has another owner' };
    if ((stats.mode & OTHER_ACCOUNTS) !== 0) {
      return { problem: 'the file is open to other accounts (it must be mode 0600)' };
    }
    return parseDevices(readFileSync(fd, 'utf8'));
  } catch (err) {
    return { problem: `the file cannot be read (${errorCode(err)})` };
  } finally {
    closeSync(fd);
  }
}

function parseDevices(raw: string): ReadResult {
  const malformed = { problem: 'the file is malformed' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // The parser's own message can quote the file, so it is dropped.
    return malformed;
  }
  if (!isRecord(parsed) || parsed.version !== FILE_VERSION) return malformed;
  const { devices } = parsed;
  if (!Array.isArray(devices) || !devices.every(isStoredDevice)) return malformed;
  const ids = new Set(devices.map((device) => device.id));
  return ids.size === devices.length ? { devices } : malformed;
}

function isStoredDevice(value: unknown): value is StoredDevice {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    /^[0-9a-f-]{36}$/.test(value.id) &&
    isDeviceLabel(value.label) &&
    DEVICE_KINDS.some((kind) => kind === value.kind) &&
    isTimestamp(value.createdAt) &&
    isTimestamp(value.expiresAt) &&
    isDigest(value.secretSha256) &&
    isDigest(value.loginSha256)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

function withoutDigests(device: StoredDevice): PairedDevice {
  const { id, label, kind, createdAt, expiresAt } = device;
  return { id, label, kind, createdAt, expiresAt };
}

function digestMatches(value: string, expectedHex: string): boolean {
  return timingSafeEqual(sha256(value), Buffer.from(expectedHex, 'hex'));
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function errorCode(err: unknown): string {
  return (err as NodeJS.ErrnoException | null)?.code ?? 'unknown';
}
