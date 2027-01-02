// What could stand in for a lift (VW-1298). Which lifts are allowed, their order and the reason for
// each are the block rules' (`pick-lifts.ts`), and so is the load each would open at.

import { selectReEntry } from '../../../analytics/re-entry.js';
import { profileBreakDays } from '../../../analytics/re-entry-window.js';
import { readTrainingDaysMatching } from '../../../analytics/training-days.js';
import { COACH_CATALOG, pickReason, rankLifts } from '../../../coaching/pick-lifts.js';
import { startingLoad, type LoadInput } from '../../../coaching/starting-load.js';
import type { Gear, LiftHistory, StartingLoad } from '../../../coaching/types.js';
import { musclesOf } from '../../../coaching/week-days.js';
import { sameMuscles } from '../../../coaching/week-swaps.js';
import { LOCAL_USER_ID, type StoredTrainingProfile } from '../../../store/types.js';
import { readLiftSessions, sessionDays } from '../../../tools/coach-input.js';
import { getTierSignal } from '../../../tools/tier-signal.js';
import type { SwapOption } from '../types.js';
import { coachState } from './coach.js';
import { ruleLoad } from './loads.js';
import { liftOf, once, type Reads } from './reads.js';

/** More than this is a list to search, not a choice to make between two sets. */
const MOST_SWAPS = 6;

export interface Swaps {
  /** The best first. Empty when nobody said what gear there is: none could be ruled out. */
  for(exerciseId: string, taken: readonly string[]): Promise<SwapOption[]>;
  openingFor(exerciseId: string): Promise<StartingLoad>;
}

/** `on`: the day the lift would be done. */
export async function openSwaps(reads: Reads, on: string): Promise<Swaps> {
  const profile = await reads.store.getTrainingProfile(LOCAL_USER_ID);
  const facts = await factsFor(reads, profile, on);
  const historyOf = once((id) => readHistory(reads, id));
  const openingFor = async (id: string): Promise<StartingLoad> =>
    startingLoad({ ...facts, lifts: [await historyOf(id)] }, id, on);
  const gear = profile?.gear;
  if (gear === undefined) return { for: () => Promise.resolve([]), openingFor };
  return {
    for: (id, taken) => optionsFor(reads, { ...facts, gear }, { id, taken, historyOf, openingFor }),
    openingFor,
  };
}

type Facts = Awaited<ReturnType<typeof factsFor>>;

async function factsFor(
  { store, today, nowIso }: Reads,
  profile: StoredTrainingProfile | undefined,
  on: string,
) {
  const trainingDays = await readTrainingDaysMatching(store, { to: nowIso });
  const { returnClearance, attachments } = profile ?? {};
  const { tier } = await getTierSignal({ store }, LOCAL_USER_ID, nowIso);
  const returning = selectReEntry({
    trainingDays,
    today,
    declaredBreakDays: profileBreakDays(profile),
  });
  return {
    ...{ today, startsOn: on, tier, trainingDays, returning, priorities: [] },
    gear: profile?.gear ?? null,
    avoid: profile?.avoid ?? null,
    ...(attachments === undefined ? {} : { attachments }),
    ...(returnClearance === undefined ? {} : { clearance: returnClearance }),
  } satisfies Omit<LoadInput, 'lifts'> & Record<string, unknown>;
}

async function readHistory(reads: Reads, exerciseId: string): Promise<LiftHistory> {
  const state = coachState(reads, reads.store);
  const days = sessionDays(state);
  return {
    exerciseId,
    units: await reads.units(exerciseId),
    sessions: await readLiftSessions(state, exerciseId, reads.nowIso, days),
    // Only the order of lifts and the opening load are asked for, and neither looks at a trend.
    trend: { trend: 'too_little_history', slopeLbsPerWeek: null, windowDays: null },
  };
}

interface Asked {
  readonly id: string;
  readonly taken: readonly string[];
  readonly historyOf: (id: string) => Promise<LiftHistory>;
  readonly openingFor: Swaps['openingFor'];
}

async function optionsFor(
  reads: Reads,
  facts: Facts & { readonly gear: Gear },
  { id, taken, historyOf, openingFor }: Asked,
): Promise<SwapOption[]> {
  const [muscle] = musclesOf(id);
  if (muscle === undefined) return [];
  const isOption = (other: string): boolean =>
    other !== id && !taken.includes(other) && sameMuscles(id, other);
  // Which lifts are allowed does not depend on their history, so only those are looked up.
  const allowed = rankLifts({ ...facts, lifts: [] }, muscle).filter((one) => isOption(one.id));
  const lifts = await Promise.all(allowed.map((one) => historyOf(one.id)));
  const ranked = rankLifts({ ...facts, lifts }, muscle, allowed).slice(0, MOST_SWAPS);
  return Promise.all(
    ranked.map(async (lift) => ({
      lift: liftOf(reads, lift.id),
      reason: pickReason(lift, muscle, { ...facts, lifts }, undefined),
      load: ruleLoad(await openingFor(lift.id), reads.exercises.getById(lift.id)),
    })),
  );
}

export const isKnownLift = (exerciseId: string): boolean =>
  COACH_CATALOG.some(({ id }) => id === exerciseId);
