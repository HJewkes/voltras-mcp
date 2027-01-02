/**
 * The session check-in card as pure data (VW-1131): which questions it asks, what a save posts,
 * and what the card shows afterwards. The questions, codes and scales are `session.checkin`'s.
 *
 * Two of its codes are shown when stored but never asked. `went` is only for what the lifter
 * volunteers, and `feel` is taken within two minutes of the last set, after a break, which is
 * the coach's to ask.
 */
import type { SessionCheckinView } from '../../dashboard/read-models/session-summary-view';

export interface CheckinQuestion {
  code: string;
  label: string;
  kind: 'text' | 'scale';
  /** Withheld by the write until the lifter has a training day before today. */
  gated?: true;
}

export const ASKED: readonly CheckinQuestion[] = [
  { code: 'felt', label: 'How did you feel?', kind: 'text' },
  { code: 'off', label: 'Did anything feel off?', kind: 'text' },
  { code: 'soreness', label: 'Soreness', kind: 'scale', gated: true },
  { code: 'joint', label: 'Joint discomfort', kind: 'scale', gated: true },
  { code: 'motivation', label: 'Motivation', kind: 'scale', gated: true },
  { code: 'next', label: 'How are you feeling about the next session?', kind: 'scale' },
  { code: 'questions', label: 'Any questions?', kind: 'text' },
];

const SHOWN_ONLY: readonly CheckinQuestion[] = [
  { code: 'went', label: 'How did it go?', kind: 'text' },
  { code: 'feel', label: 'How the session felt, -5 to +5', kind: 'text' },
];

export const ANSWER_MAX_CHARS = 500;

export type Answers = Readonly<Record<string, string>>;

export function askedQuestions(checkin: SessionCheckinView): CheckinQuestion[] {
  return ASKED.filter((question) => question.gated !== true || checkin.gatedOpen);
}

/** The stored answers as labelled lines, in the order the form asks them. */
export function savedLines(checkin: SessionCheckinView): { label: string; value: string }[] {
  const lines = [...SHOWN_ONLY, ...ASKED]
    .filter(({ code }) => (checkin.answers[code] ?? '') !== '')
    .map(({ code, label, kind }) => {
      const value = checkin.answers[code];
      return { label, value: kind === 'scale' ? value[0].toUpperCase() + value.slice(1) : value };
    });
  const notes = checkin.notes ?? '';
  return notes === '' ? lines : [...lines, { label: 'Notes', value: notes }];
}

export type SavePlan =
  | { kind: 'post'; answers: { code: string; value: string }[] }
  | { kind: 'unchanged' }
  | { kind: 'invalid'; message: string };

/**
 * What a save posts: only the answers that differ from the stored ones, because every post adds
 * rows. A stored answer can be changed but not emptied, since the action takes no empty answer.
 */
export function planSave(saved: Answers, draft: Answers): SavePlan {
  const entries = Object.entries(draft).map(([code, value]) => ({ code, value: value.trim() }));
  if (entries.some(({ code, value }) => value === '' && (saved[code] ?? '') !== '')) {
    return { kind: 'invalid', message: 'A saved answer can be changed but not removed.' };
  }
  const answers = entries.filter(({ code, value }) => value !== '' && value !== saved[code]);
  if (answers.length > 0) return { kind: 'post', answers };
  return Object.keys(saved).length > 0
    ? { kind: 'unchanged' }
    : { kind: 'invalid', message: 'Answer at least one question to save.' };
}

export interface CheckinWriteResult {
  written: number;
  withheld: readonly string[];
}

/** The view after a save, holding only what the write says it stored. */
export function afterSave(
  checkin: SessionCheckinView,
  posted: readonly { code: string; value: string }[],
  result: CheckinWriteResult,
): SessionCheckinView {
  const stored =
    result.written === 0 ? [] : posted.filter(({ code }) => !result.withheld.includes(code));
  const added = Object.fromEntries(stored.map(({ code, value }) => [code, value]));
  return { ...checkin, answers: { ...checkin.answers, ...added } };
}

/** Labels of the posted answers the write did not store, for the card to name. */
export function notStored(
  after: SessionCheckinView,
  posted: readonly { code: string; value: string }[],
): string[] {
  return posted
    .filter(({ code, value }) => after.answers[code] !== value)
    .map(({ code }) => ASKED.find((question) => question.code === code)?.label ?? code);
}
