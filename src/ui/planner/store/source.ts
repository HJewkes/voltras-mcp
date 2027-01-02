// The planner source that reads the real store (VW-1298). It imports nothing that only Node has:
// the phone runs it on its own database.

import type { PlannerSource } from '../source.js';
import type { PlannerQuery, PlannerRead, PlannerViews, ViewOf } from '../types.js';
import { readBlock, readProgram, readWorkout } from './program.js';
import {
  readBodyweightPage,
  readCalendar,
  readGoalsPage,
  readLift,
  readMuscles,
  readPastWorkout,
  readProgress,
  readRecords,
} from './progress.js';
import { openReads, type PlannerDeps, type Reads } from './reads.js';
import { readToday } from './today.js';

export type { PlannerDeps } from './reads.js';

const NOT_YET = {
  outcome: 'refused',
  why: { code: 'not_saved_yet', text: 'This cannot be saved yet.', numbers: [] },
} as const;

/** Pages about everything ever done. */
const WHOLE_LOG: readonly PlannerQuery['page'][] = [
  'progress',
  'calendar',
  'past_workout',
  'records',
  'lift',
  'goals',
];

function readPage(reads: Reads, query: PlannerQuery): Promise<PlannerRead<unknown>> {
  switch (query.page) {
    case 'today':
      return readToday(reads);
    case 'program':
      return readProgram(reads);
    case 'block':
      return readBlock(reads, query.blockId);
    case 'workout':
      return readWorkout(reads, query.dayId);
    case 'progress':
      return readProgress(reads);
    case 'calendar':
      return readCalendar(reads);
    case 'past_workout':
      return readPastWorkout(reads, query.sessionId);
    case 'records':
      return readRecords(reads);
    case 'lift':
      return readLift(reads, query.exerciseId);
    case 'muscles':
      return readMuscles(reads);
    case 'goals':
      return readGoalsPage(reads);
    case 'bodyweight':
      return readBodyweightPage(reads);
    default:
      return Promise.resolve({ kind: 'none' });
  }
}

export function createStoreSource(deps: PlannerDeps): PlannerSource {
  return {
    read: <Q extends PlannerQuery>(query: Q) =>
      readPage(openReads(deps, WHOLE_LOG.includes(query.page)), query) as Promise<
        PlannerRead<PlannerViews[Q['page']]>
      > as Promise<PlannerRead<ViewOf<Q>>>,
    // Nothing is written through this source yet, so nothing changes behind a screen.
    subscribe: () => () => undefined,
    answer: () => Promise.resolve(NOT_YET),
  };
}
