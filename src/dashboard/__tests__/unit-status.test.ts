// What the top bar says the units hold (VW-1273).

import { describe, expect, it } from 'vitest';

import type { Snapshot, SnapshotDeviceEntry } from '../spa/adapter.js';
import { unitLines, type UnitStatusInput } from '../spa/panels/unit-status.js';

const unit = (
  slotId: string,
  loadState: SnapshotDeviceEntry['loadState'],
  device: Partial<SnapshotDeviceEntry['device']> = {},
): SnapshotDeviceEntry => ({
  slotId,
  device: { connected: true, weightLbs: 40, ...device },
  ...(loadState === undefined ? {} : { loadState }),
});
const read = (devices: SnapshotDeviceEntry[], over: Partial<UnitStatusInput> = {}) =>
  unitLines({
    snapshot: { session: null, devices, sets: { active: null } } as Snapshot,
    status: 'ok',
    hasLoadDoubt: false,
    displayUnit: 'lbs',
    ...over,
  }).map(({ text }) => text);

const GONE = { connected: false };

describe('the unit state in the top bar', () => {
  it.each<[string, SnapshotDeviceEntry[], string[]]>([
    ['one free unit', [unit('primary', 'unloaded')], ['Connected']],
    ['two free units', [unit('left', 'unloaded'), unit('right', 'unloaded')], ['Connected']],
    ['one loaded unit', [unit('primary', 'loaded')], ['Loaded 40 lb']],
    ['two loaded alike', [unit('left', 'loaded'), unit('right', 'loaded')], ['Loaded 40 lb each']],
    [
      'two loaded apart, right first',
      [unit('right', 'loaded', { weightLbs: 35 }), unit('left', 'loaded')],
      ['Loaded 40 and 35 lb'],
    ],
    [
      'one of two loaded',
      [unit('left', 'unloaded'), unit('right', 'loaded')],
      ['Right: loaded 40 lb'],
    ],
    [
      'a loaded unit with no weight',
      [unit('primary', 'loaded', { weightLbs: undefined })],
      ['Loaded'],
    ],
    [
      'a loaded unit with an old weight',
      [unit('primary', 'loaded', { isStale: true })],
      ['Loaded'],
    ],
    ['a unit in doubt', [unit('primary', 'unknown')], ['May be loaded']],
    ['a unit that has not said', [unit('primary', undefined)], ['May be loaded']],
    ['two in doubt', [unit('left', 'unknown'), unit('right', 'unknown')], ['May be loaded']],
    [
      'one in doubt and one loaded',
      [unit('left', 'loaded'), unit('right', 'unknown')],
      ['Right: may be loaded', 'Left: loaded 40 lb'],
    ],
    [
      'one side missing',
      [unit('left', 'unloaded'), unit('right', 'unloaded', GONE)],
      ['Right unit missing'],
    ],
    [
      'one side that dropped off with a load',
      [unit('left', 'unknown', GONE), unit('right', 'unloaded')],
      ['Left: may be loaded', 'Left unit missing'],
    ],
    ['no unit', [], ['No unit']],
    ['a slot nobody connected', [unit('primary', undefined, GONE)], ['No unit']],
    ['the only unit gone with a load', [unit('primary', 'unknown', GONE)], ['May be loaded']],
  ])('%s', (_name, devices, lines) => {
    expect(read(devices)).toEqual(lines);
  });

  it('is in doubt when the server does not answer, or a tap was never confirmed', () => {
    const free = [unit('primary', 'unloaded')];
    expect(read(free, { status: 'stale' })).toEqual(['May be loaded']);
    expect(read(free, { status: 'error' })).toEqual(['May be loaded']);
    expect(read(free, { hasLoadDoubt: true })).toEqual(['May be loaded']);
  });

  it('is in doubt when the server says a unit may be loaded and no unit does', () => {
    const snapshot = { session: null, devices: [], sets: { active: null }, mayBeLoaded: true };
    expect(read([], { snapshot: snapshot as Snapshot })).toEqual(['May be loaded']);
  });

  it('is in doubt about a shared bar with a silent unit, whatever the units said last', () => {
    const devices = [unit('left', 'unloaded'), unit('right', 'unloaded', GONE)];
    const snapshot = { session: null, devices, sets: { active: null }, unitCoupling: 'rigid' };
    expect(read([], { snapshot: snapshot as Snapshot })).toEqual([
      'May be loaded',
      'Right unit missing',
    ]);
  });

  it('gives the weight in the unit the page shows', () => {
    expect(read([unit('primary', 'loaded')], { displayUnit: 'kg' })).toEqual(['Loaded 18 kg']);
  });

  it('says nothing before the first answer', () => {
    expect(read([], { snapshot: null })).toEqual([]);
  });
});
