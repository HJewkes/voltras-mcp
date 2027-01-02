// What a choice screen has to show about two plans (VW-1304): where they differ, in plan order.
// Gives places and values; the screen supplies the words.

import { compareText } from '../document/canonical-json.js';
import {
  PLAN_PART_NAMES,
  PLAN_PARTS,
  parentIdOf,
  planRows,
  type AnyPlanRow,
  type PlanBody,
  type PlanPart,
} from './schema.js';

/** Where in the plan. A level below the difference is `null`. */
export interface PlanPlace {
  readonly block: string | null;
  /** The week's place in its block, from 1. */
  readonly week: number | null;
  readonly workout: string | null;
  readonly exerciseId: string | null;
}

export interface PlanDifference {
  readonly part: PlanPart | 'program';
  /** The row's id, to look it up in either plan. For a schedule, its block's. `null` for the program. */
  readonly id: string | null;
  readonly place: PlanPlace;
  /**
   * - `changed`: in both plans; `values` holds the columns that differ.
   * - `only_first`, `only_second`: the other plan lacks it, with everything in it. Nothing below it
   *   is listed.
   */
  readonly is: 'changed' | 'only_first' | 'only_second';
  readonly values: Readonly<
    Record<
      string,
      { readonly first: string | number | null; readonly second: string | number | null }
    >
  >;
}

/**
 * Columns that say nothing a lifter would recognise, or that only repeat where the row is. The reason
 * for a load is one: two plans that differ in nothing else ask the same of the lifter.
 */
const UNSHOWN = new Set([
  ...['id', 'external_id', 'seq', 'declared_at', 'changed_by', 'created_at'],
  'load_reason_json',
]);

/**
 * Every difference between two versions of one program. A block's calendar counts as one thing: the
 * schedule in force is compared, not the history behind it.
 */
export function planDifferences(first: PlanBody, second: PlanBody): PlanDifference[] {
  const sides = [indexPlan(first), indexPlan(second)] as const;
  const program = changedValues({ id: '', ...first.program }, { id: '', ...second.program });
  const found = PLAN_PART_NAMES.flatMap((part) => partDifferences(part, sides[0], sides[1]));
  const nowhere = { block: null, week: null, workout: null, exerciseId: null };
  return [
    ...(Object.keys(program).length > 0
      ? [{ part: 'program', id: null, place: nowhere, is: 'changed', values: program } as const]
      : []),
    ...found.sort((a, b) => comparePlaces(a.order, b.order)).map(({ difference }) => difference),
  ];
}

type Index = Readonly<Record<PlanPart, ReadonlyMap<string, AnyPlanRow>>>;

function indexPlan(body: PlanBody): Index {
  const entries = PLAN_PART_NAMES.map((part) => {
    // Arranged by `seq`, so the schedule in force is the one left standing for its block.
    const keyOf = (row: AnyPlanRow): string =>
      part === 'schedules' ? parentIdOf(part, row)! : row.id;
    const rows = [...planRows(body, part)];
    if (part === 'schedules') rows.sort((a, b) => Number(a['seq']) - Number(b['seq']));
    return [part, new Map(rows.map((row) => [keyOf(row), row]))];
  });
  return Object.fromEntries(entries) as Index;
}

interface Found {
  readonly difference: PlanDifference;
  readonly order: readonly (string | number)[];
}

function partDifferences(part: PlanPart, first: Index, second: Index): Found[] {
  const keys = new Set([...first[part].keys(), ...second[part].keys()]);
  return [...keys].flatMap((key): Found[] => {
    const [a, b] = [first[part].get(key), second[part].get(key)];
    const index = a === undefined ? second : first;
    const row = (a ?? b)!;
    const { place, order } = locate(part, row, index);
    const found = (is: PlanDifference['is'], values: PlanDifference['values']): Found[] => [
      { difference: { part, id: key, place, is, values }, order },
    ];
    if (a !== undefined && b !== undefined) {
      const values = changedValues(a, b);
      return Object.keys(values).length === 0 ? [] : found('changed', values);
    }
    const { parent } = PLAN_PARTS[part];
    const parentId = parentIdOf(part, row);
    const other = a === undefined ? first : second;
    if (parent !== undefined && !other[parent.part].has(parentId!)) return [];
    return found(a === undefined ? 'only_second' : 'only_first', {});
  });
}

function changedValues(first: AnyPlanRow, second: AnyPlanRow): PlanDifference['values'] {
  const names = Object.keys(first).filter(
    (name) => !UNSHOWN.has(name) && first[name] !== second[name],
  );
  return Object.fromEntries(
    names.map((name) => [name, { first: first[name]!, second: second[name]! }]),
  );
}

function locate(part: PlanPart, row: AnyPlanRow, index: Index) {
  const chain = new Map<PlanPart, AnyPlanRow>([[part, row]]);
  for (let at = part, current = row; ; ) {
    const { parent } = PLAN_PARTS[at];
    if (parent === undefined) break;
    current = index[parent.part].get(parentIdOf(at, current)!)!;
    at = parent.part;
    chain.set(at, current);
  }
  const [block, week] = [chain.get('blocks')!, chain.get('weeks')];
  const [workout, exercise] = [chain.get('workouts'), chain.get('exercises')];
  const place: PlanPlace = {
    block: block['name'] as string,
    week: week === undefined ? null : weekNumber(week, index),
    workout: (workout?.['name'] as string | undefined) ?? null,
    exerciseId: (exercise?.['exercise_id'] as string | undefined) ?? null,
  };
  const order = [block, week, workout, exercise].flatMap((level) =>
    level === undefined ? [] : [level['order_index'] as number, level.id],
  );
  return { place, order };
}

/** Counted, not read from `order_index`, which may start at 0 or skip numbers. */
function weekNumber(week: AnyPlanRow, index: Index): number {
  const before = [...index.weeks.values()].filter(
    (other) =>
      other['block_id'] === week['block_id'] &&
      Number(other['order_index']) < Number(week['order_index']),
  );
  return before.length + 1;
}

function comparePlaces(a: readonly (string | number)[], b: readonly (string | number)[]): number {
  for (const [i, left] of a.entries()) {
    const right = b[i];
    if (right === undefined) return 1;
    const order =
      typeof left === 'number' && typeof right === 'number'
        ? left - right
        : compareText(String(left), String(right));
    if (order !== 0) return order;
  }
  return a.length - b.length;
}
