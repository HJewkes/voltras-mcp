// A made-up next version of the workout document, with one field more (VW-1304). Lets a test run an
// older and a newer app side by side before there is a real schema 2.

import { type DocumentRules, WORKOUT_RULES } from '../engine/rules.js';
import { compareByRank } from '../protocol.js';
import { type WorkoutBody, workoutProblems, WORKOUT_DOCUMENT } from '../workout/schema.js';

/** The new field. `null` means not known, as the upgrade writes it. */
export type NextBody = WorkoutBody & { readonly mood: string | null };

export const toNext = (body: WorkoutBody): NextBody => ({ mood: null, ...body });

const withoutMood = ({ mood: _mood, ...body }: NextBody): WorkoutBody => body;

const WORKOUT_MOVES = WORKOUT_RULES.moves!;

export const NEXT_RULES: DocumentRules<NextBody> = {
  type: {
    kind: WORKOUT_DOCUMENT.kind,
    schema: 2,
    upgrades: [{ from: 1, upgrade: (body) => ({ ...body, mood: null }) }],
    arrange: (body) => ({ ...WORKOUT_DOCUMENT.arrange(withoutMood(body)), mood: body.mood }),
    problems: (body) => {
      const next = body as NextBody | null;
      if (next === null || next.mood === undefined) return ['body.mood is missing'];
      return workoutProblems(withoutMood(next));
    },
  },
  merge: (base, a, b) => {
    const [low, high] = compareByRank(a, b) <= 0 ? [a, b] : [b, a];
    const plain = (side: typeof a) => ({ ...side, body: withoutMood(side.body) });
    const merged = WORKOUT_RULES.merge(base && withoutMood(base), plain(a), plain(b))!;
    const onlyLow = base !== null && high.body.mood === base.mood;
    const mood = onlyLow ? low.body.mood : high.body.mood;
    return { body: { ...merged.body, mood }, notes: merged.notes };
  },
  keepForgotten: (local, pulled) => {
    const plain = withoutMood(pulled);
    const kept = WORKOUT_RULES.keepForgotten(local && withoutMood(local), plain);
    return kept === plain ? pulled : { ...kept, mood: pulled.mood };
  },
  ownedIds: WORKOUT_RULES.ownedIds,
  deletedIds: WORKOUT_RULES.deletedIds,
  choose: null,
  moves: {
    carry: (base, winner, loser, ids) => {
      const plain = (side: typeof winner) => ({ ...side, body: withoutMood(side.body) });
      const plainBase = base && withoutMood(base);
      const merged = WORKOUT_MOVES.carry(plainBase, plain(winner), plain(loser), ids);
      return { body: { ...merged.body, mood: winner.body.mood }, notes: merged.notes };
    },
    release: (body, id, at) => ({
      ...WORKOUT_MOVES.release(withoutMood(body), id, at),
      mood: body.mood,
    }),
  },
};
