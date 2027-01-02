// Turns a simulated year into cases for the checks.

import {
  checkDraft,
  checkWeek,
  type DraftCase,
  type Finding,
  type WeekCase,
} from './checks/index.js';
import { simMovementOf, type MovementLookup } from './lift-facts.js';
import type { YearRun } from './year.js';

export function draftCases(
  { drafts }: YearRun,
  movementOf: MovementLookup = simMovementOf,
): DraftCase[] {
  return drafts.flatMap(({ input, result }) =>
    result.ok ? [{ input, draft: result.draft, movementOf }] : [],
  );
}

export const weekCases = (
  { proposals }: YearRun,
  movementOf: MovementLookup = simMovementOf,
): WeekCase[] => proposals.map(({ input, proposal }) => ({ input, proposal, movementOf }));

/** All nine checks over everything the rules said in a year. */
export function checkYear(run: YearRun, movementOf: MovementLookup = simMovementOf): Finding[] {
  return [
    ...run.repeatFindings,
    ...draftCases(run, movementOf).flatMap(checkDraft),
    ...weekCases(run, movementOf).flatMap(checkWeek),
  ];
}
