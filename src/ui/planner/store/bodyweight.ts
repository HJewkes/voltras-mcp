// Bodyweight as the screens show it (VW-1298). Which reading counts for a day is the weight page's
// rule (`daily-weight.ts`).

import { addDays, mondayOf } from '../../../plan/block-calendar.js';
import { countedReadings } from '../../../dashboard/read-models/weight-series.js';
import { LOCAL_USER_ID } from '../../../store/types.js';
import type { BodyweightNow, BodyweightView, WeighIn } from '../types.js';
import type { Reads } from './reads.js';

export async function readWeighIns({ store, today }: Reads): Promise<WeighIn[]> {
  const rows = await store.listBodyMetrics(LOCAL_USER_ID);
  return countedReadings(rows, today).map(({ on, lbs }) => ({ on, lbs }));
}

export async function readBodyweight(reads: Reads): Promise<BodyweightNow> {
  return bodyweightNow(await readWeighIns(reads), reads.today);
}

export function bodyweightNow(days: readonly WeighIn[], today: string): BodyweightNow {
  const last = days.at(-1) ?? null;
  return {
    today: last?.on === today ? last : null,
    last,
    weekAverageLbs: average(days.filter(({ on }) => on >= mondayOf(today))),
  };
}

const tenth = (lbs: number): number => Math.round(lbs * 10) / 10;

function average(days: readonly WeighIn[]): number | null {
  const sum = days.reduce((total, { lbs }) => total + lbs, 0);
  return days.length === 0 ? null : tenth(sum / days.length);
}

/** Every week from the first weigh-in to this one. */
export function weighedWeeks(days: readonly WeighIn[], today: string): BodyweightView['weeks'] {
  const byWeek = new Map<string, WeighIn[]>();
  for (const day of days) {
    const monday = mondayOf(day.on);
    byWeek.set(monday, [...(byWeek.get(monday) ?? []), day]);
  }
  const weeks: { startsOn: string; averageLbs: number | null }[] = [];
  const first = days[0]?.on ?? '9999-12-31';
  for (let on = mondayOf(first); on <= mondayOf(today); on = addDays(on, 7)) {
    weeks.push({ startsOn: on, averageLbs: average(byWeek.get(on) ?? []) });
  }
  return weeks;
}

export function changeOver(weeks: BodyweightView['weeks']): BodyweightView['change'] {
  const weighed = weeks.flatMap(({ startsOn, averageLbs }) =>
    averageLbs === null ? [] : [{ startsOn, averageLbs }],
  );
  const [first, last] = [weighed[0], weighed.at(-1)];
  if (first === undefined || last === undefined || weighed.length < 2) return null;
  return { byLbs: tenth(last.averageLbs - first.averageLbs), since: first.startsOn };
}
