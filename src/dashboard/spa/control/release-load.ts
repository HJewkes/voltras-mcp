import { createStore } from 'zustand/vanilla';

import { hasOpenSet, isLoadBannerShown, type Snapshot } from '../adapter';
import { dashboardStore, type DashboardState } from '../store';
import { webSource } from '../web-source';
import { isConnecting } from './connect-taps';

/** With no answer by then, the screen gives up and cancels the request (VW-848). */
export const RELEASE_TIMEOUT_MS = 3000;
/** "Released" goes away on its own: the load can be put back on at the unit. */
export const RELEASED_SHOWN_MS = 6000;

export type ReleaseResult =
  /** `only` names the units it reached, when more may still connect (VW-1303). */
  | { kind: 'released'; units: number; only?: string[] }
  /** `slots` names the units not confirmed, only when the server answered for two or more. */
  | { kind: 'not-confirmed'; slots: string[] };

interface ReleaseState {
  isHolding: boolean;
  isSending: boolean;
  result: ReleaseResult | null;
  /** The sets that were open when `result` came in. */
  resultSetIds: string[];
}

/** A store of its own, so an answer outlives the page the tap was made on. */
export const releaseStore = createStore<ReleaseState>()(() => ({
  isHolding: false,
  isSending: false,
  result: null,
  resultSetIds: [],
}));

const UNKNOWN: ReleaseResult = { kind: 'not-confirmed', slots: [] };

/**
 * Read the server's answer. A release that failed is still a 200, so the status says nothing;
 * "released" needs `ok` and every side `confirmed`, and anything unreadable is not confirmed.
 */
export function readReleaseAnswer(body: unknown): ReleaseResult {
  const { ok, sides } = (body ?? {}) as { ok?: unknown; sides?: unknown };
  if (!Array.isArray(sides)) return UNKNOWN;
  const units = sides as ({ slot?: unknown; verdict?: unknown } | null)[];
  const open = units.filter((unit) => unit?.verdict !== 'confirmed');
  if (ok === true && units.length > 0 && open.length === 0) {
    return {
      kind: 'released',
      units: units.length,
      only: units.map((unit) => String(unit?.slot)),
    };
  }
  const slots = units.length > 1 ? open.map((unit) => String(unit?.slot)) : [];
  return { kind: 'not-confirmed', slots };
}

/** One release, over in {@link RELEASE_TIMEOUT_MS} whatever happens. Never rejects. */
async function requestRelease(): Promise<ReleaseResult> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gaveUp = new Promise<ReleaseResult>((resolve) => {
    timer = setTimeout(() => {
      resolve(UNKNOWN);
      controller.abort();
    }, RELEASE_TIMEOUT_MS);
  });
  const answer = webSource.release(controller.signal).then(readReleaseAnswer, () => UNKNOWN);
  try {
    return await Promise.race([answer, gaveUp]);
  } finally {
    clearTimeout(timer);
  }
}

/** Send one release and keep its result for the screen. A tap while one is out does nothing. */
export async function sendRelease(): Promise<void> {
  if (releaseStore.getState().isSending) return;
  const wasConnecting = isConnecting(dashboardStore.getState());
  releaseStore.setState({ isSending: true, result: null });
  const answer = await requestRelease();
  const isPartial = wasConnecting || isConnecting(dashboardStore.getState());
  showResult(isPartial ? answer : withoutNames(answer), dashboardStore.getState().snapshot);
}

/** With every unit there, which ones a release reached is not worth naming. */
function withoutNames(answer: ReleaseResult): ReleaseResult {
  return answer.kind === 'released' ? { kind: 'released', units: answer.units } : answer;
}

function showResult(result: ReleaseResult, snapshot: Snapshot | null): void {
  releaseStore.setState({ isSending: false, result, resultSetIds: openSetIds(snapshot) });
  if (result.kind !== 'released') return;
  setTimeout(() => {
    if (releaseStore.getState().result === result) releaseStore.setState({ result: null });
  }, RELEASED_SHOWN_MS);
}

function openSetIds(snapshot: Snapshot | null): string[] {
  if (snapshot === null) return [];
  const sets = [snapshot.sets.active, ...snapshot.devices.map((unit) => unit.sets?.active)];
  return sets.flatMap((set) => (set?.setId === undefined ? [] : [set.setId]));
}

/**
 * A result ends for good when a set opens that it says nothing about. Removed, not hidden: it
 * would otherwise come back as soon as that set closes.
 */
dashboardStore.subscribe(({ snapshot }) => {
  const { result, resultSetIds } = releaseStore.getState();
  if (result === null) return;
  if (openSetIds(snapshot).every((id) => resultSetIds.includes(id))) return;
  releaseStore.setState({ result: null });
});

let lastBarReleaseId: string | null = null;

/** A release nobody tapped for here, such as the coach's, that reached both units (VW-1326). */
dashboardStore.subscribe(({ snapshot }) => {
  const release = snapshot?.barRelease ?? null;
  if (release === null || release.id === lastBarReleaseId) return;
  lastBarReleaseId = release.id;
  if (releaseStore.getState().isSending) return;
  const ok = release.sides.every(({ verdict }) => verdict === 'confirmed');
  showResult(withoutNames(readReleaseAnswer({ ok, sides: release.sides })), snapshot);
});

/**
 * During a set, and between sets unless the server reads every unit as unloaded. A screen the
 * server is not reaching cannot know, so it keeps the button. So does a hold, a request or a
 * result that is unfinished: a release unloads the unit, and its answer must not go with it.
 */
export function isReleaseShown(
  state: ReleaseState,
  { snapshot, status }: Pick<DashboardState, 'snapshot' | 'status'>,
): boolean {
  if (snapshot !== null && hasOpenSet(snapshot)) return true;
  if (state.isHolding || state.isSending) return true;
  if (hasNoUnitToRelease({ snapshot, status })) return false;
  if (status !== 'ok' || snapshot?.mayBeLoaded !== false) return true;
  return state.result !== null;
}

/**
 * The load banner is up and no unit is connected, so a release has nothing to reach (VW-1281).
 * An old snapshot cannot say that no unit has connected since, unless the server was stopping.
 */
export function hasNoUnitToRelease({
  snapshot,
  status,
}: Pick<DashboardState, 'snapshot' | 'status'>): boolean {
  if (snapshot === null || !isLoadBannerShown(snapshot)) return false;
  if (status !== 'ok' && snapshot.isStopping !== true) return false;
  return !snapshot.devices.some(({ device }) => device.connected === true);
}
