import { describe, expect, it } from 'vitest';

import {
  attachmentNeedsOf,
  attachmentsAllow,
  attachmentsUnknown,
  unconfirmedNeeds,
  unconfirmedText,
} from '../attachments.js';
import { COACH_CATALOG } from '../pick-lifts.js';
import { ATTACHMENTS } from '../types.js';

const liftOf = (id: string) => COACH_CATALOG.find((lift) => lift.id === id)!;
const CALF_RAISE = liftOf('cable-calf-raise');

describe('what a lift needs', () => {
  it('reads every catalog lift, and uses every attachment a lifter is asked about', () => {
    const needs = COACH_CATALOG.flatMap(attachmentNeedsOf);
    expect(new Set(needs.flat())).toEqual(new Set(ATTACHMENTS));
  });

  it('asks for something on every cable lift that is not on the shared bar', () => {
    const cable = COACH_CATALOG.filter(({ id }) => id.startsWith('cable-'));
    expect(cable.filter((lift) => attachmentNeedsOf(lift).length === 0)).toEqual([]);
  });

  it('names a bench for every lift whose setup says sit or lie on one', () => {
    const seated = COACH_CATALOG.filter(({ cableSetup }) =>
      /\bbench\b/i.test(cableSetup?.notes ?? ''),
    );
    expect(seated.length).toBeGreaterThan(0);
    for (const lift of seated) expect(attachmentNeedsOf(lift), lift.id).toContainEqual(['bench']);
  });

  it('refuses a catalog word nobody mapped', () => {
    const odd = { id: 'made-up', cableSetup: { cablePath: 'low', attachments: ['hook'] } } as const;
    expect(() => attachmentNeedsOf(odd as never)).toThrow('hook');
  });
});

describe('an answer', () => {
  it('that is missing keeps the lift and names the need', () => {
    expect(attachmentsAllow(CALF_RAISE)).toBe(true);
    expect(unconfirmedNeeds(CALF_RAISE)).toEqual([['belt', 'straight_bar'], ['low_block']]);
  });

  it('of yes to either of two settles the need', () => {
    const answers = { straight_bar: true, low_block: true };
    expect(unconfirmedNeeds(CALF_RAISE, answers)).toEqual([]);
  });

  it('of no to one of two keeps the lift and asks about the other', () => {
    const answers = { belt: false, low_block: true };
    expect(attachmentsAllow(CALF_RAISE, answers)).toBe(true);
    expect(unconfirmedNeeds(CALF_RAISE, answers)).toEqual([['straight_bar']]);
  });

  it('of no to both, or to something nothing replaces, rules the lift out', () => {
    expect(attachmentsAllow(CALF_RAISE, { belt: false, straight_bar: false })).toBe(false);
    expect(attachmentsAllow(CALF_RAISE, { low_block: false })).toBe(false);
  });
});

describe('the words', () => {
  it('say what a lift needs without saying it is missing', () => {
    expect(unconfirmedText(unconfirmedNeeds(CALF_RAISE))).toBe(
      'Needs a belt to clip the cable to or a straight bar for the cable, and a low block to ' +
        'stand on. Nobody has said whether you have that.',
    );
  });

  it('ask one question for many lifts, and none when nothing is open', () => {
    const unknowns = attachmentsUnknown([['rope'], ['bench'], ['rope']]);
    expect(unknowns).toMatchObject([{ ask: 'Which of these do you have: a bench, a cable rope?' }]);
    expect(attachmentsUnknown([])).toEqual([]);
  });
});
