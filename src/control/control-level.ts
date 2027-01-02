import type { DashboardControlLevel } from '../config.js';

const RANK: Readonly<Record<DashboardControlLevel, number>> = {
  off: 0,
  release: 1,
  workout: 2,
  load: 3,
};

/** Whether `level` switches on what `needed` names. Each level includes the ones before it. */
export function controlIncludes(
  level: DashboardControlLevel,
  needed: Exclude<DashboardControlLevel, 'off'>,
): boolean {
  return RANK[level] >= RANK[needed];
}
