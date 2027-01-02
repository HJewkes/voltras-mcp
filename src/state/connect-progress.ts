import type { PhysicalSide } from './slot-bindings.js';

/** How far a tapped Connect is (VW-1303). `side` is the unit being connected, null while looking. */
export interface ConnectProgress {
  side: PhysicalSide | null;
}
