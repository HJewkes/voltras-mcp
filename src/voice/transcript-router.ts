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

function normalize(text: string): string {
  const collapsed = text.toLowerCase().replace(/\s+/g, ' ').trim();
  return stripSurroundingPunct(collapsed);
}

// Defence in depth: the whisper adapter already strips this, but we do not
// control whisper's output format across versions and a regression here would
// silently spend the safety word budget on markup. See whisper-markup.ts.
function clean(transcript: string): string {
  return normalize(stripWhisperMarkup(transcript));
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

function matchWake(text: string, phrase: string): RouteResult | undefined {
  const match = phraseRegex(phrase).exec(text);
  if (!match) return undefined;
  const remainder = text.slice(0, match.index) + text.slice(match.index + phrase.length);
  return { tier: 'wake', commandText: normalize(remainder) };
}

function findWake(text: string, wakePhrases: readonly string[]): RouteResult | undefined {
  for (const phrase of wakePhrases) {
    const result = matchWake(text, normalize(phrase));
    if (result) return result;
  }
  return undefined;
}

export function routeTranscript(
  transcript: string,
  opts?: { wakePhrases?: string[] },
): RouteResult {
  const text = clean(transcript);
  if (text === '') return { tier: 'ignore' };

  const safety = findSafetyPhrase(text);
  if (safety !== undefined && wordCount(text) < MAX_SAFETY_WORDS) {
    return { tier: 'safety', matchedPhrase: safety };
  }

  // Weight commands are wake-free by design (hands are busy mid-set), but a
  // wake-prefixed one still has to reach the fast path, so the stripped
  // remainder gets a second parse.
  const command = parseWeightCommand(text);
  if (command !== null) return { tier: 'command', command };

  const wakePhrases = opts?.wakePhrases ?? DEFAULT_WAKE_PHRASES;
  const wake = findWake(text, wakePhrases);
  if (wake === undefined) return { tier: 'ignore' };
  const wakeCommand = parseWeightCommand(wake.commandText!);
  return wakeCommand === null ? wake : { tier: 'command', command: wakeCommand };
}
