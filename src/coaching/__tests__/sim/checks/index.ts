// The nine "must hold" checks (VW-1300, section 10). A later slice calls `checkDraft` on a block its
// rule drafted, `checkWeek` on the changes its rule proposed, and `checkSameAnswer` on the rule.

import { checkAllowedLifts, checkAllowedSwaps } from './allowed-lifts.js';
import { checkCeilings } from './ceilings.js';
import { checkChangeMixes } from './change-mixes.js';
import type { DraftCase, Finding, WeekCase } from './finding.js';
import { checkDraftHistory, checkWeekHistory } from './history-behind-numbers.js';
import { checkDraftLoadCaps, checkWeekLoadCaps } from './load-caps.js';
import { checkPlanWarnings } from './plan-warnings.js';
import { checkDraftReasons, checkWeekReasons } from './reasons.js';
import { checkDraftReturnPace, checkWeekReturnPace } from './return-pace.js';

export type { CheckNumber, DraftCase, Finding, WeekCase } from './finding.js';
export { askTwice, checkSameAnswer } from './same-answer.js';

const DRAFT_CHECKS: readonly ((draftCase: DraftCase) => Finding[])[] = [
  checkPlanWarnings,
  checkCeilings,
  checkDraftLoadCaps,
  checkAllowedLifts,
  checkDraftHistory,
  checkDraftReasons,
  checkDraftReturnPace,
];

const WEEK_CHECKS: readonly ((weekCase: WeekCase) => Finding[])[] = [
  checkWeekLoadCaps,
  checkAllowedSwaps,
  checkWeekHistory,
  checkChangeMixes,
  checkWeekReasons,
  checkWeekReturnPace,
];

export const checkDraft = (draftCase: DraftCase): Finding[] =>
  DRAFT_CHECKS.flatMap((check) => check(draftCase));

export const checkWeek = (weekCase: WeekCase): Finding[] =>
  WEEK_CHECKS.flatMap((check) => check(weekCase));
