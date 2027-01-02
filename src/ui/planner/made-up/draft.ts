// Turns the answers in Build a block into weeks. A made-up stand-in for the rules' `draftBlock`,
// so a screen can be clicked through; every lift still carries its reason.

import {
  ATTACHMENTS,
  type Attachment,
  type AttachmentNeed,
  type Gear,
  type Reason,
  type Unknown,
} from '../../../coaching/types.js';
import { addDays } from '../dates.js';
import type { BlockAnswers, MuscleArea } from '../types.js';
import { easyOf, easyReps, NEXT_START, projected, STRENGTH_REPS } from './blocks.js';
import { ALL_LIFTS, isBig, isCompound, specFor, type LiftSpec, type Reps } from './lifts.js';
import type { Session } from './log.js';
import { BY_RULE } from './reasons.js';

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
  /** Light all through, so it has no easy week. */
  readonly isLight: boolean;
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
  // Nobody has said whether there is a bench, so a draft has a lift that asks.
  attachments: { ankle_strap: true, handle: true, rope: true, straight_bar: true },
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
export function usable(id: string, answers: BlockAnswers): string | null {
  const { gear, avoid, attachments } = answers;
  const { kind, movements, needs } = specFor(id);
  const isRuledOut = needs.some((need) => need.every((one) => attachments[one] === false));
  if (movements.some((movement) => avoid?.includes(movement))) return null;
  if (kind === 'bar' && gear?.bar !== true) return null;
  if (kind !== 'pair') return gear?.units === 0 || isRuledOut ? null : id;
  if (gear?.freeWeights.includes('dumbbell') && !isRuledOut) return id;
  const cable = CABLE_FOR[id];
  return cable === undefined ? null : usable(cable, answers);
}

/** What the lifts that fit the gear may need, whatever was answered about it so far. */
export function attachmentsToAsk(answers: BlockAnswers): Attachment[] {
  const open = { ...answers, attachments: {} };
  const needed = ALL_LIFTS.filter((id) => usable(id, open) === id).flatMap((id) =>
    specFor(id).needs.flat(),
  );
  return ATTACHMENTS.filter((one) => needed.includes(one));
}

/** Each need with no yes yet, without what the lifter said they do not have. */
export const unconfirmedFor = (liftId: string, { attachments }: BlockAnswers): AttachmentNeed[] =>
  specFor(liftId)
    .needs.filter((need) => need.every((one) => attachments[one] !== true))
    .map((need) => need.filter((one) => attachments[one] === undefined))
    .filter((need) => need.length > 0);

export const AREAS: readonly MuscleArea[] = ['legs', 'chest', 'back', 'shoulders', 'arms'];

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
export function draftRow(
  rowId: string,
  liftId: string,
  { answers, isLight }: Pick<Draft, 'answers' | 'isLight'>,
  log: readonly Session[],
): DraftRow {
  const spec = specFor(liftId);
  const start = carriedLoad(log, liftId);
  const base = { rowId, liftId, isChanged: false, isLoadChosen: false };
  if (isLight) return { ...base, ...lightRow(spec, start, answers.weeks) };
  const hard = Array.from({ length: answers.weeks - 1 }, (_, i) => ({
    sets: START_SETS,
    load: projected(spec, start, i),
  }));
  return {
    ...base,
    reps: answers.goal === 'strength' && isBig(spec) ? STRENGTH_REPS : spec.reps,
    weeks: [...hard, easyOf(spec, hard.at(-1) ?? { sets: START_SETS, load: start })],
    reason: start === null ? BY_RULE.noHistory : BY_RULE.lastBlock,
  };
}

/** As the rules make one: the load of the last block, for fewer reps and half the sets. */
const lightRow = (spec: LiftSpec, load: number | null, weeks: number) => ({
  reps: easyReps(spec.reps),
  weeks: Array.from({ length: weeks }, () => ({ sets: START_SETS / 2, load })),
  reason: load === null ? BY_RULE.noHistory : BY_RULE.lightLoad,
});

const gearUnknown: Unknown = {
  field: 'gear',
  text: 'Nobody has said what gear there is.',
  ask: 'How many units do you have, do you have the shared bar, and which free weights?',
};
export const avoidUnknown: Unknown = {
  field: 'avoid',
  text: 'Nobody has said whether there is a movement to avoid, so no lift was left out for it.',
  ask: 'Is there any movement you want to avoid?',
};

const BLOCK_NAME = { hypertrophy: 'Build muscle', strength: 'Heavier lifts' } as const;

export function makeDraft(
  answers: BlockAnswers,
  log: readonly Session[],
  isLight = false,
): Draft | { readonly needs: readonly Unknown[] } {
  const { gear, goal, days } = answers;
  if (gear === null) return { needs: [gearUnknown] };
  const made = shapesFor(days).map((shape, day) => ({
    name: shape.name,
    weekday: shape.weekday,
    rows: pick(shape, answers).map((id, i) =>
      draftRow(`${day}/${i}`, id, { answers, isLight }, log),
    ),
  }));
  const name = isLight ? 'Light block' : BLOCK_NAME[goal];
  const gaps = [...gapsOf(answers, gear), ...emptyAreas(answers)];
  return { answers, isLight, name, days: made, gaps };
}
/** Areas where what the lifter does not have to clip on rules out every lift. */
function emptyAreas(answers: BlockAnswers): string[] {
  const hasLift = (area: MuscleArea, given: BlockAnswers): boolean =>
    shapesFor(given.days).some(({ pool }) => pool[area]?.some((id) => usable(id, given) !== null));
  return AREAS.filter(
    (area) => hasLift(area, { ...answers, attachments: {} }) && !hasLift(area, answers),
  ).map((area) => `No lift here for your ${area}. Each needs something you do not have.`);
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

export const isEasyWeek = ({ answers, isLight }: Draft, week: number): boolean =>
  !isLight && week === answers.weeks - 1;
