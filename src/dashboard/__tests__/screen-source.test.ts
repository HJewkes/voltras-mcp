// One contract for every source a screen can have, on a fake and on the web version (VW-1301).
//
// MUTATION CONTROL: `screen-source.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LiveHandlers } from '../../ui/source/screen-source.js';
import { createEngineSource } from '../../ui/source/engine-source.js';
import { createFakeSource } from '../../ui/source/__tests__/fake-source.js';
import {
  describeScreenSource,
  type SourceUnderTest,
} from '../../ui/source/__tests__/screen-source-contract.js';
import { StandInEngine } from '../../ui/source/__tests__/stand-in-engine.js';
import { forgetWriteToken } from '../spa/api-client.js';
import { webSource } from '../spa/web-source.js';

type Listener = (e: { data: string }) => void;

class StandInEventSource {
  static latest: StandInEventSource | null = null;
  private listeners: [string, Listener][] = [];
  onerror: (() => void) | null = null;

  constructor() {
    StandInEventSource.latest = this;
  }
  addEventListener(type: string, listener: Listener): void {
    this.listeners.push([type, listener]);
  }
  close(): void {
    this.listeners = [];
    this.onerror = null;
  }
  emit(type: string, data: unknown): void {
    if (type === 'lost') return this.onerror?.();
    const event = { data: JSON.stringify(data ?? {}) };
    for (const [name, listener] of this.listeners) if (name === type) listener(event);
  }
}

/** The dashboard's routes, in front of the engine. */
async function serve(engine: StandInEngine, url: string, init?: RequestInit): Promise<Response> {
  const signal = init?.signal ?? undefined;
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  if (url === '/api/bootstrap') return json({ token: 't' });
  if (url === '/api/control/release-load') return json(await engine.release(signal));
  const last = url.slice(url.lastIndexOf('/') + 1);
  if (url.startsWith('/api/actions/')) {
    const { input } = JSON.parse(String(init?.body)) as { input: unknown };
    return engine
      .act(decodeURIComponent(last), input)
      .then(json, (err: { code: string }) => json({ ok: false, error: err.code }, 400));
  }
  if (init?.method === 'POST') {
    const { actionId } = JSON.parse(String(init.body)) as { actionId: string };
    const reply = await engine.run(last, actionId, signal);
    return json(reply, reply.outcome === 'refused' ? 409 : 200);
  }
  if (url.startsWith('/api/control/')) return json(await engine.ask(last, signal));
  const found = await engine.find(url);
  return found === null ? json({ error: 'not_found' }, 404) : json(found);
}

function connectWeb(engine: StandInEngine): SourceUnderTest {
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => serve(engine, url, init));
  vi.stubGlobal('EventSource', StandInEventSource);
  const emit = (type: keyof LiveHandlers<unknown>, data?: unknown): void =>
    StandInEventSource.latest?.emit(type, data);
  return { source: webSource, emit };
}

/** The engine in the same process, as the app has it. */
function connectEngine(engine: StandInEngine): SourceUnderTest {
  let tell: ((event: string, data: unknown) => void) | undefined;
  const source = createEngineSource<unknown>({
    run: ({ name, actionId }) => engine.run(name, actionId),
    ask: (actionId) => engine.ask(actionId),
    rest: ({ name, actionId }) => engine.run(name, actionId),
    release: () => engine.release(),
    read: (path) => engine.find(path),
    act: (name, input) => engine.act(name, input) as never,
    feed: (to) => {
      tell = to;
      return () => (tell = undefined);
    },
  });
  return { source, emit: (type, data) => tell?.(type, data ?? null) };
}

beforeEach(() => forgetWriteToken());
afterEach(() => vi.unstubAllGlobals());

describeScreenSource('the fake', createFakeSource);
describeScreenSource('the web version', connectWeb);
describeScreenSource('the engine in an app', connectEngine);

describe('the web version alone', () => {
  it('has no live events in a browser without them', () => {
    vi.stubGlobal('EventSource', undefined);
    expect(webSource.listen({} as Parameters<typeof webSource.listen>[0])).toBeNull();
  });

  it('runs a command once when the server wants a new token first', async () => {
    const engine = new StandInEngine();
    let isStale = true;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      if (init?.method !== 'POST' || !isStale) return serve(engine, url, init);
      isStale = false;
      return Promise.resolve(Response.json({ error: 'stale_token' }, { status: 403 }));
    });
    const command = {
      kind: 'control',
      name: 'end-workout',
      fields: {},
      actionId: 'tap-1',
    } as const;
    expect(await webSource.send(command)).toMatchObject({ outcome: 'ok' });
    expect(engine.ran).toEqual(['end-workout tap-1']);
  });
});
