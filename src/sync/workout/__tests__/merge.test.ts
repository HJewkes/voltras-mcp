import { describe, expect, it } from 'vitest';

import { canonicalJson } from '../../document/canonical-json.js';
import { seededRandom, type Random } from '../../testing/random.js';
import { mergeWorkouts, type MergeSide } from '../merge.js';
import {
  arrangeWorkout,
  workoutProblems,
  type DeletedWorkout,
  type WorkoutBody,
  type WorkoutContents,
  type WorkoutSet,
} from '../schema.js';
import { keepForgottenSets, releaseSet } from '../tombstones.js';
import { madeUpSet, madeUpWorkout } from './made-up-workout.js';

const AT = '2026-03-02T14:00:00.000Z';
const LOW = 'a'.repeat(64);
const HIGH = 'b'.repeat(64);

const first = <Body>(body: Body): MergeSide<Body> => ({ versionId: LOW, rank: 1, seq: 1, body });
const last = <Body>(body: Body): MergeSide<Body> => ({ versionId: HIGH, rank: 2, seq: 2, body });

const base = madeUpWorkout();
const mergeBodies = (
  low: WorkoutBody,
  high: WorkoutBody,
  shared: WorkoutBody | null = base,
): WorkoutBody => arrangeWorkout(mergeWorkouts(shared, first(low), last(high)).body);

const contents = (body: WorkoutBody): WorkoutContents => {
  if (body.deleted) throw new Error('the workout is deleted');
  return body;
};
const setOf = (body: WorkoutBody, id: string): WorkoutSet | undefined =>
  contents(body).sets.find((set) => set.row.id === id);
const setIds = (body: WorkoutBody): string[] => contents(body).sets.map((set) => set.row.id);

const editSet = (body: WorkoutContents, id: string, row: object, rest: object = {}) => ({
  ...body,
  sets: body.sets.map((set) =>
    set.row.id === id ? { ...set, ...rest, row: { ...set.row, ...row } } : set,
  ),
});
const editSession = (session: object): WorkoutContents => ({
  ...base,
  session: { ...base.session, ...session },
});
const editReport = (body: WorkoutContents, id: string, row: object): WorkoutContents => ({
  ...body,
  reports: body.reports.map((report) => (report.id === id ? { ...report, ...row } : report)),
});
const reportOf = (body: WorkoutBody, id: string) =>
  contents(body).reports.find((report) => report.id === id);
/** Loses a set with no delete record. The store then clears `set_id`, as it does on a delete. */
const without = (body: WorkoutContents, id: string): WorkoutContents => ({
  ...body,
  sets: body.sets.filter((set) => set.row.id !== id),
  reports: body.reports.map((report) =>
    report.set_id === id ? { ...report, set_id: null } : report,
  ),
});
const deleteAll = (body: WorkoutContents): DeletedWorkout => ({
  deleted: true,
  deletedAt: AT,
  deletedSets: [
    ...body.deletedSets,
    ...body.sets.map((set) => ({ id: set.row.id, deletedAt: AT })),
  ],
});
/** Runs the check with the two bodies in either rank order. */
const eitherOrder = (
  a: WorkoutBody,
  b: WorkoutBody,
  check: (merged: WorkoutBody) => void,
): void => {
  check(mergeBodies(a, b));
  check(mergeBodies(b, a));
};

describe('merging values', () => {
  it('keeps different changes from both sides, without a note', () => {
    const low = editSet(base, 'set-a', { limb: 'right' });
    const high = editSet(base, 'set-a', { lifter: 'guest' });

    const { body, notes } = mergeWorkouts(base, first(low), last(high));

    expect(setOf(body, 'set-a')!.row).toMatchObject({ limb: 'right', lifter: 'guest' });
    expect(notes).toEqual([]);
  });

  it('takes the value that reached the server last, and notes the other', () => {
    const low = editSet(base, 'set-a', { limb: 'right' });
    const high = editSet(base, 'set-a', { limb: null });

    const { body, notes } = mergeWorkouts(base, first(low), last(high));

    expect(setOf(body, 'set-a')!.row.limb).toBeNull();
    expect(notes).toEqual([
      { at: ['sets', 'set-a'], used: { limb: null }, kept: { limb: 'right' }, keptFrom: LOW },
    ]);
  });

  it('settles equal ranks by arrival', () => {
    const side = (limb: string, seq: number) => ({
      ...first(editSet(base, 'set-a', { limb })),
      seq,
    });

    const { body } = mergeWorkouts(base, side('later', 9), side('earlier', 4));

    expect(setOf(body, 'set-a')!.row.limb).toBe('later');
  });

  it.each<[string, object, object, object]>([
    [
      'a load with its settings',
      { weight_lbs: 50 },
      { settings_json: '{}', settings_hash: 'v1:x' },
      { weight_lbs: 42.5, settings_json: '{}', settings_hash: 'v1:x' },
    ],
    [
      'a pairing group with its source',
      { bilateral_group_id: 'group-1' },
      { group_source: 'lifter' },
      { bilateral_group_id: null, group_source: 'lifter' },
    ],
  ])('moves %s as one', (_name, low, high, expected) => {
    const merged = mergeBodies(editSet(base, 'set-a', low), editSet(base, 'set-a', high));

    expect(setOf(merged, 'set-a')!.row).toMatchObject(expected);
  });

  it('moves the reps of a set as one, with the units they are in', () => {
    const reps = (id: string) => [{ id, rep_index: 1, payload: '{}' }];
    const low = editSet(base, 'set-a', { position_units: 'meters' }, { reps: reps('low') });
    const high = editSet(base, 'set-a', {}, { reps: reps('high') });

    const merged = setOf(mergeBodies(low, high), 'set-a')!;

    expect(merged.reps).toEqual(reps('high'));
    expect(merged.row.position_units).toBeNull();
  });

  it.each<[string, object, object, object]>([
    [
      'the lifter with the diet phase',
      { lifter: 'guest' },
      { diet_phase: 'cut' },
      { lifter: null, diet_phase: 'cut' },
    ],
    [
      'the two carb answers',
      { pre_session_carbs_level: 'high' },
      { pre_session_carbs_hours_since_meal: 2 },
      { pre_session_carbs_level: null, pre_session_carbs_hours_since_meal: 2 },
    ],
  ])('moves %s as one', (_name, low, high, expected) => {
    const merged = contents(mergeBodies(editSession(low), editSession(high)));

    expect(merged.session).toMatchObject(expected);
  });

  it('settles stated effort like any other value', () => {
    const low = editSet(base, 'set-a', {}, { statedEffort: { kind: 'at_least', rir: 4 } });
    const high = editSet(base, 'set-a', {}, { statedEffort: null });

    expect(setOf(mergeBodies(low, base), 'set-a')!.statedEffort).toEqual({
      kind: 'at_least',
      rir: 4,
    });
    expect(setOf(mergeBodies(low, high), 'set-a')!.statedEffort).toBeNull();
  });

  it('keeps every report and every rep outside a set, and moves a report as one', () => {
    const [checkin, note] = base.reports;
    const low = { ...base, reports: [checkin!, { ...note!, value_text: 'low' }], idleReps: [] };
    const high = { ...base, reports: [{ ...note!, value_num: 3 }] };

    const merged = contents(mergeBodies(low, high));

    expect(merged.reports).toEqual([checkin, { ...note!, value_num: 3 }]);
    expect(merged.idleReps).toEqual(base.idleReps);
  });
});

describe('merging sets', () => {
  it('keeps a set that only one side has', () => {
    const more = { ...base, sets: [...base.sets, madeUpSet('set-new')] };

    eitherOrder(more, base, (merged) => expect(setIds(merged)).toContain('set-new'));
  });

  it('never reads a missing set as a delete', () => {
    eitherOrder(without(base, 'set-a'), base, (merged) =>
      expect(setIds(merged)).toEqual(['set-a', 'set-b', 'set-c']),
    );
  });

  it('removes a set that one side deleted and the other left alone', () => {
    const edited = editSet(base, 'set-b', { limb: 'left' });

    eitherOrder(releaseSet(base, 'set-a', AT), edited, (merged) => {
      expect(setIds(merged)).toEqual(['set-b', 'set-c']);
      expect(merged.deletedSets).toContainEqual({ id: 'set-a', deletedAt: AT });
    });
  });

  it('keeps a set that one side deleted and the other edited, and notes it', () => {
    const edited = editSet(base, 'set-a', { limb: 'right' });

    const { body, notes } = mergeWorkouts(base, first(edited), last(releaseSet(base, 'set-a', AT)));

    expect(setOf(body, 'set-a')!.row.limb).toBe('right');
    expect(workoutProblems(arrangeWorkout(body))).toEqual([]);
    expect(notes).toEqual([
      {
        at: ['sets', 'set-a'],
        used: { deleted: false },
        kept: { deleted: true },
        keptFrom: HIGH,
      },
    ]);
  });

  it('counts a new note on a set as an edit of it', () => {
    const note = { ...base.reports[1]!, id: 'report-3', value_text: 'Felt easy' };
    const noted = { ...base, reports: [...base.reports, note] };

    eitherOrder(releaseSet(base, 'set-a', AT), noted, (merged) =>
      expect(setIds(merged)).toContain('set-a'),
    );
  });

  it('keeps a deleted set when no shared version proves it was left alone', () => {
    const merged = mergeBodies(base, releaseSet(base, 'set-a', AT), null);

    expect(setIds(merged)).toContain('set-a');
  });

  it('does not bring back a set that moved to another workout', () => {
    const from = releaseSet(base, 'set-a', AT);
    const to = madeUpWorkout({ sets: [base.sets[0]!], deletedSets: [] });
    const otherEdit = editSet(base, 'set-b', { limb: 'left' });
    const toEdit = { ...to, session: { ...to.session, notes: 'Moved here' } };

    eitherOrder(from, otherEdit, (merged) => expect(setIds(merged)).not.toContain('set-a'));
    expect(setIds(mergeBodies(to, toEdit, to))).toEqual(['set-a']);
  });

  it('leaves a set deleted when both sides already had it deleted', () => {
    const edited = editSession({ notes: 'x' });

    expect(mergeBodies(base, edited).deletedSets).toEqual(base.deletedSets);
  });

  it('lets a set come back when one side put it back', () => {
    const back = {
      ...base,
      sets: [...base.sets, madeUpSet('set-gone-1')],
      deletedSets: base.deletedSets.slice(1),
    };

    const { body, notes } = mergeWorkouts(base, first(back), last(base));

    expect(setIds(body)).toContain('set-gone-1');
    expect(notes).toEqual([]);
  });
});

describe('merging the notes of a deleted set', () => {
  const deleted = releaseSet(base, 'set-a', AT);

  it('leaves no note naming the set on the side that deleted it', () => {
    expect(reportOf(deleted, 'report-2')!.set_id).toBeNull();
  });

  it.each<[string, WorkoutContents]>([
    ['the set', editSet(base, 'set-a', { limb: 'right' })],
    ['the note', editReport(base, 'report-2', { value_text: 'Slipped twice' })],
  ])('keeps the note on a set that stays because the other side edited %s', (_name, edited) => {
    for (const shared of [base, null]) {
      for (const [low, high] of [
        [deleted, edited],
        [edited, deleted],
      ] as const) {
        const { body, notes } = mergeWorkouts(shared, first(low), last(high));

        expect(setIds(body)).toContain('set-a');
        expect(reportOf(body, 'report-2')!.set_id).toBe('set-a');
        if (shared === null) continue;
        expect(reportOf(body, 'report-2')).toEqual(reportOf(edited, 'report-2'));
        expect(notes.map((note) => note.at)).toEqual([['sets', 'set-a']]);
      }
    }
  });

  it('keeps the note without its set when the delete stands', () => {
    eitherOrder(deleted, base, (merged) => {
      expect(setIds(merged)).not.toContain('set-a');
      expect(reportOf(merged, 'report-2')).toEqual({ ...base.reports[1]!, set_id: null });
    });
  });

  it('respects a note detached on purpose while its set lives', () => {
    eitherOrder(editReport(base, 'report-2', { set_id: null }), base, (merged) =>
      expect(reportOf(merged, 'report-2')!.set_id).toBeNull(),
    );
  });

  it('keeps the note on a set that is only missing', () => {
    eitherOrder(without(base, 'set-a'), base, (merged) =>
      expect(reportOf(merged, 'report-2')!.set_id).toBe('set-a'),
    );
  });
});

describe('merging plan links', () => {
  const link = base.links[0]!;
  const unlinked = {
    ...base,
    links: base.links.slice(1),
    deletedLinks: [
      ...base.deletedLinks,
      { target: link.target, targetId: link.targetId, deletedAt: AT },
    ],
  };

  it('joins the same link made on two devices, without a note', () => {
    const none = { ...base, links: [] };
    const made = (assignedAt: string) => ({ ...base, links: [{ ...link, assignedAt }] });

    const { body, notes } = mergeWorkouts(none, first(made('08:00')), last(made('07:00')));

    expect(contents(body).links).toEqual([{ ...link, assignedAt: '07:00' }]);
    expect(notes).toEqual([]);
  });

  it('removes a link one side removed, and keeps one that is only missing', () => {
    eitherOrder(unlinked, base, (merged) =>
      expect(contents(merged).links).toEqual(base.links.slice(1)),
    );
    eitherOrder({ ...base, links: [] }, base, (merged) =>
      expect(contents(merged).links).toEqual(base.links),
    );
  });
});

describe('merging a deleted workout', () => {
  it('deletes it when the other side left it alone', () => {
    eitherOrder(deleteAll(base), base, (merged) => {
      expect(merged.deleted).toBe(true);
      expect(merged.deletedSets).toHaveLength(5);
    });
  });

  it.each<[string, WorkoutContents]>([
    ['added a set', { ...base, sets: [...base.sets, madeUpSet('set-new')] }],
    ['changed a set', editSet(base, 'set-a', { limb: 'right' })],
    ['changed the workout', editSession({ notes: 'x' })],
    ['added a link', { ...base, links: [...base.links, { ...base.links[0]!, targetId: 'p-9' }] }],
  ])('keeps all of it when the other side %s', (_name, edited) => {
    eitherOrder(deleteAll(base), edited, (merged) => {
      expect(setIds(merged)).toEqual(setIds(arrangeWorkout(edited)));
      expect(workoutProblems(merged)).toEqual([]);
    });
  });

  it('keeps it when the delete does not list one of its sets', () => {
    const partial = { ...deleteAll(base), deletedSets: [{ id: 'set-a', deletedAt: AT }] };

    eitherOrder(partial, base, (merged) => expect(setIds(merged)).toHaveLength(3));
  });

  it('deletes it when the other side only deleted a set', () => {
    eitherOrder(deleteAll(base), releaseSet(base, 'set-a', AT), (merged) =>
      expect(merged.deleted).toBe(true),
    );
  });

  it('keeps it with no shared version', () => {
    expect(mergeBodies(base, deleteAll(base), null).deleted).toBe(false);
  });
});

describe('a pulled workout that forgot a set', () => {
  it('gets the set back', () => {
    const kept = keepForgottenSets(base, without(base, 'set-a'));

    expect(setIds(arrangeWorkout(kept))).toEqual(['set-a', 'set-b', 'set-c']);
    expect(reportOf(kept, 'report-2')!.set_id).toBe('set-a');
  });

  it('gets no note naming a set that the pulled version deleted', () => {
    const kept = keepForgottenSets(base, without(releaseSet(base, 'set-a', AT), 'set-b'));

    expect(setIds(arrangeWorkout(kept))).toEqual(['set-b', 'set-c']);
    expect(reportOf(kept, 'report-2')!.set_id).toBeNull();
  });

  it('is returned as it is when it forgot nothing', () => {
    const pulled = releaseSet(base, 'set-a', AT);

    expect(keepForgottenSets(base, pulled)).toBe(pulled);
    expect(keepForgottenSets(null, pulled)).toBe(pulled);
    expect(keepForgottenSets(base, deleteAll(base))).toEqual(deleteAll(base));
  });

  it('stays whole when the pulled delete does not list all its sets', () => {
    const pulled = { ...deleteAll(base), deletedSets: [{ id: 'set-a', deletedAt: AT }] };

    const kept = arrangeWorkout(keepForgottenSets(base, pulled));

    expect(setIds(kept)).toEqual(['set-a', 'set-b', 'set-c']);
    expect(reportOf(kept, 'report-2')!.set_id).toBe('set-a');
    expect(workoutProblems(kept)).toEqual([]);
  });
});

describe('any two versions of a workout', () => {
  const CHANGES: ((body: WorkoutContents, random: Random) => WorkoutBody)[] = [
    (body, random) => ({
      ...body,
      session: { ...body.session, notes: String(random.below(3)) },
    }),
    (body, random) => editSet(body, pickSet(body, random), { limb: random.pick(['left', null]) }),
    (body, random) => editSet(body, pickSet(body, random), { weight_lbs: random.below(4) * 5 }),
    (body, random) =>
      editSet(body, pickSet(body, random), {}, { statedEffort: { kind: 'exact', rir: 1 } }),
    (body, random) => releaseSet(body, pickSet(body, random), AT),
    (body, random) => without(body, pickSet(body, random)),
    (body, random) => {
      const id = `new-${random.below(3)}`;
      if (setOf(body, id) !== undefined) return body;
      const deletedSets = body.deletedSets.filter((entry) => entry.id !== id);
      return { ...body, sets: [...body.sets, madeUpSet(id)], deletedSets };
    },
    (body, random) => writeNote(body, pickSet(body, random), String(random.below(3))),
    (body) => deleteAll(body),
  ];
  /** Writes the one note a set has. Sets made here get none: they can go and come back. */
  const writeNote = (body: WorkoutContents, setId: string, text: string): WorkoutContents => {
    if (!setId.startsWith('set-')) return body;
    const id = `note-${setId}`;
    if (reportOf(body, id) !== undefined) return editReport(body, id, { value_text: text });
    const note = { ...base.reports[1]!, id, set_id: setId, value_text: text };
    return { ...body, reports: [...body.reports, note] };
  };
  /** Notes that name no live set, or that lost the live set a side had them on. */
  const looseNotes = (merged: WorkoutBody, sides: readonly WorkoutBody[]): string[] => {
    if (merged.deleted) return [];
    const isLive = (id: string | null) => id !== null && setOf(merged, id) !== undefined;
    const dangling = merged.reports.filter((row) => row.set_id !== null && !isLive(row.set_id));
    const lost = sides
      .flatMap((side) => (side.deleted ? [] : side.reports))
      .filter((row) => isLive(row.set_id) && reportOf(merged, row.id)?.set_id !== row.set_id);
    return [...dangling, ...lost].map((row) => row.id);
  };
  const pickSet = (body: WorkoutContents, random: Random): string =>
    body.sets.length === 0 ? 'none' : random.pick(body.sets).row.id;

  function changed(body: WorkoutBody, random: Random): WorkoutBody {
    let current = body;
    for (let i = random.below(4); i > 0 && !current.deleted; i -= 1) {
      current = random.pick(CHANGES)(current, random);
    }
    return arrangeWorkout(current);
  }

  it('merge the same from either side, keep every set nobody deleted and its notes, and give a valid body', () => {
    for (let seed = 1; seed <= 400; seed += 1) {
      const random = seededRandom(seed);
      const shared = random.chance(0.2) ? null : changed(base, random);
      const low = first(changed(shared ?? base, random));
      const high = last(changed(shared ?? base, random));

      const { body, notes } = mergeWorkouts(shared, low, high);
      const turned = mergeWorkouts(shared, high, low);

      const merged = arrangeWorkout(body);
      expect(canonicalJson({ merged, notes }), `seed ${seed}`).toBe(
        canonicalJson({ merged: arrangeWorkout(turned.body), notes: turned.notes }),
      );
      expect(workoutProblems(merged), `seed ${seed}`).toEqual([]);
      expect(looseNotes(merged, [low.body, high.body]), `seed ${seed}`).toEqual([]);
      const gone = new Set([...low.body.deletedSets, ...high.body.deletedSets].map((s) => s.id));
      const lost = [low.body, high.body]
        .flatMap((side) => (side.deleted ? [] : side.sets))
        .filter((set) => !gone.has(set.row.id) && setOfAny(merged, set.row.id) === undefined);
      expect(lost, `seed ${seed}`).toEqual([]);
    }
  });

  const setOfAny = (body: WorkoutBody, id: string): WorkoutSet | undefined =>
    body.deleted ? undefined : setOf(body, id);
});
