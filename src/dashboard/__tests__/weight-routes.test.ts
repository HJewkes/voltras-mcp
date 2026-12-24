// `GET /api/weight` (VW-1010, V1) over a real store. The route reads the real clock, so every
// reading is dated back from now. Every weight here is invented.

import { afterEach, describe, expect, it } from 'vitest';
import { request as httpRequest, type IncomingMessage } from 'node:http';

import {
  DEFAULT_DASHBOARD_HOST,
  startDashboardServer,
  type DashboardServerHandle,
  type DashboardServerState,
} from '../server.js';
import type { WeightOverview } from '../read-models/weight-overview.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import { LOCAL_USER_ID } from '../../store/types.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const handles: DashboardServerHandle[] = [];
const stores: SessionStore[] = [];

afterEach(async () => {
  while (handles.length > 0) {
    await handles
      .pop()
      ?.close()
      .catch(() => undefined);
  }
  while (stores.length > 0) await stores.pop()?.close();
});

async function start(store: unknown): Promise<number> {
  const state = {
    slots: new Map(),
    store: store as DashboardServerState['store'],
  } satisfies DashboardServerState;
  const handle = await startDashboardServer({ port: 0, state });
  handles.push(handle);
  return handle.port;
}

async function get(port: number, path: string): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: DEFAULT_DASHBOARD_HOST, port, path, method: 'GET' },
      (res: IncomingMessage) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode ?? 0, body: text === '' ? null : JSON.parse(text) });
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function newStore(): SessionStore {
  const store = openTestStore();
  stores.push(store);
  return store;
}

describe('GET /api/weight', () => {
  it('answers an empty store with a valid empty page', async () => {
    const port = await start(newStore());

    const res = await get(port, '/api/weight');

    expect(res.status).toBe(200);
    const body = res.body as WeightOverview;
    expect(body).toMatchObject({
      trend: null,
      lastReading: null,
      weighInsLast28Days: 0,
      phase: null,
      milestones: [],
    });
    expect(body.rates.map((rate) => rate.change.kind)).toEqual([
      'not_enough_weigh_ins',
      'not_enough_weigh_ins',
    ]);
  });

  it('reads the stored weigh-ins and milestones', async () => {
    const store = newStore();
    const now = Date.now();
    for (let daysAgo = 40; daysAgo >= 0; daysAgo--) {
      await store.putBodyMetric({
        userId: LOCAL_USER_ID,
        measuredAt: new Date(now - daysAgo * DAY_MS - 60_000).toISOString(),
        bodyweightLbs: 150,
      });
    }
    const startsOn = new Date(now - 30 * DAY_MS).toISOString().slice(0, 10);
    await store.replaceWeightMilestones(
      LOCAL_USER_ID,
      [{ kind: 'reading_below', valueLbs: 151, startsOn }],
      new Date(now).toISOString(),
    );
    const port = await start(store);

    const body = (await get(port, '/api/weight')).body as WeightOverview;

    expect(body.trend?.lbs).toBe(150);
    expect(body.rates[0].change).toMatchObject({ kind: 'change', changeLbs: 0 });
    expect(body.milestones).toHaveLength(1);
    expect(body.milestones[0].state.reachedOn).not.toBeNull();
  });

  it('answers 501 when the store has no body-metric reads', async () => {
    const port = await start({ listSessions: () => Promise.resolve([]) });

    const res = await get(port, '/api/weight');

    expect(res.status).toBe(501);
  });
});
