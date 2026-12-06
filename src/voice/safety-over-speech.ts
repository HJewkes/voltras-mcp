// Finds a lifter's safety phrase inside a transcript that also holds our own
// TTS (VW-173).
//
// The segmenter closes an utterance only after a stretch of silence, so a "stop"
// shouted over a cue can arrive as one transcript with the cue: "percent slower
// reset stop". The echo filter then sees mostly cue words, and the router's
// word-count gate sees a long sentence. Both drop the stop.
//
// Two rules keep our own voice from unloading the cable here:
//   - the phrase must hold a word nobody is saying aloud, and
//   - only runs of spoken words are removed before the word-count gate, so
//     conversation that shares a word or two with the cue still counts in full.

import { tokenize } from './speech-echo.js';
import {
  findSafetyPhraseIn,
  isSafetyPhraseNegatedIn,
  MAX_SAFETY_WORDS,
  SAFETY_PHRASES,
} from './transcript-router.js';
import { stripWhisperMarkup } from './whisper-markup.js';

/** Consecutive words that must match the spoken text before they count as it. */
const SPOKEN_RUN_WORDS = 3;

/** Shortest stem matched as a prefix; "go" must not match "good". */
const MIN_STEM_LENGTH = 3;

function splitWords(text: string): string[] {
  return stripWhisperMarkup(text)
    .replace(/’/g, "'")
    .split(/[\s—–]+/u)
    .filter((word) => tokenize(word).length > 0);
}

function wordKey(word: string): string {
  return tokenize(word).join('');
}

/**
 * Inflections count as spoken: whisper clips "Stopping. Weight off." to "Stop",
 * and the unload ack must not trigger the next unload.
 */
function isSpokenWord(word: string, vocabulary: ReadonlySet<string>): boolean {
  if (vocabulary.has(word)) return true;
  const stem = word.replace(/e$/, '');
  if (stem.length < MIN_STEM_LENGTH) return false;
  return [...vocabulary].some((spoken) => spoken.startsWith(stem));
}

function unspokenSafetyPhrases(spokenTexts: readonly string[]): string[] {
  const vocabulary = new Set(spokenTexts.flatMap(tokenize));
  return SAFETY_PHRASES.filter((phrase) =>
    phrase.split(' ').some((word) => !isSpokenWord(word, vocabulary)),
  );
}

/** Start indexes at which `run` occurs in `keys`. */
function runStarts(keys: readonly string[], run: readonly string[]): number[] {
  return keys.flatMap((_, start) =>
    run.every((key, offset) => keys[start + offset] === key) ? [start] : [],
  );
}

function markRuns(keys: readonly string[], runs: readonly (readonly string[])[]): Set<number> {
  const marked = new Set<number>();
  for (const run of runs) {
    for (const start of runStarts(keys, run)) {
      run.forEach((_, offset) => marked.add(start + offset));
    }
  }
  return marked;
}

function spokenRuns(text: string): string[][] {
  const keys = splitWords(text).map(wordKey);
  return keys
    .slice(0, Math.max(0, keys.length - SPOKEN_RUN_WORDS + 1))
    .map((_, start) => keys.slice(start, start + SPOKEN_RUN_WORDS));
}

/** Drop runs of spoken words, keeping any that belong to one of `phrases`. */
function withoutSpokenRuns(
  words: readonly string[],
  spokenTexts: readonly string[],
  phrases: readonly string[],
): string[] {
  const keys = words.map(wordKey);
  const spoken = markRuns(keys, spokenTexts.flatMap(spokenRuns));
  const kept = markRuns(
    keys,
    phrases.map((phrase) => phrase.split(' ')),
  );
  return words.filter((_, index) => kept.has(index) || !spoken.has(index));
}

/**
 * The safety phrase a lifter said over `spokenTexts`, or undefined. Negation is
 * checked before and after the spoken words are removed, so "don't stop" never
 * becomes "stop", whoever said the "don't".
 */
export function findSafetyPhraseOverSpeech(
  transcript: string,
  spokenTexts: readonly string[],
): string | undefined {
  const words = splitWords(transcript);
  const heard = words.join(' ');
  const phrases = unspokenSafetyPhrases(spokenTexts).filter(
    (phrase) => !isSafetyPhraseNegatedIn(heard, phrase),
  );
  const rest = withoutSpokenRuns(words, spokenTexts, phrases);
  if (rest.length >= MAX_SAFETY_WORDS) return undefined;
  return findSafetyPhraseIn(rest.join(' '), phrases);
}
