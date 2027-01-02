// The line that reads back a set: one line, as long as the cables allow, or none (VW-1319).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { countLine, READ_BACK_WAIT_MS, SetReadBack, type LineAtTurn } from '../set-read-back.js';
import { routeTranscript } from '../transcript-router.js';

const FULL = '8 reps in 30 seconds. Solid.';
const COUNT = '8 reps.';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** A read-back over a cable the test controls, and a speaker that is free unless `isBusy`. */
function setup(opts: { isUnloaded?: () => boolean } = {}) {
  const cable = { isUnloaded: false, isSetStarting: false };
  const said: { text: string; afterMs: number }[] = [];
  const queue: LineAtTurn[] = [];
  const speaker = { isBusy: false };
  const startedAt = Date.now();
  const play = (atTurn: LineAtTurn): void => {
    const text = atTurn();
    if (text !== null) said.push({ text, afterMs: Date.now() - startedAt });
  };
  const readBack = new SetReadBack({
    isUnloaded: opts.isUnloaded ?? (() => cable.isUnloaded),
    isSetStarting: () => cable.isSetStarting,
  });
  return {
    cable,
    said,
    speaker,
    readBack,
    endSet: (full = FULL, count = COUNT) =>
      readBack.setEnded({
        full,
        count,
        say: (atTurn) => (speaker.isBusy ? queue.push(atTurn) : play(atTurn)),
      }),
    freeSpeaker: () => queue.splice(0).forEach(play),
    texts: () => said.map(({ text }) => text),
  };
}

describe('the line that reads back a set', () => {
  it('is the full line at once when every unit already reads unloaded', () => {
    const h = setup();
    h.cable.isUnloaded = true;
    h.endSet();
    expect(h.said).toEqual([{ text: FULL, afterMs: 0 }]);
  });

  it('is only the full line when the units read unloaded in time', () => {
    const h = setup();
    h.endSet();
    vi.advanceTimersByTime(1500);
    expect(h.said).toEqual([]);

    h.cable.isUnloaded = true;
    vi.advanceTimersByTime(60_000);

    expect(h.texts()).toEqual([FULL]);
    expect(h.said[0]?.afterMs).toBeLessThan(1700);
  });

  it('is only the count, after the wait, when the load is never reported', () => {
    const h = setup();
    h.endSet();
    vi.advanceTimersByTime(60_000);
    expect(h.said).toEqual([{ text: COUNT, afterMs: READ_BACK_WAIT_MS }]);
  });

  it('is only the count when the load cannot be read', () => {
    const h = setup({
      isUnloaded: () => {
        throw new Error('no reading');
      },
    });
    h.endSet();
    vi.advanceTimersByTime(60_000);
    expect(h.texts()).toEqual([COUNT]);
  });

  it('stays the count when the units read unloaded just after the wait', () => {
    const h = setup();
    h.endSet();
    vi.advanceTimersByTime(READ_BACK_WAIT_MS);
    h.cable.isUnloaded = true;
    vi.advanceTimersByTime(60_000);
    expect(h.texts()).toEqual([COUNT]);
  });

  it('is not said once a quick next set has begun, whatever the units then read', () => {
    const h = setup();
    h.endSet();
    vi.advanceTimersByTime(1000);
    h.readBack.setStarted();
    h.cable.isUnloaded = true;
    vi.advanceTimersByTime(60_000);
    expect(h.said).toEqual([]);
  });

  it('is not said while the next set is being started', () => {
    const h = setup();
    h.endSet();
    h.cable.isSetStarting = true;
    vi.advanceTimersByTime(60_000);
    expect(h.said).toEqual([]);
  });

  it('is said for the next set when that one ends', () => {
    const h = setup();
    h.endSet();
    h.readBack.setStarted();
    h.endSet('5 reps, 12 percent velocity loss. Logged.', '5 reps.');
    vi.advanceTimersByTime(60_000);
    expect(h.texts()).toEqual(['5 reps.']);
  });
});

describe('the line that reads back a set, held up by another line', () => {
  it.each([
    ['is not said when a set began meanwhile', 500, 'set_started', []],
    ['is cut to the count when its turn comes too late', READ_BACK_WAIT_MS, 'nothing', [COUNT]],
    ['is cut to the count when a cable was loaded again', 500, 'loaded', [COUNT]],
    ['is the full line when its turn comes in time', 500, 'nothing', [FULL]],
  ])('%s', (_name, heldUpMs, meanwhile, expected) => {
    const h = setup();
    h.speaker.isBusy = true;
    h.cable.isUnloaded = true;
    h.endSet();
    vi.advanceTimersByTime(heldUpMs);
    if (meanwhile === 'set_started') h.readBack.setStarted();
    if (meanwhile === 'loaded') h.cable.isUnloaded = false;
    h.freeSpeaker();
    expect(h.texts()).toEqual(expected);
  });
});

describe('the count', () => {
  it.each([
    [1, '1 rep.'],
    [0, '0 reps.'],
    [8, '8 reps.'],
  ])('of %i is "%s"', (reps, line) => {
    expect(countLine(reps)).toBe(line);
  });

  it('is not a command when the microphone hears it', () => {
    for (const reps of [1, 8, 20, 30]) {
      expect(routeTranscript(countLine(reps))).toEqual({ tier: 'ignore' });
    }
  });
});
