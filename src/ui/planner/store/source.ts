// The planner source that reads the real store (VW-1298). It imports nothing that only Node has:
// the phone runs it on its own database.

import type { PlannerSource } from '../source.js';
import type { PlannerQuery, PlannerRead, PlannerViews, ViewOf } from '../types.js';
import { readBlock, readProgram, readWorkout } from './program.js';
import { openReads, type PlannerDeps, type Reads } from './reads.js';
import { readToday } from './today.js';

export type { PlannerDeps } from './reads.js';

const NOT_YET = {
  outcome: 'refused',
  why: { code: 'not_saved_yet', text: 'This cannot be saved yet.', numbers: [] },
} as const;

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
    default:
      return Promise.resolve({ kind: 'none' });
  }
}

export function createStoreSource(deps: PlannerDeps): PlannerSource {
  return {
    read: <Q extends PlannerQuery>(query: Q) =>
      readPage(openReads(deps), query) as Promise<PlannerRead<PlannerViews[Q['page']]>> as Promise<
        PlannerRead<ViewOf<Q>>
      >,
    // Nothing is written through this source yet, so nothing changes behind a screen.
    subscribe: () => () => undefined,
    answer: () => Promise.resolve(NOT_YET),
  };
}
