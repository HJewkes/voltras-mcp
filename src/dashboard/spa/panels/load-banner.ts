// The words of the banner for a unit that is away and may hold a load, and for a server that is
// about to end (VW-1281). Pure.

import { LOAD_BANNER_LINES as LINES } from '../../../coach-copy/dashboard.js';
import { fillSlots } from '../../../coach-copy/fill.js';
import type { RememberedLoad } from '../../../state/load-record.js';
import { isLeavingLoadOn, isLoadBannerShown, type Snapshot } from '../adapter';
import { formatMass, type MassUnit } from '../live-page/mass';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export interface LoadBannerWords {
  title: string;
  detail: string | null;
}

/** Null when there is nothing to say. `staleMs` is how long ago the snapshot came. */
export function loadBannerWords(
  snapshot: Pick<Snapshot, 'rememberedLoads' | 'isStopping' | 'mayLeaveLoadOn'> | null,
  unit: MassUnit,
  staleMs = 0,
): LoadBannerWords | null {
  if (!isLoadBannerShown(snapshot)) return null;
  if (isLeavingLoadOn(snapshot)) return { title: LINES.stopping.text, detail: null };
  const loads = snapshot?.rememberedLoads ?? [];
  return { title: titleWords(loads, unit), detail: detailWords(loads, staleMs) };
}

function titleWords(loads: readonly RememberedLoad[], unit: MassUnit): string {
  const weight = weightWords(loads, unit);
  if (loads.length > 1) {
    return weight === null ? LINES.units.text : fillSlots(LINES.unitsWith.text, { weight });
  }
  const side = loads[0]?.side ?? null;
  const name = side === null ? LINES.aUnit.text : LINES[side].text;
  return weight === null
    ? fillSlots(LINES.one.text, { unit: name })
    : fillSlots(LINES.oneWith.text, { unit: name, weight });
}

/** Null when any of them is not known: one weight alone would read as both. */
function weightWords(loads: readonly RememberedLoad[], unit: MassUnit): string | null {
  const weights = loads.flatMap(({ weightLbs }) =>
    weightLbs === null ? [] : [String(formatMass(weightLbs, unit).value)],
  );
  if (weights.length < loads.length) return null;
  const name = unit === 'kg' ? 'kg' : 'lb';
  const [first, second] = weights;
  if (second === undefined) return `${first} ${name}`;
  if (first === second) return fillSlots(LINES.each.text, { weight: `${first} ${name}` });
  if (loads.some(({ side }) => side === null)) return null;
  return fillSlots(LINES.sides.text, { left: `${first} ${name}`, right: `${second} ${name}` });
}

function detailWords(loads: readonly RememberedLoad[], staleMs: number): string {
  const ages = loads.flatMap(({ ageMs }) => (ageMs === null ? [] : [ageMs]));
  if (ages.length < loads.length) return LINES.check.text;
  // Two units: the older sighting, so neither is made to sound more recent than it is.
  const ago = agoWords(Math.max(...ages) + staleMs);
  return `${fillSlots(LINES.seen.text, { ago })} ${LINES.check.text}`;
}

function agoWords(ms: number): string {
  if (ms < MINUTE_MS) return LINES.justNow.text;
  if (ms < HOUR_MS) return count(ms / MINUTE_MS, LINES.minute.text, LINES.minutes.text);
  if (ms < DAY_MS) return count(ms / HOUR_MS, LINES.hour.text, LINES.hours.text);
  return count(ms / DAY_MS, LINES.day.text, LINES.days.text);
}

function count(amount: number, one: string, many: string): string {
  const whole = Math.floor(amount);
  return whole === 1 ? one : fillSlots(many, { count: String(whole) });
}
