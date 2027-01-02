// An old plan in the made-up year (VW-1298): its dumbbell weights do not say what they count, until
// the lifter does.

import { because } from './reasons.js';
import type { BasisAnswer, PlanLoad } from '../types.js';
import type { Given } from './answers.js';
import type { PlanRow } from './blocks.js';
import { lbsOf, specFor } from './lifts.js';
import type { Year, YearDay } from './year.js';

type Said = Pick<Given, 'saidBasis'>;

/** `null`: the row says what its weight counts, as every row of a new plan does. */
export function oldLoad(row: PlanRow, rowId: string, { saidBasis }: Said): PlanLoad | null {
  const { liftId, load, state } = row;
  const isOld = saidBasis !== null && specFor(liftId).kind === 'pair';
  if (!isOld || load === null || state === 'chosen') return null;
  const basis = saidBasis[rowId];
  if (basis === undefined) return { kind: 'unclear', lbs: load, asks: 'each_or_pair' };
  return { kind: 'chosen', ...lbsOf(liftId, basis === 'dumbbell_pair' ? load / 2 : load) };
}

export const rowIdOf = (day: YearDay, liftId: string): string => `${day.dayId}/${liftId}`;

/** Every row in the year that asks, by lift. */
export function unsaidRows({ blocks, given }: Year): Record<string, string[]> {
  const unsaid: Record<string, string[]> = {};
  const days = blocks.flatMap(({ weeks }) => weeks.flatMap((week) => week.days));
  for (const day of days) {
    for (const row of day.rows) {
      const rowId = rowIdOf(day, row.liftId);
      if (oldLoad(row, rowId, given)?.kind === 'unclear') (unsaid[row.liftId] ??= []).push(rowId);
    }
  }
  return unsaid;
}

const GONE = { why: because('not_in_plan', 'That is no longer in your plan.') };

export function giveBasis({ kind, rowIds, basis }: BasisAnswer, year: Year) {
  const said = year.given.saidBasis ?? {};
  const asking = new Set(Object.values(unsaidRows(year)).flat());
  const isMeant = (id: string): boolean =>
    kind === 'say_basis' ? asking.has(id) : said[id] === basis;
  const changed = rowIds.filter(isMeant);
  if (changed.length === 0) return GONE;
  const rest = Object.entries(said).filter(([id]) => !changed.includes(id));
  const added = kind === 'say_basis' ? changed.map((id) => [id, basis] as const) : [];
  return { saidBasis: Object.fromEntries([...rest, ...added]) };
}
