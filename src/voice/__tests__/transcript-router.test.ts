// Unit tests for the pure transcript router (VMCP-02.77 P3).
// Pure string classification: direct import, no stubs.
//
// MUTATION CONTROL: `transcript-router.test.mutations.json`.

import { describe, expect, it } from 'vitest';

import { SAFETY_PHRASES, routeTranscript } from '../transcript-router.js';

describe('routeTranscript — safety tier', () => {
  it('matches every configured safety phrase', () => {
    for (const phrase of SAFETY_PHRASES) {
      const result = routeTranscript(phrase);
      expect(result.tier).toBe('safety');
      expect(result.matchedPhrase).toBe(phrase);
    }
  });

  it('matches despite surrounding punctuation and case ("STOP!")', () => {
    const result = routeTranscript('STOP!');
    expect(result.tier).toBe('safety');
    expect(result.matchedPhrase).toBe('stop');
  });

  it('matches multi-word phrases ("cut the weight", "drop it")', () => {
    expect(routeTranscript('cut the weight')).toEqual({
      tier: 'safety',
      matchedPhrase: 'cut the weight',
    });
    expect(routeTranscript('drop it')).toEqual({ tier: 'safety', matchedPhrase: 'drop it' });
  });
});

describe('routeTranscript — word boundaries', () => {
  it('does not fire on "nonstop" or "stopwatch"', () => {
    expect(routeTranscript('nonstop').tier).toBe('ignore');
    expect(routeTranscript('stopwatch').tier).toBe('ignore');
  });
});

describe('routeTranscript — negation screen', () => {
  it('does not treat a negated keyword as safety', () => {
    expect(routeTranscript("don't stop").tier).not.toBe('safety');
    expect(routeTranscript('do not stop').tier).not.toBe('safety');
    expect(routeTranscript('no need to stop').tier).not.toBe('safety');
    expect(routeTranscript('keep going').tier).not.toBe('safety');
  });

  it('routes a bare negated keyword to ignore', () => {
    expect(routeTranscript("don't stop")).toEqual({ tier: 'ignore' });
  });
});

describe('routeTranscript — length gate', () => {
  it('does not fire safety when the keyword is buried in a long sentence', () => {
    const result = routeTranscript('we can stop after this set');
    expect(result.tier).not.toBe('safety');
    expect(result.tier).toBe('ignore');
  });

  it('still fires safety on short shouts', () => {
    expect(routeTranscript('stop now').tier).toBe('safety');
  });
});

describe('routeTranscript — wake tier', () => {
  it('strips the wake phrase into commandText', () => {
    expect(routeTranscript("hey coach, what's next")).toEqual({
      tier: 'wake',
      commandText: "what's next",
    });
  });

  it('returns an empty commandText when only the wake phrase is spoken', () => {
    expect(routeTranscript('hey coach')).toEqual({ tier: 'wake', commandText: '' });
  });

  it('honors custom wakePhrases', () => {
    const result = routeTranscript('yo trainer set me up', { wakePhrases: ['yo trainer'] });
    expect(result).toEqual({ tier: 'wake', commandText: 'set me up' });
  });

  it('ignores the default wake phrase when a custom one is supplied', () => {
    expect(routeTranscript("hey coach what's next", { wakePhrases: ['yo trainer'] }).tier).toBe(
      'ignore',
    );
  });
});

describe('routeTranscript — ignore tier', () => {
  it('drops plain ambient speech', () => {
    expect(routeTranscript('nice weather today')).toEqual({ tier: 'ignore' });
  });

  it('drops an empty transcript', () => {
    expect(routeTranscript('   ')).toEqual({ tier: 'ignore' });
  });
});

// Regression cover for the hardware defect (VMCP-02.83): whisper's raw stdout
// carries `[hh:mm:ss.mmm --> hh:mm:ss.mmm]` markup, which normalize() turned
// into three words and spent half the safety word budget on. A bare "stop"
// still fired, so the hole only opened for the natural reflexive utterance.
// Strings below are verbatim whisper-cli output captured on the bench.
describe('routeTranscript — whisper timestamp markup (safety regression)', () => {
  const TIMESTAMP = '[00:00:00.000 --> 00:00:00.840]';

  it('routes the timestamped and bare forms identically', () => {
    for (const bare of ['Stop.', 'wait stop the weight']) {
      expect(routeTranscript(`${TIMESTAMP}   ${bare}`)).toEqual(routeTranscript(bare));
    }
  });

  it('fires safety on a timestamped reflexive utterance', () => {
    expect(routeTranscript(`${TIMESTAMP}   wait stop the weight`)).toEqual({
      tier: 'safety',
      matchedPhrase: 'stop',
    });
  });

  it('fires safety on a timestamped bare stop', () => {
    expect(routeTranscript(`${TIMESTAMP}   Stop.`)).toEqual({
      tier: 'safety',
      matchedPhrase: 'stop',
    });
  });

  it('strips markup from a multi-segment transcript', () => {
    const raw =
      '\n[00:00:00.000 --> 00:00:01.100]   Hey coach,\n[00:00:01.100 --> 00:00:02.000]   what next\n';
    expect(routeTranscript(raw)).toEqual({ tier: 'wake', commandText: 'what next' });
  });

  it('drops [BLANK_AUDIO] so silent segments do not spend the safety budget', () => {
    const raw =
      '\n[00:00:00.000 --> 00:00:03.000]   [BLANK_AUDIO]\n' +
      '[00:00:03.000 --> 00:00:04.000]   wait stop the weight\n';
    expect(routeTranscript(raw)).toEqual({ tier: 'safety', matchedPhrase: 'stop' });
  });

  // The two markup patterns are stripped independently. This strip is the net
  // that stands if a future refactor bypasses the adapter-side clean, so
  // neither pattern may depend on the other being present to be removed.
  it('drops a bare [BLANK_AUDIO] tag with no timestamp attached', () => {
    expect(routeTranscript('[BLANK_AUDIO] wait stop the weight')).toEqual({
      tier: 'safety',
      matchedPhrase: 'stop',
    });
  });

  it('strips bare timestamp markup with no non-speech tag attached', () => {
    expect(routeTranscript('[00:00:03.000 --> 00:00:04.000] wait stop the weight')).toEqual({
      tier: 'safety',
      matchedPhrase: 'stop',
    });
  });

  it('routes a silence-only transcript to ignore', () => {
    expect(routeTranscript('\n[00:00:00.000 --> 00:00:09.400]   [BLANK_AUDIO]\n')).toEqual({
      tier: 'ignore',
    });
  });

  it('keeps the negation gate closed through the markup', () => {
    expect(routeTranscript(`${TIMESTAMP}   don't stop`).tier).not.toBe('safety');
    expect(routeTranscript(`${TIMESTAMP}   we can stop after this set`).tier).not.toBe('safety');
  });
});

describe('routeTranscript — command tier', () => {
  it('routes a bare weight command without a wake phrase', () => {
    expect(routeTranscript('set it to 70')).toEqual({
      tier: 'command',
      command: { kind: 'absolute', lbs: 70 },
    });
  });

  it('routes the messy bench transcript', () => {
    expect(routeTranscript('to like, , set it to 70')).toEqual({
      tier: 'command',
      command: { kind: 'absolute', lbs: 70 },
    });
  });

  it('routes relative and undo cues', () => {
    expect(routeTranscript('up 10')).toEqual({
      tier: 'command',
      command: { kind: 'relative', deltaLbs: 10 },
    });
    expect(routeTranscript('never mind')).toEqual({ tier: 'command', command: { kind: 'undo' } });
  });

  it('honours a wake phrase in front of a command', () => {
    expect(routeTranscript('hey coach, put it at 55')).toEqual({
      tier: 'command',
      command: { kind: 'absolute', lbs: 55 },
    });
  });

  it('survives whisper markup', () => {
    expect(routeTranscript('[00:00:00.000 --> 00:00:00.840]   Set it to 70.')).toEqual({
      tier: 'command',
      command: { kind: 'absolute', lbs: 70 },
    });
  });

  it('leaves conversation about weight on the wake/ignore tiers', () => {
    expect(routeTranscript('how much weight should i use').tier).toBe('ignore');
    expect(routeTranscript("don't set it to 70").tier).toBe('ignore');
    expect(routeTranscript('hey coach how heavy was that').tier).toBe('wake');
  });
});

describe('routeTranscript — precedence', () => {
  it('lets safety beat wake on a short utterance ("hey coach stop")', () => {
    expect(routeTranscript('hey coach stop')).toEqual({ tier: 'safety', matchedPhrase: 'stop' });
  });

  it('lets safety beat a command in the same utterance ("stop, drop 5")', () => {
    expect(routeTranscript('stop drop 5')).toEqual({ tier: 'safety', matchedPhrase: 'stop' });
  });
});

// VW-1262: the word cap keeps conversation out, but it also dropped a lifter
// who kept shouting.
describe('routeTranscript — a stop phrase said over and over', () => {
  it.each([5, 6, 7, 40])('fires safety on "stop" said %i times', (times) => {
    const shouted = Array.from({ length: times }, () => 'stop').join(' ');
    expect(routeTranscript(shouted)).toEqual({ tier: 'safety', matchedPhrase: 'stop' });
  });

  it.each([
    ['please stop it now right now', 'stop'],
    ['Stop! Stop! Stop! Stop! Stop! Stop!', 'stop'],
    ['hey coach, stop, stop it, please, stop now', 'stop'],
    ['no no no no stop stop stop', 'stop'],
    ['let go let go let go let go', 'let go'],
    ['cut the weight, cut the weight, please', 'cut the weight'],
    ['drop it drop it drop it now', 'drop it'],
    ['release the weight right now please coach', 'release'],
    ['unload unload stop unload abort now please', 'stop'],
  ])('fires safety on %j', (text, matchedPhrase) => {
    expect(routeTranscript(text)).toEqual({ tier: 'safety', matchedPhrase });
  });

  it.each([
    ['oh my god stop stop stop stop stop', 'stop'],
    ['ow ow my back stop stop', 'stop'],
    ['ow ow my back is hurting really badly here stop, stop! somebody help me', 'stop'],
    ['ow ow my back hurts, let go! Let go!', 'let go'],
    ['oh my god my shoulder drop it, drop it', 'drop it'],
    ["I can't keep going, stop stop stop", 'stop'],
    ["don't let me drop this, stop stop", 'stop'],
    ["come on coach don't quit now stop stop", 'stop'],
    ['there is no need to panic stop stop', 'stop'],
    ["don't stop yet, ow ow, no, stop stop stop", 'stop'],
    ["don't stop stop, ow ow, stop stop", 'stop'],
  ])('fires safety on the repeat in %j', (text, matchedPhrase) => {
    expect(routeTranscript(text)).toEqual({ tier: 'safety', matchedPhrase });
  });

  it.each([
    'don’t stop stop stop stop stop stop',
    'there is no need to stop stop stop',
    'we can stop here or stop after this',
    'he ran nonstop stop signs all the way',
    'we can stop after this set',
    'please stop the music now coach okay',
    "please coach don't stop now right now",
    "don't stop don't stop don't stop don't stop",
    "don't stop stop stop stop stop stop",
    "don't just stop it right now please",
    'please do not stop it now coach',
    'keep going never stop never stop now',
    'please wait right now hey coach okay',
  ])('does not fire safety on %j', (text) => {
    expect(routeTranscript(text).tier).not.toBe('safety');
  });
});

// The router used to trim the mark that makes these not a command.
describe('routeTranscript — punctuation at the end of an utterance', () => {
  it.each(['set it to 70?', 'hey coach, set it to 70?', '70?'])(
    'does not route %j as a command',
    (text) => {
      expect(routeTranscript(text).tier).not.toBe('command');
    },
  );

  it('forwards a question to the coach after a custom wake phrase', () => {
    expect(routeTranscript('yo trainer, set it to 70?', { wakePhrases: ['yo trainer'] })).toEqual({
      tier: 'wake',
      commandText: 'set it to 70',
    });
  });

  it.each(['stop?', 'Stop?!', 'stop%', '"Stop."', 'stop it now?', 'let go?'])(
    'still fires safety on %j',
    (text) => {
      expect(routeTranscript(text).tier).toBe('safety');
    },
  );

  it.each(['Set it to 70.', 'set it to 70!', '"Set it to 70."'])(
    'still routes %j as a command',
    (text) => {
      expect(routeTranscript(text).command).toEqual({ kind: 'absolute', lbs: 70 });
    },
  );
});
