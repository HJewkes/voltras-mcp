/**
 * Pure view helpers for the plan-builder and session-completion pages (VW-120).
 *
 * Same seam as `adapter.ts` / the `*-view.ts` mappers: every derivation the two
 * pages need lives here as a plain function over the server's wire types, so the
 * `.tsx` files stay markup and the logic is unit-testable headlessly (the vitest
 * suite only globs `*.test.ts`, so a mapper that lived inside a component could
 * not be covered at all).
 */
import { estimateE1RMFromReps } from '@voltras/workout-analytics';

import { formatMass, type MassUnit } from '../../../ui/live/mass';
import { selectWorkingSets } from '../../../store/working-sets.js';
import { withWeightReading } from '../planned-weight-text';
import type { PlannedWeightReading } from '../../../plan/planned-weight-view';
import type { TargetLoadBasis } from '../../../store/types';
import type { PlanExerciseView, PlanTemplateView, PlanTreeView } from '../../read-models/plan-tree';
import type {
  SessionSummaryExercise,
  SessionSummarySet,
  SessionSummaryView,
} from '../../read-models/session-summary-view';

/** A workout template plus the block/week trail that locates it in the program. */
export interface FlatTemplate {
  template: PlanTemplateView;
  blockName: string;
  weekName: string;
}

/**
 * Flatten the program tree to the list of workouts the builder shows, in
 * block → week → template order. The builder edits ONE workout at a time, so a
 * flat list with a breadcrumb reads better than three levels of nesting; the
 * tree endpoint still returns the real structure.
 */
export function flattenTemplates(tree: PlanTreeView | null): FlatTemplate[] {
  if (tree?.program == null) return [];
  const out: FlatTemplate[] = [];
  for (const block of tree.program.blocks) {
    for (const week of block.weeks) {
      for (const template of week.templates) {
        out.push({
          template,
          blockName: block.name,
          weekName: week.name ?? `Week ${week.orderIndex + 1}`,
        });
      }
    }
  }
  return out;
}

/** What a row's weight counts, where it says so. */
export function statedBasis({ weightReading }: PlanExerciseView): TargetLoadBasis | null {
  if (weightReading?.counts === 'pair') return 'dumbbell_pair';
  return weightReading?.counts === 'each_dumbbell' ? 'dumbbell_each' : null;
}

export const asksBasis = ({ weightReading }: PlanExerciseView): boolean =>
  weightReading?.counts === 'each_or_pair';

/** The plan's rows that still ask what their weight counts, by lift. */
export function askingRows(templates: readonly FlatTemplate[]): ReadonlyMap<string, string[]> {
  const found = new Map<string, string[]>();
  for (const row of templates.flatMap(({ template }) => template.exercises)) {
    if (asksBasis(row)) found.set(row.exerciseId, [...(found.get(row.exerciseId) ?? []), row.id]);
  }
  return found;
}

/**
 * The workout the builder opens on: the one being trained right now, else the
 * next due one (`nextTemplateId`, the server's `plan.next_workout` answer), else
 * the most recently trained, else the first. Opening on the first was opening a
 * lifter with history on their oldest finished workout (VW-949).
 */
export function defaultTemplateId(
  templates: readonly FlatTemplate[],
  activeTemplateId: string | null,
  nextTemplateId: string | null,
): string | null {
  const present = (id: string | null): id is string =>
    id !== null && templates.some((t) => t.template.id === id);
  if (present(activeTemplateId)) return activeTemplateId;
  if (present(nextTemplateId)) return nextTemplateId;
  const lastTrained = [...templates].reverse().find((t) => t.template.completed);
  return lastTrained?.template.id ?? templates[0]?.template.id ?? null;
}

/**
 * Keep the caller's selected workout selected across polls, falling back to
 * {@link defaultTemplateId}. Without this, every 2 s poll would bounce the
 * editor back to the default mid-edit.
 */
export function resolveSelectedTemplateId(
  templates: readonly FlatTemplate[],
  selected: string | null,
  defaultId: string | null,
): string | null {
  if (selected !== null && templates.some((t) => t.template.id === selected)) return selected;
  return defaultId;
}

/**
 * Split the list at the default workout: the rows before it start collapsed, so
 * the workout the page opened on is the first row a lifter with months of
 * finished workouts sees. No default, or the default first, hides nothing.
 */
export function splitAtDefault(
  templates: readonly FlatTemplate[],
  defaultId: string | null,
): { earlier: FlatTemplate[]; fromDefault: FlatTemplate[] } {
  const at = Math.max(
    0,
    templates.findIndex((t) => t.template.id === defaultId),
  );
  return { earlier: templates.slice(0, at), fromDefault: templates.slice(at) };
}

/**
 * `unit`-suffixed weight string, rounded via {@link formatMass}: `100 lb` /
 * `45 kg` / `12,040 lb`. This page's own singular-`lb` convention (vs. the live page's
 * `lbs`) is kept regardless of `formatMass`'s `unit` label. Null/undefined/NaN
 * render `'—'`, matching {@link formatNumber} (VW-196).
 */
export function formatWeightLbs(
  valueLbs: number | null | undefined,
  unit: MassUnit = 'lbs',
): string {
  if (valueLbs === null || valueLbs === undefined || !Number.isFinite(valueLbs)) return '—';
  return `${formatMass(valueLbs, unit).value.toLocaleString('en-US')} ${unit === 'kg' ? 'kg' : 'lb'}`;
}

/**
 * A planned weight with what it counts (VW-1176): `80 lb total (40 each)` on a shared bar, and
 * `80 lb, each or total?` while nobody has said. A bare number needs no word beside it.
 */
export function plannedWeightText(
  valueLbs: number,
  reading: PlannedWeightReading | undefined,
  unit: MassUnit = 'lbs',
): string {
  return withWeightReading(formatWeightLbs(valueLbs, unit), reading, unit);
}

/**
 * One-line prescription for a planned exercise, e.g. `3 × 8-12 @ 135 lb`. Only
 * the parts the plan actually specifies appear — a bare "do 3 sets" prescription
 * renders `3 sets`, never an invented rep range or load.
 */
export function prescriptionLine(exercise: PlanExerciseView, unit: MassUnit = 'lbs'): string {
  const reps = repRange(exercise.targetRepsLow, exercise.targetRepsHigh);
  const head = reps === null ? `${exercise.targetSets} sets` : `${exercise.targetSets} × ${reps}`;
  const parts = [head];
  if (exercise.targetWeightLbs !== undefined) {
    parts.push(`@ ${plannedWeightText(exercise.targetWeightLbs, exercise.weightReading, unit)}`);
  }
  if (exercise.targetRpe !== undefined) parts.push(`RPE ${exercise.targetRpe}`);
  if (exercise.restSec !== undefined) parts.push(`${exercise.restSec}s rest`);
  return parts.join(' · ');
}

/** `8-12`, `8`, or null when the plan prescribes no rep band. */
export function repRange(low: number | undefined, high: number | undefined): string | null {
  if (low === undefined) return null;
  if (high === undefined || high === low) return `${low}`;
  return `${low}-${high}`;
}

/** Next session's target load, as the server worked it out. Null when there is none to name. */
export function nextTargetWeightLbs(exercise: SessionSummaryExercise): number | null {
  return exercise.progression?.nextLoadLbs ?? null;
}

/** One decimal place, or `'—'` for an absent measurement. Never invents a zero. */
export function formatNumber(value: number | null | undefined, unit = ''): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const rounded = Math.round(value * 10) / 10;
  return unit === '' ? `${rounded}` : `${rounded} ${unit}`;
}

// ── Session-completion derivations ───────────────────────────────────────────

/**
 * One point on an exercise's within-session estimated-1RM curve, in the exact
 * shape titan's `StrengthTrendChart` consumes.
 *
 * `date` is the SET's ISO timestamp, not a calendar day: the chart's x-axis is
 * ordinal (it lays points out evenly and labels them from `sessionLabel`), so
 * feeding it a set-level timestamp draws the intra-session curve without lying
 * about the axis. `sessionLabel` carries the human label the chart actually
 * prints (`Set 3`).
 */
export interface E1RMPoint {
  date: string;
  e1rm: number;
  isPR?: boolean;
  sessionLabel?: string;
}

/**
 * The exercise's working sets as an estimated-1RM curve.
 *
 * e1RM is the honest way to put sets of DIFFERENT loads and rep counts on one
 * axis — a raw load line reads as "got weaker" whenever a back-off set follows a
 * top set, and a raw rep line ignores load entirely. It is computed by
 * `@voltras/workout-analytics`'s `estimateE1RMFromReps`, the same estimator the
 * rest of the system uses, rather than a second Epley formula transcribed here.
 *
 * Non-working sets are excluded via the shared `selectWorkingSets` predicate
 * (VW-283) — a warm-up, probe or technique rung is not evidence about strength,
 * and neither is an unflagged heavy-primer at working weight. A working set
 * with no recorded load or no reps is dropped too — an e1RM from a missing
 * weight is a fabricated number, so those sets simply have no point rather
 * than a zero one.
 *
 * `isPR` marks the session's best point, which is what the chart's ★ means here:
 * best OF THIS SESSION. It deliberately does NOT claim an all-time PR — this page
 * only ever receives one session, so it cannot know (see `sources/design/`).
 */
export function e1rmSeries(exercise: SessionSummaryExercise): E1RMPoint[] {
  const points: E1RMPoint[] = [];
  for (const set of selectWorkingSets(exercise.sets)) {
    const e1rm = setE1rm(set);
    if (e1rm === null) continue;
    points.push({
      date: set.startedAt,
      e1rm,
      sessionLabel: `Set ${set.index}`,
    });
  }
  const best = points.reduce<number>((max, p) => Math.max(max, p.e1rm), 0);
  return points.map((p) => (p.e1rm === best && points.length > 1 ? { ...p, isPR: true } : p));
}

/** A set's estimated 1RM. On a shared bar it is the bar's, as history and goals read it. */
export function setE1rm(set: SessionSummarySet): number | null {
  const { weightLbs, repCount } = set.barLoad === undefined ? set : (set.barLoad.effort ?? NO_LOAD);
  if (weightLbs === null || weightLbs <= 0 || repCount <= 0) return null;
  return Math.round(estimateE1RMFromReps(weightLbs, repCount).e1RM * 10) / 10;
}

const NO_LOAD = { weightLbs: null, repCount: 0 };

/**
 * Percentage change in estimated 1RM from the exercise's first working set to its
 * last — the one-line "how did this exercise decay" readout under the chart.
 *
 * Deliberately NOT `analyzeTrend`/`detectPlateau` from workout-analytics: those
 * fit a slope PER DAY over a multi-session window, and every point here lands
 * inside the same ~45-minute session, so the per-day slope they'd report is an
 * artefact of the tiny time denominator rather than a fact about the athlete.
 * They become the right call the moment this page can see history (see the
 * component-gap note).
 *
 * Null with fewer than two points — a single set has no direction.
 */
export function e1rmChangePct(points: readonly E1RMPoint[]): number | null {
  const first = points[0];
  const last = points[points.length - 1];
  if (first === undefined || last === undefined || points.length < 2 || first.e1rm === 0) {
    return null;
  }
  return ((last.e1rm - first.e1rm) / first.e1rm) * 100;
}

/** Session-wide totals for the summary header. */
export interface SessionRollup {
  exerciseCount: number;
  setCount: number;
  totalReps: number;
  /** Σ per-exercise volume. Null when NO exercise recorded a load — a gap, not a 0. */
  volumeLbs: number | null;
  /** Wall-clock minutes from first set to session end, or null while in progress. */
  durationMin: number | null;
}

/** Fold the per-exercise cards into the header's session-level totals. */
export function sessionRollup(summary: SessionSummaryView): SessionRollup {
  let volume: number | null = null;
  let setCount = 0;
  let totalReps = 0;
  for (const exercise of summary.exercises) {
    setCount += exercise.setCount;
    totalReps += exercise.totalReps;
    if (exercise.volumeLbs !== null) volume = (volume ?? 0) + exercise.volumeLbs;
  }
  return {
    exerciseCount: summary.exercises.length,
    setCount,
    totalReps,
    volumeLbs: volume,
    durationMin: sessionDurationMin(summary),
  };
}

/** Whole minutes the session ran, or null while it is still open. */
function sessionDurationMin(summary: SessionSummaryView): number | null {
  const { startedAt, endedAt } = summary.session;
  if (endedAt === null) return null;
  const ms = Date.parse(endedAt) - Date.parse(startedAt);
  if (!Number.isFinite(ms) || ms < 0) return null;
  return Math.round(ms / 60_000);
}

/**
 * A completed set's load. A numeric `weightLbs` (Weight Training) formats
 * through `formatWeightLbs` so the display toggle applies; a Band/Damper/
 * Isokinetic set carries no `weightLbs` (#271), so its server-computed
 * `loadLabel` (VMCP-02.74, `describeLoad`) passes through unconverted — a
 * label with no number in it is never a mass to convert.
 */
export function setLoad(
  set: Pick<SessionSummarySet, 'weightLbs' | 'loadLabel' | 'isPerHand'>,
  unit: MassUnit = 'lbs',
): string {
  if (set.weightLbs === null) return set.loadLabel;
  return `${formatWeightLbs(set.weightLbs, unit)}${set.isPerHand ? ' each' : ''}`;
}

/**
 * True for a set worth listing on the completion screen — one that recorded at
 * least one rep (VMCP-02.83). Mirrors `isRealCompletedSet` in `ui/live/model.ts`:
 * the only path that closes a set with zero reps is the inactivity force-close, and
 * a lifter who walked away leaving nothing recorded has nothing here to recap.
 */
export function isRealSummarySet(set: SessionSummarySet): boolean {
  return set.repCount > 0;
}

/** The exercise's sets worth listing — see {@link isRealSummarySet}. */
export function visibleSets(exercise: SessionSummaryExercise): SessionSummarySet[] {
  return exercise.sets.filter(isRealSummarySet);
}
