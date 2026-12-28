// The rules for +30 s and skip on the running rest (VW-1128), on an injected clock.

import { describe, expect, it } from 'vitest';

import { resolveRestLength } from '../../analytics/rest-defaults.js';
import { adjustRest, RestAdjustment, type CurrentRest } from '../rest-adjustment.js';

const ENDED_AT = 1_000_000;
const REST: CurrentRest = { restId: 'set-1', endedAtMs: ENDED_AT };
const PLANNED = resolveRestLength({ planned: { restSec: 120 }, exerciseSets: [] });

function restClock() {
  let nowMs = ENDED_AT;
  let seq = 0;
  const adjustment = new RestAdjustment(() => nowMs);
  const tap = (kind: 'extend' | 'skip', over: { restId?: string; sawSkip?: boolean } = {}) =>
    adjustment.apply(
      { kind, actionId: `a${String(++seq)}`, restId: 'set-1', sawSkip: false, ...over },
      REST,
    );
  return {
    adjustment,
    at: (seconds: number) => void (nowMs = ENDED_AT + seconds * 1000),
    extend: (over?: { restId?: string; sawSkip?: boolean }) => tap('extend', over),
    skip: () => tap('skip'),
    view: () => adjustRest(PLANNED, adjustment.read(REST)),
  };
}

describe('+30 s', () => {
  it('adds 30 s to the planned rest while it is running', () => {
    const rest = restClock();
    rest.at(40);

    expect(rest.extend()).toBeNull();

    expect(rest.view()).toMatchObject({
      seconds: 150,
      addedSeconds: 30,
      skipped: false,
      restId: 'set-1',
      elapsedMs: 40_000,
      source: 'explicit_plan',
    });
  });

  it('gives 30 s from now once the rest has run out', () => {
    const rest = restClock();
    rest.at(200);

    rest.extend();

    expect(rest.view().seconds).toBe(230);
  });

  it('never gives less than 30 s when the tap lands between whole seconds', () => {
    const rest = restClock();
    rest.at(200.4);

    rest.extend();

    expect(rest.view().seconds).toBe(231);
  });

  it('adds 60 s for two taps', () => {
    const rest = restClock();

    rest.extend();
    rest.extend();

    expect(rest.view()).toMatchObject({ seconds: 180, addedSeconds: 60 });
  });

  it('stops at 10 added minutes', () => {
    const rest = restClock();
    for (let i = 0; i < 20; i += 1) expect(rest.extend()).toBeNull();

    expect(rest.extend()).toBe('rest_limit');

    expect(rest.view()).toMatchObject({ seconds: 720, addedSeconds: 600 });
  });
});

describe('skip', () => {
  it.each([0, 40.6, 200])('leaves nothing on the ring at %s s', (elapsed) => {
    const rest = restClock();
    rest.at(elapsed);

    expect(rest.skip()).toBeNull();

    const view = rest.view();
    expect(view.skipped).toBe(true);
    expect(view.seconds * 1000).toBeLessThanOrEqual(view.elapsedMs!);
  });

  it('is not what a rest that runs out reads as', () => {
    const rest = restClock();
    rest.at(500);

    expect(rest.view()).toMatchObject({ seconds: 120, skipped: false });
  });

  it('refuses a +30 s from a screen that had not seen it, and stands', () => {
    const rest = restClock();
    rest.at(40);
    rest.skip();

    expect(rest.extend({ sawSkip: false })).toBe('rest_changed');

    expect(rest.view()).toMatchObject({ seconds: 40, skipped: true });
  });

  it('yields to a +30 s from a screen showing it, for 30 s from now', () => {
    const rest = restClock();
    rest.at(40);
    rest.skip();
    rest.at(50);

    expect(rest.extend({ sawSkip: true })).toBeNull();

    expect(rest.view()).toMatchObject({ seconds: 80, skipped: false });
  });
});

describe('which rest', () => {
  it('refuses a tap for another rest, and one with no rest running', () => {
    const rest = restClock();
    const tap = { kind: 'extend', actionId: 'x', restId: 'set-1', sawSkip: false } as const;

    expect(rest.extend({ restId: 'set-0' })).toBe('rest_over');
    expect(rest.adjustment.apply(tap, undefined)).toBe('rest_over');

    expect(rest.view().addedSeconds).toBe(0);
  });

  it.each([
    ['the next rest starts', { restId: 'set-2', endedAtMs: ENDED_AT }],
    ['the session ends', undefined],
  ])('drops the adjustment when %s', (_name, next) => {
    const rest = restClock();
    rest.extend();

    expect(rest.adjustment.read(next).taps).toEqual([]);

    expect(rest.view().addedSeconds).toBe(0);
  });
});

it('removes one tap and keeps the others', () => {
  const rest = restClock();
  rest.extend();
  rest.extend();

  rest.adjustment.remove('a1');

  expect(rest.view()).toMatchObject({ seconds: 150, addedSeconds: 30 });
});
