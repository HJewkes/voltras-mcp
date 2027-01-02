// The lock between server processes (VW-1137), on real files. Each step of an interleaving
// is a separate call, so its order is fixed by the test and never by timing.
//
// Mutants are recorded in file-lock.test.mutations.json.

import { chmodSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FileLock } from '../file-lock.js';

let dir: string;
let path: string;
let opened: FileLock[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-file-lock-'));
  path = join(dir, 'example.lock');
  opened = [];
});

afterEach(() => {
  for (const lock of opened) lock.release();
  rmSync(dir, { recursive: true, force: true });
});

function open(): FileLock {
  const lock = new FileLock(path);
  opened.push(lock);
  return lock;
}

function release(lock: FileLock): void {
  opened.splice(opened.indexOf(lock), 1);
  lock.release();
}

describe('two holders of one lock file', () => {
  it('never hold it together when both found the same leftover file', () => {
    writeFileSync(path, '');
    const longAgo = new Date(Date.now() - 60_000);
    utimesSync(path, longAgo, longAgo);
    const first = open();
    const second = open();

    expect(first.acquire(0)).toBe(true);
    expect(second.acquire(0)).toBe(false);

    // The first is done and a third takes over, while the second still has the old file open.
    release(first);
    const third = open();
    expect(third.acquire(0)).toBe(true);
    expect(second.acquire(0)).toBe(false);

    release(third);
    expect(second.acquire(0)).toBe(true);
  });

  it('free only their own hold on release', () => {
    const holder = open();
    const waiting = open();
    expect(holder.acquire(0)).toBe(true);
    expect(waiting.acquire(0)).toBe(false);

    release(waiting);
    expect(open().acquire(0)).toBe(false);

    release(holder);
    expect(open().acquire(0)).toBe(true);
  });
});

describe('a lock file that cannot lock', () => {
  // Root may write to any file, so the mode refuses nobody there.
  it.skipIf(process.getuid?.() === 0)('is refused when it is read-only', () => {
    writeFileSync(path, '');
    chmodSync(path, 0o400);
    expect(() => open()).toThrow('EACCES');
  });
});
