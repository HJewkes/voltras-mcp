import { describe, expect, it } from 'vitest';

import { sha256 } from '../../__tests__/sha256.js';
import { sealVersion } from '../../document/version.js';
import { createMemoryServer } from '../../testing/memory-server.js';
import { madeUpSet, madeUpWorkout } from '../../workout/__tests__/made-up-workout.js';
import { WORKOUT_DOCUMENT, type WorkoutBody, type WorkoutContents } from '../../workout/schema.js';
import { createHistory, type OpenedVersion } from '../history.js';
import { WORKOUT_RULES } from '../rules.js';

const START = madeUpWorkout({ reports: [], idleReps: [], deletedSets: [] });
const notes = (text: string, body = START): WorkoutContents => ({
  ...body,
  session: { ...body.session, notes: text },
});
const lifter = (name: string, body = START): WorkoutContents => ({
  ...body,
  session: { ...body.session, lifter: name },
});

/** A server to fill with versions, and a reader of what it holds. */
function family() {
  const server = createMemoryServer({ sha256 });
  const history = createHistory(server, WORKOUT_RULES, sha256, 'w-1');
  const make = async (body: WorkoutBody, ...parents: string[]): Promise<string> => {
    const version = await sealVersion(WORKOUT_DOCUMENT, { docId: 'w-1', body, parents }, sha256);
    await server.push('ipad', { version });
    return version.versionId;
  };
  const open = async (id: string): Promise<OpenedVersion<WorkoutBody>> => {
    const opened = await history.open(id);
    if (typeof opened === 'string') throw new Error(opened);
    return opened;
  };
  const shared = async (a: string, b: string) => {
    const one = await history.sharedBody(await open(a), await open(b));
    const turned = await history.sharedBody(await open(b), await open(a));
    expect(turned).toEqual(one);
    return one as WorkoutContents | null;
  };
  return { history, make, shared };
}

describe('what two versions were both made from', () => {
  it('is the latest version behind both', async () => {
    const { make, shared } = family();
    const first = await make(START);
    const second = await make(notes('second'), first);
    const a = await make(notes('a'), await make(notes('on the way'), second));
    const b = await make(notes('b'), second);

    expect((await shared(a, b))!.session.notes).toBe('second');
  });

  it('is the older one when one was made from the other', async () => {
    const { make, shared } = family();
    const first = await make(START);
    const second = await make(notes('second'), first);

    expect((await shared(first, second))!.session.notes).toBeNull();
  });

  it('is everything both had seen when both merged the same two versions', async () => {
    const { make, shared } = family();
    const first = await make(START);
    const left = await make(notes('left'), first);
    const right = await make(lifter('right'), first);
    const both = lifter('right', notes('left'));
    const a = await make({ ...both, sets: both.sets.slice(1) }, left, right);
    const b = await make(notes('later', both), left, right);

    expect((await shared(a, b))!.session).toMatchObject({ notes: 'left', lifter: 'right' });
  });

  it('counts the same contents reached another way as seen', async () => {
    const { make, shared } = family();
    const first = await make(START);
    const a = await make(notes('same'), first);
    const again = await make(notes('same'), await make(notes('detour'), first));
    const b = await make(lifter('guest', notes('same')), again);

    expect((await shared(a, b))!.session).toMatchObject({ notes: 'same', lifter: null });
  });

  it('is unknown when there is none, or the server does not hold it', async () => {
    const { make, shared } = family();
    const lost = 'f'.repeat(64);

    expect(await shared(await make(notes('a')), await make(notes('b')))).toBeNull();
    expect(await shared(await make(notes('c'), lost), await make(notes('d'), lost))).toBeNull();
  });
});

describe('when a workout got a set', () => {
  const withNew = { ...START, sets: [...START.sets, madeUpSet('set-new')] };

  it('is the version that first held it, not a later edit or merge', async () => {
    const { history, make } = family();
    const first = await make(START);
    const got = await make(withNew, first);
    const edit = await make(notes('later', withNew), got);
    const merge = await make(notes('merged', withNew), edit, await make(lifter('guest'), first));

    expect((await history.gained(merge, 'set-new'))!.versionId).toBe(got);
  });

  it('is the last time it came back, and never for a set it does not hold', async () => {
    const { history, make } = family();
    const left = await make(START, await make(withNew));
    const back = await make(withNew, left);

    expect((await history.gained(back, 'set-new'))!.versionId).toBe(back);
    expect(await history.gained(back, 'set-other')).toBeNull();
  });
});
