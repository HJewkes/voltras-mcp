// What the page says when a workout tap was refused, failed, or got no answer (VW-1143).
//
// MUTATION CONTROL: `spa-workout-words.test.mutations.json`.

import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import type { WorkoutNotice } from '../../ui/control/workout-taps.js';
import { noticeWords } from '../../ui/control/workout-words.js';

const say = (notice: WorkoutNotice): string => Object.values(noticeWords(notice)).join(' ');
const CHECK_FIRST = 'Not confirmed. Look at this screen before you try again.';

describe('the words for an answer that is not ok', () => {
  it.each([
    ['screen_too_old', 'This screen was out of date. Look again before you tap.'],
    ['workout_changed', 'This screen was out of date. Look again before you tap.'],
    ['command_in_flight', 'The coach or another screen is changing something. Try again soon.'],
    ['control_off', 'These buttons are switched off on the Mac.'],
    ['engaged', 'A unit may still be loaded.'],
    ['RETURN_NOT_CLEARED', 'You are coming back after a break. Ask the coach first.'],
    ['units_differ', 'Ask the coach to change the exercise.'],
    ['a_code_from_later', 'Try again, or ask the coach.'],
  ])('says nothing changed for the refusal %s, and why', (error, why) => {
    expect(say({ outcome: 'refused', error })).toBe(`Not changed. ${why}`);
  });

  // Every code the three commands can fail with. A new one needs its row here.
  const FAILURES: Record<string, string> = {
    link_failed: `The workout started. Only one unit is linked to the plan. The other links when you end the workout.`,
    start_failed: 'The workout did not start. Try again, or ask the coach.',
    start_not_undone: 'The workout did not start. A session is still open. Tap End workout.',
    move_failed: 'The exercise did not change. Try again, or ask the coach.',
    half_moved: 'Only one unit moved. Tap Next exercise again to finish.',
    complete_failed: 'The workout is still open. Tap End workout again.',
    end_failed: 'A session is still open. Tap End workout again.',
    may_be_loaded: "The workout ended. A unit may still be loaded. Use the unit's controls.",
    still_done:
      'The workout ended with no set recorded. The plan still counts it as done. Ask the coach.',
  };

  it.each(Object.entries(FAILURES))('says how far it got for the failure %s', (error, words) => {
    expect(say({ outcome: 'failed', error })).toBe(words);
  });

  // Only for a start that names lifts to skip, and this page never sends one (VW-1301).
  const NEVER_ON_THIS_PAGE = ['skip_not_saved'];

  it('has words for each code the commands fail with, and for no other', () => {
    const commands = ['start-workout', 'next-exercise', 'end-workout'].map((name) =>
      readFileSync(new URL(`../../control/${name}.ts`, import.meta.url), 'utf8'),
    );
    const raised = commands.flatMap((code) =>
      [...code.matchAll(/outcome: 'failed', error: '(\w+)'/g)].map(([, error]) => error),
    );
    expect(new Set(raised)).toEqual(new Set([...Object.keys(FAILURES), ...NEVER_ON_THIS_PAGE]));
  });

  it('claims nothing for an unknown result, or a failure it does not know', () => {
    expect(say({ outcome: 'unknown' })).toBe(CHECK_FIRST);
    expect(say({ outcome: 'failed', error: 'a_code_from_later' })).toBe(CHECK_FIRST);
  });
});
