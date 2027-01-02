import type { CommandAnswer, LiveHandlers, RestCommand, ScreenSource } from '../screen-source.js';
import { askForResult, sendOnce, type CommandWire } from '../send-once.js';
import type { ActionResponse } from '../../../dashboard/spa/api-client.js';
import type { StandInEngine } from './stand-in-engine.js';

export interface FakeSource {
  source: ScreenSource<unknown>;
  emit(type: keyof LiveHandlers<unknown>, data?: unknown): void;
}

/** A source with no browser and no server: screens can be tested on it. */
export function createFakeSource(engine: StandInEngine): FakeSource {
  const listeners = new Set<LiveHandlers<unknown>>();
  const wire: CommandWire = {
    post: ({ name, actionId }, signal) => engine.run(name, actionId, signal),
    ask: (actionId, signal) => engine.ask(actionId, signal),
  };
  const sendRest = async ({ name, actionId }: RestCommand): Promise<CommandAnswer> => {
    const reply = await engine.run(name, actionId).catch(() => null);
    return reply === null || reply.outcome === 'running' ? { outcome: 'unknown' } : reply;
  };
  const source: ScreenSource<unknown> = {
    snapshot: () => engine.read('/api/snapshot'),
    listen: (handlers) => {
      listeners.add(handlers);
      return () => listeners.delete(handlers);
    },
    send: (command) => (command.kind === 'rest' ? sendRest(command) : sendOnce(wire, command)),
    lookUp: (actionId, askForMs) => askForResult(wire, actionId, askForMs),
    release: (signal) => engine.release(signal),
    read: <T>(path: string) => engine.read(path) as Promise<T>,
    find: <T>(path: string) => engine.find(path) as Promise<T | null>,
    act: <T>(name: string, input: unknown) => engine.act(name, input) as Promise<ActionResponse<T>>,
  };
  const emit = (type: keyof LiveHandlers<unknown>, data?: unknown): void => {
    for (const handlers of listeners) (handlers[type] as (data: unknown) => void)(data);
  };
  return { source, emit };
}
