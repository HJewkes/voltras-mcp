// What the session journal (VW-1059) keeps of a tool input and of a push.
//
// Tool inputs: numbers, booleans and identifier-shaped strings (ids, slots,
// modes, dates) are kept. Any other string becomes `[omitted]`: a sentence, a
// note, a reason, a name, a search query. So are strings under a free-text key
// even when they are one word, because one word of a note is still the note.
// `device.send_raw` keeps no input at all, since its input is device bytes.
//
// Pushes: kept whole, except those carrying what the lifter said (a transcript,
// a heard phrase). For those only the type, slot and time are kept, so a replay
// knows the lifter spoke and when, but not the words. The words are voice text,
// which slice R2b records behind its own flag.

export const OMITTED_TEXT = '[omitted]';

const IDENTIFIER_SHAPED = /^[A-Za-z0-9_.:+-]{1,64}$/;

/** Keys whose string values are free text however short they are. */
const FREE_TEXT_KEYS: ReadonlySet<string> = new Set([
  'comment',
  'content',
  'description',
  'deviceName',
  'exerciseName',
  'focus',
  'goal',
  'ifThen',
  'label',
  'lifter',
  'message',
  'name',
  'note',
  'notes',
  'query',
  'reason',
  'text',
  'transcript',
  'utterance',
  'wording',
]);

/** Tools whose input is never stored. */
const INPUT_WITHHELD_TOOLS: ReadonlySet<string> = new Set(['device.send_raw']);

const MAX_DEPTH = 8;

function scrub(value: unknown, key: string | undefined, depth: number): unknown {
  if (typeof value === 'string') {
    const freeText = key !== undefined && FREE_TEXT_KEYS.has(key);
    return !freeText && IDENTIFIER_SHAPED.test(value) ? value : OMITTED_TEXT;
  }
  if (value === null || typeof value !== 'object') {
    return typeof value === 'number' || typeof value === 'boolean' ? value : null;
  }
  if (depth >= MAX_DEPTH) return OMITTED_TEXT;
  if (Array.isArray(value)) return value.map((item) => scrub(item, key, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [childKey, child] of Object.entries(value)) {
    if (child !== undefined) out[childKey] = scrub(child, childKey, depth + 1);
  }
  return out;
}

/** The part of a validated tool input the journal stores, or undefined for none. */
export function journalInput(tool: string, input: unknown): unknown {
  if (INPUT_WITHHELD_TOOLS.has(tool) || input === undefined) return undefined;
  return scrub(input, undefined, 0);
}

/** Push types that carry what the lifter said. */
const HEARD_SPEECH_EVENTS: ReadonlySet<string> = new Set([
  'deterministic_stop_triggered',
  'deterministic_stop_unavailable',
  'wake_word_detected',
]);

const HEARD_SPEECH_KEYS = ['transcript', 'matched_phrase', 'utterance'];

const KEPT_META_ON_WITHHOLD = ['at', 'slot', 'source', 'event_type'];

function hasSpeechKey(record: Record<string, unknown>): boolean {
  return HEARD_SPEECH_KEYS.some((key) => key in record);
}

function contentHasSpeech(content: string): boolean {
  try {
    const parsed: unknown = JSON.parse(content);
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      hasSpeechKey(parsed as Record<string, unknown>)
    );
  } catch {
    return false;
  }
}

function carriesHeardSpeech(event: { content: string; meta: Record<string, string> }): boolean {
  const type = event.meta.event_type ?? '';
  return (
    type.startsWith('voice_') ||
    HEARD_SPEECH_EVENTS.has(type) ||
    hasSpeechKey(event.meta) ||
    contentHasSpeech(event.content)
  );
}

export type JournalPushFields =
  | { meta: Record<string, string>; content: string }
  | { meta: Record<string, string>; withheld: 'voice' };

/** The fields of a push line. */
export function journalPush(event: {
  content: string;
  meta: Record<string, string>;
}): JournalPushFields {
  if (!carriesHeardSpeech(event)) return { meta: event.meta, content: event.content };
  const meta: Record<string, string> = {};
  for (const key of KEPT_META_ON_WITHHOLD) {
    const value = event.meta[key];
    if (value !== undefined) meta[key] = value;
  }
  return { meta, withheld: 'voice' };
}
