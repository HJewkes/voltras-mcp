// What the page says when a workout tap was refused, failed, or got no answer (VW-1143).
//
// MUTATION CONTROL: `spa-workout-words.test.mutations.json`.

import { describe, expect, it } from 'vitest';

import type { WorkoutNotice } from '../spa/control/workout-taps.js';
import { noticeWords } from '../spa/control/workout-words.js';

const say = (notice: WorkoutNotice): string => Object.values(noticeWords(notice)).join(' ');
const CHECK_FIRST = 'Not confirmed. Look at this screen before you try again.';

describe('the words for an answer that is not ok', () => {
  it.each([
    ['screen_too_old', 'This screen was out of date. Look again before you tap.'],
    ['workout_changed', 'This screen was out of date. Look again before you tap.'],
    ['command_in_flight', 'The coach or another screen is changing something. Try again soon.'],
    ['engaged', 'A unit may still be loaded.'],
    ['RETURN_NOT_CLEARED', 'You are coming back after a break. Ask the coach first.'],
    ['units_differ', 'Ask the coach to change the exercise.'],
    ['a_code_from_later', 'Try again, or ask the coach.'],
  ])('says nothing changed for the refusal %s, and why', (error, why) => {
    expect(say({ outcome: 'refused', error })).toBe(`Not changed. ${why}`);
  });

  it.each([
    ['start_failed', 'The workout did not start. Try again, or ask the coach.'],
    ['half_moved', 'Only one unit moved. Tap Next exercise again to finish.'],
    ['end_failed', 'A session is still open. Tap End workout again.'],
    [
      'still_done',
      'The workout ended with no set recorded. The plan still counts it as done. Ask the coach.',
    ],
  ])('says how far it got for the failure %s', (error, words) => {
    expect(say({ outcome: 'failed', error })).toBe(words);
  });

  it('claims nothing for an unknown result, or a failure it does not know', () => {
    expect(say({ outcome: 'unknown' })).toBe(CHECK_FIRST);
    expect(say({ outcome: 'failed', error: 'a_code_from_later' })).toBe(CHECK_FIRST);
  });
});
