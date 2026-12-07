// Gate a mode-driven anchor load against the configured mount pull-out
// rating (VW-274).
//
// No wall/rack anchor rating is published by Beyond Power for any mount, and
// isometric mode alone can put ~2x the nominal 200 lb working ceiling on a
// single anchor (400 lb per unit measuring peak force), while eccentric
// overload is "configurable up to unlimited" — so the anchor, not the cable
// or the motor, is the unbounded risk. `VMCP_MOUNT_RATING_LBS` (`config.ts`)
// is the caller's own measured/published rating; UNSET means UNKNOWN, never
// "no limit", so the unconfigured case is a warning, not a green light.

/** What checking a mode-driven peak against the configured rating decided. */
export interface MountLoadVerdict {
  /** True when the peak exceeds a CONFIGURED rating. The caller must refuse. */
  refused: boolean;
  /** Present only when `refused`; names the mode-driven peak, not a displayed weight. */
  refusalMessage?: string;
  /** Present only when no rating is configured — never alongside a refusal. */
  warning?: string;
}

const UNCONFIGURED_WARNING =
  'No VMCP_MOUNT_RATING_LBS is configured, so the anchor load envelope is UNKNOWN — ' +
  'this is a warning, not a guarantee the mount can hold the load. Configure ' +
  'VMCP_MOUNT_RATING_LBS once the mount maker or Beyond Power confirms a pull-out rating.';

/**
 * Check one mode-driven peak load (never the displayed/commanded weight)
 * against the configured mount rating.
 *
 * `peakDescription` names WHAT is peaking and why — "isometric max force, up
 * to 400 lb per unit" or "eccentric overload peak (weightLbs + overloadLbs)"
 * — so a refusal or warning is self-explanatory without the caller looking
 * anything up.
 */
export function checkMountLoad(
  mountRatingLbs: number | undefined,
  peakLbs: number,
  peakDescription: string,
): MountLoadVerdict {
  if (mountRatingLbs === undefined) {
    return { refused: false, warning: UNCONFIGURED_WARNING };
  }
  if (peakLbs > mountRatingLbs) {
    return {
      refused: true,
      refusalMessage:
        `Refused: ${peakDescription} of ${peakLbs} lb exceeds the configured mount rating ` +
        `of ${mountRatingLbs} lb (VMCP_MOUNT_RATING_LBS). Lower the requested load, use a ` +
        'mount rated for it, or raise VMCP_MOUNT_RATING_LBS if it was set too conservatively.',
    };
  }
  return { refused: false };
}

/** Isometric mode's peak measurable force on a single unit (VW-274). */
export const ISOMETRIC_MAX_PEAK_LBS_PER_UNIT = 400;

/**
 * The anchor peak each mode-driven mode can put on one unit. Isokinetic resistance follows the
 * lifter's effort rather than a set weight, so it is held to the isometric ceiling as a
 * conservative stand-in.
 */
const MODE_PEAK_DESCRIPTIONS: Readonly<Record<string, string>> = {
  Isometric: `isometric max force, up to ${ISOMETRIC_MAX_PEAK_LBS_PER_UNIT} lb per unit`,
  Isokinetic:
    'isokinetic force, which follows effort rather than a set weight ' +
    `(assumed up to the isometric ${ISOMETRIC_MAX_PEAK_LBS_PER_UNIT} lb per unit)`,
};

/**
 * The warning a change into Isometric or Isokinetic mode carries (VW-1002), or `null` for any
 * other mode or when a configured rating covers the peak. Never a refusal: the mode change is
 * not itself the effort, so it is written either way.
 */
export function modeMountLoadWarning(
  mountRatingLbs: number | undefined,
  modeName: string,
): string | null {
  const description = MODE_PEAK_DESCRIPTIONS[modeName];
  if (description === undefined) return null;
  const peakLbs = ISOMETRIC_MAX_PEAK_LBS_PER_UNIT;
  const verdict = checkMountLoad(mountRatingLbs, peakLbs, description);
  if (!verdict.refused) return verdict.warning ?? null;
  return (
    `Warning: ${description} can exceed the configured mount rating of ${mountRatingLbs} lb ` +
    '(VMCP_MOUNT_RATING_LBS). The mode was set; keep the effort under the rating or use a ' +
    'mount rated for it.'
  );
}
