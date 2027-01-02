// Every tool on an activated connection writes one session-journal line
// (VW-1059). Mock adapter and a throwaway store; the journal's sink records.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createClientConnection, type ClientConnection } from '../../client-connection.js';
import { loadConfig } from '../../config.js';
import { log } from '../../logger.js';
import { bootstrapState } from '../../state/bootstrap-state.js';
import type { ServerState } from '../../state/server-state.js';
import { SessionJournal, type JournalSink } from '../../state/session-journal.js';

type Handler = (args: unknown, extra: unknown) => Promise<{ isError?: boolean }>;

let dbDir: string;
let state: ServerState;
let connection: ClientConnection;
let written: string[];
const savedEnv = { ...process.env };

function call(name: string, args: unknown = {}) {
  const tool = connection.placeholders.get(name);
  if (tool === undefined) throw new Error(`no such tool: ${name}`);
  return (tool.handler as Handler)(args, {});
}

function journalWith(sink: JournalSink): SessionJournal {
  return new SessionJournal({ sink, flushIntervalMs: 0 });
}

function toolLines(): Array<Record<string, unknown>> {
  state.journal?.flush();
  return written
    .join('')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => line.kind === 'tool');
}

beforeEach(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'vmcp-tool-journal-'));
  process.env.VOLTRA_ADAPTER = 'mock';
  process.env.VMCP_DB_PATH = join(dbDir, 'journal.sqlite');
  process.env.VMCP_SLOT_BINDINGS_PATH = join(dbDir, 'slot-bindings.json');
  process.env.VMCP_DASHBOARD_PORT = 'off';
  state = await bootstrapState(loadConfig());
  written = [];
  state.journal = journalWith({ write: (text) => void written.push(text), close: () => undefined });
  connection = createClientConnection('client-journal');
  connection.activate(state);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await state.store.close();
  process.env = { ...savedEnv };
  rmSync(dbDir, { recursive: true, force: true });
});

describe('tool calls in the session journal', () => {
  it('writes one line per call with name, stored input, outcome and duration', async () => {
    await call('session.list', { limit: 2 });
    await call('exercise.search', { query: 'synthetic press' });

    const [list, search] = toolLines();
    expect(list).toMatchObject({ name: 'session.list', input: { limit: 2 }, outcome: 'ok' });
    expect(typeof list?.durationMs).toBe('number');
    expect(search).toMatchObject({ name: 'exercise.search', input: { query: '[omitted]' } });
  });

  it('leaves the tool result alone when the journal cannot write', async () => {
    vi.spyOn(log, 'warn').mockImplementation(() => undefined);
    const healthy = await call('session.list', { limit: 2 });
    state.journal = journalWith({
      write: () => {
        throw new Error('disk full');
      },
      close: () => undefined,
    });

    const result = await call('session.list', { limit: 2 });
    state.journal.flush();

    expect(result).toEqual(healthy);
    expect(state.journal.faultCount).toBe(1);
  });
});
