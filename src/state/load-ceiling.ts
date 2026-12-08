// The lifter's own load limit (VW-1052), checked before every device write that
// sets load.
//
// Weight is accepted anywhere in the device's 5 to 200 lb range, so a misheard
// or invented number would otherwise reach a motor someone is holding. The
// limit comes only from `VMCP_LOAD_LIMIT_LBS`, read once at startup
// (`config.ts`): no tool, voice command or dashboard action can change it.
// Unset, there is no limit and nothing here refuses. An over-limit request is refused before anything is written, never clamped. A
// settings write that only lowers load is never refused, so a lifter can always
// lighten a load that is already over; guided load, which engages the cable,
// always is. The limit is per unit: two units on one bar can total twice it.
// It does not cover isometric or isokinetic effort, which follows how hard the
// lifter pulls rather than any setting here (up to 400 lb per unit isometric).
//
// Which number is checked: the combined peak. Chains and eccentric overload are
// modifiers layered on the base weight, and the direction of the chains ramp is
// unsettled, so the safe reading is that both can add to it at the same point
// of a rep: peak = weight + chains (as the firmware caps them, at most the
// weight) + any positive eccentric overload. Band max force and the isokinetic
// eccentric weights belong to modes that do not use the base weight, so each is
// checked on its own.

import type { DeviceSnapshot } from './live-state.js';
import { UserFacingError } from '../user-facing-error.js';

export const LOAD_LIMIT_ENV = 'VMCP_LOAD_LIMIT_LBS';

export const LOAD_LIMIT_ERROR_CODE = 'LOAD_LIMIT_EXCEEDED';

/**
 * Stand-in for a base weight the device has not reported: its own settable
 * ceiling, so an unknown weight makes a refusal more likely, never less.
 */
const UNKNOWN_BASE_WEIGHT_LBS = 200;

/** The load settings a write would leave on the device. Absent means "unchanged". */
export interface LoadSettings {
  readonly weightLbs?: number | undefined;
  readonly chainsLbs?: number | undefined;
  readonly eccentricLbs?: number | undefined;
}

/** A load a write would put on the cable, with the words a refusal uses for it. */
export interface LoadPeak {
  readonly peakLbs: number;
  readonly description: string;
}

type LoadFields = Pick<DeviceSnapshot, 'weightLbs' | 'chainSettingLbs' | 'eccentricPercentTenths'>;

/** The settings the device last reported. The eccentric field is pounds in tenths. */
export function settingsFromSnapshot(device: LoadFields): LoadSettings {
  return {
    weightLbs: device.weightLbs,
    chainsLbs: device.chainSettingLbs,
    eccentricLbs:
      device.eccentricPercentTenths === undefined ? undefined : device.eccentricPercentTenths / 10,
  };
}

/** Peak of base weight, chains and positive eccentric overload together. */
export function combinedPeak(settings: LoadSettings): LoadPeak {
  const weight = settings.weightLbs ?? UNKNOWN_BASE_WEIGHT_LBS;
  const chains = Math.min(Math.max(settings.chainsLbs ?? 0, 0), weight);
  const eccentric = Math.max(settings.eccentricLbs ?? 0, 0);
  const weightWords =
    settings.weightLbs === undefined
      ? `${weight} lb weight (not yet reported, so the device maximum is assumed)`
      : `${weight} lb weight`;
  const parts = [weightWords];
  if (chains > 0) parts.push(`${chains} lb chains`);
  if (eccentric > 0) parts.push(`${eccentric} lb eccentric overload`);
  const peakLbs = weight + chains + eccentric;
  if (parts.length === 1) return { peakLbs, description: `a ${weightWords}` };
  return { peakLbs, description: `a combined peak of ${peakLbs} lb (${parts.join(' + ')})` };
}

/** Where a load ceiling can come from. Each source is optional; unset means it sets none. */
export interface LoadCeilingSources {
  /** `VMCP_LOAD_LIMIT_LBS`, the lifter's own limit. */
  readonly lifterLimitLbs: number | undefined;
}

/**
 * The ceiling every load check uses: the lowest of the sources that are set,
 * or undefined (no limit) when none is. The one place a further source joins.
 */
export function loadCeilingLbs(sources: LoadCeilingSources): number | undefined {
  const set = [sources.lifterLimitLbs].filter((lbs): lbs is number => lbs !== undefined);
  return set.length === 0 ? undefined : Math.min(...set);
}

/** The refusal for a load over the limit, or null. No limit refuses nothing. */
export function loadLimitRefusal(limit: number | undefined, peak: LoadPeak): string | null {
  if (limit === undefined || peak.peakLbs <= limit) return null;
  return (
    `Refused: ${peak.description} is over the load limit of ${limit} lb. Nothing was ` +
    `written. The lifter sets the limit with ${LOAD_LIMIT_ENV} when the server starts, ` +
    'and no tool can raise it; choose a load at or under the limit.'
  );
}

/** Throws a `LOAD_LIMIT_EXCEEDED` error when `peak` is over the limit. */
export function assertWithinLoadLimit(limitLbs: number | undefined, peak: LoadPeak): void {
  const refusal = loadLimitRefusal(limitLbs, peak);
  if (refusal === null) return;
  const err = new UserFacingError(refusal) as UserFacingError & { code: string };
  err.code = LOAD_LIMIT_ERROR_CODE;
  throw err;
}

/**
 * Check a settings write (weight, chains, eccentric; one setter or a cascade)
 * against what the unit holds now.
 *
 * A write that raises none of the three is never refused, even when the unit
 * still ends over the limit: refusing it would block the lifter lightening a
 * load set on the unit itself. A write that raises any one is checked at its
 * worst point on the way: each setting at the higher of its current and
 * requested value, because a cascade writes its settings concurrently and can
 * pass through that mix before it settles. Comparing settings one by one, not
 * peaks, keeps a swap of chains for weight at the same over-limit peak refused.
 */
export function assertLoadChangeWithinLimit(
  limitLbs: number | undefined,
  device: LoadFields,
  change: LoadSettings,
): void {
  const current = settingsFromSnapshot(device);
  if (!raisesAnySetting(current, change)) return;
  assertWithinLoadLimit(limitLbs, combinedPeak(worstOnTheWay(current, change)));
}

/**
 * Check a write that engages load on the cable (guided load): the resulting
 * peak must be at or under the limit, whatever the unit held before.
 */
export function assertEngagedLoadWithinLimit(
  limitLbs: number | undefined,
  device: LoadFields,
  change: LoadSettings,
): void {
  const current = settingsFromSnapshot(device);
  const next: LoadSettings = {
    weightLbs: change.weightLbs ?? current.weightLbs,
    chainsLbs: change.chainsLbs ?? current.chainsLbs,
    eccentricLbs: change.eccentricLbs ?? current.eccentricLbs,
  };
  assertWithinLoadLimit(limitLbs, combinedPeak(next));
}

/**
 * True when the write asks for more of any setting than the unit holds. An
 * unreported weight counts as raised, since nothing shows the request is
 * lower; unreported chains or eccentric count as none, so only a positive
 * request raises them. An assisted (negative) eccentric never adds load.
 */
function raisesAnySetting(current: LoadSettings, change: LoadSettings): boolean {
  const weightRaised =
    change.weightLbs !== undefined &&
    (current.weightLbs === undefined || change.weightLbs > current.weightLbs);
  const chainsRaised =
    change.chainsLbs !== undefined && change.chainsLbs > (current.chainsLbs ?? 0);
  const eccentricRaised =
    change.eccentricLbs !== undefined &&
    Math.max(change.eccentricLbs, 0) > Math.max(current.eccentricLbs ?? 0, 0);
  return weightRaised || chainsRaised || eccentricRaised;
}

/**
 * Each setting at the higher of its current and requested value. A written
 * setting whose current value is unreported takes the requested one; an
 * unwritten one keeps its current value, so an unreported weight still counts
 * as the device maximum.
 */
function worstOnTheWay(current: LoadSettings, change: LoadSettings): LoadSettings {
  const higher = (now: number | undefined, requested: number | undefined) =>
    requested === undefined ? now : Math.max(now ?? requested, requested);
  return {
    weightLbs: higher(current.weightLbs, change.weightLbs),
    chainsLbs: higher(current.chainsLbs, change.chainsLbs),
    eccentricLbs: higher(current.eccentricLbs, change.eccentricLbs),
  };
}

/**
 * Check a setting that is the whole load of its mode, such as band max force.
 * The unit does not report these settings back, so a lower request cannot be
 * told from a higher one and every request over the limit is refused.
 */
export function assertSettingWithinLimit(
  limitLbs: number | undefined,
  lbs: number,
  settingName: string,
): void {
  assertWithinLoadLimit(limitLbs, { peakLbs: lbs, description: `a ${lbs} lb ${settingName}` });
}
