// `exercise.record_rig` (VW-1107): what a bar and its carriage weigh, and which lifts use it.
//
// A rig is hardware. A new bar or carriage is a new rig, so sets done on the old one keep the
// old weight. Re-measuring the same hardware updates its row, and because a set holds only its
// rig's id, every set already on that rig is restated and no other set moves.
//
// This tool stores. Nothing it writes reaches a unit: no load, cap, warm-up or command reads a
// rig, and the estimate in `analytics/bar-load.ts` only describes the bar.

import { randomUUID } from 'node:crypto';

import type { z } from 'zod';

import type { ExerciseRecordRigInput } from '../schemas/exercise.js';
import type { ServerState } from '../state/server-state.js';
import { UserFacingError } from '../user-facing-error.js';
import { LOCAL_USER_ID, type StoredRig } from '../store/types.js';

type RecordRigInput = z.infer<typeof ExerciseRecordRigInput>;

/** `new`: a rig recorded; `remeasured`: its weight replaced; `unchanged`: only attached. */
export type RigRecordKind = 'new' | 'remeasured' | 'unchanged';

export interface RecordRigResult {
  rig: StoredRig;
  recorded: RigRecordKind;
  attached: { exerciseId: string; setupId: string }[];
  unattached: { exerciseId: string; why: string }[];
  note: string;
}

export const NO_CARD_TO_ATTACH =
  'no confirmed setup card: run baselines.recalc { inferSetups: true }, then ' +
  'exercise.confirm_setup with card.rigId';

/** Record a new rig, re-measure one, and put it on each named exercise's card. */
export async function recordRig(
  state: ServerState,
  input: RecordRigInput,
  now: string = new Date().toISOString(),
): Promise<RecordRigResult> {
  const existing = await existingRig(state, input);
  const rig = existing === undefined ? newRig(input, now) : remeasured(existing, input, now);
  const recorded = recordKind(existing, input);
  if (recorded !== 'unchanged') await state.store.putRig(rig);
  const { attached, unattached } = await attachRig(state, rig.id, input.exerciseIds ?? []);
  return { rig, recorded, attached, unattached, note: recordNote(rig, recorded, existing) };
}

async function existingRig(
  state: ServerState,
  input: RecordRigInput,
): Promise<StoredRig | undefined> {
  if (input.rigId === undefined) return undefined;
  const rig = await state.store.getRig(input.rigId);
  if (rig === undefined) {
    throw refusal(
      'NOT_FOUND',
      `Rig not found: ${input.rigId}. Leave rigId out to record a new one.`,
    );
  }
  if (input.name !== undefined && input.name !== rig.name) {
    throw refusal(
      'INVALID_INPUT',
      'A new bar or carriage is a new rig: leave rigId out to record it. ' +
        "A rig's name is not changed, so sets on the old hardware keep its weight.",
    );
  }
  return rig;
}

function recordKind(existing: StoredRig | undefined, input: RecordRigInput): RigRecordKind {
  if (existing === undefined) return 'new';
  return input.movingMassLbs === undefined ? 'unchanged' : 'remeasured';
}

function newRig(input: RecordRigInput, now: string): StoredRig {
  if (input.name === undefined) throw refusal('INVALID_INPUT', 'Name the new rig.');
  return {
    id: randomUUID(),
    userId: LOCAL_USER_ID,
    name: input.name,
    createdAt: now,
    ...measurement(input, now),
  };
}

/** A re-measure replaces the whole measurement; no mass given keeps the old one. */
function remeasured(existing: StoredRig, input: RecordRigInput, now: string): StoredRig {
  if (input.movingMassLbs === undefined) return existing;
  const { id, userId, name, createdAt } = existing;
  return { id, userId, name, createdAt, ...measurement(input, now) };
}

function measurement(input: RecordRigInput, now: string): Partial<StoredRig> {
  if (input.movingMassLbs === undefined || input.method === undefined) return {};
  return {
    movingMassLbs: input.movingMassLbs,
    method: input.method,
    measuredAt: input.measuredAt ?? now,
    ...(input.frictionLbs !== undefined ? { frictionLbs: input.frictionLbs } : {}),
    ...(input.uncertaintyLbs !== undefined ? { uncertaintyLbs: input.uncertaintyLbs } : {}),
  };
}

/** Puts the rig on each exercise's most recently confirmed card; lists the ones with none. */
async function attachRig(
  state: ServerState,
  rigId: string,
  exerciseIds: readonly string[],
): Promise<Pick<RecordRigResult, 'attached' | 'unattached'>> {
  const attached: RecordRigResult['attached'] = [];
  const unattached: RecordRigResult['unattached'] = [];
  for (const exerciseId of exerciseIds) {
    const setups = await state.store.listExerciseSetups({ userId: LOCAL_USER_ID, exerciseId });
    const latest = setups
      .filter((setup) => setup.confirmedAt !== undefined && setup.card !== undefined)
      .sort((a, b) => (b.confirmedAt ?? '').localeCompare(a.confirmedAt ?? ''))[0];
    if (latest?.card === undefined) {
      unattached.push({ exerciseId, why: NO_CARD_TO_ATTACH });
      continue;
    }
    await state.store.putExerciseSetup({ ...latest, card: { ...latest.card, rigId } });
    attached.push({ exerciseId, setupId: latest.id });
  }
  return { attached, unattached };
}

function recordNote(
  rig: StoredRig,
  recorded: RigRecordKind,
  existing: StoredRig | undefined,
): string {
  if (rig.movingMassLbs === undefined) {
    return (
      'Not weighed: sets on this rig read as bar weight not measured, never 0. ' +
      'Weighing it later restates them.'
    );
  }
  const stated = rig.method === 'bar_lift_test' ? '' : ' Recorded as stated, not measured.';
  if (recorded !== 'remeasured') return `Weight recorded.${stated}`;
  const first = existing?.movingMassLbs === undefined ? ' This is its first weighing.' : '';
  return (
    'Every set already on this rig is restated with this weight; sets on other rigs are ' +
    `unchanged.${first}${stated}`
  );
}

function refusal(code: string, message: string): UserFacingError {
  const err = new UserFacingError(message) as UserFacingError & { code: string };
  err.code = code;
  return err;
}
