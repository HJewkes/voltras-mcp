// 7. Every choice has a reason, and every number in it has a label.

import { validateSource } from '../../../../coach-copy/fragments.js';
import { COACH_NUMBERS } from '../../../numbers.js';
import type {
  BlockChoice,
  CoachNumber,
  LiftChoice,
  Reason,
  Unknown,
  WeekInput,
} from '../../../types.js';
import type { DraftCase, Finding, WeekCase } from './finding.js';

const BLOCK_CHOICES: Record<BlockChoice, true> = {
  days: true,
  weekdays: true,
  split: true,
  length: true,
  easy_week: true,
  ramp: true,
};
/** `true`: the reason quotes what was lifted, so its figures are history and not ours to label. */
const LIFT_CHOICES: Record<LiftChoice, boolean> = {
  pick: false,
  sets: false,
  reps: false,
  rir: false,
  rest: false,
  load: true,
};

/** Read through a loose type on purpose: a cast can put any string where a key belongs. */
const NUMBERS: Readonly<Record<string, CoachNumber<unknown>>> = COACH_NUMBERS;

function labelProblems(key: string): string[] {
  if (!Object.hasOwn(NUMBERS, key)) return [`${key} is not a labelled number`];
  const { sourceKind, sourceRef } = NUMBERS[key];
  return validateSource(sourceKind, sourceRef).map((problem) => `${key}: ${problem}`);
}

function reasonProblems(reason: Reason | undefined, quotesHistory: boolean): string[] {
  if (reason === undefined) return ['no reason'];
  const unlabelled = !quotesHistory && /\d/.test(reason.text) && reason.numbers.length === 0;
  return [
    ...(reason.code.trim() === '' ? ['a reason with no code'] : []),
    ...(reason.text.trim() === '' ? ['a reason with no text'] : []),
    ...(unlabelled ? [`a figure with no label: ${reason.text}`] : []),
    ...reason.numbers.flatMap(labelProblems),
  ];
}

const as7 = (where: string, problems: readonly string[]): Finding[] =>
  problems.map((text) => ({ check: 7, where, text }));

const unknownFindings = (unknowns: readonly Unknown[]): Finding[] =>
  unknowns.flatMap(({ field, text }) =>
    as7(`unknown ${field}`, text.trim() === '' ? ['says nothing'] : []),
  );

export function checkDraftReasons({ draft }: DraftCase): Finding[] {
  const reasons: Readonly<Record<string, Reason | undefined>> = draft.reasons;
  const quotes = new Map(Object.keys(BLOCK_CHOICES).map((choice) => [`block/${choice}`, false]));
  const opening = (draft.weeks[0]?.days ?? []).flatMap(({ weekday, lifts }) =>
    lifts.map(({ exerciseId }) => `${weekday}/${exerciseId}`),
  );
  for (const at of opening) {
    for (const [choice, history] of Object.entries(LIFT_CHOICES)) {
      quotes.set(`lift/${at}/${choice}`, history);
    }
  }
  return [
    ...[...quotes].flatMap(([path, history]) => as7(path, reasonProblems(reasons[path], history))),
    ...lateLifts(draft.weeks, new Set(opening)),
    ...draft.gaps.flatMap(({ muscle, text }) =>
      as7(`gap ${muscle}`, text.trim() === '' ? ['says nothing'] : []),
    ),
    ...unknownFindings(draft.unknowns),
  ];
}

/** Reasons cover week 1, so a lift that first appears later has none. */
function lateLifts(weeks: DraftCase['draft']['weeks'], opening: ReadonlySet<string>): Finding[] {
  return weeks.slice(1).flatMap(({ index, days }) =>
    days.flatMap(({ weekday, lifts }) =>
      lifts
        .map(({ exerciseId }) => `${weekday}/${exerciseId}`)
        .filter((at) => !opening.has(at))
        .flatMap((at) => as7(`week ${index} ${at}`, ['not in week 1, so it has no reason'])),
    ),
  );
}

function evidenceOf(input: WeekInput): Set<string> {
  return new Set([
    ...input.done.flatMap(({ sessionId, on }) => [sessionId, on]),
    ...input.lifts.flatMap(({ sessions }) => sessions.map(({ sessionId }) => sessionId)),
    ...input.reports.map(({ on }) => on),
    ...input.plan.flatMap(({ days }) => days.map(({ dayId }) => dayId)),
  ]);
}

export function checkWeekReasons({ input, proposal }: WeekCase): Finding[] {
  const real = evidenceOf(input);
  return [
    ...proposal.changes.flatMap(({ key, reason, evidence, basedOn }) =>
      as7(`change ${key}`, [
        ...reasonProblems(reason, true),
        ...(evidence.length === 0 ? ['no evidence'] : []),
        ...evidence.filter((id) => !real.has(id)).map((id) => `evidence ${id} is not in the input`),
        ...(basedOn.trim() === '' ? ['no fingerprint of the rows'] : []),
      ]),
    ),
    ...proposal.kept.flatMap((reason) => as7(`kept ${reason.code}`, reasonProblems(reason, true))),
    ...unknownFindings(proposal.unknowns),
  ];
}
