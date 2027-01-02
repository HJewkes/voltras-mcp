// The session journal's tees and buffering (VW-1059, slice R2a).
//
// One set's worth of frames goes through the real live-signal emitter, a push
// through the real base publisher, and tool calls through the real wraps, all
// into a journal with a fake clock and a recording sink.

import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { log } from '../../logger.js';
import { wrapHandler, type ToolResult } from '../../tools/helpers.js';
import { applyToolCallJournal } from '../../tools/tool-call-journal.js';
import { McpChannelPublisher } from '../channel-publisher.js';
import { EventHub } from '../event-hub.js';
import { LiveSignalEmitter, LiveSignalHub, type LiveFrameInput } from '../live-signal.js';
import type { ServerState } from '../server-state.js';
import { SessionJournal, type JournalSink } from '../session-journal.js';

const T0 = Date.UTC(2026, 0, 5, 9, 0, 0);

class RecordingSink implements JournalSink {
  writes: string[] = [];
  closed = false;
  write(text: string): void {
    this.writes.push(text);
  }
  close(): void {
    this.closed = true;
  }
  lines(): Array<Record<string, unknown>> {
    return this.writes
      .join('')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  }
}

const throwingSink: JournalSink = {
  write: () => {
    throw new Error('disk full');
  },
  close: () => {
    throw new Error('disk full');
  },
};

function fakeServer(): McpServer {
  return { server: { notification: () => Promise.resolve() } } as unknown as McpServer;
}

type Handler = (args: unknown, extra?: unknown) => Promise<ToolResult>;

function fakeTools(handlers: Record<string, Handler>): Map<string, RegisteredTool> {
  const tools = new Map<string, RegisteredTool>();
  for (const [name, handler] of Object.entries(handlers)) {
    const tool = {
      handler,
      update(patch: { callback: Handler }) {
        tool.handler = patch.callback;
      },
    };
    tools.set(name, tool as unknown as RegisteredTool);
  }
  return tools;
}

function call(tools: Map<string, RegisteredTool>, name: string, args: unknown) {
  return (tools.get(name)?.handler as Handler)(args, {});
}

const setStart = wrapHandler(z.object({ slot: z.string(), notes: z.string().optional() }), () =>
  Promise.resolve({ setId: 'set-1' }),
);
const setEnd = wrapHandler(z.object({ slot: z.string() }), () => Promise.resolve({ reps: 1 }));

function frame(offsetMs: number, phase: LiveFrameInput['phase']): LiveFrameInput {
  return { t: T0 + offsetMs, phase, position: 300, velocity: 0.4, force: 50, repInProgress: 0 };
}

function wire(journal: SessionJournal) {
  const hub = new LiveSignalHub();
  hub.subscribe((event) => journal.signal(event));
  const server = fakeServer();
  const clients = new Map([['client-1', { server, channels: new McpChannelPublisher(server) }]]);
  const publisher = new EventHub(clients, () => new Date(T0).toISOString());
  publisher.setTap((event) => journal.push(event));
  const state = { journal } as unknown as ServerState;
  const tools = fakeTools({ 'set.start': setStart, 'set.end': setEnd });
  applyToolCallJournal(tools, state);
  return { hub, publisher, tools, emitter: new LiveSignalEmitter(hub, 'primary', 0) };
}

describe('session journal', () => {
  let clock: number;
  beforeEach(() => {
    clock = T0;
    vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('records one set as tool, signal and push lines in the order they happened', async () => {
    const sink = new RecordingSink();
    const journal = new SessionJournal({ sink, now: () => clock, flushIntervalMs: 0 });
    const { emitter, publisher, tools } = wire(journal);

    await call(tools, 'set.start', { slot: 'primary', notes: 'felt heavy today' });
    emitter.set({ kind: 'started', setId: 'set-1', sessionId: 'session-1' });
    emitter.frame(frame(100, 'con'));
    emitter.frame(frame(200, 'ecc'));
    publisher.forSlot('primary').publish({
      content: '{"rep":1}',
      meta: { event_type: 'rep_finalized' },
    });
    await call(tools, 'set.end', { slot: 'primary' });
    journal.close();

    const kinds = sink
      .lines()
      .map((line) => `${String(line.kind)}:${String(line.type ?? line.name ?? line.event ?? '')}`);
    expect(kinds).toEqual([
      'journal:opened',
      'tool:set.start',
      'signal:set',
      'signal:phase',
      'signal:phaseflip',
      'signal:phase',
      'push:',
      'tool:set.end',
      'journal:closed',
    ]);
    const [, start, setSignal, firstPhase, , , push] = sink.lines();
    expect(start).toMatchObject({ input: { slot: 'primary', notes: '[omitted]' }, outcome: 'ok' });
    expect(setSignal).toMatchObject({
      kind: 'signal',
      type: 'set',
      event: 'started',
      setId: 'set-1',
    });
    expect(firstPhase).toMatchObject({ t: T0 + 100, slot: 'primary', phase: 'con', force: 50 });
    expect(push).toMatchObject({ meta: { slot: 'primary', event_type: 'rep_finalized' } });
    expect(sink.lines()[0]).toMatchObject({ voiceText: false });
  });

  it('hands the sink one write per flush, however many frames arrived', () => {
    const sink = new RecordingSink();
    const journal = new SessionJournal({ sink, now: () => clock, flushIntervalMs: 0 });
    const { emitter } = wire(journal);

    for (let i = 0; i < 50; i += 1) emitter.frame(frame(i * 90, i % 2 === 0 ? 'con' : 'ecc'));
    expect(sink.writes).toHaveLength(0);
    journal.flush();
    expect(sink.writes).toHaveLength(1);
  });

  it('flushes on its own about once a second', () => {
    vi.useFakeTimers();
    try {
      const sink = new RecordingSink();
      const journal = new SessionJournal({ sink, now: () => clock });
      const { emitter } = wire(journal);
      for (let i = 0; i < 22; i += 1) emitter.frame(frame(i * 90, 'con'));
      vi.advanceTimersByTime(999);
      expect(sink.writes).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(sink.writes).toHaveLength(1);
      journal.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('flushes what is buffered on close', () => {
    const sink = new RecordingSink();
    const journal = new SessionJournal({ sink, now: () => clock, flushIntervalMs: 0 });
    journal.toolCall({ name: 'server.health', outcome: 'ok', durationMs: 1 });
    journal.close();
    expect(sink.lines().map((line) => line.kind)).toEqual(['journal', 'tool', 'journal']);
    expect(sink.closed).toBe(true);
  });

  it('keeps a throwing sink away from the caller, the tool result and every device frame', async () => {
    const journal = new SessionJournal({
      sink: throwingSink,
      now: () => clock,
      flushIntervalMs: 0,
    });
    const { hub, emitter, publisher, tools } = wire(journal);
    const dashboard: string[] = [];
    hub.subscribe((event) => dashboard.push(event.type));

    const result = await call(tools, 'set.start', { slot: 'primary' });
    expect(() => {
      emitter.frame(frame(0, 'con'));
      emitter.frame(frame(90, 'ecc'));
      publisher.publish({ content: '{}', meta: { event_type: 'set_started' } });
      journal.flush();
      journal.close();
    }).not.toThrow();

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]!.text)).toEqual({ setId: 'set-1' });
    expect(dashboard).toEqual(['phase', 'phaseflip', 'phase']);
    expect(journal.faultCount).toBeGreaterThan(0);
  });

  it('records the outer input when a tool runs another handler inside', async () => {
    const sink = new RecordingSink();
    const journal = new SessionJournal({ sink, now: () => clock, flushIntervalMs: 0 });
    const outer = wrapHandler(z.object({ slot: z.string() }), async () => {
      await setEnd({ slot: 'inner' });
      return { ok: true };
    });
    const tools = fakeTools({ 'bilateral.unload': outer });
    applyToolCallJournal(tools, { journal } as unknown as ServerState);

    await call(tools, 'bilateral.unload', { slot: 'outer' });
    journal.flush();

    expect(sink.lines()[1]).toMatchObject({ name: 'bilateral.unload', input: { slot: 'outer' } });
  });

  it('records a refused input as an error with no input', async () => {
    const sink = new RecordingSink();
    const journal = new SessionJournal({ sink, now: () => clock, flushIntervalMs: 0 });
    const { tools } = wire(journal);
    await call(tools, 'set.start', { slot: 7 });
    journal.flush();
    const line = sink.lines()[1];
    expect(line).toMatchObject({ kind: 'tool', outcome: 'error', code: 'INVALID_INPUT' });
    expect(line).not.toHaveProperty('input');
  });
});
