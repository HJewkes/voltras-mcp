// What a kept lift opens the next block at, and for how many sets (VW-1300).
//
// The load is one that was lifted early in the block, never the peak: part of a block's rise is the
// effort getting harder, not strength. A beginner, whose effort does not rise by plan, goes on from
// the last hard week. A lift that came down during the block opens at where it came down to.
//
// The return rules replace these loads when there was a break since: `startingLoad` sees to that.

import { lastClosedBreak } from '../analytics/re-entry.js';
import type { EndedBlock } from './ended-block.js';
import { rowsOf, topInWeek } from './ended-block.js';
import { stepFor } from './block-loads.js';
import { COACH_NUMBERS } from './numbers.js';
import { findIt, scaleOf, setDown, startingLoad, type LoadedSession } from './starting-load.js';
import type { KnownLoad, PlannedWeek, StartingLoad } from './types.js';
import { musclesOf } from './week-days.js';

/** The place, among the weeks that count, of the one whose load opens the next block. */
function openingWeekAt({ input, ordinaryWeeks }: EndedBlock): number {
  const last = ordinaryWeeks.length;
  if (input.tier === 'beginner') return last;
  const key = input.tier === 'advanced' ? 'advancedStartLoadWeek' : 'intermediateStartLoadWeek';
  return Math.min(last, COACH_NUMBERS[key].value);
}

/** The nearest week with the lift done, going back from the last of `weeks`. */
function latestTop(
  block: EndedBlock,
  exerciseId: string,
  weeks: readonly PlannedWeek[],
): LoadedSession | undefined {
  return weeks.flatMap((week) => topInWeek(block, exerciseId, week) ?? []).at(-1);
}

/** A step that is a big share of a light load is left to the weekly rule, which adds reps first. */
function projectedSteps({ input }: EndedBlock, exerciseId: string, { top }: LoadedSession): number {
  const steps = {
    beginner: COACH_NUMBERS.beginnerStartLoadSteps.value,
    intermediate: 0,
    advanced: COACH_NUMBERS.advancedStartLoadSteps.value,
  }[input.tier];
  const step = stepFor(exerciseId, top.scale) ?? 0;
  return step > top.lbs * COACH_NUMBERS.coarseLoadStepShare.value ? 0 : steps * step;
}

function wasLeftOutSince({ base }: EndedBlock, exerciseId: string, date: string): boolean {
  const history = base.lifts.find((lift) => lift.exerciseId === exerciseId);
  const closed = lastClosedBreak((history?.sessions ?? []).map(({ on }) => on));
  return closed !== null && closed.endsOn > date;
}

export function openingLoad(block: EndedBlock, exerciseId: string): StartingLoad {
  const { base, ordinaryWeeks } = block;
  // A block spent coming back from a break has no early week to go by, only where the lift is now.
  if (ordinaryWeeks.length === 0) return startingLoad(base, exerciseId, base.startsOn);
  const opening = latestTop(block, exerciseId, ordinaryWeeks.slice(0, openingWeekAt(block)));
  if (opening === undefined) return findIt(scaleOf(exerciseId, base));
  // Left out since that week for long enough to lose ground: only what came after counts.
  if (wasLeftOutSince(block, exerciseId, opening.on)) {
    return startingLoad(base, exerciseId, base.startsOn);
  }
  const last = latestTop(block, exerciseId, ordinaryWeeks) ?? opening;
  const cameDown = last.top.lbs < opening.top.lbs;
  const from = cameDown ? last : opening;
  const added = cameDown ? 0 : projectedSteps(block, exerciseId, from);
  return lastBlockLoad(from, from.top.lbs + added);
}

function lastBlockLoad({ on, top }: LoadedSession, lbs: number): KnownLoad {
  const { scale, lbs: liftedLbs } = top;
  const settable = scale === 'free_weight' ? lbs : setDown(lbs, scale);
  return { kind: 'known', lbs: settable, scale, from: { rule: 'last_block', on, liftedLbs } };
}

// --- sets ---

/** The sets the block opened with. Sets added during it, or cut for a break, do not carry over. */
function openingSets({ hardWeeks, ordinaryWeeks }: EndedBlock, exerciseId: string): number {
  const weeks = [...ordinaryWeeks, ...hardWeeks];
  const first = weeks.map((week) => rowsOf(week, exerciseId)).find((rows) => rows.length > 0);
  return Math.max(1, ...(first ?? []).map(({ sets }) => sets));
}

/** Said, not assumed: no report on a muscle is not a muscle that recovered. */
function hasRecovered({ reports }: EndedBlock, exerciseId: string): boolean {
  return musclesOf(exerciseId).every((muscle) => {
    const said = reports.flatMap((report) =>
      report.kind === 'recovery' && report.muscle === muscle ? [report.value] : [],
    );
    return said.length > 0 && said.at(-1) !== 'still_sore';
  });
}

/** `undefined`: as many as a first block gets. */
export function setsToOpen(
  block: EndedBlock,
  exerciseId: string,
  didFinish: boolean,
): number | undefined {
  const { input } = block;
  if (block.wasLight) return undefined;
  const sets = openingSets(block, exerciseId);
  if (input.chosen?.lightBlock === true) {
    return Math.max(1, Math.floor(sets * COACH_NUMBERS.easyWeekShare.value.sets));
  }
  const hasEarnedMore = input.tier === 'beginner' && didFinish && hasRecovered(block, exerciseId);
  return hasEarnedMore ? Math.max(sets, COACH_NUMBERS.beginnerSetsAfterGoodBlock.value) : sets;
}
