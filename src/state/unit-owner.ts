// One owner of the real units (VW-1279). The Mac has one Bluetooth radio, so two servers that
// both scan or connect get in each other's way.
//
// The lock is a `FileLock`: the system frees it when its holder dies, however it dies. The file
// beside it only names the holder for the message a refused server gives. It is never read to
// decide who owns the units, so a wrong or missing one cannot let a second owner in.
//
// Nothing here takes the lock from its holder.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import type { VoltraManager } from '@voltras/node-sdk';

import { FileLock } from '../dashboard/remote/file-lock.js';
import { log } from '../logger.js';
import { UserFacingError } from '../user-facing-error.js';

/** `serve` is `voltras-mcp serve`; `session` is a server that an MCP client started. */
export type OwnerKind = 'serve' | 'session';

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

export class UnitsInUseError extends UserFacingError {
  readonly code = 'UNITS_IN_USE';
}

export class UnitOwner {
  private lock: FileLock | undefined;

  constructor(
    private readonly lockPath: string,
    private readonly kind: OwnerKind,
  ) {}

  /** Own the units until this process ends. Throws at once when another server owns them. */
  claim(): void {
    if (this.lock !== undefined) return;
    mkdirSync(dirname(this.lockPath), { recursive: true, mode: DIR_MODE });
    const lock = new FileLock(this.lockPath);
    if (!lock.acquire(0)) {
      lock.release();
      throw new UnitsInUseError(inUseMessage(readHolder(holderPath(this.lockPath))));
    }
    this.lock = lock;
    this.nameHolder();
  }

  release(): void {
    this.lock?.release();
    this.lock = undefined;
  }

  private nameHolder(): void {
    const holder: Holder = { kind: this.kind, pid: process.pid, since: new Date().toISOString() };
    try {
      writeFileSync(holderPath(this.lockPath), JSON.stringify(holder), { mode: FILE_MODE });
    } catch (err) {
      log.warn('unit owner: the holder could not be named; the lock itself is held', err);
    }
  }
}

/** Make every scan and connect claim the units first, whichever code asks for it. */
export function claimBeforeRadioUse(manager: VoltraManager, owner: UnitOwner): void {
  // The SDK's own `connectByName` and `connectFirst` call these two on the instance.
  const { scan, connect } = manager;
  manager.scan = async (options) => {
    owner.claim();
    return scan.call(manager, options);
  };
  manager.connect = async (device) => {
    owner.claim();
    return connect.call(manager, device);
  };
}

interface Holder {
  kind: OwnerKind;
  pid: number;
  since: string;
}

const holderPath = (lockPath: string): string => `${lockPath}.holder.json`;

function readHolder(path: string): Holder | undefined {
  try {
    const holder = JSON.parse(readFileSync(path, 'utf8')) as Partial<Holder> | null;
    const isKnownKind = holder?.kind === 'serve' || holder?.kind === 'session';
    if (!isKnownKind || !Number.isInteger(holder.pid) || typeof holder.since !== 'string') {
      return undefined;
    }
    return holder as Holder;
  } catch {
    return undefined;
  }
}

function inUseMessage(holder: Holder | undefined): string {
  return (
    `The units are in use by ${describeHolder(holder)}. Only one Voltras server at a time can ` +
    'use them. Stop that one, then try again. Nothing was sent to a unit.'
  );
}

function describeHolder(holder: Holder | undefined): string {
  if (holder === undefined) return 'another Voltras server on this computer';
  const name =
    holder.kind === 'serve' ? '`voltras-mcp serve`' : 'a Voltras server that a Claude session runs';
  return `${name} (process ${String(holder.pid)}, since ${holder.since})`;
}
