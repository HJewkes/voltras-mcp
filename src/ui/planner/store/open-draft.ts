// The draft open in Build a block (VW-1298): the one the lifter changes, and approves or leaves.
// Which one it is and what was changed are kept (`kept.ts`); the draft is the coach tools' own row.

import { keptReason, loadReason } from '../../../coaching/load-reasons.js';
import type { BlockDraft } from '../../../coaching/types.js';
import type { ServerState } from '../../../state/server-state.js';
import {
  LOCAL_USER_ID,
  type StoredAdvisoryDecision,
  type StoredPlannedExercise,
  type StoredTrainingBlock,
} from '../../../store/types.js';
import { answerDraft } from '../../../tools/coach-draft-tools.js';
import { plannedWeightOf } from '../../../tools/coach-draft-write.js';
import { BLOCK_DRAFT_CODE, BLOCK_ROLLOVER_CODE } from '../../../tools/coach-input.js';
import { storeDeclaration } from '../../../tools/goal-tools.js';
import type { DraftView, MuscleArea, PlannerRead } from '../types.js';
import { itemsFor } from './first-areas.js';
import {
  findRow,
  rowsOfDraft,
  withEdits,
  type DraftRow,
  type DraftWeekRows,
  type RowEdit,
} from './draft-edits.js';
import { draftName, draftView, type DraftAsked } from './draft-view.js';
import { keep, readKept } from '../../../plan/kept.js';
import type { Reads } from './reads.js';
import { GONE, NO_DRAFT, Refusal, refuse } from './refusals.js';
import { openSwaps, type Swaps } from './swaps.js';
import { assertFits, assertSets } from './today-edits.js';

/** `first`: what was chosen to come first, stored with the block when it is approved. */
interface Opened {
  readonly draftId: string;
  readonly first?: readonly MuscleArea[];
}
type KeptDraft = Opened | ({ readonly draftId: string } & RowEdit) | { readonly draftId: null };

const keepDraft = ({ store, nowIso }: Reads, kept: KeptDraft): Promise<void> =>
  keep(store, 'app_draft', kept, nowIso);

export const openDraft = (reads: Reads, opened: Opened): Promise<void> => keepDraft(reads, opened);
export const closeDraft = (reads: Reads): Promise<void> => keepDraft(reads, { draftId: null });

export interface OpenDraft {
  readonly row: StoredAdvisoryDecision;
  readonly asked: DraftAsked;
  readonly draft: BlockDraft;
  readonly first: readonly MuscleArea[] | undefined;
  /** With what the lifter changed. */
  readonly weeks: readonly DraftWeekRows[];
  readonly swaps: Swaps;
}

/** Null: none was made, or the last one is already in the plan. */
export async function readOpenDraft(reads: Reads): Promise<OpenDraft | null> {
  const kept = await readKept<KeptDraft>(reads.store, 'app_draft');
  const draftId = kept.at(-1)?.draftId ?? null;
  const row = draftId === null ? undefined : await draftRow(reads, draftId);
  if (row === undefined || row.userResponse !== undefined) return null;
  const { request: asked, draft } = row.inputs as unknown as {
    readonly request: DraftAsked;
    readonly draft: BlockDraft;
  };
  const since = kept.slice(kept.map((one) => !('edit' in one)).lastIndexOf(true));
  const [opened] = since as [Opened];
  const edits = since.flatMap((one) => ('edit' in one ? [one] : []));
  const swaps = await openSwaps(reads, asked.startsOn);
  const profile = await reads.store.getTrainingProfile(LOCAL_USER_ID);
  const context = { reads, attachments: profile?.attachments ?? {}, openingFor: swaps.openingFor };
  const weeks = await withEdits(rowsOfDraft(draft, reads), edits, context);
  return { row, asked, draft, first: opened.first, weeks, swaps };
}

async function draftRow(
  { store }: Reads,
  draftId: string,
): Promise<StoredAdvisoryDecision | undefined> {
  for (const code of [BLOCK_DRAFT_CODE, BLOCK_ROLLOVER_CODE]) {
    const rows = await store.listAdvisoryDecisions(LOCAL_USER_ID, { code });
    const found = rows.find(({ id }) => id === draftId);
    if (found !== undefined) return found;
  }
  return undefined;
}

export async function readDraft(reads: Reads): Promise<PlannerRead<DraftView>> {
  const open = await readOpenDraft(reads);
  if (open === null) return { kind: 'none' };
  const { draft, swaps, asked, weeks } = open;
  return { kind: 'found', view: await draftView({ reads, draft, swaps }, asked, weeks) };
}

// --- answers ---

export async function editDraft(reads: Reads, { rowId, edit }: RowEdit): Promise<void> {
  const open = await readOpenDraft(reads);
  if (open === null) throw new Refusal(NO_DRAFT);
  const found = findRow(open.weeks, rowId);
  if (found === null) throw new Refusal(GONE);
  const { day, row } = found;
  if (edit.kind === 'load') {
    assertFits(edit.load, await reads.units(row.exerciseId), reads, row.exerciseId);
  } else if (edit.kind === 'sets') {
    assertSets(edit.sets);
  } else if (edit.kind === 'remove') {
    if (day.rows.length === 1) throw refuse('last_lift', 'A day needs at least one lift.');
  } else {
    const others = day.rows.filter((one) => one !== row).map(({ exerciseId }) => exerciseId);
    if (others.includes(edit.to)) {
      throw refuse('already_there', 'That lift is already on this day.');
    }
    const options = await open.swaps.for(row.exerciseId, others);
    if (options.every(({ lift }) => lift.exerciseId !== edit.to)) throw new Refusal(GONE);
  }
  await keepDraft(reads, { draftId: open.row.id, rowId, edit });
}

export async function approveDraft(reads: Reads, state: ServerState): Promise<void> {
  const open = await readOpenDraft(reads);
  if (open === null) throw new Refusal(NO_DRAFT);
  const { row, asked, draft, first, weeks } = open;
  const live = await reads.store.listPriorities(LOCAL_USER_ID);
  const items = first === undefined ? [] : itemsFor(live, first);
  if (items.length > 0) await storeDeclaration(state, { items }, reads.nowIso);
  const answer = { draftId: row.id, answer: 'accepted', name: draftName(asked) } as const;
  const { block } = await answerDraft(state, answer);
  await writeEdits(state, block!, weeks, rowsOfDraft(draft, reads));
}

/** The plan is written as the rules made it, and then each row the lifter changed. */
async function writeEdits(
  state: ServerState,
  block: StoredTrainingBlock,
  weeks: readonly DraftWeekRows[],
  asMade: readonly DraftWeekRows[],
): Promise<void> {
  const { store } = state;
  for (const [at, { id }] of (await store.getTrainingWeeksForBlock(block.id)).entries()) {
    const templates = await store.getWorkoutTemplatesForWeek(id);
    for (const day of asMade[at]!.days) {
      const template = templates.find(({ dayLabel }) => dayLabel === day.weekday)!;
      const planned = await store.getPlannedExercisesForTemplate(template.id);
      for (const made of day.rows) {
        const { rowId, pickedId } = made;
        const live = planned.find(({ exerciseId }) => exerciseId === pickedId)!;
        const now = findRow([weeks[at]!], rowId)?.row;
        if (now === undefined) await store.deletePlannedExercise(live.id);
        else if (now.isChanged) await writeRow(state, live, { row: now, made });
      }
    }
  }
}

/**
 * An estimate for a later week is not written, as the rules' own is not. A row whose sets alone were
 * changed keeps the rules' reason for its load.
 */
async function writeRow(
  state: ServerState,
  { id }: StoredPlannedExercise,
  { row: { exerciseId, sets, load }, made }: { row: DraftRow; made: DraftRow },
): Promise<void> {
  const isSet = load.kind === 'known' || load.kind === 'chosen';
  const weight = isSet ? await plannedWeightOf(state, exerciseId, load) : {};
  const isOwn =
    exerciseId !== made.exerciseId || (isSet && JSON.stringify(load) !== JSON.stringify(made.load));
  const from = load.kind === 'known' ? load.from : undefined;
  const why = isOwn ? { loadReason: keptReason(loadReason('you_changed'), from) } : {};
  await state.store.patchPlannedExercise(id, (live) => {
    const {
      targetWeightLbs: _lbs,
      targetWeightScale: _scale,
      targetLoadBasis: _basis,
      ...rest
    } = live;
    const effort = load.kind === 'find_it' ? { targetRir: load.topSetRir } : {};
    return { ...rest, exerciseId, targetSets: sets, ...weight, ...effort, ...why };
  });
}
