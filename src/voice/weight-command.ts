// Pure parser for spoken weight commands (VMCP-02.87).
//
// The listener's Tier-A safety path proved that acting locally beats waiting on
// a model turn. This is the same idea for the command the athlete gives most:
// changing the load. `parseWeightCommand` turns a whisper transcript into an
// intent (absolute / relative / undo) or `null` for "not a command" — no I/O,
// no device knowledge. Range checks and slot resolution belong to the caller.
//
// Whisper output is lowercase-ish, filler-laden and comma-spattered
// ("to like, , set it to 70"), so the parser tokenizes and screens rather than
// pattern-matching whole strings.
//
// The result moves a load someone may be holding, so with a number in it every
// word has to be one a weight command uses (VW-1261). A list of words to refuse
// ("seconds", "reps") would always miss the next one ("30 secs", "1:30").

export type WeightCommandSlot = 'left' | 'right';

export type WeightCommand =
  | { kind: 'absolute'; lbs: number; slot?: WeightCommandSlot }
  | { kind: 'relative'; deltaLbs: number; slot?: WeightCommandSlot }
  | { kind: 'step'; sign: 1 | -1; slot?: WeightCommandSlot }
  | { kind: 'undo'; slot?: WeightCommandSlot };

/** Step on each unit for a bare "lighter" / "heavier" with no number. */
export const DEFAULT_STEP_LBS = 5;

/**
 * Word cap after filler removal. Same instinct as the safety tier's cap: a
 * command is short and imperative, conversation is not. Every supported cue
 * fits in six words ("to set it to 70" is five).
 */
const MAX_COMMAND_WORDS = 6;

/**
 * A bare number with no verb or preposition ("seventy") is a command, but only
 * above the band an athlete counts reps in — "five" during a set must never
 * become a 5 lb write.
 */
const MIN_BARE_NUMBER = 20;

const FILLER = new Set([
  'like',
  'uh',
  'um',
  'er',
  'ah',
  'okay',
  'ok',
  'please',
  'just',
  'yeah',
  'hey',
  'coach',
  'now',
  'gonna',
]);

const UNDO_PHRASES = new Set([
  'cancel',
  'cancel that',
  'never mind',
  'nevermind',
  'undo',
  'undo that',
  'scratch that',
]);

const UP_WORDS = new Set(['up', 'add', 'bump', 'increase', 'raise', 'more', 'heavier', 'higher']);
const DOWN_WORDS = new Set([
  'down',
  'drop',
  'lower',
  'decrease',
  'less',
  'lighter',
  'off',
  'subtract',
  'reduce',
]);

/** Direction words that are not an order alone: "down to ten" may be a count. */
const DIRECTION_ADVERBS = new Set([
  ...['up', 'more', 'heavier', 'higher'],
  ...['down', 'less', 'lighter', 'off'],
]);

/** Words that make the number a target rather than a delta ("go to 65"). */
const TARGET_PREPOSITIONS = new Set(['to', 'at']);
const VERBS = new Set(['set', 'make', 'put', 'go', 'move', 'bring', 'change', 'take']);
/** The words that name a target with no "to" ("make it 60"); "go 30" could be seconds. */
const DIRECT_TARGET_WORDS = new Set(['set', 'make', 'weight']);
const SIDES = new Set(['left', 'right']);
const OBJECTS = ['it', 'this', 'that', 'the', 'weight', 'load', 'side'];

/** Every word that may stand in front of the number. */
const COMMAND_WORDS = new Set([
  ...[...UP_WORDS, ...DOWN_WORDS, ...VERBS, ...TARGET_PREPOSITIONS, ...SIDES],
  ...OBJECTS,
  ...['by', 'back'],
]);

/** Every word that may surround a "lighter" / "heavier" with no number. */
const STEP_WORDS = new Set([
  ...['lighter', 'heavier', 'make', 'go', 'a', 'bit', 'little', 'on'],
  ...[...OBJECTS, ...SIDES],
]);

/** "can we set it to 70" is an order; "we set it to 70" is a report. */
const OPENER = /^(?:(?:so|oh|well|alright) )*(?:(?:can|could) (?:you|we) |let's |lets )?/;

/** All that may follow the number: "[more] pounds [lighter] [on the left side]". */
const TAIL = new RegExp(
  '^(?:(?<more>more )?(?<unit>pounds?|lbs?)' +
    '(?: (?<trailing>up|down|off|more|less|lighter|heavier|higher|lower))?)?' +
    '(?<side> ?(?:on )?(?:the )?(?:left|right)(?: side)?)?$',
);

/** A percentage, a price, a signed number or a decimal is not a whole weight. */
const NOT_A_WHOLE_WEIGHT = /[%$°]|\.\d|(?:^|\s)[+-]\d/;

// A command is imperative and present-tense. Anything reporting, asking or
// hypothesizing about weight is conversation the model should answer instead.
const CONVERSATIONAL = new Set([
  'how',
  'what',
  'why',
  'when',
  'whether',
  'should',
  'would',
  'think',
  'thought',
  'feel',
  'felt',
  'was',
  'were',
  'did',
  'does',
  'do',
  'maybe',
  'last',
  'about',
  'time',
]);

const NEGATIONS = new Set([
  "don't",
  'dont',
  'not',
  'never',
  'no',
  "didn't",
  "won't",
  "can't",
  'keep',
]);

const ONES: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};

const TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fourty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

interface NumberRun {
  value: number;
  start: number;
  end: number; // exclusive
}

function tokenize(text: string): string[] {
  const words =
    text
      .toLowerCase()
      .replace(/-/g, ' ')
      .match(/[a-z0-9']+/g) ?? [];
  return words.filter((word) => !FILLER.has(word));
}

function isNumberWord(token: string): boolean {
  return /^\d+$/.test(token) || token in ONES || token in TENS || token === 'hundred';
}

/**
 * Whether a spoken word goes on with the number so far. "twenty, twenty one" is
 * someone counting, not 41, and "seventy seventy" is not 140.
 */
function continuesNumber(value: number, token: string): boolean {
  if (value % 100 === 0) return true;
  if (token in TENS) return value <= 9;
  return value % 10 === 0 && value % 100 >= 20 && ONES[token] <= 9;
}

/**
 * Fold a run of number tokens into one value. Handles "seventy five" (75),
 * "one thirty" (130 — a ones digit in front of a tens word is spoken shorthand
 * for hundreds, not addition) and "a hundred and ten" (110).
 */
function readNumberRun(tokens: string[], start: number): NumberRun | null {
  let value = 0;
  let seen = false;
  let index = start;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === 'a' && tokens[index + 1] === 'hundred') {
      value += 1;
    } else if (token === 'and' && seen && isNumberWord(tokens[index + 1] ?? '')) {
      // separator only
    } else if (token === 'hundred') {
      value = (value === 0 ? 1 : value) * 100;
      seen = true;
    } else if (/^\d+$/.test(token)) {
      if (seen) break;
      value = Number(token);
      seen = true;
    } else if (token in TENS) {
      if (seen && !continuesNumber(value, token)) break;
      value = value >= 1 && value <= 9 ? value * 100 + TENS[token] : value + TENS[token];
      seen = true;
    } else if (token in ONES) {
      if (seen && !continuesNumber(value, token)) break;
      value += ONES[token];
      seen = true;
    } else {
      break;
    }
    index += 1;
  }
  return seen ? { value, start, end: index } : null;
}

function findNumber(tokens: string[]): NumberRun | null {
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i] === 'a' || isNumberWord(tokens[i])) {
      const run = readNumberRun(tokens, i);
      if (run !== null) return run;
    }
  }
  return null;
}

function findSlot(tokens: string[]): WeightCommandSlot | undefined {
  if (tokens.includes('left')) return 'left';
  if (tokens.includes('right')) return 'right';
  return undefined;
}

function withSlot(command: WeightCommand, slot: WeightCommandSlot | undefined): WeightCommand {
  return slot === undefined ? command : { ...command, slot };
}

function parseUndo(tokens: string[]): WeightCommand | null {
  const slot = findSlot(tokens);
  const words = tokens.filter((token) => token !== 'left' && token !== 'right');
  if (words.length === 0 || words.length > 3) return null;
  const joined = words.join(' ');
  if (!UNDO_PHRASES.has(joined)) return null;
  return withSlot({ kind: 'undo' }, slot);
}

interface SpokenNumber {
  /** The command words in front of the number, without the opener. */
  before: string[];
  value: number;
  hasUnit: boolean;
  /** "five more pounds" */
  hasMore: boolean;
  /** The direction in "ten pounds lighter". */
  trailing: string | undefined;
  hasSideAfter: boolean;
}

/** `null` when any word around the number is not one a weight command uses. */
function readSpokenNumber(tokens: string[], run: NumberRun): SpokenNumber | null {
  const opening = tokens.slice(0, run.start).map((token) => `${token} `);
  const before = opening.join('').replace(OPENER, '').split(' ').filter(Boolean);
  const tail = TAIL.exec(tokens.slice(run.end).join(' '));
  if (tail === null || !before.every((token) => COMMAND_WORDS.has(token))) return null;
  if (namesASet(before)) return null;
  const { unit, more, trailing, side } = tail.groups ?? {};
  return {
    before,
    value: run.value,
    hasUnit: unit !== undefined,
    hasMore: more !== undefined,
    trailing,
    hasSideAfter: side !== undefined,
  };
}

/** "set" is the verb only when it leads: in "drop set 20 pounds" it is a set of reps. */
function namesASet(before: string[]): boolean {
  const lead = before[0] === 'to' ? 1 : 0;
  return before.lastIndexOf('set') > lead;
}

function isDirection(token: string): boolean {
  return UP_WORDS.has(token) || DOWN_WORDS.has(token);
}

/** `null` when no direction was spoken, or two that disagree. */
function direction(words: string[]): 1 | -1 | null {
  const up = words.some((word) => UP_WORDS.has(word));
  const down = words.some((word) => DOWN_WORDS.has(word));
  if (up === down) return null;
  return up ? 1 : -1;
}

/** "70 pounds", "seventy", "left seventy". "thirty left" is what remains, not a side. */
function parseBare(spoken: SpokenNumber): WeightCommand | null {
  if (spoken.hasMore || spoken.trailing !== undefined || spoken.hasSideAfter) return null;
  return parseAbsolute(spoken);
}

/** Without a unit, a number in the band an athlete counts reps in is not a target. */
function parseAbsolute({ value, hasUnit }: SpokenNumber): WeightCommand | null {
  return hasUnit || value >= MIN_BARE_NUMBER ? { kind: 'absolute', lbs: value } : null;
}

/** "go to 65". A lone "to ten" or "down to ten" may be the end of "I got to ten". */
function parseTarget(spoken: SpokenNumber): WeightCommand | null {
  if (spoken.hasMore || spoken.trailing !== undefined) return null;
  const isOrder = spoken.before.some(
    (word) =>
      VERBS.has(word) ||
      SIDES.has(word) ||
      word === 'weight' ||
      (isDirection(word) && (spoken.hasUnit || !DIRECTION_ADVERBS.has(word))),
  );
  return isOrder ? { kind: 'absolute', lbs: spoken.value } : null;
}

/** "add five pounds", "drop 5", "take ten pounds off". */
function parseDelta(spoken: SpokenNumber): WeightCommand | null {
  const { before, trailing, value } = spoken;
  const first = before.findIndex(isDirection);
  // "the weight ten pounds heavier" describes it; "go ten pounds heavier" asks for it.
  if (first === -1 && !before.some((word) => VERBS.has(word))) return null;
  // "up to the 70" names a target, however the words between are heard.
  if (first !== -1 && before.slice(first).some((word) => TARGET_PREPOSITIONS.has(word))) {
    return null;
  }
  const sign = direction(trailing === undefined ? before : [...before, trailing]);
  return sign === null ? null : { kind: 'relative', deltaLbs: sign * value };
}

/** "make it 60". "go back 20" and "make it 5 more pounds" are not targets. */
function parseDirectTarget(spoken: SpokenNumber): WeightCommand | null {
  const previous = spoken.before[spoken.before.length - 1];
  if (spoken.hasMore || previous === 'by' || previous === 'back') return null;
  if (!spoken.before.some((word) => DIRECT_TARGET_WORDS.has(word))) return null;
  return parseAbsolute(spoken);
}

function parseNumbered(tokens: string[], run: NumberRun): WeightCommand | null {
  const spoken = readSpokenNumber(tokens, run);
  if (spoken === null) return null;
  const { before, trailing } = spoken;
  if (before.every((word) => SIDES.has(word))) {
    // An opener was dropped: "so seventy" is thinking aloud.
    return before.length === run.start ? parseBare(spoken) : null;
  }
  if (TARGET_PREPOSITIONS.has(before[before.length - 1])) return parseTarget(spoken);
  const hasDirection = trailing !== undefined || before.some(isDirection);
  return hasDirection ? parseDelta(spoken) : parseDirectTarget(spoken);
}

function parseStep(tokens: string[]): WeightCommand | null {
  if (!tokens.every((token) => STEP_WORDS.has(token))) return null;
  const sign = direction(tokens);
  return sign === null ? null : { kind: 'step', sign };
}

/** A spelled-out number is one spoken quantity, not four words of sentence. */
function spokenWordCount(tokens: string[], run: NumberRun | null): number {
  return run === null ? tokens.length : tokens.length - (run.end - run.start) + 1;
}

function screened(tokens: string[]): boolean {
  return tokens.some((token) => CONVERSATIONAL.has(token) || NEGATIONS.has(token));
}

/**
 * Classify a transcript as a weight command, or `null` when it is anything
 * else. Callers must still range-check (`lbs`) and resolve the target slot;
 * an omitted `slot` means "the parser heard no side word".
 */
export function parseWeightCommand(transcript: string): WeightCommand | null {
  const tokens = tokenize(transcript);
  const undo = parseUndo(tokens);
  if (undo !== null) return undo;
  if (tokens.length === 0) return null;
  if (transcript.includes('?') || NOT_A_WHOLE_WEIGHT.test(transcript)) return null;
  if (screened(tokens)) return null;
  const slot = findSlot(tokens);
  const run = findNumber(tokens);
  if (spokenWordCount(tokens, run) > MAX_COMMAND_WORDS) return null;
  const command = run === null ? parseStep(tokens) : parseNumbered(tokens, run);
  return command === null ? null : withSlot(command, slot);
}
