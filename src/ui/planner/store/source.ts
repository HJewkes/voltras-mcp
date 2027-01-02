// The planner source that reads the real store (VW-1298). It imports nothing that only Node has:
// the phone runs it on its own database.

import type { PlannerSource } from '../source.js';
import type { AnswerResult, PlannerAnswer, PlannerQuery, PlannerRead, ViewOf } from '../types.js';
import { saveAnswer } from './answers.js';
import { readBuild } from './build.js';
import { markOf, readBlockEnd, readNextBlock } from './next-block.js';
import { readDraft } from './open-draft.js';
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
import { readOnce } from './read-once.js';
import { openReads, type PlannerDeps, type Reads } from './reads.js';
import { readReviewPage } from './review.js';
import { readToday, readTodaysReview } from './today.js';

export type { PlannerDeps } from './reads.js';

/** Pages about everything ever done. */
const WHOLE_LOG: readonly PlannerQuery['page'][] = [
  'progress',
  'calendar',
  'past_workout',
  'records',
  'lift',
  'goals',
];
/** Pages that only look back. The coach decides nothing from them. */
const LOOKS_BACK: readonly PlannerQuery['page'][] = [...WHOLE_LOG, 'muscles'];

function readPage(reads: Reads, query: PlannerQuery): Promise<PlannerRead<unknown>> {
  switch (query.page) {
    case 'today':
      return readToday(reads);
    case 'today_review':
      return readTodaysReview(reads);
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
    case 'build':
      return readBuild(reads);
    case 'draft':
      return readDraft(reads);
    case 'week_review':
      return readReviewPage(reads);
    case 'block_end':
      return readBlockEnd(reads);
    case 'next_block':
      return readNextBlock(reads);
  }
}

/** Lets everything asked for at the same moment go first: this one is slow, and can come late. */
const afterTheRest = (): Promise<void> => new Promise((resolve) => void setTimeout(resolve, 0));

class StoreSource implements PlannerSource {
  private readonly listeners = new Set<() => void>();
  private last: Promise<unknown> = Promise.resolve();
  /** The next block as it was last shown. Null: this app has not shown one. */
  private shown: string | null = null;

  constructor(private readonly deps: PlannerDeps) {}

  async read<Q extends PlannerQuery>(query: Q): Promise<PlannerRead<ViewOf<Q>>> {
    if (query.page === 'today_review') await afterTheRest();
    return this.inTurn(async () => {
      const deps = { ...this.deps, store: readOnce(this.deps.store) };
      const kind = deps.isPractice && LOOKS_BACK.includes(query.page) ? 'any' : 'training';
      const reads = openReads(deps, WHOLE_LOG.includes(query.page), kind);
      if (query.page !== 'next_block') {
        // `readPage` answers each page with its own view; the switch cannot carry that back to `Q`.
        return (await readPage(reads, query)) as PlannerRead<ViewOf<Q>>;
      }
      const next = await readNextBlock(reads);
      this.shown = next.kind === 'found' ? markOf(next.view) : null;
      return next as PlannerRead<ViewOf<Q>>;
    });
  }

  subscribe(onChange: () => void): () => void {
    const listener = (): void => onChange();
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  async answer(answer: PlannerAnswer, answerId: string): Promise<AnswerResult> {
    const { result, isNew } = await this.inTurn(() =>
      saveAnswer(this.deps, answer, answerId, this.shown),
    );
    if (isNew) {
      // What was shown was this answer's to change, and the screen reads it again now.
      this.shown = null;
      for (const listener of [...this.listeners]) listener();
    }
    return result;
  }

  /** The store refuses other work on its connection while an answer's transaction is open. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.last.then(work);
    this.last = mine.catch(() => undefined);
    return mine;
  }
}

export const createStoreSource = (deps: PlannerDeps): PlannerSource => new StoreSource(deps);
