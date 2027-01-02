// The plan document: one per program, with everything in it (VW-1304).
//
// A plan is never merged row by row. Two plans changed apart are both kept, and the lifter chooses;
// see `choice.ts`.

import { isTargetLoadBasis } from '../../store/types.js';
import { compareText, isPlainObject } from '../document/canonical-json.js';
import {
  check,
  fields,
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
import { PLAN_COLUMNS, type PlanRow, type PlanTable } from './columns.js';

export const PLAN_KIND = 'plan';

/** Rises only when the contents below change, not with the store's schema version. */
export const PLAN_SCHEMA = 1;

/** One step per schema number below `PLAN_SCHEMA`. Never edit a step that has shipped. */
export const PLAN_UPGRADES: readonly UpgradeStep[] = [];

/** The rows of a program, by part. Parents come before children here. */
export interface PlanParts {
  readonly blocks: readonly PlanRow<'training_blocks'>[];
  /**
   * By block, then `seq`; the last one of a block counts. `seq` may already be taken in a store, so
   * a writer replaces all rows of the block at once. The store refuses updates to this table.
   */
  readonly schedules: readonly PlanRow<'block_schedules'>[];
  readonly weeks: readonly PlanRow<'training_weeks'>[];
  readonly workouts: readonly PlanRow<'workout_templates'>[];
  readonly exercises: readonly PlanRow<'planned_exercises'>[];
}

export type PlanPart = keyof PlanParts;

/** A row somebody deleted. One that is merely missing was not. */
export interface DeletedPlanRow {
  readonly part: PlanPart;
  readonly id: string;
  /** For showing only; never use it to decide what is newer. */
  readonly deletedAt: string;
}

export interface PlanBody extends PlanParts {
  /** The program's own columns. Its id is the document id. */
  readonly program: PlanRow<'training_programs'>;
  /** By part, then id. */
  readonly deleted: readonly DeletedPlanRow[];
}

interface PartRule {
  readonly table: PlanTable;
  /** The column naming the parent row, and the part that one is in. */
  readonly parent?: { readonly column: string; readonly part: PlanPart };
}

/** Parents first. */
export const PLAN_PARTS: Readonly<Record<PlanPart, PartRule>> = {
  blocks: { table: 'training_blocks' },
  schedules: { table: 'block_schedules', parent: { column: 'block_id', part: 'blocks' } },
  weeks: { table: 'training_weeks', parent: { column: 'block_id', part: 'blocks' } },
  workouts: { table: 'workout_templates', parent: { column: 'week_id', part: 'weeks' } },
  exercises: {
    table: 'planned_exercises',
    parent: { column: 'workout_template_id', part: 'workouts' },
  },
};

export const PLAN_PART_NAMES = Object.keys(PLAN_PARTS) as PlanPart[];

/** A row of any part, for code that treats all parts alike. */
export type AnyPlanRow = { readonly id: string } & Readonly<Record<string, string | number | null>>;

export const planRows = (body: PlanParts, part: PlanPart): readonly AnyPlanRow[] =>
  body[part] as readonly AnyPlanRow[];

/** A row's identity within the document, as one text. */
export const planRowKey = (part: PlanPart, id: string): string => `${part}:${id}`;

export const parentIdOf = (part: PlanPart, row: AnyPlanRow): string | null => {
  const { parent } = PLAN_PARTS[part];
  return parent === undefined ? null : (row[parent.column] as string);
};

export const livePlanKeys = (body: PlanParts): Set<string> =>
  new Set(
    PLAN_PART_NAMES.flatMap((part) => planRows(body, part).map(({ id }) => planRowKey(part, id))),
  );

export const deletedPlanKeys = (body: PlanBody): Set<string> =>
  new Set(body.deleted.map(({ part, id }) => planRowKey(part, id)));

/** Puts every list in its agreed order. `sealVersion` calls it; the result holds the same rows. */
export function arrangePlan(body: PlanBody): PlanBody {
  return {
    ...body,
    blocks: sortBy(body.blocks, (row) => row.id),
    schedules: [...body.schedules].sort(
      (a, b) => compareText(a.block_id, b.block_id) || a.seq - b.seq,
    ),
    weeks: sortBy(body.weeks, (row) => row.id),
    workouts: sortBy(body.workouts, (row) => row.id),
    exercises: sortBy(body.exercises, (row) => row.id),
    deleted: sortBy(body.deleted, ({ part, id }) => planRowKey(part, id)),
  };
}

const isBasis = (value: unknown): boolean => value === null || isTargetLoadBasis(value);

/** The same as the store's own checks, so that a bad value is refused before it is written. */
const OWN_CHECKS: Readonly<Partial<Record<PlanPart, Readonly<Record<string, Check>>>>> = {
  exercises: { target_load_basis: check(isBasis, 'what a dumbbell weight counts, or null') },
};

const rows = (part: PlanPart): Check =>
  list(rowCheck(PLAN_COLUMNS[PLAN_PARTS[part].table], { id: KEY, ...OWN_CHECKS[part] }));

const SHAPE = fields({
  program: rowCheck(PLAN_COLUMNS.training_programs),
  ...Object.fromEntries(PLAN_PART_NAMES.map((part) => [part, rows(part)])),
  deleted: list(
    fields({
      part: check((value) => PLAN_PART_NAMES.includes(value as PlanPart), 'a part of a plan'),
      id: KEY,
      deletedAt: TEXT,
    }),
  ),
});

/** Everything wrong with a body of the current schema. Names places and columns, never values. */
export function planProblems(body: unknown): string[] {
  const problems = SHAPE(body, 'body');
  // The rules below read fields, so they run only once every field is known to be there.
  return problems.length > 0 || !isPlainObject(body)
    ? problems
    : ruleProblems(body as unknown as PlanBody);
}

function ruleProblems(body: PlanBody): string[] {
  const gone = deletedPlanKeys(body);
  const deleted = body.deleted.map(({ part, id }) => planRowKey(part, id));
  return [
    ...PLAN_PART_NAMES.filter((part) => part !== 'schedules').flatMap((part) =>
      orderProblems(
        part,
        planRows(body, part).map((row) => row.id),
      ),
    ),
    ...scheduleProblems(body),
    ...PLAN_PART_NAMES.flatMap((part) => orphanProblems(body, part)),
    ...orderProblems('deleted', deleted),
    ...([...livePlanKeys(body)].some((key) => gone.has(key))
      ? ['body holds a row that is also marked deleted']
      : []),
  ];
}

function scheduleProblems({ schedules }: PlanBody): string[] {
  const rising = schedules.every((row, i) => {
    const before = schedules[i - 1];
    return (
      before === undefined ||
      (compareText(before.block_id, row.block_id) || before.seq - row.seq) < 0
    );
  });
  const ids = new Set(schedules.map((row) => row.id));
  return rising && ids.size === schedules.length
    ? []
    : ['body.schedules is out of order or holds a key twice'];
}

function orphanProblems(body: PlanBody, part: PlanPart): string[] {
  const { parent } = PLAN_PARTS[part];
  if (parent === undefined) return [];
  const parents = new Set(planRows(body, parent.part).map((row) => row.id));
  return planRows(body, part).every((row) => parents.has(parentIdOf(part, row)!))
    ? []
    : [`body.${part} holds a row whose parent is not in body.${parent.part}`];
}

export const PLAN_DOCUMENT: DocumentType<PlanBody> = {
  kind: PLAN_KIND,
  schema: PLAN_SCHEMA,
  upgrades: PLAN_UPGRADES,
  arrange: arrangePlan,
  problems: planProblems,
};
