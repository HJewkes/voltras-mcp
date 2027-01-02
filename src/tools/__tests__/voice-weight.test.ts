// The local voice weight fast-path (VMCP-02.87): what it asks for, what it tells the model and
// what it says aloud. Whether a change is allowed is tested on synthetic units in
// `src/control/__tests__/spoken-load.test.ts`.
//
// MUTATION CONTROL: `voice-weight.test.mutations.json`.

import { describe, expect, it, vi } from 'vitest';

import type { CommandResult } from '../../control/run-command.js';
import type { SpokenAsk, SpokenLoad } from '../../control/spoken-load.js';
import {
  makeFakeLease,
  makeRecordingChannels,
} from '../../state/__tests__/fixtures/lease-fence.js';
import { fence } from '../../state/lease-fence.js';
import type { WeightCommand } from '../../voice/weight-command.js';
import { createWeightFastPath, type VoiceWeightContext } from '../voice-weight.js';

const BEFORE = { exerciseId: 'press', perUnitLbs: 40, slots: ['left', 'right'] };
const LOAD: SpokenLoad = {
  perUnitLbs: 35,
  slots: ['left', 'right'],
  isBar: true,
  before: BEFORE,
};
const REFUSED: CommandResult = { outcome: 'refused', error: 'uneven', message: 'Say 70 or 72.' };
const FAILED: CommandResult = { outcome: 'failed', error: 'LEASE_LOST', message: 'taken' };
const SET_IT: WeightCommand = { kind: 'absolute', lbs: 70 };

function harness(overrides: Partial<VoiceWeightContext> = {}, isFenced = false) {
  const lease = makeFakeLease();
  const channels = makeRecordingChannels();
  const change = vi.fn<(ask: SpokenAsk) => Promise<CommandResult>>(() =>
    Promise.resolve({ outcome: 'ok', result: LOAD }),
  );
  const say = vi.fn<(text: string) => void>();
  const context = { slots: () => ['left', 'right'], change, isLifting: () => false, say };
  const handle = createWeightFastPath(
    channels as never,
    { ...context, ...overrides },
    isFenced ? fence({ lease, channels }, 'voice.weight') : null,
  );
  return {
    lease,
    change,
    say,
    events: channels.events,
    types: () => channels.events.map(({ meta }) => meta.event_type),
    hear: (command: WeightCommand) =>
      handle({ command, transcript: 'words', sttModel: 't', latencyMs: 1, audioDurationMs: 1 }),
  };
}

describe('what is asked for', () => {
  it.each<[WeightCommand, SpokenAsk]>([
    [SET_IT, { kind: 'to', lbs: 70 }],
    [
      { kind: 'relative', deltaLbs: -5, slot: 'left' },
      { kind: 'by', deltaLbs: -5, side: 'left' },
    ],
    [
      { kind: 'step', sign: 1 },
      { kind: 'step', sign: 1 },
    ],
  ])('passes on %j', async (command, ask) => {
    const h = harness();
    await h.hear(command);
    expect(h.change.mock.calls[0][0]).toEqual(ask);
  });

  it('asks for the load before the last change on "cancel"', async () => {
    const h = harness();
    await h.hear(SET_IT);
    await h.hear({ kind: 'undo' });
    expect(h.change.mock.calls[1][0]).toEqual({ kind: 'back', held: BEFORE });
  });

  it('asks for nothing on "cancel" with no change to go back from', async () => {
    const h = harness();
    await h.hear({ kind: 'undo' });
    expect(h.change).not.toHaveBeenCalled();
    expect(h.events[0].meta.reason).toBe('nothing_to_undo');
  });
});

describe('what the model is told', () => {
  it('a confirmed change is done, with one event and no voice_input', async () => {
    const h = harness();
    await h.hear(SET_IT);
    expect(h.types()).toEqual(['voice_command_applied']);
    expect(h.events[0].content).toContain('do NOT call device.set_weight');
    expect(JSON.parse(h.events[0].content)).toMatchObject({
      weight_lbs: 35,
      total_lbs: 70,
      previous_lbs: 40,
    });
  });

  it('a refusal comes with its reason, and does not invite the model to set it', async () => {
    const h = harness({ change: () => Promise.resolve(REFUSED) });
    await h.hear(SET_IT);
    expect(h.types()).toEqual(['voice_command_rejected', 'voice_input']);
    expect(h.events[0].meta).toMatchObject({ reason: 'uneven', applied: 'false' });
    expect(h.events[0].content).toContain('Do not set it another way');
  });

  it('a change nobody confirmed may have been made', async () => {
    const h = harness({ change: () => Promise.resolve(FAILED) });
    await h.hear(SET_IT);
    expect(h.events[0].meta.applied).toBe('unknown');
    expect(h.say).toHaveBeenCalledWith("Not confirmed. Do not lift. Check the unit's screen.");
  });

  it('a fault while changing it reads as not confirmed', async () => {
    const h = harness({ change: () => Promise.reject(new Error('synthetic')) });
    await h.hear(SET_IT);
    expect(h.events[0].meta.applied).toBe('unknown');
  });

  it('no unit is connected', async () => {
    const h = harness({ slots: () => [] });
    await h.hear(SET_IT);
    expect(h.events[0].meta.reason).toBe('no_connected_slot');
    expect(h.change).not.toHaveBeenCalled();
  });
});

describe('what is said aloud', () => {
  it.each([
    [LOAD, '70 total, 35 each.'],
    [{ ...LOAD, isBar: false }, '35 each.'],
    [{ ...LOAD, isBar: false, slots: ['left'] }, '35.'],
  ])('the load, by how the units are used', async (result, text) => {
    const h = harness({ change: () => Promise.resolve({ outcome: 'ok', result }) });
    await h.hear(SET_IT);
    expect(h.say.mock.calls).toEqual([[text]]);
  });

  it('why it was refused', async () => {
    const h = harness({ change: () => Promise.resolve(REFUSED) });
    await h.hear(SET_IT);
    expect(h.say.mock.calls).toEqual([['Say 70 or 72.']]);
  });

  it.each<[string, CommandResult]>([
    ['a change', { outcome: 'ok', result: LOAD }],
    ['a refusal', REFUSED],
    ['a change nobody confirmed', FAILED],
  ])('nothing about %s while somebody may be lifting, and the model is told', async (_, answer) => {
    const h = harness({ change: () => Promise.resolve(answer), isLifting: () => true });
    await h.hear(SET_IT);
    expect(h.say).not.toHaveBeenCalled();
    expect(h.events.length).toBeGreaterThan(0);
  });
});

// VMCP-01.65: the fence is taken when the mic arms, which is the last moment this session proved
// it held the device.
describe('the lease fence', () => {
  it('asks for nothing, and says why, once the device changed hands', async () => {
    const h = harness({}, true);
    h.lease.steal();
    await h.hear(SET_IT);
    expect(h.change).not.toHaveBeenCalled();
    expect(h.types()).toEqual(['lease_lost']);
    expect(h.events[0].meta.tool).toBe('voice.weight');
  });

  it('is no hindrance while the lease is untouched', async () => {
    const h = harness({}, true);
    await h.hear(SET_IT);
    expect(h.types()).toEqual(['voice_command_applied']);
  });
});
