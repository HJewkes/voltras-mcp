// Turns the answers in Build a block into weeks. A made-up stand-in for the rules' `draftBlock`,
// so a screen can be clicked through; every lift still carries its reason.

import type { Gear, Reason, Unknown } from '../../../coaching/types.js';
import { addDays } from '../dates.js';
import type { BlockAnswers, MuscleArea } from '../types.js';
import { because, easyOf, easyReps, NEXT_START, projected, STRENGTH_REPS } from './blocks.js';
import { isBig, isCompound, loadWords, specFor, type Reps } from './lifts.js';
import type { Session } from './log.js';

export interface DraftRow {
  /** Stays with the place in the day, so it survives a swap. */
  readonly rowId: string;
  readonly liftId: string;
  readonly reps: Reps;
  readonly reason: Reason;
  readonly isChanged: boolean;
  /** The lifter set the load of week 1. */
  readonly isLoadChosen: boolean;
  readonly weeks: readonly { readonly sets: number; readonly load: number | null }[];
}
export interface DraftDay {
  readonly name: string;
  readonly weekday: number;
  readonly rows: readonly DraftRow[];
}
export interface Draft {
  readonly answers: BlockAnswers;
  readonly name: string;
  readonly days: readonly DraftDay[];
  readonly gaps: readonly string[];
}

export const DEFAULT_ANSWERS: BlockAnswers = {
  goal: 'strength',
  days: 4,
  first: ['chest', 'back'],
  gear: { units: 2, bar: true, freeWeights: ['dumbbell'] },
  avoid: [],
  startsOn: NEXT_START,
  weeks: 5,
};

type Pool = Partial<Record<MuscleArea, readonly string[]>>;
type Shape = Omit<DraftDay, 'rows'> & { readonly pool: Pool };

const UPPER_A: Pool = {
  chest: ['chest-press', 'chest-fly'],
  back: ['row', 'pulldown'],
  shoulders: ['lateral-raise', 'face-pull'],
  arms: ['pushdown', 'cable-curl'],
};
const LOWER_A: Pool = {
  legs: ['squat', 'pull-through', 'abduction'],
  arms: ['db-curl', 'overhead-ext'],
};
const UPPER_B: Pool = {
  chest: ['db-incline', 'high-fly'],
  back: ['one-arm-row', 'straight-arm'],
  shoulders: ['cable-lateral', 'rear-fly'],
  arms: ['pushdown', 'hammer-curl'],
};
const LOWER_B: Pool = {
  legs: ['rdl', 'kickback', 'abduction'],
  arms: ['cable-curl', 'overhead-ext'],
  shoulders: ['face-pull', 'cable-lateral'],
};
const withLegs = (upper: Pool, lower: Pool): Pool => ({
  ...upper,
  legs: lower.legs?.slice(0, 2) ?? [],
});

/** Whole body up to 3 days, upper and lower from 4. */
function shapesFor(days: number): Shape[] {
  if (days <= 3) {
    return Array.from({ length: days }, (_, i) => ({
      name: `Whole body ${'ABC'[i]}`,
      weekday: i * (days === 2 ? 3 : 2),
      pool: i % 2 === 0 ? withLegs(UPPER_A, LOWER_A) : withLegs(UPPER_B, LOWER_B),
    }));
  }
  const four: Shape[] = [
    { name: 'Upper A', weekday: 0, pool: UPPER_A },
    { name: 'Lower A', weekday: 1, pool: LOWER_A },
    { name: 'Upper B', weekday: 3, pool: UPPER_B },
    { name: 'Lower B', weekday: days === 4 ? 5 : 4, pool: LOWER_B },
  ];
  return days === 4 ? four : [...four, { name: 'Upper C', weekday: 5, pool: UPPER_A }];
}

const CABLE_FOR: Record<string, string> = {
  'lateral-raise': 'cable-lateral',
  'db-curl': 'cable-curl',
  'db-incline': 'incline-press',
};

/** The lift itself, one that fits what the lifter has, or nothing. */
export function usable(id: string, { gear, avoid }: BlockAnswers): string | null {
  const { kind, movements } = specFor(id);
  if (movements.some((movement) => avoid?.includes(movement))) return null;
  if (kind === 'bar' && gear?.bar !== true) return null;
  if (kind !== 'pair') return gear?.units === 0 ? null : id;
  if (gear?.freeWeights.includes('dumbbell')) return id;
  const cable = CABLE_FOR[id];
  return cable === undefined ? null : usable(cable, { ...DEFAULT_ANSWERS, gear, avoid });
}

const AREAS: readonly MuscleArea[] = ['legs', 'chest', 'back', 'shoulders', 'arms'];

/** Two lifts for what comes first and for legs on a leg day, one for the rest. Big lifts lead. */
function pick({ name, pool }: Shape, answers: BlockAnswers): string[] {
  const isFirst = (area: MuscleArea): boolean => answers.first.includes(area);
  const areas = [...AREAS].sort((a, b) => Number(isFirst(b)) - Number(isFirst(a)));
  const picked = areas.flatMap((area) => {
    const fits = (pool[area] ?? []).flatMap((id) => usable(id, answers) ?? []);
    const base = area === 'legs' && name.startsWith('Lower') ? 2 : 1;
    const wanted = isFirst(area) ? Math.max(2, base + Number(area === 'legs')) : base;
    return [...new Set(fits)].slice(0, wanted);
  });
  const order = (id: string): number => Number(!isCompound(specFor(id)));
  return [...new Set(picked)].sort((a, b) => order(a) - order(b));
}

const CARRY = { blockId: 'b9', week: 2 };
/** A block starts from sets really done: week 2 of the block before. Never from a best. */
export function carriedLoad(log: readonly Session[], liftId: string): number | null {
  const weekTwo = log.filter((one) => one.blockId === CARRY.blockId && one.week === CARRY.week);
  const sets = weekTwo.flatMap(({ lifts }) => lifts).find((one) => one.liftId === liftId)?.sets;
  return sets?.at(-1)?.load ?? null;
}

const START_SETS = 2;
const NO_HISTORY = because(
  'no_history',
  "No history for this lift. You'll find the weight in your first session.",
);

export function draftRow(
  rowId: string,
  liftId: string,
  answers: BlockAnswers,
  log: readonly Session[],
): DraftRow {
  const spec = specFor(liftId);
  const start = carriedLoad(log, liftId);
  const hard = Array.from({ length: answers.weeks - 1 }, (_, i) => ({
    sets: START_SETS,
    load: projected(spec, start, i),
  }));
  const carried =
    start === null
      ? NO_HISTORY
      : because(
          'last_block',
          `${loadWords(liftId, start)} is what you lifted in week 2 of this block.`,
        );
  return {
    ...{ rowId, liftId, isChanged: false, isLoadChosen: false },
    reps: answers.goal === 'strength' && isBig(spec) ? STRENGTH_REPS : spec.reps,
    weeks: [...hard, easyOf(spec, hard.at(-1) ?? { sets: START_SETS, load: start })],
    reason:
      liftId === 'db-incline'
        ? because(
            'swap_stalled',
            `In for the cable incline press, which stopped going up. ${carried.text}`,
          )
        : carried,
  };
}

const gearUnknown: Unknown = {
  field: 'gear',
  text: 'What you can train with is not known.',
  ask: 'What can you use?',
};
export const avoidUnknown: Unknown = {
  field: 'avoid',
  text: 'Movements to avoid are not known.',
  ask: 'Is there a movement to leave out?',
};

const BLOCK_NAME = { hypertrophy: 'Build muscle', strength: 'Heavier lifts' } as const;

export function makeDraft(
  answers: BlockAnswers,
  log: readonly Session[],
): Draft | { readonly needs: readonly Unknown[] } {
  const { gear, goal, days } = answers;
  if (gear === null) return { needs: [gearUnknown] };
  const made = shapesFor(days).map((shape, day) => ({
    name: shape.name,
    weekday: shape.weekday,
    rows: pick(shape, answers).map((id, i) => draftRow(`${day}/${i}`, id, answers, log)),
  }));
  return { answers, name: BLOCK_NAME[goal], days: made, gaps: gapsOf(answers, gear) };
}
function gapsOf({ first, avoid }: BlockAnswers, gear: Gear): string[] {
  if (avoid?.includes('squat')) return ['Quads have no lift here. You left out squats.'];
  if (!gear.bar) return ['Quads have no lift here. The app knows none for one cable unit yet.'];
  return first.includes('legs')
    ? ['Quads get one lift, not two. The app knows only one cable lift for them.']
    : [];
}

export const draftEnd = ({ answers }: Draft): string =>
  addDays(answers.startsOn, answers.weeks * 7 - 1);

/** The reps of a row in one week: half of them in the last. */
export const repsIn = ({ reps, weeks }: DraftRow, week: number): Reps =>
  week === weeks.length - 1 ? easyReps(reps) : reps;
