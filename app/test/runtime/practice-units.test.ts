import type { VoltraClient } from '@voltras/node-sdk';

import { PracticePair, type PracticeUnit } from '../../runtime/practice-units';

// The product's own pair, met by the SDK's manager and client and nothing else.

const SEARCH_MS = 1_000;
const QUICK = { pull: 0.4, lower: 0.4, rest: 0.1 };

let pair: PracticePair;
beforeEach(() => {
  pair = new PracticePair();
  for (const unit of pair.units) unit.pace = QUICK;
});
afterEach(async () => {
  await pair.manager.disconnectAll();
  pair.manager.dispose();
});

const search = async () => (await pair.manager.scan({ timeout: SEARCH_MS })).map(({ id }) => id);

async function connect(unit: PracticeUnit): Promise<VoltraClient> {
  const found = await pair.manager.scan({ timeout: SEARCH_MS });
  return pair.manager.connect(found.find(({ id }) => id === unit.id)!);
}

const soon = () => new Promise((resolve) => setTimeout(resolve, 20));

test('a search finds the units that are on and not connected, or the one the lifter has on', async () => {
  expect(await search()).toEqual(['practice-left', 'practice-right']);

  pair.haveOn('right');
  expect(await search()).toEqual(['practice-right']);
  pair.haveOn(undefined);

  await connect(pair.left);
  expect(await search()).toEqual(['practice-right']);
  pair.right.turnOff();
  expect(await search()).toEqual([]);
});

test('a unit reports every setting a planned load needs, and each change of one', async () => {
  const client = await connect(pair.left);
  const none = { chains: 0, inverseChains: 0, eccentric: 0 };
  expect(client.confirmedSettings).toMatchObject(none);
  const late = jest.fn();
  client.onSettingsUpdate(late);
  expect(late).toHaveBeenCalledWith(none);

  await client.setEccentric(10);
  await client.setInverseChains(5);
  await client.setWeight(45);
  await soon();

  const held = { chains: 0, inverseChains: 5, eccentric: 10, weight: 45 };
  expect(client.confirmedSettings).toMatchObject(held);
});

test('a set loads the cable, sends its reps, and ends with their number and an unloaded cable', async () => {
  const client = await connect(pair.left);
  await client.setWeight(40);
  await soon();
  const summaries: object[] = [];
  const pulls: number[] = [];
  let last = 0;
  client.onSetSummary((summary) => summaries.push(summary));
  client.onFrame(({ phase, position }) => {
    if (phase === 1 && last !== 1) pulls.push(position);
    last = phase;
  });

  const set = pair.left.doSet(3);
  await soon();
  expect(client.motorState).toBe('engaged');
  expect(await set).toBe(3);

  expect(client.motorState).toBe('unloaded');
  expect(pulls).toHaveLength(3);
  expect(summaries).toEqual([
    expect.objectContaining({ repCount: 3, targetWeightTenths: 400, peakForceTenths: 407 }),
  ]);
}, 15_000);

test('a unit at rest moves only when it is told to lift', async () => {
  const client = await connect(pair.left);
  const phases = new Set<number>();
  client.onFrame(({ phase }) => phases.add(phase));
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect([...phases]).toEqual([0]);
});

test('a release in the middle of a set ends it with the reps that were done', async () => {
  const client = await connect(pair.left);
  const summary = jest.fn();
  client.onSetSummary(summary);
  const set = pair.left.doSet(20);
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  await client.unloadDevice();

  const done = await set;
  expect(done).toBeGreaterThanOrEqual(1);
  expect(done).toBeLessThan(20);
  expect(summary).toHaveBeenCalledWith(expect.objectContaining({ repCount: done }));
}, 15_000);

test('a unit that is turned off in a set says nothing more, and refuses what is asked of it', async () => {
  const client = await connect(pair.left);
  const summary = jest.fn();
  client.onSetSummary(summary);
  const set = pair.left.doSet(20);
  await soon();
  pair.left.turnOff();

  await set;
  expect(client.isConnected).toBe(false);
  expect(summary).not.toHaveBeenCalled();
  expect(() => pair.left.load()).toThrow('not connected');
});
