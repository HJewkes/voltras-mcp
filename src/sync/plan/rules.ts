import { type DocumentRules } from '../engine/rules.js';
import { choosePlan, keepForgottenRows, mergePlans } from './choice.js';
import { deletedPlanKeys, livePlanKeys, PLAN_DOCUMENT, type PlanBody } from './schema.js';

/** Plans, for the sync engine. */
export const PLAN_RULES: DocumentRules<PlanBody> = {
  type: PLAN_DOCUMENT,
  merge: mergePlans,
  choose: choosePlan,
  keepForgotten: keepForgottenRows,
  ownedIds: livePlanKeys,
  deletedIds: deletedPlanKeys,
  // A row never goes from one program to another. A document that claims another's stays parked.
  moves: null,
};
