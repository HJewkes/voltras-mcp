// The dates a schedule row covers. Apart from `block-calendar.ts` because the phone app reads it too,
// and must not reach the store's types. Dates are local 'YYYY-MM-DD'; the arithmetic runs in UTC, so
// a date never depends on the process timezone.

const DAY_MS = 24 * 60 * 60 * 1000;

/** What of a schedule row says which dates it covers. */
export interface ScheduleSpan {
  startsOn?: string;
  weeksCount: number;
  skips: readonly { mode: 'hold' | 'extend' }[];
}

export function utcDate(date: string): Date {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

export function addDays(date: string, days: number): string {
  return new Date(utcDate(date).getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

/** Calendar weeks the row spans: its plan length plus one off week per extend. */
export function calendarWeekCount(row: Omit<ScheduleSpan, 'startsOn'>): number {
  return row.weeksCount + row.skips.filter((skip) => skip.mode === 'extend').length;
}

/** The row's first and last local dates, or `null` for a cleared row. */
export function scheduleRange(row: ScheduleSpan): { startsOn: string; endsOn: string } | null {
  if (row.startsOn === undefined) return null;
  return { startsOn: row.startsOn, endsOn: addDays(row.startsOn, 7 * calendarWeekCount(row) - 1) };
}
