// A seeded year of training: draft a block, train it week by week, take or refuse each change, and
// draft the next. The rules are asked through `askTwice`, so they get a frozen copy of plain data.

import { addDays } from '../../../plan/block-calendar.js';
import { musclesOf } from './lift-facts.js';
import type {
  BlockDraftInput,
  DraftResult,
  LifterReport,
  PlannedDay,
  PlannedWeek,
  RolloverInput,
  RolloverResult,
  WeekChange,
  WeekInput,
  WeekProposal,
} from '../../types.js';
import { onBreak, turnsUp } from './attendance.js';
import { askTwice, type Finding } from './checks/index.js';
import type { HiddenBody } from './hidden-body.js';
import type { Lifter } from './lifters.js';
import { applyChanges, dayOffset, plannedWeeks } from './plan-view.js';
import { streamFor, type Random } from './random.js';
import { breakOn } from './return-limit.js';
import type { CoachRules } from './rules.js';
import {
  EMPTY_LOG,
  coachInput,
  doneDays,
  fatigueSignals,
  liftHistories,
  trainedDay,
  type TrainedDay,
  type TrainingLog,
} from './training-log.js';
import { doWorkout } from './workout.js';

export const YEAR_STARTS_ON = '2030-01-07';
export const WEEKS_IN_A_YEAR = 52;
const ACCEPT_RATE = 0.8;

export interface DraftAsked {
  readonly input: BlockDraftInput;
  readonly result: DraftResult;
}

export interface RolloverAsked {
  readonly input: RolloverInput;
  readonly result: RolloverResult;
}

export interface WeekAsked {
  readonly input: WeekInput;
  readonly proposal: WeekProposal;
  readonly accepted: readonly WeekChange[];
}

export type WeekKind = 'trained' | 'away' | 'refused';

export interface YearRun {
  readonly weeks: readonly { readonly startsOn: string; readonly kind: WeekKind }[];
  readonly drafts: readonly DraftAsked[];
  readonly rollovers: readonly RolloverAsked[];
  readonly proposals: readonly WeekAsked[];
  readonly trained: readonly TrainedDay[];
  /** Planned days nobody turned up for. */
  readonly missed: readonly { readonly dayId: string; readonly on: string }[];
  /** Check 8, which only the caller of a rule can make. */
  readonly repeatFindings: readonly Finding[];
}

export interface YearOptions {
  readonly seed: number;
  readonly weeks?: number;
}

interface Block {
  readonly id: string;
  readonly plan: readonly PlannedWeek[];
}

class Year {
  readonly #lifter: Lifter;
  readonly #rules: CoachRules;
  readonly #body: HiddenBody;
  readonly #attend: Random;
  readonly #answer: Random;
  #log: TrainingLog = EMPTY_LOG;
  #block: Block | null = null;
  #ended: Block | null = null;
  #weekInBlock = 0;
  readonly #answered: { key: string; response: 'accepted' | 'declined' }[] = [];
  readonly #weeks: { startsOn: string; kind: WeekKind }[] = [];
  readonly #drafts: DraftAsked[] = [];
  readonly #rollovers: RolloverAsked[] = [];
  readonly #proposals: WeekAsked[] = [];
  readonly #missed: { dayId: string; on: string }[] = [];
  readonly #repeatFindings: Finding[] = [];

  constructor(lifter: Lifter, rules: CoachRules, seed: number) {
    this.#lifter = lifter;
    this.#rules = rules;
    this.#body = lifter.newBody(seed);
    this.#attend = streamFor(seed, `${lifter.name}/attend`);
    this.#answer = streamFor(seed, `${lifter.name}/answer`);
  }

  run(weeks: number): YearRun {
    for (let week = 0; week < weeks; week += 1) {
      const startsOn = addDays(YEAR_STARTS_ON, week * 7);
      this.#weeks.push({ startsOn, kind: this.#runWeek(week, startsOn) });
    }
    return {
      weeks: this.#weeks,
      drafts: this.#drafts,
      rollovers: this.#rollovers,
      proposals: this.#proposals,
      trained: this.#log.days,
      missed: this.#missed,
      repeatFindings: this.#repeatFindings,
    };
  }

  #runWeek(week: number, startsOn: string): WeekKind {
    if (onBreak(this.#lifter.attendance, week)) {
      this.#endBlock();
      this.#restDays(7);
      return 'away';
    }
    this.#block ??= this.#draft(startsOn);
    const planned = this.#block?.plan[this.#weekInBlock];
    if (this.#block === null || planned === undefined) {
      this.#restDays(7);
      return 'refused';
    }
    this.#train(planned);
    this.#weekInBlock += 1;
    if (this.#weekInBlock === this.#block.plan.length) this.#endBlock();
    else this.#offerChanges(this.#block, planned);
    return 'trained';
  }

  #draft(startsOn: string): Block | null {
    const { input, result } = this.#rollOver(startsOn) ?? this.#draftFresh(startsOn);
    this.#drafts.push({ input, result });
    this.#weekInBlock = 0;
    return result.ok
      ? { id: `block-${this.#drafts.length}`, plan: plannedWeeks(result.draft, startsOn) }
      : null;
  }

  #draftFresh(startsOn: string): DraftAsked {
    const input: BlockDraftInput = {
      ...coachInput(this.#lifter.known, this.#log, startsOn),
      goal: 'hypertrophy',
      startsOn,
      placed: [],
    };
    const { answer: result, findings } = askTwice(this.#rules.draftBlock, input);
    this.#repeatFindings.push(...findings);
    return { input, result };
  }

  /** The next block from the one that ended, when the rules can and there is one. */
  #rollOver(nextStartsOn: string): DraftAsked | null {
    const { rollOverBlock } = this.#rules;
    if (rollOverBlock === undefined || this.#ended === null) return null;
    const input: RolloverInput = {
      ...coachInput(this.#lifter.known, this.#log, nextStartsOn),
      blockId: this.#ended.id,
      goal: 'hypertrophy',
      plan: this.#ended.plan,
      done: doneDays(this.#log),
      reports: this.#log.reports,
      answered: [...this.#answered],
      goals: [],
      nextStartsOn,
      placed: [],
    };
    const { answer: result, findings } = askTwice(rollOverBlock, input);
    this.#repeatFindings.push(...findings);
    this.#rollovers.push({ input, result });
    return { input: result.next, result: result.draft };
  }

  #train(planned: PlannedWeek): void {
    for (let offset = 0; offset < 7; offset += 1) {
      const on = addDays(planned.startsOn, offset);
      for (const day of planned.days.filter((d) => offsetOf(d) === offset)) {
        if (turnsUp(this.#lifter.attendance, this.#attend)) this.#workOut(day, planned, on);
        else this.#missed.push({ dayId: day.dayId, on });
      }
      this.#body.rest();
    }
  }

  #workOut(day: PlannedDay, { easy }: PlannedWeek, on: string): void {
    const lifts = liftHistories(this.#lifter.known, this.#log);
    const report = this.#report(day, on);
    const sets = doWorkout(this.#body, day.lifts, lifts, on);
    const done = trainedDay({ dayId: day.dayId, on, easy }, sets);
    this.#log = {
      ...this.#log,
      days: [...this.#log.days, done],
      reports: [...this.#log.reports, ...report],
    };
  }

  /** Asked before the sets: how the day's muscles came back from last time. */
  #report(day: PlannedDay, on: string): LifterReport[] {
    const value = this.#body.sayRecovery();
    const muscles = new Set(day.lifts.flatMap(({ exerciseId }) => musclesOf(exerciseId)));
    return [...muscles].map((muscle) => ({ kind: 'recovery', on, muscle, value }));
  }

  #offerChanges(block: Block, finished: PlannedWeek): void {
    const input = this.#weekInput(block, finished);
    const { answer: proposal, findings } = askTwice(this.#rules.proposeWeekChanges, input);
    const accepted = proposal.changes.filter(() => this.#answer() < ACCEPT_RATE);
    for (const change of proposal.changes) {
      const response = accepted.includes(change) ? 'accepted' : 'declined';
      this.#answered.push({ key: change.key, response });
    }
    this.#repeatFindings.push(...findings);
    this.#proposals.push({ input, proposal, accepted });
    const plan = block.plan.map((week) =>
      week.index === finished.index + 1 ? applyChanges(week, accepted) : week,
    );
    this.#block = { ...block, plan };
  }

  #weekInput(block: Block, finished: PlannedWeek): WeekInput {
    const today = addDays(finished.startsOn, 6);
    const coach = coachInput(this.#lifter.known, this.#log, today);
    const { tier, tierConfidence: confidence } = coach;
    return {
      ...coach,
      plan: block.plan,
      finished: finished.index,
      done: doneDays(this.#log),
      reports: this.#log.reports,
      fatigue: {
        muscles: fatigueSignals(coach.lifts),
        tier: { tier, confidence },
        currentWeekIsDeload: finished.easy,
        reEntryActive: breakOn(coach, today) !== null,
        priorDecisions: [],
        now: new Date(`${today}T20:00:00.000Z`),
      },
      answered: [...this.#answered],
    };
  }

  #endBlock(): void {
    if (this.#block === null) return;
    const { id, plan } = this.#block;
    const begun = plan.slice(0, this.#weekInBlock);
    const dayIds = new Set(begun.flatMap(({ days }) => days.map(({ dayId }) => dayId)));
    const lifts = plan.flatMap(({ days }) => days.flatMap((day) => day.lifts));
    const ended = {
      blockId: id,
      trainingDays: plan[0]?.days.length ?? 0,
      hardWeeks: begun.filter(({ easy }) => !easy).length,
      hadEasyWeek: begun.some(({ easy }) => easy),
      light: false,
      plannedDays: dayIds.size,
      doneDays: this.#log.days.filter(({ dayId }) => dayIds.has(dayId)).length,
      exerciseIds: [...new Set(lifts.map(({ exerciseId }) => exerciseId))],
    };
    this.#log = { ...this.#log, pastBlocks: [...this.#log.pastBlocks, ended] };
    this.#ended = this.#block;
    this.#block = null;
  }

  #restDays(days: number): void {
    for (let day = 0; day < days; day += 1) this.#body.rest();
  }
}

/** A day with no weekday is done on the Monday. */
const offsetOf = ({ weekday }: PlannedDay): number => (weekday === null ? 0 : dayOffset(weekday));

export function runYear(
  lifter: Lifter,
  rules: CoachRules,
  { seed, weeks = WEEKS_IN_A_YEAR }: YearOptions,
): YearRun {
  return new Year(lifter, rules, seed).run(weeks);
}
