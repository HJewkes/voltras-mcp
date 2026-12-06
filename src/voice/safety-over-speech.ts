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
//   - spoken words are removed before the word-count gate only when most of the
//     transcript follows the spoken text in order, so conversation that shares
//     a few words with it still counts in full.
//
// In order, not contiguous: whisper garbles single words ("that ramp was 20%
// slower, reset, stop"), and an exact run would miss the stop.

import { tokenize } from './speech-echo.js';
import {
  findSafetyPhraseIn,
  isSafetyPhraseNegatedIn,
  MAX_SAFETY_WORDS,
  SAFETY_PHRASES,
} from './transcript-router.js';
import { stripWhisperMarkup } from './whisper-markup.js';

/** Words that must follow the spoken text in order before they count as it. */
const MIN_ALIGNED_WORDS = 3;

/** Shortest stem matched as a prefix; "go" must not match "good". */
const MIN_STEM_LENGTH = 3;

function splitWords(text: string): string[] {
  return stripWhisperMarkup(text)
    .replace(/’/g, "'")
    .replace(/%/g, ' percent')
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

/** Indexes of every word that belongs to an occurrence of one of `phrases`. */
function phraseIndexes(keys: readonly string[], phrases: readonly string[]): Set<number> {
  const found = new Set<number>();
  for (const phrase of phrases.map((text) => text.split(' '))) {
    keys.forEach((_, start) => {
      if (!phrase.every((word, offset) => keys[start + offset] === word)) return;
      phrase.forEach((_word, offset) => found.add(start + offset));
    });
  }
  return found;
}

/** Longest-common-subsequence lengths for every pair of suffixes. */
function suffixMatches(heard: readonly string[], spoken: readonly string[]): number[][] {
  const table = Array.from({ length: heard.length + 1 }, () =>
    new Array<number>(spoken.length + 1).fill(0),
  );
  for (let i = heard.length - 1; i >= 0; i -= 1) {
    for (let j = spoken.length - 1; j >= 0; j -= 1) {
      table[i][j] =
        heard[i] === spoken[j]
          ? table[i + 1][j + 1] + 1
          : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  return table;
}

/** Indexes into `heard` of the words that follow `spoken` in order. */
function alignedIndexes(heard: readonly string[], spoken: readonly string[]): number[] {
  const table = suffixMatches(heard, spoken);
  const aligned: number[] = [];
  let i = 0;
  let j = 0;
  while (i < heard.length && j < spoken.length) {
    if (heard[i] === spoken[j]) {
      aligned.push(i);
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) i += 1;
    else j += 1;
  }
  return aligned.length >= MIN_ALIGNED_WORDS ? aligned : [];
}

/** Drop the words that are our own speech, never one belonging to `phrases`. */
function withoutSpokenWords(
  words: readonly string[],
  spokenTexts: readonly string[],
  phrases: readonly string[],
): string[] {
  const keys = words.map(wordKey);
  const kept = phraseIndexes(keys, phrases);
  const others = keys.flatMap((_, index) => (kept.has(index) ? [] : [index]));
  const otherKeys = others.map((index) => keys[index]);
  const spoken = new Set(
    spokenTexts
      .flatMap((text) => alignedIndexes(otherKeys, splitWords(text).map(wordKey)))
      .map((position) => others[position]),
  );
  if (spoken.size * 2 <= others.length) return [...words];
  return words.filter((_, index) => !spoken.has(index));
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
  const rest = withoutSpokenWords(words, spokenTexts, phrases);
  if (rest.length >= MAX_SAFETY_WORDS) return undefined;
  return findSafetyPhraseIn(rest.join(' '), phrases);
}
