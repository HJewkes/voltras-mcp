// What the pages say of a unit that is not connected and may hold a load, and of a server that is
// about to end (VW-1281). Pure.

import { LAST_LOAD_LINES as LINES } from '../../../coach-copy/dashboard.js';
import { fillSlots } from '../../../coach-copy/fill.js';
import type { RememberedLoad } from '../../../state/load-record.js';
import type { Snapshot } from '../adapter';
import { formatMass, type MassUnit } from '../live-page/mass';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Null when there is nothing to say. `staleMs` is how long ago the snapshot came. */
export function lastLoadWords(
  snapshot: Pick<Snapshot, 'rememberedLoads' | 'isStopping'> | null,
  unit: MassUnit,
  staleMs = 0,
): string | null {
  if (snapshot?.isStopping === true) return LINES.stopping.text;
  const loads = snapshot?.rememberedLoads ?? [];
  if (loads.length === 0) return null;
  const seen = seenWords(loads, unit, staleMs);
  return [mayBeLoaded(loads), ...(seen === null ? [] : [seen])].join(' ');
}

function mayBeLoaded(loads: readonly RememberedLoad[]): string {
  const side = loads.length === 1 ? loads[0]!.side : null;
  if (side === null) return LINES.mayBeLoaded.text;
  return side === 'left' ? LINES.leftMayBeLoaded.text : LINES.rightMayBeLoaded.text;
}

function seenWords(
  loads: readonly RememberedLoad[],
  unit: MassUnit,
  staleMs: number,
): string | null {
  const ages = loads.flatMap(({ ageMs }) => (ageMs === null ? [] : [ageMs]));
  if (ages.length < loads.length) return null;
  // Two units: the older sighting, so neither is made to sound more recent than it is.
  const ago = agoWords(Math.max(...ages) + staleMs);
  const weight = weightWords(loads, unit);
  if (weight === null) return fillSlots(LINES.seen.text, { ago });
  return fillSlots(LINES.seenWith.text, { weight, ago });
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
  if (first === second) return fillSlots(LINES.aSide.text, { weight: `${first} ${name}` });
  if (loads[0]!.side === null || loads[1]!.side === null) return null;
  return fillSlots(LINES.eachSide.text, { left: `${first} ${name}`, right: `${second} ${name}` });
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
