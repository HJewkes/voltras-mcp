import { judgeCascade } from '../control/cascade-outcome.js';
import { log } from '../logger.js';
import { noteConfirmedLoad } from '../state/confirmed-load.js';
import type { BoundUnit } from '../state/device-load-marks.js';
import type { LeaseFence } from '../state/lease-fence.js';
import { mayUnitInUseBeLoaded, type ServerState } from '../state/server-state.js';

/**
 * Note a load that every unit read back (VW-1143). Never throws: the load is already set, so an
 * answer that hid it would be worse than a missing note.
 */
export function noteCascade(
  state: ServerState,
  units: readonly BoundUnit[],
  held: LeaseFence,
  answer: unknown,
): void {
  try {
    if (!held.intact()) return;
    // Under load a unit reports the new number and still holds the old one, so that is no proof.
    if (mayUnitInUseBeLoaded(state) || judgeCascade(answer).outcome !== 'ok') return;
    units.forEach(noteConfirmedLoad);
  } catch (err) {
    log.warn('bilateral.cascade: the load is set, but it was not noted as confirmed', err);
  }
}
