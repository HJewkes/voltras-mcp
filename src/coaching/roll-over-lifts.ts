// Which lifts the next block keeps, and which it swaps (VW-1300).
//
// Lifts are kept by default. One that hurt goes, whatever the count. One the lifter dislikes or asked
// to change may go too, up to a share of the block's lifts. A swap trains exactly the same muscles,
// so it opens no gap; with no such lift, the old one stays.
//
// A level load alone swaps nothing. On a light lift the reps rise first, and a new lift starts from
// nothing, so a swap made for every level lift would cost more than it gives. It is said instead.

import type { Exercise } from '@voltras/workout-analytics';

import { movementsOf } from './movements.js';
import type { EndedBlock } from './ended-block.js';
import { COACH_NUMBERS, type CoachNumberKey } from './numbers.js';
import { COACH_CATALOG, nameOf, rankLifts } from './pick-lifts.js';
import type { LifterReport, Reason, RolloverResult } from './types.js';
import { reasonOf } from './week-context.js';
import { musclesOf } from './week-days.js';
import { otherAction, sameMuscles } from './week-swaps.js';

type LiftVerdict = RolloverResult['lifts'][number];
type LiftReport = Exclude<LifterReport, { kind: 'recovery' }>;
type Why = 'sharp' | 'joint' | 'dislike' | 'asked';

export interface LiftChoices {
  readonly lifts: readonly LiftVerdict[];
  /** What takes the place of a lift that goes. */
  readonly swaps: ReadonlyMap<string, string>;
  readonly leftOut: readonly string[];
}

const ORDER: readonly Why[] = ['sharp', 'joint', 'dislike', 'asked'];

const WHY: Readonly<Record<Why, { readonly text: string; readonly numbers: CoachNumberKey[] }>> = {
  sharp: { text: 'you felt sharp pain on it', numbers: ['sharpReportsBeforeSwap'] },
  joint: {
    text: 'a joint has bothered you on it more than once',
    numbers: ['jointReportsBeforeSwap'],
  },
  dislike: { text: 'you said you do not like it', numbers: [] },
  asked: { text: 'you asked for a change', numbers: [] },
};

const isForPain = (why: Why): boolean => why === 'sharp' || why === 'joint';

const trendOf = ({ input }: EndedBlock, exerciseId: string): LiftVerdict['trend'] =>
  input.lifts.find((lift) => lift.exerciseId === exerciseId)?.trend.trend ?? 'too_little_history';

function reportsOn({ reports }: EndedBlock, exerciseId: string): LiftReport[] {
  return reports
    .filter((report): report is LiftReport => report.kind !== 'recovery')
    .filter((report) => report.exerciseId === exerciseId);
}

function whyGo(block: EndedBlock, exerciseId: string): Why | null {
  const reports = reportsOn(block, exerciseId);
  const joint = reports.filter((report) => report.kind === 'joint');
  const sharp = joint.filter((report) => report.kind === 'joint' && report.sharp);
  if (sharp.length >= COACH_NUMBERS.sharpReportsBeforeSwap.value) return 'sharp';
  if (joint.length >= COACH_NUMBERS.jointReportsBeforeSwap.value) return 'joint';
  if (reports.some(({ kind }) => kind === 'dislike')) return 'dislike';
  if (reports.some(({ kind }) => kind === 'swap_request')) return 'asked';
  return null;
}

// --- what takes its place ---

function replacementFor(
  block: EndedBlock,
  exerciseId: string,
  why: Why,
  taken: ReadonlySet<string>,
): Exercise | undefined {
  const { base } = block;
  const [muscle] = musclesOf(exerciseId);
  if (base.gear === null || muscle === undefined) return undefined;
  return rankLifts({ ...base, gear: base.gear }, muscle).find(
    ({ id }) =>
      !taken.has(id) &&
      sameMuscles(exerciseId, id) &&
      (!isForPain(why) || otherAction(exerciseId, id)) &&
      reportsOn(block, id).every(({ kind }) => kind === 'swap_request'),
  );
}

/** A lift that hurt goes with every like movement for its muscles that the block was not doing. */
function alike(exerciseId: string, planned: readonly string[]): string[] {
  const muscles = musclesOf(exerciseId);
  return COACH_CATALOG.map(({ id }) => id).filter(
    (id) =>
      !planned.includes(id) &&
      musclesOf(id).some((muscle) => muscles.includes(muscle)) &&
      movementsOf(id)?.some((movement) => movementsOf(exerciseId)?.includes(movement)),
  );
}

// --- the choice ---

function keptReason(block: EndedBlock, exerciseId: string): Reason {
  const name = nameOf(exerciseId);
  const trend = trendOf(block, exerciseId);
  if (trend === 'progressing') {
    return reasonOf('lift_still_rising', `${name} is still going up, so it stays.`);
  }
  if (trend === 'too_little_history') {
    return reasonOf(
      'lift_too_little_history',
      `${name} has too little history to judge. It stays.`,
    );
  }
  if (block.hadBreak) {
    const text = `${name} stays: the weeks around a break are no test of a lift.`;
    return reasonOf('lift_after_break', text);
  }
  const text = `The load on ${name} has stopped going up. It stays unless you ask for a change.`;
  return reasonOf('lift_level', text);
}

function stays(block: EndedBlock, exerciseId: string, reason: Reason): LiftVerdict {
  return { exerciseId, trend: trendOf(block, exerciseId), keep: true, reason };
}

function goes(block: EndedBlock, exerciseId: string, why: Why, to?: Exercise): LiftVerdict {
  const { text, numbers } = WHY[why];
  const name = nameOf(exerciseId);
  const reason =
    to === undefined
      ? reasonOf(
          `left_out_${why}`,
          `${name} is left out, because ${text}. No other lift you can do trains just the same muscles.`,
          numbers,
        )
      : reasonOf(
          `swap_${why}`,
          `${to.name} takes the place of ${name}: it trains the same muscles, and ${text}.`,
          numbers,
        );
  return { exerciseId, trend: trendOf(block, exerciseId), keep: false, reason };
}

interface Wanted {
  readonly id: string;
  readonly why: Why;
}

/** One lift that should go: what takes its place, or why it stays after all. */
function settle(
  block: EndedBlock,
  { id, why }: Wanted,
  taken: ReadonlySet<string>,
  isFull: boolean,
): { readonly verdict: LiftVerdict; readonly to?: string } {
  const name = nameOf(id);
  if (!isForPain(why) && isFull) {
    const text = `${name} stays: enough other lifts change in the next block.`;
    return { verdict: stays(block, id, reasonOf('swap_limit', text, [shareKeyOf(block)])) };
  }
  const to = replacementFor(block, id, why, taken);
  if (to === undefined && !isForPain(why)) {
    const text = `${name} stays: no other lift you can do trains just the same muscles.`;
    return { verdict: stays(block, id, reasonOf(`no_swap_${why}`, text)) };
  }
  return { verdict: goes(block, id, why, to), ...(to === undefined ? {} : { to: to.id }) };
}

const shareKeyOf = ({ input }: EndedBlock) =>
  input.tier === 'beginner' ? 'beginnerMostSwappedShare' : 'mostSwappedShare';

const wantedOf = (block: EndedBlock, planned: readonly string[]): Wanted[] =>
  planned
    .flatMap((id) => {
      const why = whyGo(block, id);
      return why === null ? [] : [{ id, why }];
    })
    .sort((a, b) => ORDER.indexOf(a.why) - ORDER.indexOf(b.why));

/** `planned` is the lifts the block ended on, in plan order. */
export function chooseLifts(block: EndedBlock, planned: readonly string[]): LiftChoices {
  const most = Math.floor(planned.length * COACH_NUMBERS[shareKeyOf(block)].value);
  const verdicts = new Map(planned.map((id) => [id, stays(block, id, keptReason(block, id))]));
  const swaps = new Map<string, string>();
  const leftOut: string[] = [];
  let gone = 0;
  for (const wanted of wantedOf(block, planned)) {
    const { id, why } = wanted;
    const taken = new Set([...planned, ...swaps.values()]);
    const { verdict, to } = settle(block, wanted, taken, gone >= most);
    verdicts.set(id, verdict);
    if (verdict.keep) continue;
    gone += 1;
    leftOut.push(id, ...(isForPain(why) ? alike(id, planned) : []));
    if (to !== undefined) swaps.set(id, to);
  }
  return { lifts: [...verdicts.values()], swaps, leftOut };
}
