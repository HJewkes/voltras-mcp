// What the simulator drives. A rule is given the coach's input and nothing else.

import type {
  BlockDraftInput,
  DraftResult,
  RolloverInput,
  RolloverResult,
  WeekInput,
  WeekProposal,
} from '../../types.js';

export interface CoachRules {
  draftBlock(input: BlockDraftInput): DraftResult;
  proposeWeekChanges(input: WeekInput): WeekProposal;
  /** Without it, every block is drafted as if it were the first. */
  rollOverBlock?(input: RolloverInput): RolloverResult;
}
