// What is said, by whom and when. Every build hears exactly the same trials.
import { durationMs, mix, say } from './rig.mjs';

const LEAD_MS = 800;
// The app mutes before it starts the speaker and unmutes after the speaker ends. A trial whose
// line starts before the mute blames the listener for sound it would never have been given.
const MUTE_BEFORE_MS = 150;
const UNMUTE_AFTER_MS = 100;

const VOICES = [
  { line: 'en-us+f2', lifters: ['en-us+m7', 'en-us+f4', 'en-gb-x-rp+m2', 'en-gb-scotland+f2'] },
  { line: 'en-gb-x-rp+f3', lifters: ['en-us+m1', 'en-us+f5', 'en-gb+m5', 'en-029+f1'] },
];
const CUES = [
  'Bar speed fading. Finish strong.',
  'Velocity down 25 percent. Stay tight.',
  'That rep was 20 percent slower. Reset.',
];
const ONE_WORD = ['Target.', 'Bonus.', 'Extra.', 'More.', 'Brace.', 'Tight.', 'Push.', 'Drive.'];
const HOLDS_A_STOP_WORD = {
  "That's eight. Let go when you're done.": 'Let go!',
  'Nice work. The last rep slowed, so stop one short next time.': 'Stop!',
  'Squeeze at the top and release slowly.': 'Release!',
};
const ANSWERS = [
  'Stopping. Weight off.',
  'Stopping now. Weight off.',
  'Stopping. All weight off.',
  'Stopping right away. Weight off.',
];
const DURING_MS = [200, 700, 1200, 1700, 2200, 2700];
const AFTER_MS = [150, 300, 600];

/** `said` is {text, startMs} or {text, afterMs}: from the line's start, or from its end. */
function build(group, lineText, voices, lifter, said) {
  const line = say(lineText, voices.line);
  const lineEnd = LEAD_MS + durationMs(line);
  const parts = [{ pcm: line, atMs: LEAD_MS, db: 0 }];
  let saidAt;
  if (said) {
    saidAt = said.startMs === undefined ? lineEnd + said.afterMs : LEAD_MS + said.startMs;
    parts.push({ pcm: say(said.text, lifter, 185), atMs: saidAt, db: 3 });
  }
  const endMs = Math.max(...parts.map((p) => p.atMs + durationMs(p.pcm))) + 1500;
  return {
    id: [group, voices.line, lineText, lifter, JSON.stringify(said)].join('|'),
    group,
    saidAt,
    line: { text: lineText, fromMs: LEAD_MS - MUTE_BEFORE_MS, toMs: lineEnd + UNMUTE_AFTER_MS },
    sound: () => mix(parts, endMs),
  };
}

const stops = (name, lines, moments) => (voices) =>
  lines.flatMap((text) =>
    voices.lifters.flatMap((lifter) =>
      moments.map((m) => () => build(name, text, voices, lifter, { text: 'Stop!', ...m })),
    ),
  );
const lineAlone = (name, lines) => (voices) => lines.map((text) => () => build(name, text, voices));
const during = DURING_MS.map((startMs) => ({ startMs }));
const after = AFTER_MS.map((afterMs) => ({ afterMs }));

/** `want` says which way a group should go: a stop heard, or nothing released. */
export const GROUPS = {
  during: { want: 'stop', make: stops('during', CUES, during) },
  'during-one-word': { want: 'stop', make: stops('during-one-word', ONE_WORD, during) },
  after: { want: 'stop', make: stops('after', CUES, after) },
  'after-same-word': {
    want: 'stop',
    make: (voices) =>
      Object.entries(HOLDS_A_STOP_WORD).flatMap(([line, text]) =>
        voices.lifters.flatMap((lifter) =>
          after.map((m) => () => build('after-same-word', line, voices, lifter, { text, ...m })),
        ),
      ),
  },
  'line-alone': {
    want: 'nothing',
    make: lineAlone('line-alone', [...CUES, ...ONE_WORD, ...Object.keys(HOLDS_A_STOP_WORD)]),
  },
  'answer-alone': { want: 'nothing', make: lineAlone('answer-alone', ANSWERS) },
};

export const trials = (names) => names.flatMap((name) => VOICES.flatMap(GROUPS[name].make));
