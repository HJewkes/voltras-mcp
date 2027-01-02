// What happens when a plan was changed on two devices (VW-1304). Nothing is merged row by row: a mix
// of two plans is a plan nobody made. Both are kept until the lifter chooses.

import { canonicalJson, compareText } from '../document/canonical-json.js';
import { type Sha256 } from '../document/version.js';
import { type Merged, type MergeSide } from '../workout/merge.js';
import { sameValue } from '../workout/tombstones.js';
import {
  arrangePlan,
  deletedPlanKeys,
  livePlanKeys,
  parentIdOf,
  PLAN_PART_NAMES,
  PLAN_PARTS,
  planRowKey,
  planRows,
  type AnyPlanRow,
  type DeletedPlanRow,
  type PlanBody,
  type PlanPart,
  type PlanParts,
} from './schema.js';

/**
 * Settles two open versions when there is nothing to choose: they plan the same training, or only one of
 * them differs from the version both were made from. Otherwise `null`: ask the lifter.
 *
 * Why a load is what it is plans nothing, and the screen has no difference to show for it, so it alone
 * is never a question. One plan is taken whole, its reasons with it, and every device takes the same.
 */
export function mergePlans(
  base: PlanBody | null,
  a: MergeSide<PlanBody>,
  b: MergeSide<PlanBody>,
): Merged<PlanBody> | null {
  const [one, other] = inOneOrder(arrangePlan(a.body), arrangePlan(b.body));
  const before = base === null ? null : arrangePlan(base);
  // With the reasons first: a reason that changed on one device alone still reaches the others.
  const settled = onlyChange(before, one, other);
  if (settled !== null) return { body: settled, notes: [] };
  const [plainOne, plainOther] = [withoutReasons(one), withoutReasons(other)];
  // Both deleted the same row, each at its own time. The plans say the same, so nobody is asked.
  if (sameValue({ ...plainOne, deleted: [] }, { ...plainOther, deleted: [] })) {
    return { body: withDeleted(one, [...one.deleted, ...other.deleted]), notes: [] };
  }
  if (before === null) return null;
  const plainBefore = withoutReasons(before);
  if (sameValue(plainOne, plainBefore)) return { body: other, notes: [] };
  if (sameValue(plainOther, plainBefore)) return { body: one, notes: [] };
  return null;
}

/** The same order on every device, whichever version each one calls its own. */
function inOneOrder(a: PlanBody, b: PlanBody): [PlanBody, PlanBody] {
  return compareText(canonicalJson(a), canonicalJson(b)) <= 0 ? [a, b] : [b, a];
}

/** The version that changed while the other stayed as both were made from, or `null`. */
function onlyChange(before: PlanBody | null, one: PlanBody, other: PlanBody): PlanBody | null {
  if (before === null) return null;
  if (sameValue(one, before)) return other;
  return sameValue(other, before) ? one : null;
}

const withoutReasons = (body: PlanBody): PlanBody => ({
  ...body,
  exercises: body.exercises.map((row) => ({ ...row, load_reason_json: null })),
});

/** A plan that was not chosen, and when the server got it. */
export interface PassedOverPlan {
  readonly body: PlanBody;
  readonly receivedAt: string;
}

/**
 * The plan the lifter chose, as the version that settles the question. It holds the chosen rows and
 * no others. Rows that only another plan had are marked deleted, or a device that has them would
 * take them for forgotten and bring them back.
 *
 * The plans passed over stay on the server as they were.
 */
export function choosePlan(chosen: PlanBody, others: readonly PassedOverPlan[]): PlanBody {
  const own = deletedPlanKeys(chosen);
  const passedOver = others.flatMap(({ body, receivedAt }) => [
    ...body.deleted,
    ...PLAN_PART_NAMES.flatMap((part) =>
      planRows(body, part)
        .filter(({ id }) => !own.has(planRowKey(part, id)))
        .map(({ id }) => ({ part, id, deletedAt: receivedAt })),
    ),
  ]);
  return withDeleted(chosen, [...chosen.deleted, ...passedOver]);
}

/** `body` with these delete records: one for each row it does not hold, with the earliest time. */
function withDeleted(body: PlanBody, records: readonly DeletedPlanRow[]): PlanBody {
  const live = livePlanKeys(body);
  const deleted = new Map<string, DeletedPlanRow>();
  for (const row of records) {
    const key = planRowKey(row.part, row.id);
    const known = deleted.get(key);
    if (live.has(key)) continue;
    if (known === undefined || compareText(row.deletedAt, known.deletedAt) < 0) {
      deleted.set(key, row);
    }
  }
  return arrangePlan({ ...body, deleted: [...deleted.values()] });
}

/**
 * `pulled`, with every row that `local` holds and `pulled` forgot: neither there nor marked deleted.
 * A row whose parent is gone cannot come back. Returns `pulled` itself when nothing was forgotten.
 */
export function keepForgottenRows(local: PlanBody | null, pulled: PlanBody): PlanBody {
  if (local === null) return pulled;
  const known = new Set([...livePlanKeys(pulled), ...deletedPlanKeys(pulled)]);
  let result = pulled;
  for (const part of PLAN_PART_NAMES) {
    const parents = livePlanKeys(result);
    const forgotten = planRows(local, part).filter((row) => {
      const { parent } = PLAN_PARTS[part];
      if (known.has(planRowKey(part, row.id))) return false;
      return parent === undefined || parents.has(planRowKey(parent.part, parentIdOf(part, row)!));
    });
    if (forgotten.length === 0) continue;
    const own = planRows(result, part);
    const rows = part === 'schedules' ? withHistory(own, forgotten) : [...own, ...forgotten];
    result = { ...result, [part]: rows } as PlanBody;
  }
  return result;
}

/**
 * Puts forgotten schedules back into each block's history and numbers it 1, 2, 3 again. The pulled
 * plan's last schedule stays last, because the last one is in force.
 */
function withHistory(
  pulled: readonly AnyPlanRow[],
  forgotten: readonly AnyPlanRow[],
): AnyPlanRow[] {
  const blocks = [...new Set([...pulled, ...forgotten].map((row) => row['block_id']))];
  const bySeq = (rows: readonly AnyPlanRow[], block: unknown): AnyPlanRow[] =>
    rows
      .filter((row) => row['block_id'] === block)
      .sort((a, b) => Number(a['seq']) - Number(b['seq']));
  return blocks.flatMap((block) => {
    const own = bySeq(pulled, block);
    const inForce = own.slice(-1);
    const history = bySeq([...own.slice(0, -1), ...forgotten], block);
    return [...history, ...inForce].map((row, i) => ({ ...row, seq: i + 1 }));
  });
}

export interface PlanCopy {
  /** The id of the new program. */
  readonly docId: string;
  readonly body: PlanBody;
}

/**
 * The plan that was not chosen, as a program of its own: "keep both". Store it as a new document
 * before recording the choice.
 *
 * The new ids come from the version copied, so two devices that both keep it make one program and
 * not two. Ids of an outside system stay with the original, because a store holds each only once.
 * Past workouts stay linked to the original too.
 *
 * The copy starts archived: it holds the same dates as the original, and the calendars of two
 * programs in use may not overlap.
 */
export async function copyPlan(
  plan: PassedOverPlan & { readonly versionId: string; readonly docId: string },
  name: string,
  sha256: Sha256,
): Promise<PlanCopy> {
  const newId = async (part: string, id: string): Promise<string> =>
    (await sha256(`${plan.versionId}:${part}:${id}`)).slice(0, 32);
  const copyRow = async (part: PlanPart, row: AnyPlanRow): Promise<AnyPlanRow> => {
    const { parent } = PLAN_PARTS[part];
    return {
      ...row,
      id: await newId(part, row.id),
      ...(parent && { [parent.column]: await newId(parent.part, parentIdOf(part, row)!) }),
      ...('external_id' in row && { external_id: null }),
    };
  };
  const copied = await Promise.all(
    PLAN_PART_NAMES.map(async (part) => [
      part,
      await Promise.all(planRows(plan.body, part).map((row) => copyRow(part, row))),
    ]),
  );
  const parts = Object.fromEntries(copied) as unknown as PlanParts;
  return {
    docId: await newId('program', plan.docId),
    body: arrangePlan({
      ...parts,
      program: { ...plan.body.program, name, archived_at: plan.receivedAt },
      deleted: [],
    }),
  };
}
