// Everything the lifter has told the made-up year, as plain data. It is the only part that is
// kept: the year is worked out from it again each time.

import type { UnitsJoined } from '../../../plan/units-joined.js';
import type { BlockAnswers, DoneSet, MuscleArea, ReadLbs, YesNo } from '../types.js';
import type { TargetLoadBasis } from '../../../store/types.js';
import type { Draft } from './draft.js';
import type { Weighed } from './log.js';

/** Changes for one day only. They are kept by day, so they never leak into the next one. */
export interface DayEdits {
  /** By planned row: the lift done in its place. */
  readonly swaps: Readonly<Record<string, string>>;
  readonly loads: Readonly<Record<string, ReadLbs>>;
  readonly sets: Readonly<Record<string, number>>;
  readonly isShort: boolean;
  /** The lifter said it is done, with sets left. */
  readonly isFinished: boolean;
  /** By planned row: sets done by hand. */
  readonly logged: Readonly<Record<string, readonly DoneSet[]>>;
}
export const NO_EDITS: DayEdits = {
  ...{ swaps: {}, loads: {}, sets: {}, logged: {} },
  ...{ isShort: false, isFinished: false },
};

/** The offers on the next block that the lifter said yes to. */
export interface TakenOffers {
  readonly isLight: boolean;
  /** `null`: as many days as before. */
  readonly days: number | null;
  /** What comes first in place of {@link HELD}. `null`: nothing does. */
  readonly first: MuscleArea | null;
}
/** What the made-up lifter has put first for long enough that the rules offer to change it. */
export const HELD = { ref: 'back', blocks: 2 } as const;

export interface Given {
  readonly days: Readonly<Record<string, DayEdits>>;
  /** By day: the date it moved to, or `null` when it is skipped. */
  readonly moves: Readonly<Record<string, string | null>>;
  /** By lift, as the lifter changed it. */
  readonly joined: Readonly<Record<string, UnitsJoined>>;
  readonly changes: Readonly<Record<string, YesNo>>;
  readonly isWeekSettled: boolean;
  /** `null`: the lifter has changed none of them. */
  readonly block: BlockAnswers | null;
  readonly draft: Draft | null;
  readonly taken: TakenOffers;
  readonly approved: Draft | null;
  readonly weighed: readonly Weighed[];
  /**
   * By planned row, what an old dumbbell weight was said to count. A row not in it asks. `null`:
   * the plan is not an old one, and every weight says already.
   */
  readonly saidBasis: Readonly<Record<string, TargetLoadBasis>> | null;
  /** Ids of the last answers, so one that is sent twice counts once. */
  readonly seen: readonly string[];
}

export const NOTHING_GIVEN: Given = {
  days: {},
  moves: {},
  joined: {},
  changes: {},
  isWeekSettled: false,
  block: null,
  draft: null,
  taken: { isLight: false, days: null, first: null },
  approved: null,
  weighed: [],
  saidBasis: null,
  seen: [],
};
