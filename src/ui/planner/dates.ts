// Calendar days as 'YYYY-MM-DD'. Worked out in UTC, so no time zone can move a day.

const DAY_MS = 86_400_000;
const WEEKDAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;
const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

const at = (day: string): Date => new Date(`${day}T00:00:00Z`);

export const addDays = (day: string, n: number): string =>
  new Date(at(day).getTime() + n * DAY_MS).toISOString().slice(0, 10);

export const daysBetween = (from: string, to: string): number =>
  Math.round((at(to).getTime() - at(from).getTime()) / DAY_MS);

/** Monday is 0. */
export const weekdayIndex = (day: string): number => (at(day).getUTCDay() + 6) % 7;

export const mondayOf = (day: string): string => addDays(day, -weekdayIndex(day));

export const weekdayName = (day: string): (typeof WEEKDAYS)[number] => WEEKDAYS[weekdayIndex(day)]!;

/** `Jan 11`. */
export const shortDate = (day: string): string =>
  `${MONTHS[at(day).getUTCMonth()]} ${at(day).getUTCDate()}`;

/** `Mon, Jan 11`. */
export const dayDate = (day: string): string =>
  `${weekdayName(day).slice(0, 3)}, ${shortDate(day)}`;
