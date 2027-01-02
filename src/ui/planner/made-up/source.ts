// A made-up year behind `PlannerSource`, so every planner screen can be clicked through before the
// store is there (VW-1298). Nothing in it is anyone's training.

import type { PlannerSource } from '../source.js';
import type {
  AnswerResult,
  PlannerAnswer,
  PlannerQuery,
  PlannerRead,
  PlannerViews,
  ViewOf,
} from '../types.js';
import { NOTHING_GIVEN, type Given } from './answers.js';
import { give } from './give.js';
import {
  blockView,
  found,
  NONE,
  programView,
  reviewNews,
  todayView,
  workoutView,
} from './plan-views.js';
import {
  bodyweightView,
  calendarView,
  goalsView,
  liftView,
  musclesView,
  pastWorkoutView,
  progressView,
  recordsView,
} from './progress-views.js';
import {
  blockEndView,
  buildView,
  draftView,
  nextBlockView,
  weekReviewView,
} from './review-views.js';
import { buildYear, type MadeUpDay, type Year } from './year.js';

/** Where the answers are kept, so they survive closing the app. */
export interface Keeper {
  read(): string | null;
  write(text: string): void;
}

const FORMAT = 3;
function restore(keeper: Keeper | undefined): Given {
  try {
    const kept: unknown = JSON.parse(keeper?.read() ?? 'null');
    const isOurs = typeof kept === 'object' && kept !== null && 'format' in kept;
    if (!isOurs || kept.format !== FORMAT || !('given' in kept)) return NOTHING_GIVEN;
    return { ...NOTHING_GIVEN, ...(kept.given as Partial<Given>) };
  } catch {
    // Made-up answers that cannot be read are not worth a stopped app.
    return NOTHING_GIVEN;
  }
}

type AnyRead = PlannerRead<PlannerViews[keyof PlannerViews]>;
function look(query: PlannerQuery, year: Year): AnyRead {
  switch (query.page) {
    case 'today':
      return found(todayView(year));
    case 'today_review':
      return reviewNews(year);
    case 'program':
      return found(programView(year));
    case 'block':
      return blockView(query.blockId, year);
    case 'workout':
      return workoutView(query.dayId, year);
    case 'build':
      return found(buildView(year));
    case 'draft':
      return year.given.draft === null ? NONE : found(draftView(year.given.draft, year));
    case 'week_review':
      return weekReviewView(year);
    case 'block_end':
      return blockEndView(year);
    case 'next_block':
      return nextBlockView(year);
    case 'progress':
      return found(progressView(year));
    case 'calendar':
      return found(calendarView(year));
    case 'past_workout':
      return pastWorkoutView(query.sessionId, year);
    case 'records':
      return found(recordsView(year));
    case 'lift':
      return liftView(query.exerciseId, year);
    case 'muscles':
      return found(musclesView(year));
    case 'goals':
      return found(goalsView(year));
    case 'bodyweight':
      return found(bodyweightView(year));
  }
}

const IDS_KEPT = 200;

class MadeUpSource implements PlannerSource {
  private year: Year;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly day: MadeUpDay,
    private readonly keeper: Keeper | undefined,
  ) {
    this.year = buildYear(day, restore(keeper));
  }

  read<Q extends PlannerQuery>(query: Q): Promise<PlannerRead<ViewOf<Q>>> {
    // `look` answers each page with its own view; the switch cannot carry that back to `Q`.
    return Promise.resolve(look(query, this.year) as PlannerRead<ViewOf<Q>>);
  }

  subscribe(onChange: () => void): () => void {
    const listener = (): void => onChange();
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  answer(answer: PlannerAnswer, answerId: string): Promise<AnswerResult> {
    if (this.year.given.seen.includes(answerId)) return Promise.resolve({ outcome: 'done' });
    const { given, result } = give(answer, this.year);
    if (result.outcome !== 'done') return Promise.resolve(result);
    const seen = [...given.seen, answerId].slice(-IDS_KEPT);
    this.year = buildYear(this.day, { ...given, seen });
    this.keeper?.write(JSON.stringify({ format: FORMAT, given: this.year.given }));
    for (const listener of [...this.listeners]) listener();
    return Promise.resolve(result);
  }
}

export const createMadeUpSource = (day: MadeUpDay = 'workout', keeper?: Keeper): PlannerSource =>
  new MadeUpSource(day, keeper);
