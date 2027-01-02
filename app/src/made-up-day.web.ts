import { MADE_UP_DAYS, type MadeUpDay } from '../../src/ui/planner/made-up/year';

/** `?day=end` opens the made-up year on that day in a browser. */
export function madeUpDay(): MadeUpDay {
  const asked = new URLSearchParams(window.location.search).get('day') ?? '';
  return Object.hasOwn(MADE_UP_DAYS, asked) ? (asked as MadeUpDay) : 'workout';
}
