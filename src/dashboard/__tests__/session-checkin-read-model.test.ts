// The session check-in the summary page shows (VW-1131), read from a real in-memory store.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { seedTrainingDay } from '../../__tests__/fixtures/training-day.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import { LOCAL_USER_ID } from '../../store/types.js';
import { readSessionCheckin } from '../read-models/session-checkin.js';

const ID = 'sess-1';
const NOW = new Date('2026-04-08T13:00:00.000Z');

let store: SessionStore;

beforeEach(() => {
  store = openTestStore();
});

afterEach(() => store.close());

function putSession(extra: { endedAt?: string; lifter?: string }): Promise<void> {
  return store.putSession({
    kind: 'training',
    id: ID,
    startedAt: '2026-04-08T12:00:00.000Z',
    ...extra,
  });
}

function report(questionCode: string, valueText: string, minute: number, kind = 'checkin') {
  return store.putSelfReport({
    id: `${questionCode}-${minute}-${kind}`,
    userId: LOCAL_USER_ID,
    sessionId: ID,
    kind,
    questionCode,
    valueText,
    recordedAt: `2026-04-08T12:${minute}:00.000Z`,
  });
}

describe('readSessionCheckin', () => {
  const ENDED = { endedAt: '2026-04-08T12:30:00.000Z' };

  it('reads an ended session with no check-in as empty, not absent', async () => {
    await putSession(ENDED);

    expect(await readSessionCheckin(store, ID, NOW)).toEqual({
      answers: {},
      notes: null,
      gatedOpen: false,
    });
  });

  it('keeps the correction over the answer it corrects, for answers and notes', async () => {
    await putSession(ENDED);
    await report('next', 'low', 31);
    await report('felt', 'Tired.', 31);
    await report('notes', 'First note.', 31);
    await report('next', 'high', 45);
    await report('notes', 'Second note.', 45);

    expect(await readSessionCheckin(store, ID, NOW)).toMatchObject({
      answers: { next: 'high', felt: 'Tired.' },
      notes: 'Second note.',
    });
  });

  it('leaves out reports of another kind on the same session', async () => {
    await putSession(ENDED);
    await report('felt', 'A note about one set.', 31, 'set_note');

    expect((await readSessionCheckin(store, ID, NOW))?.answers).toEqual({});
  });

  it('opens the week-one questions once an earlier day was trained', async () => {
    await putSession(ENDED);
    await seedTrainingDay(store, {
      id: 'sess-before',
      startedAt: '2026-04-01T12:00:00.000Z',
      endedAt: '2026-04-01T12:30:00.000Z',
    });

    expect((await readSessionCheckin(store, ID, NOW))?.gatedOpen).toBe(true);
  });

  it.each([
    ['a session still open', {}],
    ["a guest's session", { ...ENDED, lifter: 'Guest' }],
  ])('offers no check-in on %s', async (_name, extra) => {
    await putSession(extra);

    expect(await readSessionCheckin(store, ID, NOW)).toBeUndefined();
  });
});
