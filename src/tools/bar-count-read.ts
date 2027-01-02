// Reading a stored set's bar count and its notes (VW-1102).
//
// The count is derived from both units' stored rows on every read: nothing about it is
// stored, so a reader after a restart sees what `set_ended` saw. Notes are lifter or
// coach text on a set, kept as `self_reports` rows of kind `set_note` (the table's
// `set_id` column was reserved for a per-set report).

import { randomUUID } from '../host/ids.js';

import {
  barCountOfStoredPair,
  describeBarCount,
  isRigidPair,
  type BarCount,
} from '../state/bar-count.js';
import { barCountView, type BarCountView } from '../state/bar-count-payloads.js';
import { LOCAL_USER_ID, type SessionStore, type StoredSet } from '../store/types.js';

export const SET_NOTE_KIND = 'set_note';

/** A note as a reader sees it. */
export interface SetNote {
  set_id: string;
  text: string;
  recorded_at: string;
}

type BarStore = Pick<SessionStore, 'getSetsInBilateralGroup'>;

/** A rigid pair's bar count and both of its stored rows. */
export interface BarPair {
  bar: BarCount;
  rows: [StoredSet, StoredSet];
}

/**
 * The bar count for a set that is one unit of a rigid pair, or undefined for any other
 * set: one unit, an independent pair, or a pair whose other row is missing.
 */
export async function barCountForSet(
  store: BarStore,
  set: StoredSet,
): Promise<BarPair | undefined> {
  const groupId = set.bilateralGroupId;
  if (groupId === undefined || set.coupling !== 'rigid') return undefined;
  const rows = await store.getSetsInBilateralGroup(groupId);
  const partner = rows.find((row) => row.id !== set.id);
  if (partner === undefined || !isRigidPair(set, partner)) return undefined;
  return { bar: barCountOfStoredPair(set, partner), rows: [set, partner] };
}

type NoteStore = Pick<SessionStore, 'putSelfReport' | 'getSelfReportsForSession'>;

/** Keep a note on a stored set. Every note is its own row; none overwrites another. */
export async function addSetNote(
  store: NoteStore,
  set: Pick<StoredSet, 'id' | 'sessionId'>,
  text: string,
  now: Date = new Date(),
): Promise<void> {
  await store.putSelfReport({
    id: randomUUID(),
    userId: LOCAL_USER_ID,
    sessionId: set.sessionId,
    setId: set.id,
    kind: SET_NOTE_KIND,
    valueText: text,
    recordedAt: now.toISOString(),
  });
}

/** Every note on the given sets, oldest first. */
export async function notesForSets(
  store: Pick<SessionStore, 'getSelfReportsForSession'>,
  sets: readonly Pick<StoredSet, 'id' | 'sessionId'>[],
): Promise<SetNote[]> {
  const ids = new Set(sets.map((set) => set.id));
  const sessions = [...new Set(sets.map((set) => set.sessionId))];
  const rows = (
    await Promise.all(sessions.map((id) => store.getSelfReportsForSession(id, SET_NOTE_KIND)))
  ).flat();
  return rows
    .filter((row) => row.setId !== undefined && ids.has(row.setId))
    .sort((a, b) => a.recordedAt.localeCompare(b.recordedAt))
    .map((row) => ({
      set_id: row.setId ?? '',
      text: row.valueText ?? '',
      recorded_at: row.recordedAt,
    }));
}

/** One bar set whose units disagreed, as `set.bar_disagreements` lists it. */
export interface BarDisagreement {
  started_at: string;
  exercise_id: string | null;
  counted: number;
  basis: BarCount['basis'];
  units: BarCountView['units'];
  higher_set_id: string | null;
  note: string;
  notes: SetNote[];
}

/** How often each unit read higher, so a pattern that points at one unit shows. */
export interface HigherUnitTally {
  unit: 'left' | 'right' | null;
  device_id: string | null;
  sets: number;
}

/** Every bar set started in the window whose two units disagreed, oldest first. */
export async function listBarDisagreements(
  store: BarStore & Pick<SessionStore, 'getRigidGroupedSets' | 'getSelfReportsForSession'>,
  window: { from?: string; to?: string; exerciseId?: string },
): Promise<{ disagreements: BarDisagreement[]; higher_unit: HigherUnitTally[] }> {
  const rows = await store.getRigidGroupedSets({
    ...(window.from !== undefined ? { from: window.from } : {}),
    ...(window.to !== undefined ? { to: window.to } : {}),
  });
  const pairs = pairRows(rows).filter(
    ([a]) => window.exerciseId === undefined || a.exerciseId === window.exerciseId,
  );
  const disagreements: BarDisagreement[] = [];
  for (const [a, b] of pairs) {
    const bar = barCountOfStoredPair(a, b);
    if (!bar.unitsDisagree) continue;
    disagreements.push(toDisagreement(a, bar, await notesForSets(store, [a, b])));
  }
  return { disagreements, higher_unit: tallyHigherUnit(disagreements) };
}

/** Rows that share a group id and are both rigid, as pairs in the order they started. */
function pairRows(rows: readonly StoredSet[]): [StoredSet, StoredSet][] {
  const byGroup = new Map<string, StoredSet[]>();
  for (const row of rows) {
    if (row.bilateralGroupId === undefined) continue;
    byGroup.set(row.bilateralGroupId, [...(byGroup.get(row.bilateralGroupId) ?? []), row]);
  }
  return [...byGroup.values()].flatMap(([a, b]) =>
    a !== undefined && b !== undefined && isRigidPair(a, b)
      ? [[a, b] as [StoredSet, StoredSet]]
      : [],
  );
}

function toDisagreement(first: StoredSet, bar: BarCount, notes: SetNote[]): BarDisagreement {
  const view = barCountView(bar);
  return {
    started_at: first.startedAt,
    exercise_id: first.exerciseId ?? null,
    counted: bar.count,
    basis: bar.basis,
    units: view.units,
    higher_set_id: bar.higherSetId,
    note: describeBarCount(bar),
    notes,
  };
}

function tallyHigherUnit(list: readonly BarDisagreement[]): HigherUnitTally[] {
  const tally = new Map<string, HigherUnitTally>();
  for (const entry of list) {
    const higher = entry.units.find((unit) => unit.set_id === entry.higher_set_id);
    if (higher === undefined) continue;
    const key = `${higher.unit ?? ''}|${higher.device_id ?? ''}`;
    const seen = tally.get(key) ?? { unit: higher.unit, device_id: higher.device_id, sets: 0 };
    tally.set(key, { ...seen, sets: seen.sets + 1 });
  }
  return [...tally.values()].sort((x, y) => y.sets - x.sets);
}
