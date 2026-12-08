// The lifter's own load limit (VW-1052), checked before every device write that
// sets load.
//
// Weight is accepted anywhere in the device's 5 to 200 lb range, so a misheard
// or invented number would otherwise reach a motor someone is holding. The
// limit comes only from `VMCP_LOAD_LIMIT_LBS`, read once at startup
// (`config.ts`): no tool, voice command or dashboard action can change it. An
// over-limit request is refused before anything is written, never clamped.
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

/**
 * The limit when `VMCP_LOAD_LIMIT_LBS` is unset. Not yet chosen by the owner
 * (VW-1052): 100 lb is the recommended starting point, kept here so changing
 * it is one line.
 */
export const DEFAULT_LOAD_LIMIT_LBS = 100;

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

/**
 * The refusal for a load over the limit, or null. A missing limit is read as
 * the default, so a config built without one still refuses.
 */
export function loadLimitRefusal(limitLbs: number | undefined, peak: LoadPeak): string | null {
  const limit = limitLbs ?? DEFAULT_LOAD_LIMIT_LBS;
  if (peak.peakLbs <= limit) return null;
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

/** Check a write that changes weight, chains or eccentric against what the device holds now. */
export function assertCombinedLoadWithinLimit(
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

/** Check a setting that is the whole load of its mode, such as band max force. */
export function assertSettingWithinLimit(
  limitLbs: number | undefined,
  lbs: number,
  settingName: string,
): void {
  assertWithinLoadLimit(limitLbs, { peakLbs: lbs, description: `a ${lbs} lb ${settingName}` });
}
