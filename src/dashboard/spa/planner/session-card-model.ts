/**
 * What each exercise card on the session summary says (VW-1177): one row per set, the reason
 * behind the verdict, and which column a card goes in. Pure, like `session-summary-model.ts`.
 */
import type { RepBandClass } from '../../../analytics/rep-band.js';
import { SUMMARY_FRAGMENTS as LINES } from '../../../coach-copy/dashboard.js';
import { fillSlots } from '../../../coach-copy/fill.js';
import { selectWorkingSets } from '../../../store/working-sets.js';
import { formatMass, type MassUnit } from '../live-page/mass';
import { formatWeightLbs, setLoad, visibleSets } from './planner-model';
import { bestE1rmIndex, e1rmBySet, repMarks, setKind, topBarSet } from './session-summary-model';
import type {
  SessionSummaryExercise,
  SessionSummarySet,
} from '../../read-models/session-summary-view';

/** One set as the card lists it. */
export interface CardRow {
  id: string;
  /** The working set's number within its lift ("2", "2 L"), or what else it was ("Warm-up"). */
  name: string;
  isWorking: boolean;
  reps: number;
  mark: RepBandClass | null;
  load: string;
  /** Null without a reading for the last rep: a gap there is not a full slowdown. */
  lossPct: number | null;
  bestMps: number | null;
  e1rm: number | null;
  isBestE1rm: boolean;
  /** One bar per rep with a readable speed. */
  speeds: number[];
}

export function cardRows(exercise: SessionSummaryExercise, unit: MassUnit): CardRow[] {
  const working = new Set(selectWorkingSets(exercise.sets));
  const counted = exercise.sets.map((set) => ({ ...set, repCount: repsOf(set) }));
  const marks = new Map(repMarks({ ...exercise, sets: counted }).map((m) => [m.index, m.mark]));
  const e1rm = new Map(e1rmBySet(exercise).map((s) => [s.index, s.e1rm]));
  const best = bestE1rmIndex(exercise);
  const numberOf = workingNumbers(exercise.sets.filter((set) => working.has(set)));
  return visibleSets(exercise)
    .filter(isFirstOfItsBarSet)
    .map((set) => ({
      id: set.id,
      name: working.has(set)
        ? `${numberOf(set)}${sideSuffix(set)}`
        : capitalised(`${setKind(set, false)}${sideSuffix(set)}`),
      isWorking: working.has(set),
      reps: repsOf(set),
      mark: marks.get(set.index) ?? null,
      load: loadOf(set, unit),
      e1rm: e1rm.get(set.index) ?? null,
      isBestE1rm: set.index === best,
      ...speedReadings(set),
    }));
}

/** One session can hold both units' rows of a shared bar, which is one set. */
function isFirstOfItsBarSet(
  set: SessionSummarySet,
  position: number,
  sets: readonly SessionSummarySet[],
): boolean {
  if (set.barSet == null || set.bilateralGroupId === null) return true;
  return sets.findIndex((other) => other.bilateralGroupId === set.bilateralGroupId) === position;
}

const repsOf = (set: SessionSummarySet): number => set.barSet?.repCount ?? set.repCount;

function loadOf(set: SessionSummarySet, unit: MassUnit): string {
  return set.barSet == null
    ? setLoad(set, unit)
    : `${formatWeightLbs(set.barSet.totalLbs, unit)} total`;
}

/** "Cables: 40 + 40 lb. Bar weight not measured.": what a shared bar's total adds up. */
export function barLoadsLine(exercise: SessionSummaryExercise, unit: MassUnit): string | null {
  const bar = topBarSet(exercise);
  if (bar === null) return null;
  const [own, other] = bar.unitLbs.map((lbs) => `${formatMass(lbs, unit).value}`);
  return fillSlots(LINES.barLoadsLabel.text, {
    own: own ?? '',
    other: other ?? '',
    unit: unit === 'kg' ? 'kg' : 'lb',
  });
}

/** Counts efforts, so the two sides of one set share its number. */
function workingNumbers(sets: readonly SessionSummarySet[]): (set: SessionSummarySet) => number {
  const keyOf = (set: SessionSummarySet): string => set.bilateralGroupId ?? set.id;
  const order = [...new Set(sets.map(keyOf))];
  return (set) => order.indexOf(keyOf(set)) + 1;
}

/** A shared bar is one set with no side, whichever unit's session this is. */
function sideSuffix(set: SessionSummarySet): string {
  if (set.barSet != null) return '';
  if (set.side === 'left') return ' L';
  return set.side === 'right' ? ' R' : '';
}

const isReadable = (mps: number | undefined): mps is number =>
  mps !== undefined && Number.isFinite(mps) && mps > 0;

/** A rep whose speed is missing or 0 gets no bar, and no share in the slowdown. */
function speedReadings(set: SessionSummarySet): Pick<CardRow, 'lossPct' | 'bestMps' | 'speeds'> {
  const speeds = set.repVelocities.filter(isReadable);
  return {
    speeds,
    lossPct: isReadable(set.repVelocities.at(-1)) ? set.velocityLossPct : null,
    bestMps: isReadable(set.bestRepVelocity ?? undefined) ? set.bestRepVelocity : null,
  };
}

function capitalised(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "Set 3 slowed 23% · range and tempo held": what the verdict read, in words. */
export function verdictReason(
  exercise: SessionSummaryExercise,
  rows: readonly CardRow[],
): string | null {
  if (exercise.verdict === null) return null;
  const { rom, tempo } = exercise.verdict.dimensions;
  const form =
    rom === 'ok' && tempo === 'ok'
      ? LINES.formHeldLabel.text
      : [ROM_WORDS[rom], TEMPO_WORDS[tempo]].join(', ');
  return [slowdown(exercise, rows), form].filter((part) => part !== null).join(' · ');
}

const ROM_WORDS = {
  ok: LINES.rangeHeldLabel.text,
  warn: LINES.rangeShortLabel.text,
  alarm: LINES.rangeCutLabel.text,
} as const;
const TEMPO_WORDS = {
  ok: LINES.tempoHeldLabel.text,
  warn: LINES.tempoSlippingLabel.text,
  alarm: LINES.tempoLostLabel.text,
} as const;

function slowdown(exercise: SessionSummaryExercise, rows: readonly CardRow[]): string | null {
  const read = visibleSets(exercise).find((set) => set.index === exercise.verdictSetIndex);
  const row = rows.find((candidate) => candidate.id === read?.id);
  if (row === undefined || row.lossPct === null) return null;
  return fillSlots(LINES.setSlowedLabel.text, {
    set: row.isWorking ? `Set ${row.name}` : row.name,
    lossPct: `${Math.round(row.lossPct)}`,
  });
}

/** "Best rep 0.62 m/s, last 0.53 · est. max 168 lb (best)": an opened set in figures. */
export function repFacts(row: CardRow, unit: MassUnit): string {
  const best = Math.max(...row.speeds);
  const last = row.speeds.at(-1) ?? best;
  const speed = `Best rep ${best.toFixed(2)} m/s, last ${last.toFixed(2)}`;
  if (row.e1rm === null) return speed;
  return `${speed} · est. max ${formatWeightLbs(row.e1rm, unit)}${row.isBestE1rm ? ' (best)' : ''}`;
}

/** A card's name, plan, result and next time take about as much room as this many sets. */
const CARD_BASE_ROWS = 6;

/**
 * The column each card goes in: the shortest so far, so a long card leaves no hole beside it.
 * Cards can sit out of workout order past the first row, which the owner chose (2026-12-30).
 */
export function columnOfEach(
  exercises: readonly SessionSummaryExercise[],
  columns: number,
): number[] {
  const heights = Array.from({ length: columns }, () => 0);
  return exercises.map((exercise) => {
    const column = heights.indexOf(Math.min(...heights));
    heights[column] = (heights[column] ?? 0) + CARD_BASE_ROWS + visibleSets(exercise).length;
    return column;
  });
}
