// What a lift needs beyond a unit, a bar or a free weight (VW-1300): a handle, a strap, a bench.
//
// Each need is a list of things of which any one will do. An answer is yes, no, or not given, and
// "not given" is never read as either of the others: the lift stays, and the draft names the need
// on it. A need with "no" for everything in it rules the lift out.

import type { Exercise } from '@voltras/workout-analytics';

import type { Attachment, AttachmentAnswers, AttachmentNeed, Unknown } from './types.js';

/** The catalog's words. `null`: the shared bar, which is part of `Gear`. */
const CATALOG_ATTACHMENTS: Readonly<Record<string, Attachment | null>> = {
  ankle_strap: 'ankle_strap',
  belt: 'belt',
  d_handle: 'handle',
  rope: 'rope',
  straight_bar: 'straight_bar',
  thigh_strap: 'thigh_strap',
  v_bar: 'v_bar',
  vts_bar: null,
};

const BENCH: AttachmentNeed = ['bench'];
const LOW_BLOCK: AttachmentNeed = ['low_block'];

/** What the catalog's setup note asks for and its attachment list does not hold. */
const MORE_NEEDS: Readonly<Record<string, readonly AttachmentNeed[]>> = {
  'cable-calf-raise': [LOW_BLOCK],
  'cable-leg-extension': [BENCH],
  'cable-seated-calf-raise': [BENCH, LOW_BLOCK],
  'cable-wrist-curl': [BENCH],
  'vts-bench-press': [BENCH],
  'barbell-bench-press': [BENCH],
  'barbell-close-grip-bench-press': [BENCH],
  'barbell-hip-thrust': [BENCH],
  'barbell-incline-bench-press': [BENCH],
  'barbell-lying-triceps-extension': [BENCH],
  'barbell-pin-bench-press': [BENCH],
  'dumbbell-bench-press': [BENCH],
  'dumbbell-bulgarian-split-squat': [BENCH],
  'dumbbell-chest-supported-row': [BENCH],
  'dumbbell-fly': [BENCH],
  'dumbbell-incline-bench-press': [BENCH],
  'dumbbell-incline-curl': [BENCH],
  'dumbbell-incline-fly': [BENCH],
  'dumbbell-lying-triceps-extension': [BENCH],
  'dumbbell-one-arm-row': [BENCH],
};

const NAMES: Readonly<Record<Attachment, string>> = {
  ankle_strap: 'an ankle strap',
  belt: 'a belt to clip the cable to',
  bench: 'a bench',
  handle: 'a cable handle',
  low_block: 'a low block to stand on',
  rope: 'a cable rope',
  straight_bar: 'a straight bar for the cable',
  thigh_strap: 'a thigh strap',
  v_bar: 'a V-bar for the cable',
};

export const attachmentName = (attachment: Attachment): string => NAMES[attachment];

/** Throws on a catalog word nobody mapped: a need left out would read as "nothing needed". */
export function attachmentNeedsOf(lift: Pick<Exercise, 'id' | 'cableSetup'>): AttachmentNeed[] {
  const listed = (lift.cableSetup?.attachments ?? []).flatMap((word) => {
    const mapped = CATALOG_ATTACHMENTS[word];
    if (mapped === undefined) throw new Error(`${lift.id}: no attachment is known as "${word}"`);
    return mapped === null ? [] : [mapped];
  });
  const more = Object.hasOwn(MORE_NEEDS, lift.id) ? MORE_NEEDS[lift.id]! : [];
  return [...(listed.length === 0 ? [] : [listed]), ...more];
}

/** False only when the lifter said no to everything that would meet one of the lift's needs. */
export const attachmentsAllow = (
  lift: Pick<Exercise, 'id' | 'cableSetup'>,
  answers: AttachmentAnswers = {},
): boolean => attachmentNeedsOf(lift).every((need) => need.some((one) => answers[one] !== false));

/** The needs nobody has said are met, each without what the lifter said they do not have. */
export const unconfirmedNeeds = (
  lift: Pick<Exercise, 'id' | 'cableSetup'>,
  answers: AttachmentAnswers = {},
): AttachmentNeed[] =>
  attachmentNeedsOf(lift)
    .filter((need) => need.every((one) => answers[one] !== true))
    .map((need) => need.filter((one) => answers[one] === undefined));

const anyOf = (need: AttachmentNeed): string => need.map(attachmentName).join(' or ');

/** What a screen or a coach says beside a lift. */
export const unconfirmedText = (needs: readonly AttachmentNeed[]): string =>
  `Needs ${needs.map(anyOf).join(', and ')}. Nobody has said whether you have that.`;

/** One question for the whole draft, however many lifts need an answer. */
export function attachmentsUnknown(needs: readonly AttachmentNeed[]): Unknown[] {
  const missing = [...new Set(needs.flat())].sort();
  if (missing.length === 0) return [];
  const names = missing.map(attachmentName).join(', ');
  return [
    {
      field: 'attachments',
      text: `Nobody has said whether you have: ${names}. The lifts that need them say so.`,
      ask: `Which of these do you have: ${names}?`,
    },
  ];
}
