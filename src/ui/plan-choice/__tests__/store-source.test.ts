// The page's source on two real stores and a made-up server (VW-1304). Made-up data.
//
// MUTATION CONTROL: see the sibling `.mutations.json`.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sha256 } from '../../../sync/__tests__/sha256.js';
import {
  editExercise,
  madeUpPlan,
  madeUpSchedule,
} from '../../../sync/plan/__tests__/made-up-plan.js';
import { arrangePlan, type PlanBody } from '../../../sync/plan/schema.js';
import { SqliteDeviceStore } from '../../../sync/store/__tests__/sqlite-device-store.js';
import { createMemoryServer } from '../../../sync/testing/memory-server.js';
import { PlanDevice } from '../../../sync/testing/plan-device.js';
import { createStorePlanChoices } from '../store-source.js';
import type { DatesQuestion, PlanChoiceSource, VersionsQuestion } from '../types.js';

const AT = '2026-03-20T12:00:00.000Z';

let dir: string;
let stores: Record<'ipad' | 'mac', SqliteDeviceStore>;
let ipad: PlanDevice;
let mac: PlanDevice;
let source: PlanChoiceSource;
const onSaved = vi.fn();
const stopSync = vi.fn();

beforeEach(() => {
  onSaved.mockReset();
  stopSync.mockReset();
  dir = mkdtempSync(join(tmpdir(), 'plan-choice-'));
  const open = (name: string) => new SqliteDeviceStore(join(dir, `${name}.sqlite`));
  stores = { ipad: open('ipad'), mac: open('mac') };
  const server = createMemoryServer({ sha256 });
  ipad = new PlanDevice('ipad', server, sha256, stores.ipad.plans);
  mac = new PlanDevice('mac', server, sha256, stores.mac.plans);
  source = createStorePlanChoices({
    ...{ plans: stores.ipad.planSync, sha256, onSaved, now: () => AT },
    afterSync: () => stopSync,
    facts: {
      liftOf: (name) => ({ name, isSharedBar: false }),
      fromOf: (id) => (id === 'ipad' ? { kind: 'this_device' } : { kind: 'named', name: 'Mac' }),
      localTime: (instant) => ({ day: instant.slice(0, 10), time: instant.slice(11, 16) }),
    },
  });
});
afterEach(async () => {
  await Promise.all([stores.ipad.close(), stores.mac.close()]);
  rmSync(dir, { recursive: true, force: true });
});

async function syncAll(): Promise<void> {
  for (let round = 0; round < 4; round += 1) {
    for (const device of [ipad, mac]) expect((await device.sync()).outcome).toBe('done');
  }
}

const withSets = (sets: number) => (body: PlanBody) =>
  editExercise(body, 'exercise-1', { target_sets: sets });
const setsOf = (device: PlanDevice): number =>
  device.plan('p-1')!.exercises.find((row) => row.id === 'exercise-1')!.target_sets;

/** The iPad says 4 sets and the Mac 5. */
async function askVersions(): Promise<VersionsQuestion> {
  ipad.store.add('p-1', madeUpPlan());
  await syncAll();
  ipad.store.edit('p-1', withSets(4));
  mac.store.edit('p-1', withSets(5));
  await syncAll();
  const questions = await source.read();
  expect(questions).toHaveLength(1);
  return questions[0] as VersionsQuestion;
}

/** The made-up plan with ids of its own, so that two of them fit in one store. */
function planOn(id: string, startsOn: string): PlanBody {
  const own = JSON.stringify(madeUpPlan({ deleted: [] })).replace(
    /"((?:block|week|workout|exercise|schedule|outside)-[^"]*)"/g,
    `"${id}-$1"`,
  );
  const plan = JSON.parse(own) as PlanBody;
  return arrangePlan({
    ...plan,
    program: { ...plan.program, name: `Program ${id}` },
    schedules: [madeUpSchedule(`${id}-s`, `${id}-block-1`, 1, startsOn)],
  });
}

async function askDates(): Promise<DatesQuestion> {
  ipad.store.add('a', planOn('a', '2026-03-02'));
  mac.store.add('b', planOn('b', '2026-03-09'));
  await syncAll();
  return (await source.read())[0] as DatesQuestion;
}

const theirs = ({ versions }: VersionsQuestion): string =>
  versions.find(({ from }) => from.kind === 'named')!.versionId;
const answerWith = (question: VersionsQuestion, keepOthers: boolean) =>
  source.answer({
    ...{ kind: 'version', id: question.id, versionId: theirs(question), keepOthers },
  });

describe('a plan changed on two devices', () => {
  it('is asked with both devices, what differs, and nothing chosen', async () => {
    const question = await askVersions();

    expect(question).toMatchObject({ kind: 'versions', id: 'p-1', chosen: null });
    expect(question.versions.map(({ from }) => from.kind).sort()).toEqual(['named', 'this_device']);
    expect(question.comparisons).toHaveLength(1);
    expect(question.comparisons[0]!.groups.map(({ where }) => where)).toEqual(['Base · Week 1']);
  });

  it('stays open, and the same, for as long as nobody answers', async () => {
    const question = await askVersions();

    await syncAll();

    expect(await source.read()).toEqual([question]);
    expect([setsOf(ipad), setsOf(mac)]).toEqual([4, 5]);
  });

  it('takes one version to every device after the next sync, and then is gone', async () => {
    const question = await askVersions();

    expect(await answerWith(question, false)).toBe('saved');

    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(await source.read()).toEqual([{ ...question, chosen: theirs(question) }]);
    await syncAll();
    expect([setsOf(ipad), setsOf(mac)]).toEqual([5, 5]);
    expect(await source.read()).toEqual([]);
    expect(ipad.store.documents().size).toBe(1);
  });

  it('can keep the other one too, archived and named after its device', async () => {
    const question = await askVersions();

    expect(await answerWith(question, true)).toBe('saved');
    await syncAll();

    const copies = [...mac.store.documents()].filter(([id]) => id !== 'p-1');
    expect(copies).toHaveLength(1);
    const [, copy] = copies[0]!;
    expect(copy.program.name).toContain('(This device, ');
    expect(copy.program.archived_at).not.toBeNull();
    expect(setsOf(mac)).toBe(5);
  });

  it('saves nothing when the question on the page is not the open one any more', async () => {
    const question = await askVersions();
    mac.store.edit('p-1', withSets(7));
    await mac.choose(mac.question('p-1')!, theirs(question));
    await syncAll();

    expect(await answerWith(question, false)).toBe('changed');
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('says that saving failed, and is still open', async () => {
    const question = await askVersions();
    vi.spyOn(stores.ipad.planSync, 'park').mockRejectedValueOnce(new Error('disk full'));

    expect(await answerWith(question, false)).toBe('failed');

    expect(onSaved).not.toHaveBeenCalled();
    expect(await source.read()).toEqual([question]);
    expect(await answerWith(question, false)).toBe('saved');
  });
});

describe('two programs that overlap', () => {
  it('are asked about with the dates of each', async () => {
    expect(await askDates()).toMatchObject({
      ...{ kind: 'dates', id: 'b' },
      here: [{ program: 'Program a', blocks: [{ name: 'Base', startsOn: '2026-03-02' }] }],
      waiting: {
        ...{ program: 'Program b', from: { kind: 'named', name: 'Mac' } },
        blocks: [{ name: 'Base', startsOn: '2026-03-09' }],
      },
    });
  });

  it.each([
    ['here', 'b'],
    ['waiting', 'a'],
  ] as const)('go on with the one %s, and archive %s', async (use, gone) => {
    const { id } = await askDates();

    expect(await source.answer({ kind: 'program', id, use })).toBe('saved');
    expect(await source.read()).toEqual([]);
    await syncAll();

    for (const device of [ipad, mac]) {
      for (const program of ['a', 'b']) {
        const { archived_at } = device.plan(program)!.program;
        expect(archived_at).toBe(program === gone ? AT : null);
      }
    }
  });
});

it('tells the page after an answer, until the page stops listening', async () => {
  const question = await askVersions();
  const onChange = vi.fn();
  const stop = source.subscribe(onChange);

  await answerWith(question, false);
  expect(onChange).toHaveBeenCalledTimes(1);

  stop();
  await answerWith(question, false);
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(stopSync).toHaveBeenCalledTimes(1);
});
