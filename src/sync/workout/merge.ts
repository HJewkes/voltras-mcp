// Merging two versions of one workout (VW-1304). Pure: no store, no server, no clock.
//
// - A thing changed on one side only takes that change, so different changes both survive.
// - A thing changed on both sides takes the value that reached the server last. The other value goes
//   in a note.
// - Every set of either side is kept, unless `tombstones.ts` says it was deleted.
//
// The answer depends only on the three versions, never on which device asks or which side is named
// first. Two devices that do the same merge therefore make the same version.

import { compareText, type JsonObject, type JsonValue } from '../document/canonical-json.js';
import { type MergeNote } from '../document/version.js';
import { compareByRank, type ServerStamp } from '../protocol.js';
import {
  planLinkKey,
  type PlanLink,
  type SessionRow,
  type WorkoutBody,
  type WorkoutContents,
  type WorkoutSet,
} from './schema.js';
import {
  fateOf,
  goneSets,
  liveSets,
  sameValue,
  setEdited,
  survivesDelete,
  unionGone,
  type Fate,
  type Rows,
} from './tombstones.js';

/** One of the two versions to merge, opened. Its rank decides, never its place or its clock. */
export interface MergeSide<Body> extends Pick<ServerStamp, 'rank' | 'seq'> {
  readonly versionId: string;
  readonly body: Body;
}

export interface Merged<Body> {
  readonly body: Body;
  readonly notes: readonly MergeNote[];
}

/** Session columns that only make sense together, so they are never taken from two sides. */
const SESSION_UNITS: readonly (readonly (keyof SessionRow)[])[] = [
  ['lifter', 'diet_phase'],
  ['pre_session_carbs_level', 'pre_session_carbs_hours_since_meal'],
];

type SetFields = WorkoutSet['row'] & Pick<WorkoutSet, 'reps' | 'statedEffort'>;

const SET_UNITS: readonly (readonly (keyof SetFields)[])[] = [
  // The load, and the settings it was lifted with: as columns, as JSON and as their hash.
  [
    'weight_lbs',
    'load_basis',
    'training_mode',
    'chains_lbs',
    'damper_level',
    'eccentric_pct',
    'inverse_chains_lbs',
    'assist_mode',
    'settings_json',
    'settings_hash',
  ],
  ['bilateral_group_id', 'group_source'],
  // The reps, and the units and rate their stored numbers are in.
  ['reps', 'position_units', 'velocity_units', 'sample_rate_hz', 'derive_version'],
];

/**
 * Merges `a` and `b`, which may be given in either order.
 *
 * `base` is the version both were made from, or `null` when there is none or it cannot be read.
 * Without it nothing can be proved deleted or unchanged, so every set stays and every difference is
 * settled by rank.
 */
export function mergeWorkouts(
  base: WorkoutBody | null,
  a: MergeSide<WorkoutBody>,
  b: MergeSide<WorkoutBody>,
): Merged<WorkoutBody> {
  const [low, high] = compareByRank(a, b) <= 0 ? [a, b] : [b, a];
  if (isLive(low) && isLive(high)) {
    return mergeContents(base === null || base.deleted ? null : base, low, high);
  }
  if (isLive(low)) return mergeWithDelete(base, low, high);
  if (isLive(high)) return mergeWithDelete(base, high, low);
  const deletedSets = unionGone(goneSets(low.body), goneSets(high.body), new Map());
  return { body: { ...high.body, deletedSets } as WorkoutBody, notes: [] };
}

/**
 * Sets that `winner` took over from `loser`, another workout, while `loser` was still being edited.
 * Gives `winner` with those edits merged in, by the same rules as any two versions. Where both
 * changed one value, the note says what `loser` had.
 *
 * `base` is the old workout as it was when the two went apart, or `null` when that is not known.
 */
export function carrySets(
  base: WorkoutBody | null,
  winner: MergeSide<WorkoutBody>,
  loser: MergeSide<WorkoutBody>,
  ids: readonly string[],
): Merged<WorkoutBody> {
  if (winner.body.deleted) return { body: winner.body, notes: [] };
  const contents = winner.body;
  /** The winner's workout with these sets as `from` has them, so that only they can differ. */
  const withSetsOf = (from: WorkoutBody | null): WorkoutContents => {
    const theirs = from === null ? new Map<string, WorkoutSet>() : liveSets(from);
    const taken = ids.flatMap((id) => theirs.get(id) ?? []);
    const others = contents.sets.filter((set) => !ids.includes(set.row.id));
    return { ...contents, sets: [...others, ...taken] };
  };
  return mergeWorkouts(withSetsOf(base), winner, { ...loser, body: withSetsOf(loser.body) });
}

type LiveSide = MergeSide<WorkoutContents>;
const isLive = (side: MergeSide<WorkoutBody>): side is LiveSide => !side.body.deleted;

/** One side deleted the whole workout. It is kept whole or goes whole, never cut to a few sets. */
function mergeWithDelete(
  base: WorkoutBody | null,
  live: LiveSide,
  gone: MergeSide<WorkoutBody>,
): Merged<WorkoutBody> {
  const deleted = goneSets(gone.body);
  const stays = survivesDelete(base, live.body, deleted);
  const kept = stays ? liveSets(live.body) : new Map<string, WorkoutSet>();
  const deletedSets = unionGone(goneSets(live.body), deleted, kept);
  if (!stays) return { body: { ...gone.body, deletedSets } as WorkoutBody, notes: [] };
  const restored = base?.deleted === true;
  return {
    body: { ...live.body, deletedSets },
    notes: restored ? [] : [beatDelete(['session'], gone.versionId)],
  };
}

function mergeContents(
  base: WorkoutContents | null,
  low: LiveSide,
  high: LiveSide,
): Merged<WorkoutBody> {
  const notes: MergeNote[] = [];
  const three = { base, low, high, notes };
  const session = mergeFields(three, ['session'], SESSION_UNITS, {
    base: base?.session,
    low: low.body.session,
    high: high.body.session,
  });
  const body: WorkoutContents = {
    deleted: false,
    session,
    ...mergeSets(three),
    ...mergeLinks(three),
    reports: mergeRows(three, 'reports', (side) => side.reports),
    idleReps: mergeRows(three, 'idleReps', (side) => side.idleReps),
  };
  return { body, notes };
}

interface ThreeWay {
  readonly base: WorkoutContents | null;
  readonly low: LiveSide;
  readonly high: LiveSide;
  /** Filled in as the merge goes. */
  readonly notes: MergeNote[];
}

interface Versions<T> {
  readonly base: T | undefined;
  readonly low: T;
  readonly high: T;
}

/** The value to use, and whether both sides had changed it to different things. */
function choose<T>({ base, low, high }: Versions<T>): { value: T; clash: boolean } {
  if (sameValue(low, high) || sameValue(low, base)) return { value: high, clash: false };
  if (sameValue(high, base)) return { value: low, clash: false };
  return { value: high, clash: true };
}

/**
 * Merges two objects field by field. Fields named together in `units` are taken from one side. Adds
 * a note to `notes` for each value of `low` that lost.
 */
export function mergeFields<T extends object>(
  { low, notes }: { readonly low: Pick<MergeSide<unknown>, 'versionId'>; notes: MergeNote[] },
  at: readonly string[],
  units: readonly (readonly (keyof T)[])[],
  sides: Versions<T>,
): T {
  const grouped = new Set(units.flat());
  const names = Object.keys(sides.high).sort(compareText) as (keyof T)[];
  const singles = names.filter((name) => !grouped.has(name)).map((name) => [name]);
  const parts = [...units, ...singles].map((unit) => {
    const only = (side: T): Partial<T> =>
      Object.fromEntries(unit.map((name) => [name, side[name]])) as Partial<T>;
    const values = {
      base: sides.base && only(sides.base),
      low: only(sides.low),
      high: only(sides.high),
    };
    const { value, clash } = choose(values);
    if (clash) {
      notes.push({
        at,
        used: values.high as JsonObject,
        kept: values.low as JsonObject,
        keptFrom: low.versionId,
      });
    }
    return value;
  });
  return Object.assign({}, ...parts) as T;
}

function mergeSets(three: ThreeWay): Pick<WorkoutContents, 'sets' | 'deletedSets'> {
  const { base, low, high } = three;
  const rowsOf = (body: WorkoutContents) => ({ live: liveSets(body), gone: goneSets(body) });
  const before = base && rowsOf(base);
  const { live, gone } = mergeKeyed(three, 'sets', before, rowsOf(low.body), rowsOf(high.body), {
    edited: (id, side) => base === null || setEdited(base, side.body, id),
    merge: (at, sides) => mergeSet(three, at, sides),
  });
  return { sets: live, deletedSets: gone };
}

function mergeSet(three: ThreeWay, at: readonly string[], sides: Versions<WorkoutSet>): WorkoutSet {
  const flat = ({ row, reps, statedEffort }: WorkoutSet): SetFields => ({
    ...row,
    reps,
    statedEffort,
  });
  const { reps, statedEffort, ...row } = mergeFields(three, at, SET_UNITS, {
    base: sides.base && flat(sides.base),
    low: flat(sides.low),
    high: flat(sides.high),
  });
  return { row, reps, statedEffort };
}

function mergeLinks(three: ThreeWay): Pick<WorkoutContents, 'links' | 'deletedLinks'> {
  const { base, low, high } = three;
  const rowsOf = (body: WorkoutContents) => ({
    live: new Map(body.links.map((link) => [planLinkKey(link), link])),
    gone: new Map(body.deletedLinks.map((link) => [planLinkKey(link), link])),
  });
  const before = base && rowsOf(base);
  const { live, gone } = mergeKeyed(three, 'links', before, rowsOf(low.body), rowsOf(high.body), {
    edited: (key, side) => !sameValue(before?.live.get(key), rowsOf(side.body).live.get(key)),
    // Two devices that made the same link agree on everything but the minute, so no note.
    merge: (_at, sides: Versions<PlanLink>) => choose(sides).value,
  });
  return { links: live, deletedLinks: gone };
}

interface KeyedRules<Row> {
  readonly edited: (key: string, side: LiveSide) => boolean;
  readonly merge: (at: readonly string[], sides: Versions<Row>) => Row;
}

/** Merges rows that have delete records beside them. */
function mergeKeyed<Row, Gone extends { readonly deletedAt: string }>(
  { low, high, notes }: ThreeWay,
  part: string,
  base: Rows<Row, Gone> | null,
  a: Rows<Row, Gone>,
  b: Rows<Row, Gone>,
  rules: KeyedRules<Row>,
): { live: Row[]; gone: Gone[] } {
  const sideOf = { a: low, b: high };
  const live = new Map<string, Row>();
  for (const key of allKeys(a.live, b.live)) {
    const fate: Fate = fateOf(key, base, a, b, (id, side) => rules.edited(id, sideOf[side]));
    if (fate.is === 'gone') continue;
    const at = [part, key];
    if (fate.is === 'both') {
      const sides = { base: base?.live.get(key), low: a.live.get(key)!, high: b.live.get(key)! };
      live.set(key, rules.merge(at, sides));
      continue;
    }
    live.set(key, (fate.is === 'a' ? a : b).live.get(key)!);
    if (fate.beatDelete) notes.push(beatDelete(at, (fate.is === 'a' ? high : low).versionId));
  }
  return { live: [...live.values()], gone: unionGone(a.gone, b.gone, live) };
}

/** Merges rows that have no delete records: all are kept, and each moves as one. */
function mergeRows<Row extends { readonly id: string }>(
  { base, low, high, notes }: ThreeWay,
  part: string,
  rowsOf: (body: WorkoutContents) => readonly Row[],
): Row[] {
  const byId = (body: WorkoutContents | null): Map<string, Row> =>
    new Map(body === null ? [] : rowsOf(body).map((row) => [row.id, row]));
  const [before, a, b] = [byId(base), byId(low.body), byId(high.body)];
  return allKeys(a, b).map((id) => {
    const [lowRow, highRow] = [a.get(id), b.get(id)];
    if (lowRow === undefined || highRow === undefined) return (lowRow ?? highRow)!;
    const { value, clash } = choose({ base: before.get(id), low: lowRow, high: highRow });
    if (clash) {
      notes.push({
        at: [part, id],
        used: highRow as unknown as JsonObject,
        kept: lowRow as unknown as JsonObject,
        keptFrom: low.versionId,
      });
    }
    return value;
  });
}

const allKeys = (
  a: ReadonlyMap<string, unknown>,
  b: ReadonlyMap<string, unknown>,
): readonly string[] => [...new Set([...a.keys(), ...b.keys()])].sort(compareText);

const deletedIs = (value: JsonValue): JsonObject => ({ deleted: value });

/** The note for a row that stayed although `deletedBy` had deleted it. */
const beatDelete = (at: readonly string[], deletedBy: string): MergeNote => ({
  at,
  used: deletedIs(false),
  kept: deletedIs(true),
  keptFrom: deletedBy,
});
