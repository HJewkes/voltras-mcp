// Pure transcript classifier for the VAD+whisper listener (VMCP-02.77 P3).
//
// Splits a whisper transcript into four routing tiers so the listener can act:
//   - 'safety'  emergency stop phrases (ungated by wake; wired to unload in .78)
//   - 'command' a local weight command -> applied on the device, no model turn
//   - 'wake'    the user addressed the coach -> forward the stripped command
//   - 'ignore'  ambient speech -> drop
// No I/O: classification is a function of the string alone.

import { stripWhisperMarkup } from './whisper-markup.js';
import { parseWeightCommand, type WeightCommand } from './weight-command.js';

export type TranscriptTier = 'safety' | 'command' | 'wake' | 'ignore';

export interface RouteResult {
  tier: TranscriptTier;
  matchedPhrase?: string; // set when tier==='safety' — which safety phrase matched
  commandText?: string; // set when tier==='wake' — transcript with the wake phrase stripped
  command?: WeightCommand; // set when tier==='command' — the parsed weight intent
}

export const SAFETY_PHRASES: readonly string[] = [
  'stop',
  'unload',
  'cut the weight',
  'drop it',
  'let go',
  'release',
  'kill it',
  'abort',
];

// Tokens that flip a safety keyword into ordinary speech when they sit directly
// in front of it ("don't stop", "no need to stop"). Multi-word tokens included.
const NEGATION_TOKENS: readonly string[] = [
  "don't",
  'do not',
  'dont',
  'keep',
  'never',
  'no need to',
];

const DEFAULT_WAKE_PHRASES: readonly string[] = ['hey coach'];

// Nominal cap is 6 words (plan §P3). We require STRICTLY fewer than 6 so a
// 6-word conversational sentence ("we can stop after this set") routes as speech
// rather than an emergency; genuine shouts ("stop", "cut the weight") stay in.
export const MAX_SAFETY_WORDS = 6;

// Words that add nothing to a shouted stop phrase. No negation belongs here:
// "don't" or "keep" must leave the utterance to the word cap (VW-1262).
const SHOUT_FILLERS: readonly string[] = [
  ...['please', 'it', 'now', 'right', 'hey', 'coach', 'just', 'wait', 'no'],
  ...['ok', 'okay', 'oh', 'ah', 'whoa', 'the', 'weight'],
];

const ONLY_STOP_PHRASES = new RegExp(
  `^(?:(?:${[...SAFETY_PHRASES, ...SHOUT_FILLERS].join('|')})(?: |$))+$`,
);

const LEADING_PUNCT = /^[^\p{L}\p{N}]+/u;
const TRAILING_PUNCT = /[^\p{L}\p{N}]+$/u;

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Whole-word / whole-phrase match: \b keeps "stop" out of "nonstop"/"stopwatch".
function phraseRegex(phrase: string): RegExp {
  return new RegExp(`\\b${escapeRegex(phrase)}\\b`);
}

function stripSurroundingPunct(text: string): string {
  return text.replace(LEADING_PUNCT, '').replace(TRAILING_PUNCT, '');
}

function collapse(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

function normalize(text: string): string {
  return stripSurroundingPunct(collapse(text));
}

// Defence in depth: the whisper adapter already strips this, but we do not
// control whisper's output format across versions and a regression here would
// silently spend the safety word budget on markup. See whisper-markup.ts.
//
// The punctuation stays: "set it to 70?" and "set it to 70%" are not commands,
// and only their last character says so.
function clean(transcript: string): string {
  return collapse(stripWhisperMarkup(transcript));
}

function wordCount(normalized: string): number {
  return normalized === '' ? 0 : normalized.split(' ').length;
}

// A negation token counts only when it sits immediately before the keyword.
function isNegated(text: string, matchStart: number): boolean {
  const before = text.slice(0, matchStart).trimEnd();
  return NEGATION_TOKENS.some((token) => before === token || before.endsWith(` ${token}`));
}

function findSafetyPhrase(
  text: string,
  phrases: readonly string[] = SAFETY_PHRASES,
): string | undefined {
  for (const phrase of phrases) {
    const match = phraseRegex(phrase).exec(text);
    if (match && !isNegated(text, match.index)) return phrase;
  }
  return undefined;
}

/**
 * The safety matcher `routeTranscript` uses, over raw (uncleaned) text and with
 * no word-count gate. Exported so anything we speak aloud — cue templates, the
 * unload ack — can be checked against this matcher instead of a copy of it.
 */
export function findSafetyPhraseIn(text: string, phrases?: readonly string[]): string | undefined {
  return findSafetyPhrase(clean(text), phrases);
}

/** Whether `phrase` occurs in raw `text` with a negation directly before it. */
export function isSafetyPhraseNegatedIn(text: string, phrase: string): boolean {
  const cleaned = clean(text);
  const match = phraseRegex(phrase).exec(cleaned);
  return match !== null && isNegated(cleaned, match.index);
}

// No list of fillers holds every word a frightened person says, so a stop phrase
// said twice in a row counts whatever is around it. Only a negation directly in
// front of a run undoes that run: a needless release is the cheaper mistake.
function findRepeatedPhrase(text: string): string | undefined {
  const spoken = text.replace(/’/g, "'");
  return SAFETY_PHRASES.find((phrase) => {
    const run = new RegExp(`\\b${phrase}(?:[^\\p{L}\\p{N}']+${phrase})+\\b`, 'gu');
    return [...spoken.matchAll(run)].some((match) => !isNegated(spoken, match.index));
  });
}

// The word cap keeps conversation out. A shout is not conversation at any length.
function findShout(text: string): string | undefined {
  const phrase = findSafetyPhrase(text);
  const isBare = ONLY_STOP_PHRASES.test(text.replace(/[^\p{L}\p{N}']+/gu, ' '));
  if (phrase !== undefined && (wordCount(text) < MAX_SAFETY_WORDS || isBare)) return phrase;
  return findRepeatedPhrase(text);
}

/** What was said around the wake phrase, or undefined when it was not said. */
function findWakeRemainder(spoken: string, wakePhrases: readonly string[]): string | undefined {
  for (const wakePhrase of wakePhrases) {
    const phrase = normalize(wakePhrase);
    const match = phraseRegex(phrase).exec(spoken);
    if (match) return spoken.slice(0, match.index) + spoken.slice(match.index + phrase.length);
  }
  return undefined;
}

export function routeTranscript(
  transcript: string,
  opts?: { wakePhrases?: string[] },
): RouteResult {
  const spoken = clean(transcript);
  const text = stripSurroundingPunct(spoken);
  if (text === '') return { tier: 'ignore' };

  const safety = findShout(text);
  if (safety !== undefined) return { tier: 'safety', matchedPhrase: safety };

  // Weight commands are wake-free by design (hands are busy mid-set), but a
  // wake-prefixed one still has to reach the fast path, so the stripped
  // remainder gets a second parse.
  const command = parseWeightCommand(spoken);
  if (command !== null) return { tier: 'command', command };

  const wakePhrases = opts?.wakePhrases ?? DEFAULT_WAKE_PHRASES;
  const remainder = findWakeRemainder(spoken, wakePhrases);
  if (remainder === undefined) return { tier: 'ignore' };
  const wakeCommand = parseWeightCommand(remainder);
  if (wakeCommand !== null) return { tier: 'command', command: wakeCommand };
  return { tier: 'wake', commandText: normalize(remainder) };
}
