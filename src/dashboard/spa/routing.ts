/**
 * Hash routing for the dashboard SPA (VW-120).
 *
 * The sidecar serves the SPA from a single static `index.html` under `/app` with
 * no history-API fallback, so a path-based router would 404 on reload. Hash
 * routes need no server change at all and keep `/app` the only URL the operator
 * has to remember.
 *
 * Pure and side-effect free — `parseRoute` is a string → route function, so the
 * route table is unit-testable without a DOM.
 */
import { muscleGroupOf } from './body/body-model';

/** The live page — the default, and what the wall display shows. */
export interface LiveRoute {
  name: 'live';
}
/** The session-planning / builder page. */
export interface PlanRoute {
  name: 'plan';
}
/**
 * The session-completion screen. `sessionId` is `'latest'` when the URL names no
 * session — the server resolves that to the most recently started one.
 */
export interface SummaryRoute {
  name: 'summary';
  sessionId: string;
}
/** The goal-coach wall page (VW-355): priorities, bands and progress. */
export interface GoalsRoute {
  name: 'goals';
}
/**
 * The body-map wall page (VW-338): weekly volume, next up and recent PRs.
 * `muscle` is a titan muscle slug whose side-sheet opens on load (VW-713).
 */
export interface BodyRoute {
  name: 'body';
  muscle?: string;
}

/** The review-days page (VW-847): mark each past day training or test. */
export interface DaysRoute {
  name: 'days';
}

/** The weekly check-in stepper (VW-896): bodyweight, three answers, the weekly review. */
export interface CheckinRoute {
  name: 'checkin';
}

/**
 * The weight page (VW-1010): trend, change and milestones. Reached from the bodyweight card
 * on `#/goals` only; it is not on the rail, and nothing navigates to it by itself.
 */
export interface WeightRoute {
  name: 'weight';
}

/** The page that pairs, lists and revokes phones and iPads (VW-854). It works on the Mac only. */
export interface DevicesRoute {
  name: 'devices';
}

export type Route =
  | LiveRoute
  | PlanRoute
  | SummaryRoute
  | GoalsRoute
  | BodyRoute
  | DaysRoute
  | CheckinRoute
  | WeightRoute
  | DevicesRoute;

/** Sentinel the server accepts in place of a real session id. */
export const LATEST_SESSION = 'latest';

/**
 * Parse `window.location.hash` into a route. Anything unrecognised — including
 * the empty hash — is the live page, so a stale or hand-typed URL degrades to
 * the wall view rather than a blank screen.
 */
export function parseRoute(hash: string): Route {
  const normalized = hash.replace(/^#\/?/, '').replace(/\/+$/, '');
  const [head, ...rest] = normalized.split('/');
  if (head === 'plan') return { name: 'plan' };
  if (head === 'goals') return { name: 'goals' };
  if (head === 'days') return { name: 'days' };
  if (head === 'checkin') return { name: 'checkin' };
  if (head === 'weight') return { name: 'weight' };
  if (head === 'devices') return { name: 'devices' };
  if (head === 'body') return bodyRoute(rest[0]);
  if (head === 'summary') {
    const raw = rest[0];
    const sessionId = raw === undefined || raw === '' ? LATEST_SESSION : decodeURIComponent(raw);
    return { name: 'summary', sessionId };
  }
  return { name: 'live' };
}

/** A slug titan cannot draw degrades to the bare page rather than an empty sheet. */
function bodyRoute(raw: string | undefined): BodyRoute {
  const muscle = raw === undefined ? null : muscleGroupOf(decodeURIComponent(raw));
  return muscle === null ? { name: 'body' } : { name: 'body', muscle };
}

/** The hash a route serializes to. Inverse of {@link parseRoute}. */
export function routeHash(route: Route): string {
  switch (route.name) {
    case 'plan':
      return '#/plan';
    case 'goals':
      return '#/goals';
    case 'days':
      return '#/days';
    case 'checkin':
      return '#/checkin';
    case 'weight':
      return '#/weight';
    case 'devices':
      return '#/devices';
    case 'body':
      return route.muscle === undefined ? '#/body' : `#/body/${encodeURIComponent(route.muscle)}`;
    case 'summary':
      return route.sessionId === LATEST_SESSION
        ? '#/summary'
        : `#/summary/${encodeURIComponent(route.sessionId)}`;
    case 'live':
      return '#/';
  }
}
