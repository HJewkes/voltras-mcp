// Unit tests for the pure spoken-weight-command parser (VMCP-02.87).
// Table-driven over the supported cue vocabulary plus a negatives corpus —
// a false positive here writes a weight to the cable with no model in the loop.
//
// MUTATION CONTROL: `weight-command.test.mutations.json`.

import { describe, expect, it } from 'vitest';

import { parseWeightCommand, type WeightCommand } from '../weight-command.js';

const ABSOLUTE: [string, number][] = [
  ['set it to 70', 70],
  ['set to 70', 70],
  ['70 pounds', 70],
  ['70 lbs', 70],
  ['go to 65', 65],
  ['put it at 55', 55],
  ['weight 45', 45],
  ['make it 60', 60],
  ['seventy', 70],
  ['one hundred', 100],
  ['a hundred', 100],
  ['a hundred and ten', 110],
  ['one-thirty', 130],
  ['one thirty five', 135],
  ['seventy five', 75],
  ['twenty five', 25],
  ['go up to 100', 100],
  ['set it to one hundred and twenty', 120],
  // Verbatim messiness from the bench: whisper filler plus stray commas.
  ['to like, , set it to 70', 70],
  ['SET IT TO 70.', 70],
  ['can you set it to 70', 70],
];

const RELATIVE: [string, number][] = [
  ['up 10', 10],
  ['add five', 5],
  ['bump it 5', 5],
  ['go up ten', 10],
  ['down 10', -10],
  ['drop 5', -5],
  ['take off ten', -10],
  ['lower it 15', -15],
  ['add twenty five', 25],
];

/** No number was said, so the caller picks the step: one press of the buttons. */
const STEPS: [string, 1 | -1][] = [
  ['lighter', -1],
  ['heavier', 1],
  ['make it lighter', -1],
];

const UNDO = [
  'cancel',
  'cancel that',
  'never mind',
  'nevermind',
  'undo',
  'undo that',
  'scratch that',
];

// Every one of these must stay out of the fast path: conversation, questions,
// past-tense reporting, rep counting, and negated commands.
const NEGATIVES = [
  'how much weight should i use',
  'that was seventy pounds last time',
  "don't set it to 70",
  'do not set it to 70',
  'i think we did 60 last week',
  'what should the weight be',
  'is seventy too heavy for this',
  'nice weather today',
  'my shoulder feels tight',
  'one more rep',
  'give me two more',
  'ten reps to go',
  "let's do ten reps",
  'five',
  'seven',
  'twelve',
  'up',
  'off',
  'keep it there',
  "i'll take off my jacket",
  'the last set felt heavy',
  'we should probably go up next week',
  '',
  '   ',
];

describe('parseWeightCommand — absolute cues', () => {
  it.each(ABSOLUTE)('parses %j as an absolute target', (text, lbs) => {
    expect(parseWeightCommand(text)).toEqual({ kind: 'absolute', lbs });
  });
});

describe('parseWeightCommand — relative cues', () => {
  it.each(RELATIVE)('parses %j as a delta', (text, deltaLbs) => {
    expect(parseWeightCommand(text)).toEqual({ kind: 'relative', deltaLbs });
  });
});

describe('parseWeightCommand — a step with no number', () => {
  it.each(STEPS)('parses %j as one step', (text, sign) => {
    expect(parseWeightCommand(text)).toEqual({ kind: 'step', sign });
  });
});

describe('parseWeightCommand — cancel/undo cues', () => {
  it.each(UNDO)('parses %j as undo', (text) => {
    expect(parseWeightCommand(text)).toEqual({ kind: 'undo' });
  });
});

describe('parseWeightCommand — negatives', () => {
  it.each(NEGATIVES)('does not treat %j as a command', (text) => {
    expect(parseWeightCommand(text)).toBeNull();
  });
});

describe('parseWeightCommand — slot targeting', () => {
  it('picks up an explicit side word', () => {
    expect(parseWeightCommand('left to 40')).toEqual({ kind: 'absolute', lbs: 40, slot: 'left' });
    expect(parseWeightCommand('right up 10')).toEqual({
      kind: 'relative',
      deltaLbs: 10,
      slot: 'right',
    });
    expect(parseWeightCommand('cancel left')).toEqual({ kind: 'undo', slot: 'left' });
  });

  it('omits slot when no side word was spoken', () => {
    const parsed = parseWeightCommand('set it to 70') as WeightCommand;
    expect('slot' in parsed).toBe(false);
  });
});

describe('parseWeightCommand — guard rails', () => {
  it('rejects a sentence longer than the word cap', () => {
    expect(parseWeightCommand('i was thinking we could set it to 70 today')).toBeNull();
  });

  it('rejects a question even when it contains a target', () => {
    expect(parseWeightCommand('set it to 70?')).toBeNull();
  });

  it('returns out-of-range numbers for the caller to reject', () => {
    expect(parseWeightCommand('set it to 500')).toEqual({ kind: 'absolute', lbs: 500 });
    expect(parseWeightCommand('go to 2')).toEqual({ kind: 'absolute', lbs: 2 });
  });

  it('accepts a bare number only above the rep-counting band', () => {
    expect(parseWeightCommand('twenty')).toEqual({ kind: 'absolute', lbs: 20 });
    expect(parseWeightCommand('nineteen')).toBeNull();
  });
});

// VW-1261: the result is applied to the machine at once, with no wake word and
// no yes, so a sentence about anything else in a workout must not parse.
const NOT_ABOUT_WEIGHT: Record<string, string[]> = {
  'a time or a timer': [
    'add thirty seconds',
    'add 30 secs',
    'add 90s',
    'add 1 min',
    'put on thirty minutes',
    'set the timer to ninety',
    'set the clock to 90',
    'set it to 90 seconds',
    'set it to 1:30',
    'set it to 1:30.',
    '1:30',
    '0:45',
    'go to two minutes',
    'go up to 60 seconds',
    'drop 10 seconds',
    'take thirty seconds off',
    'make it 60 sec',
    'thirty more seconds',
    'thirty left',
    'go thirty',
    'lighter for 30s',
  ],
  'a rest': ['rest 90', 'set rest to 90', 'add 30 to the rest', 'make the rest 60', 'take 60'],
  'sets or reps': [
    'add one more set',
    'add two sets',
    'go to twelve reps',
    'go up to 20 reps',
    'drop to ten reps',
    'make it 20 reps',
    'make it ten',
    'set ten',
    'set two at 70',
    'drop set 20 pounds',
    'three sets of ten',
    'add five more',
    'set it to 3 by 20',
    'twenty, twenty one',
    'one more set heavier',
  ],
  'a report': [
    'I got to ten',
    'got to ten',
    'to ten',
    'up to ten',
    'down to ten',
    'i went up ten',
    'we set it to 70',
    "that's 70 pounds",
    'i put on ten pounds',
    'ten pounds heavier',
    'the weight ten pounds heavier',
    'this is heavier',
    'so seventy',
  ],
  'a number that is not a whole weight': [
    'set it to 70%',
    'set it to 72.5',
    'add .5',
    'set it to -30',
    'set it to seventy seventy',
    'go from 50 to 60',
    'set it to 60 or 70',
  ],
  'an unclear step or target': [
    'put ten pounds on',
    'go back 20',
    'set it back 20',
    'set it by 20',
    'make it 5 more pounds',
    'set it to ten more pounds',
    'set it to 10 pounds lighter',
    'raise it 10 pounds lower',
    'go up to the 100',
    '40 pounds left',
    'lighter or heavier',
  ],
};

const STEPS_WITH_A_UNIT: [string, number][] = [
  ['add five pounds', 5],
  ['add 5 lbs', 5],
  ['add five more pounds', 5],
  ['go up 10 pounds', 10],
  ['increase it by ten pounds', 10],
  ['drop twenty pounds', -20],
  ['lower it 15 lb', -15],
  ['take off ten pounds', -10],
  ['take ten pounds off', -10],
  ['make it ten pounds lighter', -10],
  ['go ten pounds heavier', 10],
];

const TARGETS_AFTER_A_DIRECTION: [string, number][] = [
  ['go up to 100 pounds', 100],
  ['lower it to forty pounds', 40],
  ['drop it to 40', 40],
  ['down to 40 pounds', 40],
  ['take it up to 85', 85],
  ['bring it down to fifty five pounds', 55],
];

/** Every phrase the `system.listen_start` description promises. */
const PROMISED: [string, WeightCommand][] = [
  ['set it to 70', { kind: 'absolute', lbs: 70 }],
  ['70 pounds', { kind: 'absolute', lbs: 70 }],
  ['go to 65', { kind: 'absolute', lbs: 65 }],
  ['seventy', { kind: 'absolute', lbs: 70 }],
  ['up 10', { kind: 'relative', deltaLbs: 10 }],
  ['drop 5', { kind: 'relative', deltaLbs: -5 }],
  ['take off ten', { kind: 'relative', deltaLbs: -10 }],
  ['lighter', { kind: 'step', sign: -1 }],
  ['heavier', { kind: 'step', sign: 1 }],
  ['cancel', { kind: 'undo' }],
  ['never mind', { kind: 'undo' }],
  ['undo that', { kind: 'undo' }],
];

/** How a command may be wrapped without being taken for conversation. */
const STILL_COMMANDS: [string, WeightCommand][] = [
  ["let's go to 65", { kind: 'absolute', lbs: 65 }],
  ['can we go to 65', { kind: 'absolute', lbs: 65 }],
  ['alright, set the weight to 70', { kind: 'absolute', lbs: 70 }],
  ['go back to 65', { kind: 'absolute', lbs: 65 }],
  ['make it a little lighter', { kind: 'step', sign: -1 }],
  ['go to 40 on the left', { kind: 'absolute', lbs: 40, slot: 'left' }],
  ['add 10 on the right side', { kind: 'relative', deltaLbs: 10, slot: 'right' }],
];

describe.each(Object.entries(NOT_ABOUT_WEIGHT))('parseWeightCommand — %s', (_, phrases) => {
  it.each(phrases)('leaves the weight alone on %j', (text) => {
    expect(parseWeightCommand(text)).toBeNull();
  });
});

describe('parseWeightCommand — steps and targets with a unit', () => {
  it.each(STEPS_WITH_A_UNIT)('reads %j as a step', (text, deltaLbs) => {
    expect(parseWeightCommand(text)).toEqual({ kind: 'relative', deltaLbs });
  });

  it.each(TARGETS_AFTER_A_DIRECTION)('reads %j as a target', (text, lbs) => {
    expect(parseWeightCommand(text)).toEqual({ kind: 'absolute', lbs });
  });
});

describe('parseWeightCommand — what must keep working', () => {
  it.each(PROMISED)('keeps the promised phrase %j', (text, command) => {
    expect(parseWeightCommand(text)).toEqual(command);
  });

  it.each(STILL_COMMANDS)('still hears %j', (text, command) => {
    expect(parseWeightCommand(text)).toEqual(command);
  });
});
