// 5. No number without history behind it.

import type { CoachInput, FindItLoad, KnownLoad } from '../../../types.js';
import { lightestFor, scaleFor, sessionsOf } from '../observed.js';
import { liftReturn, returnLimit } from '../return-limit.js';
import type { DraftCase, Finding, WeekCase } from './finding.js';
import { draftLoads, proposedLoads, type OfferedLoad } from './planned-loads.js';

/** A known load names the day and the weight it came from, and that day must say the same. */
function knownProblems(
  input: CoachInput,
  exerciseId: string,
  { from, scale }: KnownLoad,
): string[] {
  const units = input.lifts.find((lift) => lift.exerciseId === exerciseId)?.units;
  if (units === 'unreadable') return ['a number on a lift whose setup cannot be read'];
  const session = sessionsOf(input.lifts, exerciseId).find(({ on }) => on === from.on);
  if (session === undefined) return [`nothing was lifted on ${from.on}`];
  const { top } = session;
  return top.lbs === from.liftedLbs && top.scale === scale
    ? []
    : [
        `says ${from.liftedLbs} lb ${scale} on ${from.on}, where ${top.lbs} ${top.scale} was lifted`,
      ];
}

/** A test set may start from a scaled-down old load after a break, and otherwise at the lightest. */
function findItProblems(input: CoachInput, offer: OfferedLoad, { start }: FindItLoad): string[] {
  if (start === null) return [];
  const lightest = lightestFor(scaleFor(offer.exerciseId));
  const back = liftReturn(input, offer.exerciseId, offer.on);
  const window = back === null ? null : returnLimit(back, offer.on);
  const most = Math.max(lightest, (window ?? 0) / 2);
  return start.weightLbs > most ? [`a test set of ${start.weightLbs} lb with no history`] : [];
}

function problemsOf(input: CoachInput, offer: OfferedLoad, opened: ReadonlySet<string>): string[] {
  const { exerciseId, load, week } = offer;
  switch (load.kind) {
    case 'known':
      return knownProblems(input, exerciseId, load);
    case 'find_it':
      return findItProblems(input, offer, load);
    case 'projected':
      if (week === 1) return ['week 1 opens on an estimate'];
      return opened.has(exerciseId) ? [] : ['an estimate with no known load in week 1'];
    case 'after_week_one':
      return week === 1 ? ['week 1 waits for week 1'] : [];
    case 'held':
      return [];
  }
}

function historyFindings(input: CoachInput, offers: readonly OfferedLoad[]): Finding[] {
  const known = offers.filter(({ week, load }) => week === 1 && load.kind === 'known');
  const opened = new Set(known.map(({ exerciseId }) => exerciseId));
  return offers.flatMap((offer) =>
    problemsOf(input, offer, opened).map((text) => ({
      check: 5 as const,
      where: offer.where,
      text,
    })),
  );
}

export const checkDraftHistory = (draftCase: DraftCase): Finding[] =>
  historyFindings(draftCase.input, draftLoads(draftCase));

export const checkWeekHistory = (weekCase: WeekCase): Finding[] =>
  historyFindings(weekCase.input, proposedLoads(weekCase));
