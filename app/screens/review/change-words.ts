// What one offered change says: from, to and what it is about. Each kind of change has its own
// words, and a name or number the plan does not hold is said to be not known.

import type { PlannedWeight, WeekChange } from '../../../src/coaching/types';
import { dayDate } from '../../../src/ui/planner/dates';
import type { LoadReading, OfferedChange } from '../../../src/ui/planner/types';
import { count, loadWords, UNIT_WORDS } from './words';

export interface ChangeWords {
  readonly title: string;
  /** `null`: there is no "from" to show, as when a day is dropped. */
  readonly from: string | null;
  readonly to: string;
}

type ChangeOf<K extends WeekChange['kind']> = Extract<WeekChange, { kind: K }>;
const NOT_KNOWN = 'not known';

/** The unit is said once, after the new load, unless the old number counts something else. */
function fromLoad(from: PlannedWeight | null, change: ChangeOf<'load'>): string {
  if (from === null) return 'no weight set';
  if (from.scale === null) return `${from.lbs} lb, unit or total not known`;
  return from.scale === change.to.scale ? String(from.lbs) : `${from.lbs} lb on another setup`;
}

const toLoad = (lbs: number, reads: LoadReading | null): string =>
  reads === null ? `${lbs} lb, unit or total not known` : `${lbs} ${UNIT_WORDS[reads]}`;

const EASY_WORDS = {
  session: 'One easy workout',
  half_week: 'Half the week easy',
  week: 'An easy week',
} as const;

function easyWords({ scope, muscles }: ChangeOf<'easy'>): ChangeWords {
  const names = muscles.map((muscle) => muscle.replaceAll('_', ' ')).join(', ');
  return { title: names === '' ? 'Whole body' : names, from: null, to: EASY_WORDS[scope] };
}

export function changeWords({ change, lift, reads }: OfferedChange): ChangeWords {
  const title = lift?.name ?? `Lift ${NOT_KNOWN}`;
  switch (change.kind) {
    case 'load':
      return { title, from: fromLoad(change.from, change), to: toLoad(change.to.lbs, reads) };
    case 'sets':
      return { title, from: String(change.from), to: count(change.to, 'set') };
    case 'reps':
      return { title, from: String(change.from), to: count(change.to, 'rep') };
    case 'swap':
      return { title, from: null, to: `Swap for another lift, ${swapLoad(change, reads)}` };
    case 'easy':
      return easyWords(change);
    case 'move_day':
      return { title: 'Move a workout', from: null, to: dayDate(change.to) };
    case 'drop_day':
      return { title: 'Missed workout', from: null, to: 'Leave it out' };
  }
}

function swapLoad({ load }: ChangeOf<'swap'>, reads: LoadReading | null): string {
  return load.kind === 'known' ? toLoad(load.lbs, reads) : loadWords(load);
}
