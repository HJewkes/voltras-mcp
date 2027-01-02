// What one offered change says: from, to and what it is about. Each kind of change has its own
// words, and a name or number the plan does not hold is said to be not known.

import type { KnownLoad, PlannedWeight, WeekChange } from '../../../src/coaching/types';
import { dayDate } from '../../../src/ui/planner/dates';
import { loadText } from '../../../src/ui/planner/load-words';
import type { LoadReading, OfferedChange, PlanLoad } from '../../../src/ui/planner/types';
import { count } from './words';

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
  if (from.scale === null) return loadText({ kind: 'unclear', lbs: from.lbs });
  return from.scale === change.to.scale ? String(from.lbs) : `${from.lbs} lb on another setup`;
}

/** The rule's load has a scale only, so what the number counts comes from beside it. */
function toLoad({ lbs, scale }: KnownLoad, reads: LoadReading | null): string {
  if (reads === null) return loadText({ kind: 'unclear', lbs });
  return loadText({ kind: 'chosen', lbs, scale, reads } as PlanLoad);
}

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
      return { title, from: fromLoad(change.from, change), to: toLoad(change.to, reads) };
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
  return load.kind === 'known' ? toLoad(load, reads) : loadText(load);
}
