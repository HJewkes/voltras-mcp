// What the top bar says each unit holds (VW-1273).

import { describe, expect, it } from 'vitest';

import type { Snapshot, SnapshotDeviceEntry } from '../spa/adapter.js';
import { unitReadings, type UnitStatusInput } from '../../ui/live/unit-status.js';

const unit = (
  slotId: string,
  loadState: SnapshotDeviceEntry['loadState'],
  device: Partial<SnapshotDeviceEntry['device']> = {},
): SnapshotDeviceEntry => ({
  slotId,
  device: { connected: true, weightLbs: 40, ...device },
  ...(loadState === undefined ? {} : { loadState }),
});
const GONE = { connected: false, deviceId: 'unit-1' };
/** The slot a server starts with, before any unit has connected. */
const EMPTY = unit('primary', 'unknown', { connected: false, weightLbs: undefined });

const readings = (
  devices: SnapshotDeviceEntry[],
  over: Partial<UnitStatusInput> = {},
  rest: object = {},
) =>
  unitReadings({
    snapshot: { session: null, devices, sets: { active: null }, ...rest } as Snapshot,
    status: 'ok',
    doubtedSlots: [],
    displayUnit: 'lbs',
    ...over,
  });
/** `connected 40 lb`, or `lost ?!` for a doubt. */
const read = (...args: Parameters<typeof readings>) =>
  readings(...args).map(({ link, load, isDoubt }) =>
    [link, load === null ? '' : ` ${load}`, isDoubt ? '!' : ''].join(''),
  );

describe('the units in the top bar', () => {
  it.each<[string, SnapshotDeviceEntry[], string[]]>([
    ['one free unit', [unit('primary', 'unloaded')], ['connected –']],
    ['one loaded unit', [unit('primary', 'loaded')], ['connected 40 lb']],
    [
      'two loaded units, left first',
      [unit('right', 'loaded', { weightLbs: 35 }), unit('left', 'loaded')],
      ['connected 40 lb', 'connected 35 lb'],
    ],
    [
      'two free units',
      [unit('left', 'unloaded'), unit('right', 'unloaded')],
      ['connected –', 'connected –'],
    ],
    [
      'one of each',
      [unit('left', 'loaded'), unit('right', 'unloaded')],
      ['connected 40 lb', 'connected –'],
    ],
    [
      'one not known',
      [unit('left', 'loaded'), unit('right', 'unknown')],
      ['connected 40 lb', 'connected ?!'],
    ],
    ['a unit that has not said', [unit('primary', undefined)], ['connected ?!']],
    [
      'a loaded unit with no weight',
      [unit('primary', 'loaded', { weightLbs: undefined })],
      ['connected ?!'],
    ],
    [
      'a loaded unit with an old weight',
      [unit('primary', 'loaded', { isStale: true })],
      ['connected ?!'],
    ],
    [
      'a side that dropped off free',
      [unit('left', 'unloaded'), unit('right', 'unloaded', GONE)],
      ['connected –', 'lost'],
    ],
    [
      'a side that dropped off with a load',
      [unit('left', 'unknown', GONE), unit('right', 'unloaded')],
      ['lost ?!', 'connected –'],
    ],
    ['the only unit gone with a load', [unit('primary', 'unknown', GONE)], ['lost ?!']],
    ['no slot at all', [], ['none']],
  ])('%s', (_name, devices, lines) => {
    expect(read(devices)).toEqual(lines);
  });

  it('gives no dash for a unit that is not there to report', () => {
    const all = [unit('left', 'unloaded', GONE), unit('right', undefined, GONE)];
    expect(read(all)).toEqual(['lost', 'lost']);
  });

  it('gives the weight in the unit the page shows', () => {
    expect(read([unit('primary', 'loaded')], { displayUnit: 'kg' })).toEqual(['connected 18 kg']);
  });
});

describe('a load nobody can vouch for', () => {
  const pair = [unit('left', 'unloaded'), unit('right', 'unloaded')];

  it('is a question mark on every unit when the server does not answer', () => {
    expect(read(pair, { status: 'stale' })).toEqual(['connected ?!', 'connected ?!']);
    expect(read(pair, { status: 'error' })).toEqual(['lost ?!', 'lost ?!']);
    expect(read([], { status: 'error', snapshot: null })).toEqual(['none ?!']);
  });

  it('is on the unit whose tap was never confirmed', () => {
    expect(read(pair, { doubtedSlots: ['right'] })).toEqual(['connected –', 'connected ?!']);
  });

  it('is on every unit when the server doubts and no unit does', () => {
    expect(read(pair, {}, { mayBeLoaded: true })).toEqual(['connected ?!', 'connected ?!']);
  });

  it('shows with no unit connected until the server says every cable is free', () => {
    for (const devices of [[], [EMPTY]]) {
      expect(read(devices, {}, { mayBeLoaded: true })).toEqual(['none ?!']);
      expect(read(devices, {}, { mayBeLoaded: false })).toEqual(['none']);
    }
    const dropped = [unit('primary', 'unknown', GONE)];
    expect(read(dropped, {}, { mayBeLoaded: true })).toEqual(['lost ?!']);
    expect(read(dropped, {}, { mayBeLoaded: false })).toEqual(['lost']);
  });

  it('is on the silent unit of a shared bar, whatever it said last', () => {
    const bar = [unit('left', 'unloaded'), unit('right', 'unloaded', GONE)];
    expect(read(bar, {}, { unitCoupling: 'rigid' })).toEqual(['connected –', 'lost ?!']);
  });
});

describe('a load remembered on a unit that is away', () => {
  const away = (side: 'left' | 'right' | null) => ({
    mayBeLoaded: true,
    rememberedLoads: [{ side }],
  });

  it.each([
    ['loaded', 'connected 40 lb'],
    ['unloaded', 'connected –'],
  ] as const)('keeps its own logo beside a left unit that is %s', (loadState, left) => {
    expect(read([unit('left', loadState)], {}, away('right'))).toEqual([left, 'lost ?!']);
  });

  it('shows once when the slot it left is still there', () => {
    const devices = [unit('left', 'unloaded'), unit('right', 'unloaded', GONE)];
    expect(read(devices, {}, away('right'))).toEqual(['connected –', 'lost ?!']);
  });

  it('shows when its side is not known, and with nothing connected', () => {
    expect(read([unit('primary', 'loaded')], {}, away(null))).toEqual([
      'connected 40 lb',
      'lost ?!',
    ]);
    expect(read([EMPTY], {}, away('left'))).toEqual(['lost ?!']);
  });
});

describe('the words a screen reader gets', () => {
  it.each<[string, SnapshotDeviceEntry[], string[]]>([
    [
      'a pair',
      [unit('left', 'loaded'), unit('right', 'unloaded')],
      ['Left unit connected, 40 lb loaded', 'Right unit connected, not loaded'],
    ],
    [
      'a lost side',
      [unit('left', 'unknown'), unit('right', 'unknown', GONE)],
      ['Left unit connected, may be loaded', 'Right unit not connected, may be loaded'],
    ],
    ['one unit', [unit('primary', 'loaded')], ['Unit connected, 40 lb loaded']],
    [
      'a loaded unit with no weight',
      [unit('primary', 'loaded', { weightLbs: undefined })],
      ['Unit connected, loaded, weight not known'],
    ],
    ['no unit', [], ['No unit connected']],
  ])('%s', (_name, devices, labels) => {
    expect(readings(devices).map(({ label }) => label)).toEqual(labels);
  });
});
