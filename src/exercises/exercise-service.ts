// Catalog wrapper for the exercise library.
//
// `ExerciseService` is a stateless, side-effect-free wrapper around
// `@voltras/workout-analytics`'s exercise catalog (R22). Wave 2C's
// `bootstrapState()` instantiates a single shared instance and stashes it on
// `state.exercises`; Wave 3 `exercise.search` / `exercise.get` tools and the
// `session.start` `exerciseId` validation step are the only callers.
//
// Why a class rather than free functions: every other long-lived collaborator
// on `ServerState` is a class (`LiveState`, `SessionStore` impls); keeping the
// shape uniform simplifies dependency injection in tests.
//
// ── Upstream-version note ─────────────────────────────────────────────────
// The exercise catalog API (`searchExercises`, `getExerciseById`, the
// `Exercise` type) ships in `@voltras/workout-analytics` v1.x and is not
// re-exported from the v0.2.0 entry point pinned in `package.json`. The
// runtime functions still resolve via the same module specifier; we cast the
// module namespace to the catalog surface so the wrapper compiles today and
// flips to a plain `import { searchExercises, getExerciseById } from ...`
// once VMCP bumps to a workout-analytics release that publishes the catalog.
// The local `Exercise` interface mirrors the published catalog shape (per
// `workout-analytics/src/exercises/types.ts`) and is the contract Wave 3
// returns to MCP clients — extra upstream fields stay invisible across the
// transport boundary as required by R22.
import * as analytics from '@voltras/workout-analytics';

import { isLoggedLift } from './logged-lift.js';

/**
 * Public catalog entry returned by `exercise.search` and `exercise.get`.
 * Mirrors `Exercise` in `@voltras/workout-analytics/src/exercises/types.ts`.
 * Re-declared locally because v0.2.0 does not publish the type.
 */
export interface Exercise {
  /** Unique slug identifier (e.g. `"bench-press"`). */
  id: string;
  /** Display name. */
  name: string;
  /** Alternative search names. */
  aliases?: string[];
  /** Primary muscle groups worked. */
  muscleGroups: string[];
  /** Secondary muscle groups worked. */
  secondaryMuscleGroups?: string[];
  /** Movement pattern classification (push, pull, hinge, etc.). */
  movementPattern: string;
  /** Whether the lift is compound or isolation. */
  exerciseType: 'compound' | 'isolation';
  /** Equipment required to perform the lift. */
  equipment: { name: string; category: string }[];
  /** Whether the lift can be done with cables. */
  cableEquivalent: boolean;
  /** Cable setup details when `cableEquivalent` is true. */
  cableSetup?: { cablePath: string; attachments: string[]; notes?: string };
  /** Long-form description. */
  description?: string;
  /** Step-by-step execution instructions. */
  instructions?: string[];
  /** Form cues. */
  formCues?: string[];
  /** Common mistakes. */
  commonMistakes?: string[];
  /** Tips. */
  tips?: string[];
  /** Catalog-data completeness score (0-100+). */
  qualityScore: number;
}

/**
 * Catalog surface as the analytics package exposes it from v1.x onward.
 * Used as the cast target for the namespace import above.
 */
interface ExerciseCatalog {
  searchExercises: (query: string) => Exercise[];
  getExerciseById: (id: string) => Exercise | undefined;
  getAllExercises: () => Exercise[];
  getExercisesByMuscleGroup: (muscleGroup: string) => Exercise[];
}

const catalog = analytics as unknown as ExerciseCatalog;

/**
 * History lifts (free weights, machines) sit in the catalog so `getById` can name
 * them, but a live session must never pick one. Every list-shaped read drops them.
 */
function liveEntries(entries: Exercise[]): Exercise[] {
  return entries.filter((entry) => entry.cableEquivalent);
}

/** Which side of the catalog a search reads: the device's lifts, or the rest. */
export type ExerciseSearchScope = 'cable' | 'free_weight';

/**
 * Thin facade over the analytics exercise catalog. Stateless: safe to share a
 * single instance across the server. All methods delegate 1:1 to the upstream
 * catalog functions and return results verbatim.
 */
export class ExerciseService {
  /**
   * Free-text search the catalog. Forwards `query` unchanged to
   * `searchExercises`; the upstream package owns ranking and casing. Returns
   * an empty array when no entries match. By default entries that are not
   * cable-equivalent (the history lifts) are left out; the `free_weight` scope
   * returns only those, for naming a lift done without the device (VW-1040).
   */
  search(query: string, scope: ExerciseSearchScope = 'cable'): Exercise[] {
    const matches = catalog.searchExercises(query);
    return scope === 'cable' ? liveEntries(matches) : matches.filter((e) => !e.cableEquivalent);
  }

  /**
   * Look up an exercise by its catalog id. Returns the entry as published by
   * the analytics package, or `undefined` when no row matches. Never throws
   * for unknown ids — Wave 3 tools translate `undefined` into the
   * `EXERCISE_NOT_FOUND` MCP error.
   */
  getById(id: string): Exercise | undefined {
    return catalog.getExerciseById(id);
  }

  /** Whether any catalog has been loaded yet; unfiltered, so history-only rows count. */
  isLoaded(): boolean {
    return catalog.getAllExercises().length > 0;
  }

  /**
   * Every cable-equivalent entry of the catalog loaded at boot; the history lifts
   * are left out, as in `search`. Added for the dashboard's plan-builder catalog
   * browser (VW-120), which needs a "show me everything" view that `search`
   * — requiring a query — can't answer. Unordered, as the catalog holds it.
   */
  list(): Exercise[] {
    return liveEntries(catalog.getAllExercises());
  }

  /**
   * Catalog entries whose PRIMARY muscle groups include `muscleGroup`. Delegates
   * to the upstream filter; the package owns what counts as a match. Entries that
   * are not cable-equivalent (the history lifts) are left out.
   */
  byMuscleGroup(muscleGroup: string): Exercise[] {
    return liveEntries(catalog.getExercisesByMuscleGroup(muscleGroup));
  }

  /**
   * The lifts the device never measures, for the plan builder's free-weight view (VW-1041):
   * every one, or those matching `query`. `list` and `search` stay cable-only.
   */
  freeWeight(query = ''): Exercise[] {
    const entries = query === '' ? catalog.getAllExercises() : catalog.searchExercises(query);
    return entries.filter(isLoggedLift);
  }
}
