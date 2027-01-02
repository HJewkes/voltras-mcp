// The words for a planned load, the same on every screen. Pure.

import type { DoneSet, LoadReading, PlanLift, PlanLoad, ReadLbs, UnclearLoad } from './types.js';

export const WEIGHT_TO_FIND = 'weight to find';

export type Tone = 'neutral' | 'success' | 'warning';

const UNIT_WORDS: Record<LoadReading, string> = {
  each_unit: 'lb',
  bar_total: 'lb total',
  each_dumbbell: 'lb each',
  whole_weight: 'lb',
};

const ASKS: Record<UnclearLoad['asks'], string> = {
  each_or_pair: 'each or pair?',
  each_or_total: 'each or total?',
};

/** What a number counts, without the number: `lb total`. */
export const unitText = ({ reads }: Pick<ReadLbs, 'reads'>): string => UNIT_WORDS[reads];

/**
 * A load as titan's `SetsRepsLoad` takes it: `186` and `lb total (93 each)`, or words. Without
 * room for it, `(93 each)` is left out.
 */
export function loadCells(
  load: PlanLoad,
  { hasRoom = true }: { hasRoom?: boolean } = {},
): { load: number | string; unit: string } {
  if (load.kind === 'unclear') return { load: load.lbs, unit: `lb, ${ASKS[load.asks]}` };
  if (!('reads' in load)) return { load: loadText(load), unit: '' };
  const each = hasRoom && load.reads === 'bar_total' ? ` (${load.lbs / 2} each)` : '';
  return { load: load.lbs, unit: `${unitText(load)}${each}` };
}

/** `190 lb total`, `30 lb each`, `140 lb`. */
export const lbsText = ({ lbs, reads }: ReadLbs): string => `${lbs} ${unitText({ reads })}`;

/** `8 × 140 lb`, or `8 reps` when no load was recorded. */
export const setText = ({ reps, load }: DoneSet): string =>
  load === null ? `${reps} ${reps === 1 ? 'rep' : 'reps'}` : `${reps} × ${lbsText(load)}`;

/** A load inside a line of text: `140 lb`, `about 140 lb`, `weight to find`. */
export function loadText(load: PlanLoad): string {
  switch (load.kind) {
    case 'known':
    case 'chosen':
      return lbsText(load);
    case 'projected':
      return `about ${lbsText(load)}`;
    case 'unclear':
      return `${load.lbs} lb, ${ASKS[load.asks]}`;
    case 'find_it':
      return WEIGHT_TO_FIND;
    case 'after_week_one':
      return 'weight set after week 1';
    case 'held':
      return 'weight on hold';
    case 'not_set':
      return 'no weight set';
  }
}

export interface Badge {
  readonly text: string;
  readonly tone: Tone;
}

const plain = (text: string): Badge => ({ text, tone: 'neutral' });
const HAS_NO_PLAIN_NUMBER: readonly PlanLoad['kind'][] = [
  'find_it',
  'after_week_one',
  'held',
  'unclear',
  'not_set',
];

/**
 * What to say beside a planned lift: that its load is an estimate, or else how it changed. A load
 * with no plain number already says so in words.
 */
export function badgeFor({ load, since }: Pick<PlanLift, 'load' | 'since'>): Badge | null {
  if (load.kind === 'projected') return plain('estimate');
  if (HAS_NO_PLAIN_NUMBER.includes(load.kind)) return null;
  if (since.kind === 'load') return changeBadge(since.byLbs, changeUnit(load));
  if (since.kind === 'sets')
    return changeBadge(since.by, Math.abs(since.by) === 1 ? 'set' : 'sets');
  return since.kind === 'same' ? plain('same') : null;
}
function changeBadge(by: number, what: string): Badge {
  if (by === 0) return plain('same');
  const text = `${by > 0 ? 'up' : 'down'} ${Math.abs(by)} ${what}`;
  return { text, tone: by > 0 ? 'success' : 'warning' };
}
const changeUnit = (load: PlanLoad): string =>
  'reads' in load && load.reads === 'each_dumbbell' ? 'lb each' : 'lb';

/** `8–10`, `8`, or words when the plan does not say. */
export function repsText({ repsLow, repsHigh }: Pick<PlanLift, 'repsLow' | 'repsHigh'>): string {
  if (repsLow === null || repsHigh === null) return String(repsLow ?? repsHigh ?? 'reps not set');
  return repsLow === repsHigh ? String(repsLow) : `${repsLow}–${repsHigh}`;
}
