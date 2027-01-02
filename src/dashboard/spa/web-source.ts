import type { LiveHandlers, RestCommand, ScreenSource } from '../../ui/source/screen-source.js';
import {
  askForResult,
  sendOnce,
  type CommandReply,
  type CommandWire,
} from '../../ui/source/send-once.js';
import type { Snapshot } from './adapter';
import {
  ActionRefusedError,
  postAction,
  readJson,
  readJsonOrAbsent,
  WriteRejectedError,
  writeJson,
} from './api-client';

const wire: CommandWire = {
  post: ({ name, fields, actionId }, signal) =>
    writeJson<CommandReply>('POST', `/api/control/${name}`, fields, actionId, signal).catch(
      refusalIn,
    ),
  ask: (actionId, signal) => readJson<CommandReply>(`/api/control/${actionId}`, signal),
};

/** A tap that was turned away has its answer. Anything else that went wrong lost it. */
function refusalIn(err: unknown): { outcome: 'refused'; error: string } {
  if (err instanceof ActionRefusedError || err instanceof WriteRejectedError) {
    return { outcome: 'refused', error: err.code };
  }
  throw err;
}

/** Any success is `ok`: this route's own answer is read from the next snapshot. */
const sendRest = ({ name, fields, actionId }: RestCommand) =>
  writeJson('POST', `/api/rest/${name}`, fields, actionId)
    .then((result) => ({ outcome: 'ok' as const, result }), refusalIn)
    .catch(() => ({ outcome: 'unknown' as const }));

/** `EventSource` comes back on its own after it is lost. Very old browsers do not have it. */
function listen({ hb, lost, ...handlers }: LiveHandlers<Snapshot>): (() => void) | null {
  if (typeof EventSource === 'undefined') return null;
  const stream = new EventSource('/api/stream');
  for (const [type, handle] of Object.entries(handlers) as [string, (data: unknown) => void][]) {
    stream.addEventListener(type, (e: MessageEvent<string>) => handle(JSON.parse(e.data)));
  }
  stream.addEventListener('hb', hb);
  stream.onerror = lost;
  return () => stream.close();
}

/** The dashboard's server, over `fetch` and `EventSource` (VW-1301). */
export const webSource: ScreenSource<Snapshot> = {
  // `readJson` is also what sends a revoked phone back to the pairing page, on every route.
  snapshot: (signal) => readJson<Snapshot>('/api/snapshot', signal),
  listen,
  send: (command) => (command.kind === 'rest' ? sendRest(command) : sendOnce(wire, command)),
  lookUp: (actionId, askForMs) => askForResult(wire, actionId, askForMs),
  release: (signal) => writeJson('POST', '/api/control/release-load', undefined, undefined, signal),
  read: readJson,
  find: readJsonOrAbsent,
  act: postAction,
};
