// What one offered change says: from, to and what it is about. Each kind of change has its own
// words, and a name or number the plan does not hold is said to be not known.

import type { KnownLoad, PlannedWeight, WeekChange } from '../../../src/coaching/types';
import { dayDate } from '../../../src/ui/planner/dates';
import { loadText } from '../../../src/ui/planner/load-words';
import { MUSCLE_WORDS } from '../../../src/ui/planner/muscle-words';
import type {
  LoadReading,
  OfferedChange,
  PlanLoad,
  UnclearLoad,
} from '../../../src/ui/planner/types';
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
function fromLoad(
  from: PlannedWeight | null,
  change: ChangeOf<'load'>,
  asks: UnclearLoad['asks'],
): string {
  if (from === null) return 'no weight set';
  if (from.scale === null) return loadText({ kind: 'unclear', lbs: from.lbs, asks });
  return from.scale === change.to.scale ? String(from.lbs) : `${from.lbs} lb on another setup`;
}

/** The rule's load has a scale only, so what the number counts comes from beside it. */
function toLoad({ lbs, scale }: KnownLoad, reads: LoadReading | null): string {
  if (reads === null) return loadText({ kind: 'unclear', lbs, asks: 'each_or_total' });
  return loadText({ kind: 'chosen', lbs, scale, reads } as PlanLoad);
}

const EASY_WORDS = {
  session: 'One easy workout',
  half_week: 'Half the week easy',
  week: 'An easy week',
} as const;

function easyWords({ scope, muscles }: ChangeOf<'easy'>): ChangeWords {
  const names = muscles.map((muscle) => MUSCLE_WORDS[muscle]).join(', ');
  return { title: names === '' ? 'Whole body' : names, from: null, to: EASY_WORDS[scope] };
}

type ChangedDay = OfferedChange['day'];
const dayName = (day: ChangedDay): string => day?.name ?? `Workout ${NOT_KNOWN}`;
const dayOn = (day: ChangedDay): string => (day?.on ? dayDate(day.on) : `Day ${NOT_KNOWN}`);

export function changeWords({ change, lift, swapTo, day, reads }: OfferedChange): ChangeWords {
  const title = lift?.name ?? `Lift ${NOT_KNOWN}`;
  switch (change.kind) {
    case 'load': {
      const asks = lift?.freeWeight === 'dumbbell' ? 'each_or_pair' : 'each_or_total';
      return { title, from: fromLoad(change.from, change, asks), to: toLoad(change.to, reads) };
    }
    case 'sets':
      return { title, from: String(change.from), to: count(change.to, 'set') };
    case 'reps':
      return { title, from: String(change.from), to: count(change.to, 'rep') };
    case 'swap':
      return {
        title,
        from: 'Swap',
        to: `${swapTo?.name ?? `a lift ${NOT_KNOWN}`}, ${swapLoad(change, reads)}`,
      };
    case 'easy':
      return easyWords(change);
    case 'move_day':
      return { title: dayName(day), from: dayOn(day), to: dayDate(change.to) };
    case 'drop_day':
      return { title: dayName(day), from: null, to: 'Leave it out' };
  }
}

function swapLoad({ load }: ChangeOf<'swap'>, reads: LoadReading | null): string {
  return load.kind === 'known' ? toLoad(load, reads) : loadText(load);
}
