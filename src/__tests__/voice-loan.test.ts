// A spoken weight change against a loan of the device (VW-1163).
//
// The spoken path does not pass `lease-guard.ts`: it takes a loan, as a tap does
// (VW-1263). Everything here goes through the real `system.listen_start` on the
// mock adapter, with a fake mic and a scripted transcript. What happens during a
// spoken change's own loan is in `src/control/__tests__/spoken-load.test.ts`.
//
// MUTATION CONTROL: `voice-loan.test.mutations.json`.

import { PassThrough } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../tools/tts-tools.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  speak: vi.fn(() => Promise.resolve({})),
}));

import { createClientConnection, type ClientConnection } from '../client-connection.js';
import { loadConfig } from '../config.js';
import {
  makeRecordingChannels,
  type RecordingChannels,
} from '../state/__tests__/fixtures/lease-fence.js';
import { bootstrapState } from '../state/bootstrap-state.js';
import type { ServerState } from '../state/server-state.js';

type Handler = (args: unknown, extra?: unknown) => Promise<unknown>;

const FRAME_BYTES = 512 * 2;
const SPEECH_FRAMES = 8;
const SILENCE_FRAMES = 16;

let dbDir: string;
let state: ServerState;
let coach: ClientConnection;
let channels: RecordingChannels;
let hear: (transcript: string) => void;
const setWeight = vi.fn<(lbs: number) => Promise<void>>();
const unloadDevice = vi.fn<() => Promise<void>>();
const savedEnv = { ...process.env };

function deferred(): {
  promise: Promise<void>;
  resolve: () => void;
  reject: (err: Error) => void;
} {
  let resolve = (): void => undefined;
  let reject = (_err: Error): void => undefined;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function stubClient(fields: Record<string, unknown>): void {
  const { client } = state.slots.get('primary')!;
  for (const [name, value] of Object.entries(fields)) {
    Object.defineProperty(client, name, { value, configurable: true, writable: true });
  }
}

function call(name: string, args: unknown = {}): Promise<unknown> {
  return (coach.placeholders.get(name)!.handler as unknown as Handler)(args, {});
}

/** Wire a fake mic into the listener; the returned function says one phrase into it. */
function fakeMic(target: ServerState): (transcript: string) => void {
  const audio = new PassThrough();
  const probabilities: number[] = [];
  const transcripts: string[] = [];
  target.voice.__deps = {
    audioFactory: () => ({ stream: audio, stop: () => undefined }),
    vadFactory: () => ({
      process: () => Promise.resolve(probabilities.shift() ?? 0),
      reset: () => undefined,
    }),
    whisper: () => Promise.resolve({ transcript: transcripts.shift() ?? '' }),
    micReadyTimeoutMs: 0,
  };
  return (transcript) => {
    transcripts.push(transcript);
    for (let i = 0; i < SPEECH_FRAMES; i += 1) probabilities.push(0.9);
    for (let i = 0; i < SILENCE_FRAMES; i += 1) probabilities.push(0);
    audio.emit('data', Buffer.alloc((SPEECH_FRAMES + SILENCE_FRAMES) * FRAME_BYTES));
  };
}

function eventTypes(): string[] {
  return channels.events.map((event) => event.meta.event_type);
}

async function waitForEvent(type: string): Promise<(typeof channels.events)[number]> {
  await vi.waitFor(() => expect(eventTypes()).toContain(type));
  return channels.events.find((event) => event.meta.event_type === type)!;
}

/** Take a loan and keep it out until `end` is called. */
function holdLoan(): { end: () => Promise<void> } {
  const gate = deferred();
  const loan = state.lease.borrow(() => gate.promise);
  expect(state.lease.isLent()).toBe(true);
  return {
    end: async () => {
      gate.resolve();
      expect((await loan).ok).toBe(true);
    },
  };
}

beforeEach(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'vmcp-voice-loan-'));
  process.env.VOLTRA_ADAPTER = 'mock';
  process.env.VMCP_DB_PATH = join(dbDir, 'voice-loan.sqlite');
  process.env.VMCP_SLOT_BINDINGS_PATH = join(dbDir, 'slot-bindings.json');
  state = await bootstrapState(loadConfig());
  channels = makeRecordingChannels();
  state.channels = channels;
  hear = fakeMic(state);
  coach = createClientConnection('client-a');
  coach.activate(state);
  setWeight.mockReset().mockResolvedValue(undefined);
  unloadDevice.mockReset().mockResolvedValue(undefined);
  stubClient({
    isConnected: true,
    guidedLoadState: { phase: 'idle' },
    isRowingActive: false,
    motorState: 'unloaded',
    setWeight,
    unloadDevice,
  });
  await call('system.listen_start');
});

afterEach(async () => {
  await call('system.listen_stop');
  process.env = { ...savedEnv };
  await state.store.close();
  rmSync(dbDir, { recursive: true, force: true });
});

describe('a spoken weight change while the device is on loan', () => {
  it('is refused without writing', async () => {
    const loan = holdLoan();

    hear('set it to 70');
    const refusal = await waitForEvent('voice_command_rejected');

    expect(refusal.meta).toMatchObject({ reason: 'already_lent', applied: 'false' });
    expect(eventTypes()).toEqual(['voice_command_rejected', 'voice_input']);
    expect(setWeight).not.toHaveBeenCalled();
    await loan.end();
  });
});

describe('the spoken stop', () => {
  it('unloads while the device is on loan', async () => {
    const loan = holdLoan();
    stubClient({ motorState: 'engaged' });

    hear('stop');
    await waitForEvent('deterministic_stop_triggered');

    expect(unloadDevice).toHaveBeenCalledTimes(1);
    expect(state.lease.isLent()).toBe(true);
    await loan.end();
  });
});
