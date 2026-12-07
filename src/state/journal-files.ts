// The session journal's files on disk (VW-1059): where they go, who can read
// them, and when they are removed.
//
// The directory and each file are owner-only. A directory inside a git working
// tree is refused, so a workout record can never be staged by accident.
// Pruning removes only files whose names this writer mints, and only in its own
// directory; anything else there is left alone.

import {
  chmodSync,
  closeSync,
  existsSync,
  fchmodSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  realpathSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import type { JournalSink } from './session-journal.js';

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Names this writer mints: `vmcp-journal-<UTC stamp>-<pid>.jsonl`. */
const JOURNAL_FILE_NAME = /^vmcp-journal-\d{8}T\d{6}Z-\d+\.jsonl$/;

export function journalFileName(at: Date, pid: number): string {
  const stamp = at
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  return `vmcp-journal-${stamp}-${pid}.jsonl`;
}

function nearestExisting(path: string): string {
  let current = path;
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) return current;
    current = parent;
  }
  return realpathSync(current);
}

function hasGitAncestor(path: string): boolean {
  let current = path;
  for (;;) {
    if (existsSync(join(current, '.git'))) return true;
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

/** True when `dir`, or the real location of its nearest existing ancestor, sits in a git working tree. */
export function isInsideGitWorkTree(dir: string): boolean {
  const absolute = resolve(dir);
  return hasGitAncestor(absolute) || hasGitAncestor(nearestExisting(absolute));
}

export class JournalPathRefused extends Error {}

/** Create the owner-only directory and open a new owner-only journal file in it. */
export function openJournalFile(
  dir: string,
  at: Date,
  pid: number,
): { path: string; sink: JournalSink } {
  if (isInsideGitWorkTree(dir)) {
    throw new JournalPathRefused(`journal directory is inside a git working tree: ${dir}`);
  }
  mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  chmodSync(dir, DIR_MODE);
  const path = join(dir, journalFileName(at, pid));
  const fd = openSync(path, 'a', FILE_MODE);
  fchmodSync(fd, FILE_MODE);
  return {
    path,
    sink: {
      write: (text) => {
        writeSync(fd, text);
      },
      close: () => closeSync(fd),
    },
  };
}

/** Remove this writer's journal files last written more than `retentionDays` ago. Returns the names removed. */
export function pruneJournals(dir: string, retentionDays: number, now: Date): string[] {
  if (!existsSync(dir)) return [];
  const cutoff = now.getTime() - retentionDays * DAY_MS;
  const removed: string[] = [];
  for (const name of readdirSync(dir)) {
    if (!JOURNAL_FILE_NAME.test(name)) continue;
    const path = join(dir, name);
    const stats = lstatSync(path);
    if (!stats.isFile() || stats.mtimeMs >= cutoff) continue;
    unlinkSync(path);
    removed.push(name);
  }
  return removed;
}
