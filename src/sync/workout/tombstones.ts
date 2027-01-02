// Which sets, links and workouts are gone, and which only look it (VW-1304).
//
// Two rules, and every function here follows them:
//
// - Only a delete record deletes. A row that is merely missing was forgotten, so it is kept.
// - An edit beats a delete. A row goes only when the other side left it as it was in the version
//   both sides had seen. With no such version there is no proof, so the row stays.

import { canonicalJson, compareText } from '../document/canonical-json.js';
import {
  planLinkKey,
  type DeletedSet,
  type WorkoutBody,
  type WorkoutContents,
  type WorkoutSet,
} from './schema.js';
import { settleReports } from './set-notes.js';

/** True when two values have the same canonical text. `undefined` equals only itself. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === undefined || b === undefined) return a === b;
  return canonicalJson(a) === canonicalJson(b);
}

/** Rows of one kind and the delete records beside them, both by key. */
export interface Rows<Row, Gone> {
  readonly live: ReadonlyMap<string, Row>;
  readonly gone: ReadonlyMap<string, Gone>;
}

/**
 * What becomes of one key:
 *
 * - `both`: live on both sides; merge the two rows.
 * - `a` or `b`: live, and that side's row is the one to take. `beatDelete` is true when the other
 *   side had deleted it, which is worth showing to the lifter.
 * - `gone`: deleted.
 */
export interface Fate {
  readonly is: 'both' | 'gone' | 'a' | 'b';
  readonly beatDelete: boolean;
}

/**
 * Decides one key held live or deleted by `a`, `b` or both. `edited` says whether a side's live row
 * differs from the shared one; it is asked only when the shared version holds the row.
 */
export function fateOf<Row, Gone>(
  key: string,
  base: Rows<Row, Gone> | null,
  a: Rows<Row, Gone>,
  b: Rows<Row, Gone>,
  edited: (key: string, side: 'a' | 'b') => boolean,
): Fate {
  if (a.live.has(key) && b.live.has(key)) return { is: 'both', beatDelete: false };
  const side = a.live.has(key) ? 'a' : b.live.has(key) ? 'b' : undefined;
  if (side === undefined) return { is: 'gone', beatDelete: false };
  const other = side === 'a' ? b : a;
  if (!other.gone.has(key)) return { is: side, beatDelete: false };
  // Deleted already in the shared version: the live side put it back on purpose.
  if (base?.gone.has(key)) return { is: side, beatDelete: false };
  if (base?.live.has(key) && !edited(key, side)) return { is: 'gone', beatDelete: false };
  return { is: side, beatDelete: true };
}

/**
 * The delete records of both sides, less every key that is live after all. When both sides hold one
 * for a key, the earlier text is used: any fixed choice will do, since the time is only shown.
 */
export function unionGone<Gone extends { readonly deletedAt: string }>(
  a: ReadonlyMap<string, Gone>,
  b: ReadonlyMap<string, Gone>,
  live: { has(key: string): boolean },
): Gone[] {
  const all = new Map(a);
  for (const [key, entry] of b) {
    const other = all.get(key);
    if (other === undefined || compareText(entry.deletedAt, other.deletedAt) < 0) {
      all.set(key, entry);
    }
  }
  return [...all].filter(([key]) => !live.has(key)).map(([, entry]) => entry);
}

export const goneSets = (body: WorkoutBody): Map<string, DeletedSet> =>
  new Map(body.deletedSets.map((entry) => [entry.id, entry]));

export const liveSets = (body: WorkoutBody): Map<string, WorkoutSet> =>
  new Map(body.deleted ? [] : body.sets.map((set) => [set.row.id, set]));

/**
 * Whether `side` changed this set since `base`. A note added to the set or altered counts: a lifter
 * who writes about a set wants it kept.
 */
export function setEdited(base: WorkoutContents, side: WorkoutContents, setId: string): boolean {
  if (!sameValue(liveSets(base).get(setId), liveSets(side).get(setId))) return true;
  const before = new Map(base.reports.map((report) => [report.id, report]));
  return side.reports.some(
    (report) => report.set_id === setId && !sameValue(before.get(report.id), report),
  );
}

/**
 * Whether deleting the whole workout loses to `side`. It does when `side` added or changed anything
 * since `base`, or holds a set that the delete does not list. Removing things is not a change here,
 * nor is a note that came loose from a removed set: both sides were deleting.
 */
export function survivesDelete(
  base: WorkoutBody | null,
  side: WorkoutContents,
  deletedSets: ReadonlyMap<string, unknown>,
): boolean {
  if (base === null || base.deleted) return true;
  if (side.sets.some((set) => !deletedSets.has(set.row.id))) return true;
  if (!sameValue(base.session, side.session)) return true;
  const live = liveSets(side);
  return (
    addsOrChanges(base.sets, side.sets, (set) => set.row.id) ||
    addsOrChanges(settleReports(base, live), settleReports(side, live, [base]), (row) => row.id) ||
    addsOrChanges(base.idleReps, side.idleReps, (row) => row.id) ||
    addsOrChanges(base.links, side.links, planLinkKey)
  );
}

function addsOrChanges<T>(
  base: readonly T[],
  side: readonly T[],
  keyOf: (row: T) => string,
): boolean {
  const before = new Map(base.map((row) => [keyOf(row), row]));
  return side.some((row) => !sameValue(before.get(keyOf(row)), row));
}

/**
 * `pulled`, with every set that `local` holds and `pulled` forgot: neither there nor marked deleted.
 * Returns `pulled` itself when nothing was forgotten, which is the normal case. Otherwise the result
 * is new content and has to be sent. When `pulled` deletes the workout, all of `local` stays, as in a
 * merge: a deleted workout is kept whole or goes whole.
 */
export function keepForgottenSets(local: WorkoutBody | null, pulled: WorkoutBody): WorkoutBody {
  if (local === null || local.deleted) return pulled;
  const live = liveSets(pulled);
  const gone = goneSets(pulled);
  const forgotten = local.sets.filter(({ row }) => !live.has(row.id) && !gone.has(row.id));
  if (forgotten.length === 0) return pulled;
  if (pulled.deleted) {
    const kept = liveSets(local);
    const deletedSets = unionGone(goneSets(local), gone, kept);
    return { ...local, deletedSets, reports: settleReports(local, kept) };
  }
  const sets = [...pulled.sets, ...forgotten];
  const ids = new Set(sets.map((set) => set.row.id));
  return { ...pulled, sets, reports: settleReports(pulled, ids, [local]) };
}

/**
 * The same workout without one of its sets, and with a delete record for it. For a set that now
 * belongs to another workout. `at` must be the same on every device that does this. Notes on the set
 * stay here without it, as after a delete in the store.
 */
export function releaseSet(body: WorkoutContents, setId: string, at: string): WorkoutContents {
  const sets = body.sets.filter((set) => set.row.id !== setId);
  return {
    ...body,
    sets,
    reports: settleReports(body, new Set(sets.map((set) => set.row.id))),
    deletedSets: [
      ...body.deletedSets.filter((entry) => entry.id !== setId),
      { id: setId, deletedAt: at },
    ],
  };
}
