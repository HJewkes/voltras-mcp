// The one event publisher of a process (VW-1279): real boot, real connections over an in-memory
// transport, and the SDK's practice unit.
//
// MUTATION CONTROL: `event-hub.test.mutations.json`.

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createClientConnection,
  registerClient,
  type ClientConnection,
} from '../../client-connection.js';
import { loadConfig } from '../../config.js';
import { bootProcess } from '../../server.js';
import type { ChannelEvent } from '../channel-publisher.js';
import { EventHub } from '../event-hub.js';
import type { ServerState } from '../server-state.js';

interface Joined {
  connection: ClientConnection;
  /** Every channel push and resource hint this client received. */
  heard: { method: string; params: Record<string, unknown> }[];
}

let state: ServerState;

beforeEach(async () => {
  const env = { VOLTRA_ADAPTER: 'mock', VMCP_DB_PATH: ':memory:', VMCP_AUTO_ARM: 'off' };
  state = await bootProcess(loadConfig(env));
});

afterEach(async () => {
  state.manager.dispose();
  await state.store.close();
});

async function join(id: string): Promise<Joined> {
  const connection = createClientConnection(id);
  const client = new Client({ name: id, version: '0' });
  const heard: Joined['heard'] = [];
  client.fallbackNotificationHandler = async (note) => void heard.push(note as never);
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  await Promise.all([connection.server.connect(theirs), client.connect(ours)]);
  registerClient(state, connection);
  connection.activate(state);
  return { connection, heard };
}

async function call({ connection }: Joined, name: string, args: object = {}) {
  const { handler } = connection.placeholders.get(name)!;
  const run = handler as (args: unknown, extra: unknown) => Promise<{ isError?: boolean }>;
  const answer = await run(args, {});
  expect(answer.isError, name).toBeFalsy();
}

async function connectUnit(client: Joined): Promise<void> {
  await call(client, 'device.scan', { timeoutMs: 1000 });
  await call(client, 'device.connect', { deviceId: state.manager.devices[0].id });
}

const pushes = ({ heard }: Joined) =>
  heard.filter(({ method }) => method === 'notifications/claude/channel');
const hints = ({ heard }: Joined) =>
  heard.filter(({ method }) => method === 'notifications/resources/updated');

const PUSH: ChannelEvent = { content: 'hello', meta: { event_type: 'example' } };

describe('the event publisher', () => {
  it('reaches a client that joins after the unit connected', async () => {
    const first = await join('first');
    await connectUnit(first);
    const late = await join('late');
    first.heard.length = 0;

    await state.slots.get('primary')!.client.disconnect();

    await vi.waitFor(() => expect(pushes(late).length).toBeGreaterThan(0));
    await vi.waitFor(() => expect(hints(late).length).toBeGreaterThan(0));
    expect([pushes(late), hints(late)]).toEqual([pushes(first), hints(first)]);
  });

  it('keeps reaching the others when one client leaves', async () => {
    const leaving = await join('leaving');
    const staying = await join('staying');
    await leaving.connection.close(state);
    state.channels.publish(PUSH);
    await vi.waitFor(() => expect(pushes(staying)).toHaveLength(1));
    expect(pushes(leaving)).toEqual([]);
  });

  it('is there with no client at all, and sends nothing to one that left', async () => {
    const only = await join('only');
    const send = vi.spyOn(only.connection.server.server, 'notification');
    await only.connection.close(state);
    send.mockClear();
    expect(() => state.channels.forSlot('left').publish(PUSH)).not.toThrow();
    await state.server!.server.sendResourceUpdated({ uri: 'voltra://set/active' });
    expect(send).not.toHaveBeenCalled();
  });

  it('gives each client and the journal the same event, with one time and its slot', () => {
    const sent: ChannelEvent[][] = [[], [], []];
    const [one, two, journal] = sent;
    const client = (to: ChannelEvent[]) =>
      ({ channels: { publish: (event: ChannelEvent) => void to.push(event) } }) as never;
    let tick = 0;
    const hub = new EventHub(
      new Map([
        ['one', client(one)],
        ['two', client(two)],
      ]),
      () => `time-${String((tick += 1))}`,
    );
    hub.setTap((event) => journal.push(event));

    hub.forSlot('left').publish(PUSH);

    const meta = { at: 'time-1', slot: 'left', event_type: 'example' };
    expect(sent).toEqual(Array(3).fill([{ content: 'hello', meta }]));
  });
});
