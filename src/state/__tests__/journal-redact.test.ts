// What the session journal keeps of tool inputs and pushes (VW-1059).
// Synthetic values only.

import { describe, expect, it } from 'vitest';

import { journalInput, journalPush, OMITTED_TEXT } from '../journal-redact.js';

describe('journal tool inputs', () => {
  it('keeps numbers, flags and identifier-shaped strings', () => {
    expect(
      journalInput('set.start', {
        slot: 'left',
        weightLbs: 42.5,
        eccentric: true,
        sessionId: 'a1b2c3d4-0000-4000-8000-000000000001',
        at: '2026-01-05T09:00:00.000Z',
      }),
    ).toEqual({
      slot: 'left',
      weightLbs: 42.5,
      eccentric: true,
      sessionId: 'a1b2c3d4-0000-4000-8000-000000000001',
      at: '2026-01-05T09:00:00.000Z',
    });
  });

  it('omits sentences anywhere, and free-text keys even when one word', () => {
    expect(
      journalInput('session.checkin', {
        notes: 'sore',
        reason: 'tired',
        nested: [{ detail: 'left shoulder twinged on the third rep' }],
        exerciseId: 'bench-press',
      }),
    ).toEqual({
      notes: OMITTED_TEXT,
      reason: OMITTED_TEXT,
      nested: [{ detail: OMITTED_TEXT }],
      exerciseId: 'bench-press',
    });
  });

  it('stores no input for the raw-bytes diagnostic tool', () => {
    expect(journalInput('device.send_raw', { bytes: 'abc' })).toBeUndefined();
  });
});

describe('journal pushes', () => {
  it('keeps an ordinary push whole', () => {
    const event = { content: '{"rep":3}', meta: { event_type: 'rep_finalized', slot: 'primary' } };
    expect(journalPush(event)).toEqual(event);
  });

  it.each([
    ['voice_input', '{"transcript":"synthetic words"}'],
    ['voice_command_rejected', '{}'],
    ['deterministic_stop_triggered', '{}'],
    ['wake_word_detected', '{}'],
    ['some_future_event', '{"transcript":"synthetic words"}'],
  ])('withholds what the lifter said on %s', (type, content) => {
    const fields = journalPush({
      content,
      meta: { event_type: type, slot: 'primary', at: 'x', stt_model: 'tiny' },
    });
    expect(fields).toEqual({
      meta: { event_type: type, slot: 'primary', at: 'x' },
      withheld: 'voice',
    });
  });

  it('withholds a push whose meta names a heard phrase', () => {
    const fields = journalPush({
      content: '{}',
      meta: { event_type: 'stop_note', matched_phrase: 'synthetic' },
    });
    expect(fields).toEqual({ meta: { event_type: 'stop_note' }, withheld: 'voice' });
  });
});
