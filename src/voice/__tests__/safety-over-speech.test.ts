// A lifter's safety phrase sharing one transcript with our own speech (VW-173).

import { describe, expect, it } from 'vitest';

import { SAFETY_ACK_PHRASES, SAFETY_ACK_UNCONFIRMED } from '../../tools/voice-tools.js';
import { CUE_CATALOG } from '../cue-templates.js';
import { findSafetyPhraseOverSpeech } from '../safety-over-speech.js';

const CUE = 'That rep was 20 percent slower. Reset.';

describe('findSafetyPhraseOverSpeech — the lifter speaks over a cue', () => {
  it.each([
    'Stop.',
    'slower. Reset. Stop.',
    'percent slower. Reset. Stop.',
    'That rep was 20 percent slower. Reset. Stop.',
    'That rep was twenty percent slower. Reset. Stop!',
    'That ramp was 20% slower, reset, stop!',
    'That rep was stop 20 percent slower. Reset.',
  ])('finds the stop in %j', (transcript) => {
    expect(findSafetyPhraseOverSpeech(transcript, [CUE])).toBe('stop');
  });

  it('finds a phrase whose own words are partly in the cue', () => {
    const cue = 'Control the weight down on every rep.';
    expect(findSafetyPhraseOverSpeech('Cut the weight down on every rep.', [cue])).toBe(
      'cut the weight',
    );
  });

  it('finds a phrase the cue was transcribed into the middle of', () => {
    expect(findSafetyPhraseOverSpeech('let 20 percent slower go', [CUE])).toBe('let go');
  });

  it('finds a phrase that is in neither of two overlapping texts', () => {
    const spoken = ['Two reps left in the set.', CUE];
    const heard = 'two reps left in the percent slower reset stop';
    expect(findSafetyPhraseOverSpeech(heard, spoken)).toBe('stop');
  });

  it('finds an unspoken phrase next to a spoken one', () => {
    const spoken = ['Do not stop short at the top.'];
    expect(findSafetyPhraseOverSpeech('stop short at the top unload', spoken)).toBe('unload');
  });
});

describe('findSafetyPhraseOverSpeech — nobody asked', () => {
  it('finds nothing in any cue heard back on its own', () => {
    for (const cue of Object.values(CUE_CATALOG).flat()) {
      expect(findSafetyPhraseOverSpeech(cue, [cue]), cue).toBeUndefined();
    }
  });

  it.each([
    ['At the top, let go of the handle slowly.', 'let go'],
    ['At the top, let go of the handle slowly.', 'At the top let go of the handle slowly'],
    ["Don't stop now.", 'stop'],
    ["Don't stop now.", 'stop now'],
  ])('ignores a safety phrase in the spoken text %j heard as %j', (spoken, heard) => {
    expect(findSafetyPhraseOverSpeech(heard, [spoken])).toBeUndefined();
  });

  it('ignores a safety word that either of two overlapping texts holds', () => {
    const spoken = ['Do not stop short at the top.', CUE];
    expect(findSafetyPhraseOverSpeech('percent slower reset stop', spoken)).toBeUndefined();
  });

  it.each(["don't stop", "percent slower reset don't stop", "don't percent slower reset stop"])(
    'keeps the negation in %j',
    (heard) => {
      expect(findSafetyPhraseOverSpeech(heard, [CUE])).toBeUndefined();
    },
  );

  it('keeps a negation whose word is also in the cue', () => {
    expect(findSafetyPhraseOverSpeech("don't stop", ["Don't rush the rep."])).toBeUndefined();
  });

  it.each([
    ['we can stop after that rep', CUE],
    ['we can stop after the next rep', 'Brace before the next rep and breathe.'],
  ])('still reads %j as conversation over %j', (heard, spoken) => {
    expect(findSafetyPhraseOverSpeech(heard, [spoken])).toBeUndefined();
  });

  // Otherwise an unconfirmed release loops: ack, misheard ack, unload, ack.
  it('ignores an unload ack whose "Stopping" was heard as "stop"', () => {
    for (const ack of [...SAFETY_ACK_PHRASES, SAFETY_ACK_UNCONFIRMED]) {
      const heard = ack.replace('Stopping', 'Stop');
      expect(findSafetyPhraseOverSpeech(heard, [ack]), ack).toBeUndefined();
    }
  });
});
