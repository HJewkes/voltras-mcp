// Bodyweight as the screens show it (VW-1298). Which reading counts for a day is the weight page's
// rule (`daily-weight.ts`).

import { mondayOf } from '../../../plan/block-calendar.js';
import { countedReadings } from '../../../dashboard/read-models/weight-series.js';
import { LOCAL_USER_ID } from '../../../store/types.js';
import type { BodyweightNow, WeighIn } from '../types.js';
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
  const week = days.filter(({ on }) => on >= mondayOf(today));
  const sum = week.reduce((total, { lbs }) => total + lbs, 0);
  return {
    today: last?.on === today ? last : null,
    last,
    weekAverageLbs: week.length === 0 ? null : Math.round((sum / week.length) * 10) / 10,
  };
}
