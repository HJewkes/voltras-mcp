// The shape every check reports in, and what a check is given. Later slices build these two cases
// from their own output; nothing here knows about the simulator.

import type { Tier, TierConfidence } from '../../../../profile/tier.js';
import type {
  BlockDraft,
  BlockDraftInput,
  Load,
  ScaledLbs,
  WeekInput,
  WeekProposal,
} from '../../../types.js';
import type { MovementLookup } from '../lift-facts.js';

/** Numbered as the plan's "must hold" list numbers them. */
export type CheckNumber = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

export interface Finding {
  readonly check: CheckNumber;
  /** Where in the plan, such as `week 2 Monday cable-row`. */
  readonly where: string;
  readonly text: string;
}

export interface DraftCase {
  readonly input: BlockDraftInput;
  readonly draft: BlockDraft;
  readonly movementOf: MovementLookup;
}

export interface WeekCase {
  readonly input: WeekInput;
  readonly proposal: WeekProposal;
  readonly movementOf: MovementLookup;
}

export interface TierRead {
  readonly tier: Tier;
  readonly confidence: TierConfidence;
}

export type NumberedLoad = Extract<Load, ScaledLbs>;

export const hasNumber = (load: Load): load is NumberedLoad =>
  load.kind === 'known' || load.kind === 'projected';
