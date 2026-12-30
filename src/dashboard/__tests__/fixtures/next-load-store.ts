// The reads behind a next load (VW-1212), for a fake store whose lifter is on no return rule.

import type { NextLoadStore } from '../../../tools/plan-tools.js';

export const NO_RETURN_RULES: Omit<NextLoadStore, 'getSession' | 'getSetsForSession'> = {
  getSetsInBilateralGroup: async () => [],
  getMostRecentSessionIdForExercise: async () => null,
  getDietPhaseCovering: async () => undefined,
  getSelfReportsForUser: async () => [],
  getTrainingProfile: async () => undefined,
  listOwnerWorkingLoads: async () => [],
  listTrainingDayInstants: async () => [],
};
