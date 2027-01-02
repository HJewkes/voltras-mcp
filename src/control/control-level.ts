import { DASHBOARD_CONTROL_LEVELS, type DashboardControlLevel } from '../config.js';

/** Whether `level` switches on what `needed` names. Each level includes the ones before it. */
export function controlIncludes(
  level: DashboardControlLevel,
  needed: Exclude<DashboardControlLevel, 'off'>,
): boolean {
  return DASHBOARD_CONTROL_LEVELS.indexOf(level) >= DASHBOARD_CONTROL_LEVELS.indexOf(needed);
}
