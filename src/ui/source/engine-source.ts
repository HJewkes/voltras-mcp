// The screen source of an app that runs the engine itself (VW-1298). Nothing can be lost on the
// way, but a command may still take longer than a screen waits, so it is asked for by its id.

import type { CommandAnswer, LiveHandlers, SaveAction, ScreenSource } from './screen-source.js';
import type { ControlCommand, RestCommand } from './screen-source.js';
import { askForResult, sendOnce, type CommandReply, type CommandWire } from './send-once.js';

const HEARTBEAT_MS = 1000;

/** What a screen needs of the engine. `src/dashboard/engine-doors.ts` opens them on a real one. */
export interface EngineDoors {
  run(command: ControlCommand): Promise<CommandReply>;
  /** What became of a command that ran, or is still running. */
  ask(actionId: string): Promise<CommandReply>;
  rest(command: RestCommand): Promise<CommandReply>;
  release(): Promise<unknown>;
  /** Null for a path that holds nothing. */
  read(path: string): Promise<unknown>;
  act: SaveAction;
  /** Starts telling a screen what happens. Returns what ends it. */
  feed(tell: (event: string, data: unknown) => void): () => void;
}

/** A screen gets a copy, as over a network: the engine goes on changing its own. */
const copyOf = <T>(value: unknown): T =>
  (value === undefined ? undefined : JSON.parse(JSON.stringify(value))) as T;

/** Ends at once when the screen stops waiting. The work itself goes on. */
function until<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('The screen stopped waiting.')));
    work.then((value) => resolve(copyOf<T>(value)), reject);
  });
}

export function createEngineSource<Snapshot>(engine: EngineDoors): ScreenSource<Snapshot> {
  const wire: CommandWire = {
    post: (command, signal) => until(signal, engine.run(command)),
    ask: (actionId, signal) => until(signal, engine.ask(actionId)),
  };
  const sendRest = async (command: RestCommand): Promise<CommandAnswer> => {
    const reply = await engine.rest(command).catch(() => null);
    return reply === null || reply.outcome === 'running' ? { outcome: 'unknown' } : copyOf(reply);
  };
  const read = async <T>(path: string): Promise<T> => copyOf<T>(await engine.read(path));
  return {
    snapshot: () => read('/api/snapshot'),
    listen: (handlers) => listenTo(engine, handlers),
    send: (command) => (command.kind === 'rest' ? sendRest(command) : sendOnce(wire, command)),
    lookUp: (actionId, askForMs) => askForResult(wire, actionId, askForMs),
    release: (signal) => until(signal, engine.release()),
    read,
    find: read,
    act: engine.act,
  };
}

function listenTo<Snapshot>(engine: EngineDoors, handlers: LiveHandlers<Snapshot>): () => void {
  const heard = handlers as unknown as Record<string, ((data: unknown) => void) | undefined>;
  // The feed also tells of events that no screen has a use for.
  const stop = engine.feed((event, data) => heard[event]?.(copyOf(data)));
  const beat = setInterval(() => handlers.hb(), HEARTBEAT_MS);
  return () => {
    clearInterval(beat);
    stop();
  };
}
