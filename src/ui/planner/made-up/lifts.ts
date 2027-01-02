// The made-up lifter's lifts: made-up loads, not anyone's.

import type { AttachmentNeed, Movement } from '../../../coaching/types.js';
import type { TitanMuscleGroup } from '../../../exercises/muscle-map.js';
import type { Lift, ReadAs, ReadLbs } from '../types.js';

/** `one`: one cable. `bar`: two units on one bar. `pair`: two dumbbells. */
type LoadKind = 'one' | 'bar' | 'pair';

export type Reps = readonly [low: number, high: number];

export interface LiftSpec {
  readonly id: string;
  readonly name: string;
  readonly kind: LoadKind;
  readonly muscles: readonly TitanMuscleGroup[];
  readonly movements: readonly Movement[];
  readonly needs: readonly AttachmentNeed[];
  /** Working load now, at the top of its rep range. 0: never done. */
  readonly load: number;
  readonly reps: Reps;
  readonly step: number;
  /** The share of today's load that was there at the start of the year. */
  readonly from: number;
  /** When its progress stopped, as a share of the year. */
  readonly stallsAt: number;
  readonly swaps: readonly (readonly [id: string, why: string])[];
}

const STEP_LBS: Record<LoadKind, number> = { one: 5, bar: 4, pair: 2.5 };

type Row = Pick<LiftSpec, 'name' | 'muscles' | 'load' | 'reps'> &
  Partial<Pick<LiftSpec, 'kind' | 'movements' | 'from' | 'stallsAt' | 'swaps'>>;

const NO_CABLE = 'Same muscles, no cable needed';
const ONE_CABLE = 'Same muscle, one cable';
const EIGHT: Reps = [8, 10];
const TEN: Reps = [10, 12];
const LIGHT: Reps = [10, 15];

const PLANNED: Record<string, Row> = {
  'chest-press': {
    name: 'Cable Chest Press',
    muscles: ['chest'],
    movements: ['press_flat'],
    load: 135,
    reps: EIGHT,
    from: 0.67,
    swaps: [
      ['db-bench', NO_CABLE],
      ['incline-press', 'You do this one on Thursdays'],
    ],
  },
  row: {
    name: 'Cable Row',
    muscles: ['upper_back', 'lats'],
    movements: ['row'],
    load: 150,
    reps: EIGHT,
    from: 0.68,
    swaps: [
      ['one-arm-row', 'One side at a time'],
      ['db-row', NO_CABLE],
    ],
  },
  'chest-fly': {
    name: 'Cable Chest Fly',
    muscles: ['chest'],
    load: 50,
    reps: LIGHT,
    from: 0.75,
    swaps: [
      ['db-fly', 'Same muscle, no cable needed'],
      ['high-fly', 'You do this one on Thursdays'],
    ],
  },
  pulldown: {
    name: 'Cable Lat Pulldown',
    muscles: ['lats'],
    movements: ['pull_overhead'],
    load: 130,
    reps: EIGHT,
    from: 0.73,
    swaps: [['straight-arm', 'Easier on the elbows']],
  },
  'lateral-raise': {
    name: 'Dumbbell Lateral Raise',
    kind: 'pair',
    muscles: ['side_delts'],
    movements: ['raise_side'],
    load: 20,
    reps: LIGHT,
    from: 0.6,
    swaps: [['cable-lateral', ONE_CABLE]],
  },
  squat: {
    name: 'Cable Squat',
    kind: 'bar',
    muscles: ['quads', 'glutes'],
    movements: ['squat'],
    load: 186,
    reps: EIGHT,
    from: 0.63,
    swaps: [['abduction', 'Lighter, and glutes only']],
  },
  'pull-through': {
    name: 'Cable Pull-Through',
    muscles: ['hamstrings', 'glutes'],
    movements: ['hinge'],
    load: 75,
    reps: TEN,
    from: 0.72,
    swaps: [['rdl', 'You do this one on Saturdays']],
  },
  'db-curl': {
    name: 'Dumbbell Curl',
    kind: 'pair',
    muscles: ['biceps'],
    movements: ['elbow_bend'],
    load: 30,
    reps: TEN,
    from: 0.67,
    swaps: [
      ['cable-curl', ONE_CABLE],
      ['hammer-curl', ONE_CABLE],
    ],
  },
  'incline-press': {
    name: 'Cable Incline Chest Press',
    muscles: ['chest', 'front_delts'],
    movements: ['press_flat'],
    load: 95,
    reps: EIGHT,
    from: 0.72,
    stallsAt: 0.9,
    swaps: [
      ['db-incline', NO_CABLE],
      ['chest-press', 'Easier on the shoulder'],
    ],
  },
  'one-arm-row': {
    name: 'Cable Single-Arm Row',
    muscles: ['upper_back', 'lats'],
    movements: ['row'],
    load: 70,
    reps: TEN,
    from: 0.7,
    swaps: [['db-row', NO_CABLE]],
  },
  'high-fly': {
    name: 'Cable High-to-Low Fly',
    muscles: ['chest'],
    load: 35,
    reps: LIGHT,
    from: 0.7,
    swaps: [['db-fly', 'Same muscle, no cable needed']],
  },
  'straight-arm': {
    name: 'Cable Straight-Arm Pulldown',
    muscles: ['lats'],
    load: 55,
    reps: LIGHT,
    from: 0.75,
    swaps: [['pulldown', 'You do this one on Mondays']],
  },
  pushdown: {
    name: 'Cable Tricep Pushdown',
    muscles: ['triceps'],
    movements: ['elbow_straighten'],
    load: 60,
    reps: TEN,
    from: 0.72,
    swaps: [['overhead-ext', 'Same muscle, arms overhead']],
  },
  rdl: {
    name: 'Cable Romanian Deadlift',
    kind: 'bar',
    muscles: ['hamstrings', 'glutes'],
    movements: ['hinge'],
    load: 166,
    reps: EIGHT,
    from: 0.65,
    swaps: [['pull-through', 'Lighter on the back']],
  },
  kickback: {
    name: 'Cable Glute Kickback',
    muscles: ['glutes'],
    load: 30,
    reps: LIGHT,
    from: 0.7,
    swaps: [['abduction', 'Same muscle, standing side on']],
  },
  'cable-curl': {
    name: 'Cable Bicep Curl',
    muscles: ['biceps'],
    movements: ['elbow_bend'],
    load: 50,
    reps: TEN,
    from: 0.75,
    swaps: [['hammer-curl', 'Easier on the wrists']],
  },
  'face-pull': {
    name: 'Cable Face Pull',
    muscles: ['rear_delts'],
    load: 50,
    reps: LIGHT,
    from: 0.8,
    stallsAt: 0.7,
    swaps: [['rear-fly', 'Same muscle, arms straight']],
  },
};

/** Never done this year, so nothing is known about their loads. */
const NEVER_DONE: Record<string, Omit<Row, 'load'>> = {
  'db-bench': {
    name: 'Dumbbell Bench Press',
    kind: 'pair',
    muscles: ['chest'],
    movements: ['press_flat'],
    reps: EIGHT,
  },
  'db-incline': {
    name: 'Dumbbell Incline Press',
    kind: 'pair',
    muscles: ['chest', 'front_delts'],
    movements: ['press_flat'],
    reps: EIGHT,
  },
  'db-fly': { name: 'Dumbbell Fly', kind: 'pair', muscles: ['chest'], reps: LIGHT },
  'db-row': {
    name: 'Dumbbell Row',
    kind: 'pair',
    muscles: ['upper_back', 'lats'],
    movements: ['row'],
    reps: EIGHT,
  },
  'cable-lateral': {
    name: 'Cable Lateral Raise',
    muscles: ['side_delts'],
    movements: ['raise_side'],
    reps: LIGHT,
  },
  'hammer-curl': {
    name: 'Cable Hammer Curl',
    muscles: ['biceps'],
    movements: ['elbow_bend'],
    reps: TEN,
  },
  'overhead-ext': {
    name: 'Cable Overhead Tricep Extension',
    muscles: ['triceps'],
    movements: ['elbow_straighten'],
    reps: TEN,
  },
  abduction: { name: 'Cable Hip Abduction', muscles: ['glutes'], reps: LIGHT },
  'rear-fly': { name: 'Cable Rear Delt Fly', muscles: ['rear_delts'], reps: LIGHT },
};

/** Beside a unit, the bar or the dumbbells. A lift that is not here needs nothing more. */
const NEEDS: Readonly<Record<string, readonly AttachmentNeed[]>> = {
  'chest-press': [['handle']],
  'chest-fly': [['handle']],
  'incline-press': [['handle']],
  'one-arm-row': [['handle']],
  'high-fly': [['handle']],
  'cable-lateral': [['handle']],
  'rear-fly': [['handle']],
  'pull-through': [['rope']],
  'face-pull': [['rope']],
  'hammer-curl': [['rope']],
  'overhead-ext': [['rope']],
  pulldown: [['straight_bar']],
  'cable-curl': [['straight_bar']],
  kickback: [['ankle_strap']],
  abduction: [['ankle_strap']],
  'db-bench': [['bench']],
  'db-incline': [['bench']],
  'db-fly': [['bench']],
  'db-row': [['bench']],
  row: [['handle', 'v_bar']],
  'straight-arm': [['rope', 'straight_bar']],
  pushdown: [['rope', 'straight_bar', 'v_bar']],
};

function specOf(id: string, row: Row): LiftSpec {
  const kind = row.kind ?? 'one';
  const plain = { kind, movements: [], needs: NEEDS[id] ?? [], from: 1, stallsAt: 1, swaps: [] };
  return { id, step: STEP_LBS[kind], ...plain, ...row };
}

const BY_ID = new Map(
  [
    ...Object.entries(PLANNED),
    ...Object.entries(NEVER_DONE).map(([id, row]) => [id, { ...row, load: 0 }] as const),
  ].map(([id, row]) => [id, specOf(id, row)]),
);

export const ALL_LIFTS: readonly string[] = [...BY_ID.keys()];

export const isLift = (id: string): boolean => BY_ID.has(id);

export function specFor(id: string): LiftSpec {
  const found = BY_ID.get(id);
  if (found === undefined) throw new Error(`No made-up lift called ${id}`);
  return found;
}

export function liftFor(id: string): Lift {
  const { name, muscles, kind } = specFor(id);
  return { exerciseId: id, name, muscles, freeWeight: kind === 'pair' ? 'dumbbell' : null };
}

const READ_AS: Record<LoadKind, ReadAs> = {
  one: { scale: 'each_unit', reads: 'each_unit' },
  bar: { scale: 'bar_total', reads: 'bar_total' },
  pair: { scale: 'free_weight', reads: 'each_dumbbell' },
};

export const readAsFor = (id: string): ReadAs => READ_AS[specFor(id).kind];
export const lbsOf = (id: string, lbs: number): ReadLbs => ({ lbs, ...readAsFor(id) });

const UNIT_WORDS: Record<LoadKind, string> = { one: 'lb', bar: 'lb total', pair: 'lb each' };

/** A load inside a sentence, such as a reason. */
export const loadWords = (id: string, lbs: number): string =>
  `${lbs} ${UNIT_WORDS[specFor(id).kind]}`;

export const isBig = ({ reps }: LiftSpec): boolean => reps[1] <= 10;

const COMPOUND_AT_TWELVE = new Set(['one-arm-row', 'pull-through']);
/** Trains more than one joint, so it goes first and stays on a short day. */
export const isCompound = (spec: LiftSpec): boolean =>
  isBig(spec) || COMPOUND_AT_TWELVE.has(spec.id);
