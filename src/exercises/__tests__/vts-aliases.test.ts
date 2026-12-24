// VW-1032: the five VTS lifts (a guided bar on a rack, pulled by two units) have
// their own ids, so a bar lift and its cable namesake never share a strength series.

import { beforeAll, describe, expect, it } from 'vitest';

import { seededReferenceCard } from '../../analytics/setup-cards.js';
import { EXERCISE_PEAK_ANGLES } from '../../state/isometric-protocol.js';
import { BAR_LIFT_KINDS, barLiftKind } from '../bar-lift.js';
import { ExerciseService } from '../exercise-service.js';
import { movementClassForExerciseId } from '../movement-class.js';
import { doseWeights, targetMuscles } from '../muscle-attribution.js';
import { rampClassForExerciseId } from '../ramp-class.js';
import { riskClassOf } from '../risk-class.js';
import { attributionOfExercise } from '../seed-attribution.js';
import { SEED_CABLE_EXERCISES } from '../seed-catalog.js';
import { loadSeedCatalog } from './load-seed-catalog.js';

const VTS_TO_CABLE: Readonly<Record<string, string>> = {
  'vts-bench-press': 'cable-chest-press',
  'vts-overhead-press': 'cable-shoulder-press',
  'vts-row': 'cable-row',
  'vts-squat': 'cable-squat',
  'vts-romanian-deadlift': 'cable-romanian-deadlift',
};

const MOVED_ALIASES: Readonly<Record<string, string>> = {
  'VTS bench': 'vts-bench-press',
  'VTS Smith bench': 'vts-bench-press',
  'Smith bench press': 'vts-bench-press',
  'VTS overhead press': 'vts-overhead-press',
  'Smith shoulder press': 'vts-overhead-press',
  'VTS row': 'vts-row',
  'Smith row': 'vts-row',
  'VTS squat': 'vts-squat',
  'VTS Smith squat': 'vts-squat',
  'Smith squat': 'vts-squat',
  'VTS RDL': 'vts-romanian-deadlift',
  'VTS Romanian deadlift': 'vts-romanian-deadlift',
  'Smith RDL': 'vts-romanian-deadlift',
};

const PAIRS = Object.entries(VTS_TO_CABLE);
const byId = new Map(SEED_CABLE_EXERCISES.map((exercise) => [exercise.id, exercise]));
const exercises = new ExerciseService();
const entry = (id: string) => byId.get(id)!;

describe('the VTS lifts in the catalog', () => {
  beforeAll(loadSeedCatalog);

  it.each(Object.entries(MOVED_ALIASES))(
    'resolves "%s" to %s and not to a cable lift',
    (alias, id) => {
      const hitIds = exercises.search(alias).map((hit) => hit.id);

      expect(hitIds).toContain(id);
      expect(hitIds).not.toContain(VTS_TO_CABLE[id]);
    },
  );

  it('leaves no VTS or Smith alias on any entry but a VTS one', () => {
    const leftovers = SEED_CABLE_EXERCISES.filter((exercise) => !(exercise.id in VTS_TO_CABLE))
      .flatMap((exercise) => (exercise.aliases ?? []).map((alias) => `${exercise.id}: ${alias}`))
      .filter((line) => /\b(vts|smith)\b/i.test(line));

    expect(leftovers).toEqual([]);
  });

  it('shows both bench lifts for "bench", under names that differ', () => {
    const hits = exercises.search('bench');
    const names = hits.map((hit) => hit.name);

    expect(hits.map((hit) => hit.id)).toEqual(
      expect.arrayContaining(['vts-bench-press', 'cable-chest-press']),
    );
    expect(new Set(names).size).toBe(names.length);
    expect(entry('vts-bench-press').name).toMatch(/^VTS /);
    expect(entry('cable-chest-press').name).toMatch(/^Cable /);
  });

  it.each(PAIRS)('%s counts toward the same muscles as %s', (vtsId, cableId) => {
    const vts = attributionOfExercise(entry(vtsId));
    const cable = attributionOfExercise(entry(cableId));

    expect(targetMuscles(vts)).toEqual(targetMuscles(cable));
    expect(Object.fromEntries(doseWeights(vts))).toEqual(Object.fromEntries(doseWeights(cable)));
    expect(entry(vtsId).muscleGroups).toEqual(entry(cableId).muscleGroups);
  });

  it.each(PAIRS)('%s keeps the movement, ramp and risk class of %s', (vtsId, cableId) => {
    expect(movementClassForExerciseId(vtsId)).toBe(movementClassForExerciseId(cableId));
    expect(rampClassForExerciseId(vtsId)).toBe(rampClassForExerciseId(cableId));
    expect(riskClassOf(vtsId)).toBe(riskClassOf(cableId));
    expect(seededReferenceCard(entry(vtsId))).toBeDefined();
  });

  it('keeps the squat peak angle the cable squat has', () => {
    expect(EXERCISE_PEAK_ANGLES['vts-squat']).toEqual(EXERCISE_PEAK_ANGLES['cable-squat']);
  });
});

describe('barLiftKind', () => {
  it('reads the bench, squat and overhead press as a bar over the lifter', () => {
    expect(barLiftKind('vts-bench-press')).toBe('over_lifter');
    expect(barLiftKind('vts-squat')).toBe('over_lifter');
    expect(barLiftKind('vts-overhead-press')).toBe('over_lifter');
  });

  it('reads the row and Romanian deadlift as a bar that is not over the lifter', () => {
    expect(barLiftKind('vts-row')).toBe('bar');
    expect(barLiftKind('vts-romanian-deadlift')).toBe('bar');
  });

  it('reads a plain cable lift, an unknown id and no id as null', () => {
    for (const cableId of Object.values(VTS_TO_CABLE)) expect(barLiftKind(cableId)).toBeNull();
    expect(barLiftKind('not-in-catalog')).toBeNull();
    expect(barLiftKind('toString')).toBeNull();
    expect(barLiftKind(null)).toBeNull();
    expect(barLiftKind(undefined)).toBeNull();
  });

  it('names exactly the VTS catalog entries', () => {
    expect(Object.keys(BAR_LIFT_KINDS).sort()).toEqual(Object.keys(VTS_TO_CABLE).sort());
    for (const id of Object.keys(BAR_LIFT_KINDS)) expect(byId.has(id), id).toBe(true);
  });
});
