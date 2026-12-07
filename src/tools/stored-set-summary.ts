// The default `set.get` result (VW-1022): the stored set without its sample
// arrays. A 12-rep set with every rep's telemetry ran to tens of kilobytes,
// enough to fill a coaching agent's context mid-workout. The summary keeps
// every set-level field and one row of plain numbers per rep; the raw
// samples come back only when a caller asks for them.

import { serializeRepForPayload } from '../state/channel-payloads.js';
import type { StoredRep, StoredRepVbt, StoredSet } from '../store/types.js';
import { rowOrLoggedReps } from '../store/rep-count.js';

/** Column order of `rep_table.rows` on a `set.get` summary. */
export const STORED_REP_TABLE_COLUMNS = [
  'rep',
  'conc_peak_mps',
  'conc_mean_mps',
  'conc_time_to_peak_ms',
  'conc_velocity_drop_pct',
  'ecc_peak_mps',
  'ecc_mean_mps',
  'rom_m',
  'impulse_lb_s',
  'mean_power_lb_mps',
  'tempo_ratio',
  'hold_top_ms',
] as const;

type RepTableRow = Array<number | null>;

/** Stored fields that hold per-rep samples, left out of the summary. */
type SampleFields = 'reps' | 'firmwareRepsJson';

export type StoredSetSummary = Omit<StoredSet, SampleFields> & {
  rep_count: number;
  rep_table: { columns: typeof STORED_REP_TABLE_COLUMNS; rows: RepTableRow[] };
};

/** Three decimals: the table is for reading, and float noise costs tokens. */
function round3(value: number | null): number | null {
  return value === null ? null : Number(value.toFixed(3));
}

/**
 * One rep as plain numbers. Reads the per-rep block stored at close, which
 * carries the corrected values; a row written before that block existed is
 * derived from its samples instead.
 */
function repTableRow(rep: StoredRep): RepTableRow {
  const vbt: StoredRepVbt = rep.derived ?? serializeRepForPayload(rep);
  return [
    vbt.rep_number,
    vbt.concentric.peak_velocity,
    vbt.concentric.mean_velocity,
    vbt.concentric.time_to_peak_velocity_ms,
    vbt.concentric.velocity_drop_pct,
    vbt.eccentric.peak_velocity,
    vbt.eccentric.mean_velocity,
    round3(vbt.rom_m),
    round3(vbt.impulse_lb_s),
    round3(vbt.mean_power_lb_mps),
    vbt.tempo_ratio,
    vbt.hold_top_ms,
  ];
}

/** The stored set with its sample arrays swapped for a rep count and a rep table. */
export function summarizeStoredSet(stored: StoredSet): StoredSetSummary {
  const { reps, firmwareRepsJson: _firmwareRepsJson, ...setFields } = stored;
  return {
    ...setFields,
    rep_count: rowOrLoggedReps(stored),
    rep_table: { columns: STORED_REP_TABLE_COLUMNS, rows: reps.map(repTableRow) },
  };
}
