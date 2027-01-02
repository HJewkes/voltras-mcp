// The workout document: one per finished session (VW-1304).
//
// `WORKOUT_DOCUMENT` is what `sealVersion` and `openVersion` take. Row objects use the store's
// column names; `columns.ts` says which columns they hold.

import { compareText, isPlainObject } from '../document/canonical-json.js';
import {
  check,
  fields,
  isNumber,
  isText,
  KEY,
  list,
  orderProblems,
  rowCheck,
  sortBy,
  TEXT,
  type Check,
} from '../document/checks.js';
import { type UpgradeStep } from '../document/upgrade.js';
import { type DocumentType } from '../document/version.js';
import { WORKOUT_COLUMNS, type SyncedRow, type WorkoutTable } from './columns.js';

export const WORKOUT_KIND = 'workout';

/** Rises only when the contents below change, not with the store's schema version. */
export const WORKOUT_SCHEMA = 1;

/** One step per schema number below `WORKOUT_SCHEMA`. Never edit a step that has shipped. */
export const WORKOUT_UPGRADES: readonly UpgradeStep[] = [];

/** `self_reports.kind` of an effort answer. Such rows travel as `statedEffort`, not in `reports`. */
export const EFFORT_REPORT_KIND = 'rir';

/** The session's own columns. Its id is the document id. Only a finished session has a document. */
export type SessionRow = Omit<SyncedRow<'sessions'>, 'ended_at'> & { readonly ended_at: string };

/**
 * Reps in reserve as the lifter stated them; `null` in the document means none was stated.
 *
 * One answer per set, whichever table holds it: `sets.stated_rir` for a set logged by hand, and for
 * a recorded set `failure_anchors.self_reported_rir` or, for "4 or more", a `self_reports` row.
 * "At least 4" is not an exact 4; never turn one into the other.
 */
export type StatedEffort =
  | { readonly kind: 'exact'; readonly rir: number }
  | { readonly kind: 'at_least'; readonly rir: 4 };

/**
 * One set with everything that belongs to it, except its rig: `row.rig_id` only names one. A rig
 * this device does not hold is unknown. Show it so; never guess its weight or clear the id.
 */
export interface WorkoutSet {
  readonly row: SyncedRow<'sets'>;
  readonly statedEffort: StatedEffort | null;
  /** By `rep_index`, then id. The reps of a set move as one. */
  readonly reps: readonly SyncedRow<'reps'>[];
}

/**
 * A set somebody deleted from THIS workout. Nothing else deletes a set: one that is merely missing
 * from a body must be kept. A set moved to another workout gets one here too, so a writer removes
 * the set only if it still belongs to this workout.
 */
export interface DeletedSet {
  readonly id: string;
  /** The deleting device's clock. For showing only; never use it to decide what is newer. */
  readonly deletedAt: string;
}

export type PlanTarget = 'planned_exercise' | 'workout_template';

/**
 * A link from this workout to a plan row. Its identity is `target` with `targetId`, never the local
 * row id. A stored row naming both targets becomes two links. The plan row may not have arrived on
 * this device yet, which is no reason to drop the link.
 */
export interface PlanLink {
  readonly target: PlanTarget;
  readonly targetId: string;
  readonly assignedAt: string;
}

/** A link somebody removed. Deleting the PLAN row does not make one: past workouts keep links. */
export interface DeletedPlanLink {
  readonly target: PlanTarget;
  readonly targetId: string;
  /** For showing only, as on `DeletedSet`. */
  readonly deletedAt: string;
}

/**
 * A finished workout. Lists hold each key once, in the order `arrangeWorkout` gives. A key is never
 * in a list and its deleted list at once.
 */
export interface WorkoutContents {
  readonly deleted: false;
  readonly session: SessionRow;
  /** By `row.id`. For training order use `row.started_at`. */
  readonly sets: readonly WorkoutSet[];
  readonly deletedSets: readonly DeletedSet[];
  /** Check-ins and set notes, by id. Never rows of kind `EFFORT_REPORT_KIND`. */
  readonly reports: readonly SyncedRow<'self_reports'>[];
  readonly links: readonly PlanLink[];
  readonly deletedLinks: readonly DeletedPlanLink[];
  /** Reps made outside any set, by id. */
  readonly idleReps: readonly SyncedRow<'idle_reps'>[];
}

/**
 * A workout deleted as a whole. `deletedSets` lists every set it had, so that a set it does not
 * list, added on another device, is seen to be new and keeps the workout.
 */
export interface DeletedWorkout {
  readonly deleted: true;
  /** For showing only, as on `DeletedSet`. */
  readonly deletedAt: string;
  readonly deletedSets: readonly DeletedSet[];
}

/** Test `body.deleted` first; the compiler then knows which one it is. */
export type WorkoutBody = WorkoutContents | DeletedWorkout;

/** A link's identity as one text, for sorting and for looking links up. */
export function planLinkKey(link: Pick<PlanLink, 'target' | 'targetId'>): string {
  return `${link.target}:${link.targetId}`;
}

/** Puts every list in its agreed order. `sealVersion` calls it; the result holds the same rows. */
export function arrangeWorkout(body: WorkoutBody): WorkoutBody {
  const deletedSets = sortBy(body.deletedSets, (row) => row.id);
  if (body.deleted) return { ...body, deletedSets };
  return {
    ...body,
    deletedSets,
    sets: sortBy(body.sets, (set) => set.row.id).map((set) => ({
      ...set,
      reps: [...set.reps].sort(compareReps),
    })),
    reports: sortBy(body.reports, (row) => row.id),
    links: sortBy(body.links, planLinkKey),
    deletedLinks: sortBy(body.deletedLinks, planLinkKey),
    idleReps: sortBy(body.idleReps, (row) => row.id),
  };
}

type RepKey = Pick<SyncedRow<'reps'>, 'id' | 'rep_index'>;
const compareReps = (a: RepKey, b: RepKey): number =>
  a.rep_index - b.rep_index || compareText(a.id, b.id);

/** Everything wrong with a body of the current schema. Names places and columns, never values. */
export function workoutProblems(body: unknown): string[] {
  const shape = isPlainObject(body) && body['deleted'] === true ? DELETED_WORKOUT : CONTENTS;
  const problems = shape(body, 'body');
  // The rules below read fields, so they run only once every field is known to be there.
  return problems.length > 0 ? problems : ruleProblems(body as WorkoutBody);
}

export const WORKOUT_DOCUMENT: DocumentType<WorkoutBody> = {
  kind: WORKOUT_KIND,
  schema: WORKOUT_SCHEMA,
  upgrades: WORKOUT_UPGRADES,
  arrange: arrangeWorkout,
  problems: workoutProblems,
};

const TARGET = check(
  (value) => value === 'planned_exercise' || value === 'workout_template',
  'a plan target',
);

/** A stored row, see `rowCheck`. */
const row = (table: WorkoutTable, overrides: Readonly<Record<string, Check>> = {}): Check =>
  rowCheck(WORKOUT_COLUMNS[table], overrides);

const EFFORT: Check = (value, path) => {
  if (value === null) return [];
  const problems = fields({
    kind: check((kind) => kind === 'exact' || kind === 'at_least', 'an effort kind'),
    rir: check((rir) => isNumber(rir) && rir >= 0, 'a number from 0'),
  })(value, path);
  if (problems.length > 0) return problems;
  const effort = value as { kind: string; rir: number };
  return effort.kind === 'at_least' && effort.rir !== 4 ? [`${path} is a bound other than 4`] : [];
};

const DELETED_SETS = list(fields({ id: KEY, deletedAt: TEXT }));

const DELETED_WORKOUT = fields({
  deleted: check((value) => value === true, 'true'),
  deletedAt: TEXT,
  deletedSets: DELETED_SETS,
});

const CONTENTS = fields({
  deleted: check((value) => value === false, 'false'),
  session: row('sessions', { ended_at: TEXT }),
  sets: list(
    fields({
      row: row('sets', { id: KEY }),
      statedEffort: EFFORT,
      reps: list(row('reps', { id: KEY })),
    }),
  ),
  deletedSets: DELETED_SETS,
  reports: list(
    row('self_reports', {
      id: KEY,
      kind: check(
        (value) => isText(value) && value !== EFFORT_REPORT_KIND,
        'a report kind other than effort',
      ),
    }),
  ),
  links: list(fields({ target: TARGET, targetId: KEY, assignedAt: TEXT })),
  deletedLinks: list(fields({ target: TARGET, targetId: KEY, deletedAt: TEXT })),
  idleReps: list(row('idle_reps', { id: KEY })),
});

function ruleProblems(body: WorkoutBody): string[] {
  const deletedSets = body.deletedSets.map((entry) => entry.id);
  const problems = orderProblems('deletedSets', deletedSets);
  if (body.deleted) return problems;
  const sets = body.sets.map((set) => set.row.id);
  const links = body.links.map(planLinkKey);
  const deletedLinks = body.deletedLinks.map(planLinkKey);
  return [
    ...problems,
    ...orderProblems('sets', sets),
    ...orderProblems('reports', idsOf(body.reports)),
    ...orderProblems('links', links),
    ...orderProblems('deletedLinks', deletedLinks),
    ...orderProblems('idleReps', idsOf(body.idleReps)),
    ...bothProblems('sets', sets, deletedSets),
    ...bothProblems('links', links, deletedLinks),
    ...repProblems(body.sets),
  ];
}

const idsOf = (rows: readonly { readonly id: string }[]): string[] => rows.map((entry) => entry.id);

function bothProblems(name: string, live: readonly string[], deleted: readonly string[]): string[] {
  const gone = new Set(deleted);
  return live.some((key) => gone.has(key))
    ? [`body.${name} holds a key that is also marked deleted`]
    : [];
}

function repProblems(sets: readonly WorkoutSet[]): string[] {
  const seen = new Set<string>();
  const problems: string[] = [];
  sets.forEach(({ reps }, i) => {
    if (reps.some((rep, at) => at > 0 && compareReps(reps[at - 1]!, rep) >= 0)) {
      problems.push(`body.sets[${i}].reps is out of order`);
    }
    if (reps.some((rep) => seen.size === seen.add(rep.id).size)) {
      problems.push(`body.sets[${i}].reps holds a rep id used before`);
    }
  });
  return problems;
}
