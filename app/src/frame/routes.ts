// Every place in the app as a path, so a link can open any of them: `/program/block/b9`.

export const PROGRESS_PARTS = ['calendar', 'records', 'muscles', 'goals', 'weight'] as const;
export type ProgressPart = (typeof PROGRESS_PARTS)[number];

type LiftOfToday = { screen: 'today'; at: 'lift'; rowId: string };
export type TodayRoute = { screen: 'today'; at: 'day' } | LiftOfToday;
/** The workout itself, which Start opens. */
export type WorkoutRoute = { screen: 'workout' };
export type ProgramRoute =
  | { screen: 'program'; at: 'year' }
  | { screen: 'program'; at: 'block'; blockId: string }
  | { screen: 'program'; at: 'week'; blockId: string; weekId: string }
  | { screen: 'program'; at: 'workout'; dayId: string };
/** The question which plan counts, when sync could not settle it. */
export type PlanChoiceRoute = { screen: 'plan-choice' };
export type BuildRoute = { screen: 'build'; at: 'questions' | 'draft' };
/** `week` is the weekly review. `block` and `next` are the end of a block and the one after it. */
export type ReviewRoute = { screen: 'review'; at: 'week' | 'block' | 'next' };
export type ProgressRoute =
  | { screen: 'progress'; at: 'list' }
  | { screen: 'progress'; at: ProgressPart }
  | { screen: 'progress'; at: 'lift'; exerciseId: string }
  | { screen: 'progress'; at: 'workout'; sessionId: string };

/** The one page about sync, opened from the bottom of Progress. */
export type SyncRoute = { screen: 'sync' };

type PlanRoute = ProgramRoute | PlanChoiceRoute | BuildRoute | ReviewRoute;
export type Route = TodayRoute | WorkoutRoute | PlanRoute | ProgressRoute | SyncRoute;
export type Place = 'today' | 'program' | 'progress';

/** In place of a session's id: the one that ended last. The shared summary knows it by this. */
export const LATEST_WORKOUT = 'latest';

export const TODAY: Route = { screen: 'today', at: 'day' };

/** An old or broken link opens Today. */
export function parseRoute(path: string): Route {
  const [screen, kind, id, , weekId] = path.split('/').filter(Boolean).map(decode);
  switch (screen) {
    case 'today':
      return kind === 'lift' && id !== undefined ? { screen, at: 'lift', rowId: id } : TODAY;
    case 'workout':
    case 'sync':
    case 'plan-choice':
      return { screen };
    case 'program':
      return programRoute(kind, id, weekId);
    case 'build':
      return { screen, at: kind === 'draft' ? 'draft' : 'questions' };
    case 'review':
      return { screen, at: kind === 'block' || kind === 'next' ? kind : 'week' };
    // The shared screens open the summary of a workout with this.
    case 'summary':
      return { screen: 'progress', at: 'workout', sessionId: kind ?? LATEST_WORKOUT };
    case 'progress':
      return progressRoute(kind, id);
    default:
      return TODAY;
  }
}
function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}
function programRoute(kind?: string, id?: string, weekId?: string): Route {
  const screen = 'program';
  if (id === undefined) return { screen, at: 'year' };
  if (kind === 'workout') return { screen, at: 'workout', dayId: id };
  if (kind !== 'block') return { screen, at: 'year' };
  if (weekId === undefined) return { screen, at: 'block', blockId: id };
  return { screen, at: 'week', blockId: id, weekId };
}
function progressRoute(kind?: string, id?: string): Route {
  const screen = 'progress';
  if (kind === 'lift' && id !== undefined) return { screen, at: 'lift', exerciseId: id };
  if (kind === 'workout' && id !== undefined) return { screen, at: 'workout', sessionId: id };
  const part = PROGRESS_PARTS.find((one) => one === kind);
  return { screen, at: part ?? 'list' };
}

export function pathOf(route: Route): string {
  return `/${partsOf(route).map(encodeURIComponent).join('/')}`;
}
function partsOf(route: Route): string[] {
  switch (route.screen) {
    case 'today':
      return route.at === 'lift' ? ['today', 'lift', route.rowId] : ['today'];
    case 'workout':
    case 'sync':
    case 'plan-choice':
      return [route.screen];
    case 'program':
      if (route.at === 'year') return ['program'];
      if (route.at === 'workout') return ['program', 'workout', route.dayId];
      if (route.at === 'block') return ['program', 'block', route.blockId];
      return ['program', 'block', route.blockId, 'week', route.weekId];
    case 'build':
      return route.at === 'draft' ? ['build', 'draft'] : ['build'];
    case 'review':
      return route.at === 'week' ? ['review'] : ['review', route.at];
    case 'progress':
      if (route.at === 'list') return ['progress'];
      if (route.at === 'lift') return ['progress', 'lift', route.exerciseId];
      if (route.at === 'workout') return ['progress', 'workout', route.sessionId];
      return ['progress', route.at];
  }
}

/**
 * Where Back goes: one step up, wherever the screen was opened from. `null`: one of the three
 * places. A workout goes up to the year here; its screen knows its week and can go there instead.
 */
export function parentOf(route: Route): Route | null {
  switch (route.screen) {
    case 'today':
      return route.at === 'lift' ? TODAY : null;
    case 'workout':
      return TODAY;
    case 'program':
      if (route.at === 'year') return null;
      if (route.at === 'week') return { screen: 'program', at: 'block', blockId: route.blockId };
      return { screen: 'program', at: 'year' };
    case 'plan-choice':
      return { screen: 'program', at: 'year' };
    case 'build':
      if (route.at === 'draft') return { screen: 'build', at: 'questions' };
      return { screen: 'program', at: 'year' };
    case 'review':
      return route.at === 'next' ? { screen: 'review', at: 'block' } : TODAY;
    case 'progress':
      if (route.at === 'list') return null;
      if (route.at === 'lift') return { screen: 'progress', at: 'records' };
      if (route.at === 'workout') return { screen: 'progress', at: 'calendar' };
      return { screen: 'progress', at: 'list' };
    case 'sync':
      return { screen: 'progress', at: 'list' };
  }
}

/**
 * The place that is lit. The end of a block and the next one are about the program, though they
 * open from Today and Back returns there.
 */
export function placeOf(route: Route): Place {
  switch (route.screen) {
    case 'build':
    case 'plan-choice':
      return 'program';
    case 'review':
      return route.at === 'week' ? 'today' : 'program';
    case 'workout':
      return 'today';
    case 'sync':
      return 'progress';
    default:
      return route.screen;
  }
}
