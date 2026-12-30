// The session journal on disk (VW-1059): owner-only files, refusal inside a
// git working tree, pruning by age, and the off switch.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../../logger.js';
import type { McpChannelPublisher } from '../channel-publisher.js';
import { loadJournalConfig, type JournalConfig } from '../journal-config.js';
import { journalFileName, openJournalFile, pruneJournals } from '../journal-files.js';
import { startSessionJournal } from '../journal-install.js';
import { LiveSignalHub } from '../live-signal.js';
import type { ServerState } from '../server-state.js';

vi.mock('node:fs', async (importOriginal) => {
  const { hideGitAboveTmp } = await import('../../__tests__/fixtures/git-above-tmp.js');
  return hideGitAboveTmp(await importOriginal());
});

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date(Date.UTC(2026, 5, 1, 12, 0, 0));

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vmcp-journal-files-'));
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  vi.spyOn(log, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

function journalAged(dir: string, days: number, pid: number): string {
  const name = journalFileName(new Date(NOW.getTime() - days * DAY_MS), pid);
  const path = join(dir, name);
  writeFileSync(path, '{}\n');
  const when = new Date(NOW.getTime() - days * DAY_MS);
  utimesSync(path, when, when);
  return name;
}

describe('journal files', () => {
  it('creates the directory and the file for the owner only', () => {
    const dir = join(root, 'journal');
    const { path, sink } = openJournalFile(dir, NOW, 4242);
    sink.write('{"kind":"journal"}\n');
    sink.close();

    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, 'utf8')).toBe('{"kind":"journal"}\n');
  });

  it('refuses a directory inside a git working tree and writes nothing', () => {
    const repo = join(root, 'repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    const dir = join(repo, 'nested', 'journal');

    expect(() => openJournalFile(dir, NOW, 1)).toThrow(/git working tree/);
    expect(existsSync(join(repo, 'nested'))).toBe(false);
  });

  it('refuses a worktree, whose .git is a file', () => {
    const tree = join(root, 'tree');
    mkdirSync(tree);
    writeFileSync(join(tree, '.git'), 'gitdir: elsewhere\n');
    expect(() => openJournalFile(join(tree, 'journal'), NOW, 1)).toThrow(/git working tree/);
  });

  it('removes a 91-day-old journal and keeps an 89-day-old one and a foreign file', () => {
    const dir = join(root, 'journal');
    mkdirSync(dir);
    const old = journalAged(dir, 91, 11);
    const recent = journalAged(dir, 89, 12);
    const foreign = join(dir, 'notes.jsonl');
    writeFileSync(foreign, 'mine\n');
    const ancient = new Date(NOW.getTime() - 400 * DAY_MS);
    utimesSync(foreign, ancient, ancient);

    const removed = pruneJournals(dir, 90, NOW);

    expect(removed).toEqual([old]);
    expect(readdirSync(dir).sort()).toEqual([recent, 'notes.jsonl'].sort());
  });

  it('honours a shorter retention', () => {
    const dir = join(root, 'journal');
    mkdirSync(dir);
    journalAged(dir, 8, 13);
    expect(pruneJournals(dir, 7, NOW)).toHaveLength(1);
  });
});

function fakeState(journal: JournalConfig): ServerState {
  return {
    config: { adapter: 'node', journal },
    liveSignals: new LiveSignalHub(),
  } as unknown as ServerState;
}

const fakeChannels = { setTap: () => undefined } as unknown as McpChannelPublisher;

describe('journal switch', () => {
  it('writes no file when the journal is off', () => {
    const dir = join(root, 'journal');
    const config = loadJournalConfig({ VMCP_JOURNAL: 'off', VMCP_JOURNAL_DIR: dir }, 'node', root);
    const state = fakeState(config);

    expect(startSessionJournal(state, fakeChannels)).toBeUndefined();
    expect(state.journal).toBeUndefined();
    expect(existsSync(dir)).toBe(false);
  });

  it('starts one journal file when on', () => {
    const dir = join(root, 'journal');
    const state = fakeState(loadJournalConfig({ VMCP_JOURNAL_DIR: dir }, 'node', root));
    const journal = startSessionJournal(state, fakeChannels);
    journal?.close();

    expect(state.journal).toBe(journal);
    expect(readdirSync(dir)).toHaveLength(1);
  });

  it('defaults to on, 90 days, under the home directory', () => {
    expect(loadJournalConfig({}, 'node', '/srv/lifter')).toEqual({
      enabled: true,
      dir: '/srv/lifter/.voltras/journal',
      retentionDays: 90,
    });
  });

  it('stays off under the mock adapter unless a directory is named', () => {
    expect(loadJournalConfig({}, 'mock', '/srv/lifter').enabled).toBe(false);
    expect(loadJournalConfig({ VMCP_JOURNAL_DIR: '/x' }, 'mock', '/srv/lifter').enabled).toBe(true);
  });

  it('rejects a bad flag or retention at startup', () => {
    expect(() => loadJournalConfig({ VMCP_JOURNAL: 'yes' }, 'node', '/h')).toThrow(/VMCP_JOURNAL/);
    expect(() => loadJournalConfig({ VMCP_JOURNAL_RETENTION_DAYS: '0' }, 'node', '/h')).toThrow(
      /RETENTION/,
    );
  });
});
