// When plans are trained, and which two cannot be in use together (VW-1304). The app allows no
// overlap between the calendars of programs that are not archived. Each device keeps to that on its
// own, so two devices can still give two programs the same dates.

import { scheduleRange } from '../../plan/block-calendar.js';
import { overlaps, type PlacedBlock } from '../../plan/block-placement.js';
import { type BlockScheduleSkip } from '../../store/types.js';
import { type JsonObject } from '../document/canonical-json.js';
import { upgradeBody } from '../document/upgrade.js';
import { type DocumentVersion } from '../document/version.js';
import { PLAN_SCHEMA, PLAN_UPGRADES, type PlanBody } from './schema.js';

export type PlanDates = Pick<PlanBody, 'program' | 'blocks' | 'schedules'>;

/** Programs by id. */
export type Calendars = ReadonlyMap<string, PlanDates>;

/** Two blocks of different programs that share dates. */
export interface CalendarClash {
  readonly block: PlacedBlock;
  readonly other: PlacedBlock;
}

/** The dated blocks of a program. None when it is archived. */
export function placedBlocks(docId: string, plan: PlanDates): PlacedBlock[] {
  if (plan.program.archived_at !== null) return [];
  return plan.blocks.flatMap((block) => {
    const rows = plan.schedules.filter((row) => row.block_id === block.id);
    const inForce = rows.sort((a, b) => a.seq - b.seq).at(-1);
    if (inForce === undefined || inForce.starts_on === null) return [];
    const range = scheduleRange({
      startsOn: inForce.starts_on,
      weeksCount: inForce.weeks_count,
      skips: JSON.parse(inForce.skips_json) as BlockScheduleSkip[],
    })!;
    const { id: blockId, order_index: orderIndex, name } = block;
    return [{ blockId, programId: docId, orderIndex, name, ...range }];
  });
}

/**
 * Where `plan` would share dates with another program. A block that is here already with the same
 * dates does not count, as when the app itself checks a change.
 */
export function calendarClashes(docId: string, plan: PlanDates, here: Calendars): CalendarClash[] {
  const stored = here.get(docId);
  const before = stored === undefined ? [] : placedBlocks(docId, stored);
  const isNew = (block: PlacedBlock): boolean =>
    !before.some(
      ({ blockId, startsOn, endsOn }) =>
        blockId === block.blockId && startsOn === block.startsOn && endsOn === block.endsOn,
    );
  const others = [...here].flatMap(([id, other]) => (id === docId ? [] : placedBlocks(id, other)));
  return placedBlocks(docId, plan)
    .filter(isNew)
    .flatMap((block) =>
      others.filter((other) => overlaps(block, other)).map((other) => ({ block, other })),
    );
}

/**
 * True when `plan` can go in beside what is here. `waiting` are plans that arrived and found their
 * dates taken. Programs that swapped dates elsewhere each wait for the other, so a plan also goes in
 * when only such plans are in its way and each of them, in turn, has somewhere to go.
 */
export function hasRoom(
  docId: string,
  plan: PlanDates,
  here: Calendars,
  waiting: Calendars,
): boolean {
  if (calendarClashes(docId, plan, here).length === 0) return true;
  let moving = new Map([...waiting, [docId, plan] as const]);
  for (;;) {
    const world = new Map([...here, ...moving]);
    const settled = new Map(
      [...moving].filter(([id, dates]) => !sharesDates(id, placedBlocks(id, dates), world)),
    );
    if (!settled.has(docId)) return false;
    if (settled.size === moving.size) return true;
    moving = settled;
  }
}

const sharesDates = (docId: string, blocks: readonly PlacedBlock[], world: Calendars): boolean =>
  [...world].some(
    ([id, other]) =>
      id !== docId &&
      placedBlocks(id, other).some((block) => blocks.some((own) => overlaps(own, block))),
  );

/** The dates in a version this device already opened once. */
export const datesIn = ({ body, schema }: DocumentVersion): PlanDates =>
  upgradeBody(body as JsonObject, schema, PLAN_SCHEMA, PLAN_UPGRADES) as unknown as PlanDates;
