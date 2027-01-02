// Two versions of a plan, as the lines a lifter compares (VW-1304). Pure.
//
// The same change in several weeks is one line. A change in a column that no line can say still shows,
// as a setting that differs: nothing may look equal that is not.

import { withWeightReading } from '../../dashboard/spa/planned-weight-text.js';
import type { LiftUnits } from '../../plan/lift-units.js';
import type { PlannedLoadRow } from '../../plan/planned-load.js';
import { readPlannedWeight } from '../../plan/planned-weight-view.js';
import { isTargetLoadBasis, PLANNED_WEIGHT_SCALES } from '../../store/types.js';
import { placedBlocks } from '../../sync/plan/calendars.js';
import type { PlanDifference } from '../../sync/plan/differences.js';
import { planRows, type AnyPlanRow, type PlanBody } from '../../sync/plan/schema.js';
import { repsText } from '../planner/load-words.js';
import type { ChangeGroup, ChangeLine } from './types.js';
import { datesText, weeksText } from './words.js';

export interface LiftFacts {
  readonly name: string;
  /** What holds its load, and so what a planned weight can count. */
  readonly units: LiftUnits;
}
export type LiftLookup = (exerciseId: string) => LiftFacts;

const ABSENT = 'Not in it';

interface Said {
  /** The columns this text covers. */
  readonly columns: readonly string[];
  readonly text: (row: AnyPlanRow) => string;
}

const text = (row: AnyPlanRow, column: string): string | null =>
  row[column] === null || row[column] === undefined ? null : String(row[column]);
const orElse =
  (column: string, without: string) =>
  (row: AnyPlanRow): string =>
    text(row, column) ?? without;

export function changeGroups(
  first: PlanBody,
  second: PlanBody,
  differences: readonly PlanDifference[],
  liftOf: LiftLookup,
): ChangeGroup[] {
  const found = differences.flatMap((difference) =>
    linesFor(difference, [first, second], liftOf).map((line) => ({ line, at: difference.place })),
  );
  return inGroups(mergeWeeks(found));
}

interface Placed {
  readonly line: ChangeLine;
  readonly at: { readonly block: string | null; readonly week: number | null };
}
interface Merged {
  readonly line: ChangeLine;
  readonly block: string | null;
  readonly weeks: number[];
}

/** One line for the same change in the same block, with every week it is in. */
function mergeWeeks(found: readonly Placed[]): Merged[] {
  const merged = new Map<string, Merged>();
  for (const { line, at } of found) {
    const key = JSON.stringify([at.block, at.week === null, line]);
    const known = merged.get(key) ?? { line, block: at.block, weeks: [] };
    if (at.week !== null) known.weeks.push(at.week);
    merged.set(key, known);
  }
  return [...merged.values()];
}

function inGroups(merged: readonly Merged[]): ChangeGroup[] {
  const groups = new Map<string | null, ChangeLine[]>();
  for (const { line, block, weeks } of merged) {
    const where = weeks.length === 0 ? block : `${block} · ${weeksText(weeks)}`;
    groups.set(where, [...(groups.get(where) ?? []), line]);
  }
  return [...groups].map(([where, lines]) => ({ where, lines }));
}

type Bodies = readonly [PlanBody, PlanBody];

function linesFor(difference: PlanDifference, bodies: Bodies, liftOf: LiftLookup): ChangeLine[] {
  const { part, id, place, is } = difference;
  if (part === 'schedules') return [dateLine(id!, bodies)];
  const rows = bodies.map((body) => rowIn(body, part, id)) as [AnyPlanRow?, AnyPlanRow?];
  const what = whatFor(difference, rows, liftOf);
  if (part === 'exercises') return exerciseLines(what, difference, rows, liftOf);
  if (is !== 'changed') return [{ what, sides: presence(is, 'In it') }];
  const [one, other] = rows as [AnyPlanRow, AnyPlanRow];
  const said = ROW_WORDS[part];
  const lines = said.flatMap(({ name, ...words }) => {
    const sides = [words.text(one), words.text(other)] as const;
    return sides[0] === sides[1]
      ? []
      : [{ what: place.workout ? `${what}: ${name}` : name, sides }];
  });
  return hasUnsaid(difference, said, [one, other]) ? [...lines, { what, sides: null }] : lines;
}

function rowIn(
  body: PlanBody,
  part: Exclude<PlanDifference['part'], 'schedules'>,
  id: string | null,
): AnyPlanRow | undefined {
  if (part === 'program') return { id: '', ...body.program };
  return planRows(body, part).find((row) => row.id === id);
}

const presence = (is: 'only_first' | 'only_second', there: string): readonly [string, string] =>
  is === 'only_first' ? [there, ABSENT] : [ABSENT, there];

/** Also a column whose two values read the same: its line would show no difference. */
const hasUnsaid = (
  { values }: PlanDifference,
  said: readonly Said[],
  [one, other]: readonly [AnyPlanRow, AnyPlanRow],
): boolean => {
  const differing = said.filter((entry) => entry.text(one) !== entry.text(other));
  const covered = new Set(differing.flatMap(({ columns }) => columns));
  return Object.keys(values).some((column) => !covered.has(column));
};

function whatFor(
  { part, place }: PlanDifference,
  rows: readonly [AnyPlanRow?, AnyPlanRow?],
  liftOf: LiftLookup,
): string {
  switch (part) {
    case 'program':
      return 'Program';
    case 'blocks':
      return 'Block';
    case 'weeks':
      return 'Week';
    case 'workouts':
      return place.workout!;
    default: {
      const row = (rows[0] ?? rows[1])!;
      return `${place.workout}: ${liftOf(String(row['exercise_id'])).name}`;
    }
  }
}

const named = (name: string, columns: string[], say: Said['text']): Said & { name: string } => ({
  name,
  columns,
  text: say,
});
const weekCount = (row: AnyPlanRow): string =>
  row['weeks_count'] === 1 ? '1 week' : `${row['weeks_count']} weeks`;
const place = (row: AnyPlanRow): string => `Place ${Number(row['order_index']) + 1}`;

const ROW_WORDS = {
  program: [
    named('Name', ['name'], orElse('name', '')),
    named('About', ['description'], orElse('description', 'Nothing')),
    named('In use', ['archived_at'], (row) => (row['archived_at'] === null ? 'Yes' : 'Archived')),
  ],
  blocks: [
    named('Block name', ['name'], orElse('name', '')),
    named('Length', ['weeks_count'], weekCount),
    named('Focus', ['focus'], orElse('focus', 'None')),
    named('Note', ['notes'], orElse('notes', 'None')),
    named('Order', ['order_index'], place),
  ],
  weeks: [
    named('Kind of week', ['is_deload'], (row) => (row['is_deload'] === 1 ? 'Easy' : 'Normal')),
    named('Week name', ['name'], orElse('name', 'None')),
    named('Phase', ['phase_type'], orElse('phase_type', 'None')),
    named('Order', ['order_index'], place),
  ],
  workouts: [
    named('name', ['name'], orElse('name', '')),
    named('day', ['day_label'], orElse('day_label', 'Not set')),
    named('note', ['notes'], orElse('notes', 'None')),
    named('order', ['order_index'], place),
  ],
} satisfies Record<string, readonly (Said & { name: string })[]>;

/** One line per lift: always its sets and reps, then whatever else differs. */
function exerciseLines(
  what: string,
  difference: PlanDifference,
  [one, other]: readonly [AnyPlanRow?, AnyPlanRow?],
  liftOf: LiftLookup,
): ChangeLine[] {
  const words = exerciseWords(liftOf);
  const full = (row: AnyPlanRow): string =>
    [words.sets, words.load].map((w) => w.text(row)).join(' · ');
  if (difference.is !== 'changed') {
    return [{ what, sides: presence(difference.is, full((one ?? other)!)) }];
  }
  const said = Object.values(words);
  const differing = said.filter(({ text: say }) => say(one!) !== say(other!));
  const extra = differing.filter((entry) => entry !== words.sets);
  const side = (row: AnyPlanRow): string =>
    [words.sets, ...extra].map(({ text: say }) => say(row)).join(' · ');
  return [
    ...(differing.length === 0 ? [] : [{ what, sides: [side(one!), side(other!)] as const }]),
    ...(hasUnsaid(difference, said, [one!, other!]) ? [{ what, sides: null }] : []),
  ];
}

const exerciseWords = (liftOf: LiftLookup) =>
  ({
    sets: {
      columns: ['target_sets', 'target_reps_low', 'target_reps_high'],
      text: setsText,
    },
    lift: { columns: ['exercise_id'], text: (row) => liftOf(String(row['exercise_id'])).name },
    load: {
      columns: ['target_weight_lbs', 'target_weight_scale', 'target_load_basis'],
      text: (row) => loadText(row, liftOf(String(row['exercise_id']))),
    },
    effort: { columns: ['target_rpe', 'target_rir'], text: effortText },
    rest: { columns: ['rest_sec'], text: restText },
    note: {
      columns: ['notes'],
      text: (row) => (row['notes'] === null ? 'no note' : `“${row['notes']}”`),
    },
    order: { columns: ['order_index'], text: (row) => place(row).toLowerCase() },
  }) satisfies Record<string, Said>;

function setsText(row: AnyPlanRow): string {
  const [low, high] = [row['target_reps_low'], row['target_reps_high']] as (number | null)[];
  const sets = row['target_sets'];
  if (low === null && high === null) return sets === 1 ? '1 set' : `${sets} sets`;
  return `${sets} × ${repsText({ repsLow: low ?? null, repsHigh: high ?? null })}`;
}

/** A load always says what it counts. One that nobody explained says that. */
function loadText(row: AnyPlanRow, { units }: LiftFacts): string {
  const weight = weightOf(row);
  if (weight.targetWeightLbs === undefined) return 'no weight set';
  const reading = readPlannedWeight(weight, units);
  // A total stands alone: two columns on a phone have no room for what each unit gets.
  const shown = reading.counts === 'total' ? ({ counts: 'total' } as const) : reading;
  return withWeightReading(`${weight.targetWeightLbs} lb`, shown, 'lbs');
}

function weightOf(row: AnyPlanRow): PlannedLoadRow {
  const { target_weight_lbs: lbs, target_weight_scale: scale, target_load_basis: basis } = row;
  const externalId = text(row, 'external_id');
  const targetWeightScale = PLANNED_WEIGHT_SCALES.find((one) => one === scale);
  return {
    ...(typeof lbs === 'number' && { targetWeightLbs: lbs }),
    ...(targetWeightScale && { targetWeightScale }),
    targetLoadBasis: isTargetLoadBasis(basis) ? basis : undefined,
    ...(externalId !== null && { externalId }),
  };
}

function effortText(row: AnyPlanRow): string {
  const [rpe, rir] = [row['target_rpe'], row['target_rir']];
  const said = [
    ...(rpe === null ? [] : [`RPE ${rpe}`]),
    ...(rir === null ? [] : [`${rir} ${rir === 1 ? 'rep' : 'reps'} left`]),
  ];
  return said.length === 0 ? 'no effort set' : said.join(', ');
}

function restText(row: AnyPlanRow): string {
  const rest = row['rest_sec'] as number | null;
  if (rest === null) return 'rest not set';
  const [minutes, seconds] = [Math.floor(rest / 60), rest % 60];
  return `${minutes}:${String(seconds).padStart(2, '0')} rest`;
}

/** The dates in force. An archived program has them too, so the archive date is left out. */
function dateLine(blockId: string, bodies: Bodies): ChangeLine {
  const [one, other] = bodies.map((body) => {
    const inUse = { ...body, program: { ...body.program, archived_at: null } };
    const block = placedBlocks('', inUse).find((placed) => placed.blockId === blockId);
    return block === undefined ? 'No dates' : datesText(block.startsOn, block.endsOn);
  }) as [string, string];
  return { what: 'Dates', sides: one === other ? null : [one, other] };
}
