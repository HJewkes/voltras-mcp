// The areas a block puts first, and the stored priorities they stand for (VW-1298).

import type { ServerState } from '../../../state/server-state.js';
import { withStore } from '../../../state/with-store.js';
import { LOCAL_USER_ID, type SessionStore, type StoredPriority } from '../../../store/types.js';
import type { MuscleArea } from '../types.js';

export const MOST_FIRST = 2;
const MUSCLES: Readonly<Record<MuscleArea, readonly string[]>> = {
  chest: ['chest'],
  back: ['back', 'lats', 'upper_back'],
  legs: ['legs', 'quads', 'hamstrings', 'glutes', 'calves'],
  shoulders: ['shoulders', 'front_delts', 'side_delts', 'rear_delts'],
  arms: ['arms', 'biceps', 'triceps', 'forearms'],
};
export const AREAS = Object.keys(MUSCLES) as MuscleArea[];

export const areaOf = ({
  kind,
  ref,
}: Pick<StoredPriority, 'kind' | 'ref'>): MuscleArea | undefined =>
  kind === 'muscle' ? AREAS.find((area) => MUSCLES[area].includes(ref)) : undefined;

export const areasOf = (priorities: readonly StoredPriority[]): MuscleArea[] => [
  ...new Set(priorities.flatMap((one) => (one.level === 'specialize' ? (areaOf(one) ?? []) : []))),
];

interface PriorityItem {
  readonly kind: 'muscle';
  readonly ref: string;
  readonly level: 'specialize' | 'maintain';
}

/** What has to change for these areas to be first. A lift or a whole-body goal put first stays. */
export function itemsFor(
  live: readonly StoredPriority[],
  first: readonly MuscleArea[],
): PriorityItem[] {
  const has = areasOf(live);
  const out = live.filter((one) => {
    const area = areaOf(one);
    return one.level === 'specialize' && area !== undefined && !first.includes(area);
  });
  return [
    ...out.map(({ ref }) => ({ kind: 'muscle', ref, level: 'maintain' }) as const),
    ...first
      .filter((area) => !has.includes(area))
      .map((ref) => ({ kind: 'muscle', ref, level: 'specialize' }) as const),
  ];
}

/** The same state with these areas first. They are stored once the block is approved. */
export function withFirst(
  state: ServerState,
  live: readonly StoredPriority[],
  first: readonly MuscleArea[],
  nowIso: string,
): ServerState {
  const items = itemsFor(live, first);
  if (items.length === 0) return state;
  const isOf = (item: PriorityItem) => (one: StoredPriority) =>
    one.kind === item.kind && one.ref === item.ref;
  const changed = live.map((one) => ({
    ...one,
    level: items.find((i) => isOf(i)(one))?.level ?? one.level,
  }));
  const added = items
    .filter((item) => !live.some(isOf(item)))
    .map((item) => ({
      ...{ ...item, id: `first-${item.ref}`, userId: LOCAL_USER_ID },
      ...{ horizonWeeks: live[0]?.horizonWeeks ?? 0, declaredAt: nowIso, mesosHeld: 0 },
    }));
  const listPriorities = (): Promise<StoredPriority[]> => Promise.resolve([...changed, ...added]);
  const store = Object.create(state.store, {
    listPriorities: { value: listPriorities },
  }) as SessionStore;
  return withStore(state, store);
}
