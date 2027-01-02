// The one way a planner screen reads the plan and sends an answer (VW-1298). A made-up year stands
// behind it today and the store will later; `__tests__/planner-source-contract.ts` holds both to
// the same behaviour.

import type { AnswerResult, PlannerAnswer, PlannerQuery, PlannerRead, ViewOf } from './types.js';

export interface PlannerSource {
  /** Rejects only when the plan cannot be read at all. */
  read<Q extends PlannerQuery>(query: Q): Promise<PlannerRead<ViewOf<Q>>>;
  /** Calls back after anything a view could show has changed. Returns the way to stop. */
  subscribe(onChange: () => void): () => void;
  /**
   * Saves one answer. Never rejects. `answerId` is new for each tap: the same id twice counts
   * once, so a screen that lost the reply can ask again and not log a set twice.
   */
  answer(answer: PlannerAnswer, answerId: string): Promise<AnswerResult>;
}
