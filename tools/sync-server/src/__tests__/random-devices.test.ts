// Random runs with everything real: SQLite stores, the HTTP client and the server with its own
// SQLite file (VW-1304). To run a failing seed alone:
//   SYNC_SEED=123 npx vitest run tools/sync-server/src/__tests__/random-devices.test.ts

import { afterEach, describe, expect, it } from 'vitest';

import { sha256 } from '../../../../src/sync/__tests__/sha256.js';
import { type DocumentVersion } from '../../../../src/sync/document/version.js';
import { contentsWithoutTimes, Simulation } from '../../../../src/sync/testing/simulator.js';
import { type VersionServer } from '../../../../src/sync/version-server.js';
import { closeRealDevices, makeServer, makeStore, newestServer } from './real-devices.js';

const ONE_SEED = process.env['SYNC_SEED'];
const RUNS = Number(process.env['SYNC_RUNS'] ?? 6);
const seeds =
  ONE_SEED === undefined ? Array.from({ length: RUNS }, (_, i) => i + 1) : [Number(ONE_SEED)];
const TIMEOUT_MS = Math.max(60_000, RUNS * 8000);

afterEach(closeRealDevices);

describe('devices and a server, in random order', { timeout: TIMEOUT_MS }, () => {
  /** Keeps a copy of every version as the server confirmed it. */
  function recording(server: VersionServer, confirmed: DocumentVersion[]): VersionServer {
    return {
      ...server,
      push: async (name, push) => {
        const reply = await server.push(name, push);
        confirmed.push(structuredClone(push.version));
        return reply;
      },
    };
  }

  async function simulate(seed: number, devices: number, rightClocks = false) {
    const confirmed: DocumentVersion[] = [];
    const server = recording(makeServer(), confirmed);
    const options = { seed, devices, steps: 60, sha256, makeStore, rightClocks, server };
    const simulation = new Simulation(options);
    await simulation.run().catch((error: unknown) => {
      throw new Error(`seed ${seed}\n${simulation.log.join('\n')}`, { cause: error });
    });
    const problems = await simulation.problems();
    const story = problems.length === 0 ? '' : simulation.log.join('\n');
    expect({ seed, problems, story }).toEqual({ seed, problems: [], story: '' });
    return { simulation, server, confirmed };
  }

  // P1, P2 and P3.
  it.each([2, 3])('lose no set and no version, and end the same, with %i devices', async (n) => {
    for (const seed of seeds) {
      const { server, confirmed } = await simulate(seed, n);
      expect(confirmed.length).toBeGreaterThan(0);
      for (const version of confirmed) {
        expect((await server.version(version.versionId)).version).toEqual(version);
      }
      const { db } = await newestServer();
      expect(() => db.exec(`UPDATE versions SET kind = 'x'`)).toThrow(/never changes/);
      expect(() => db.exec('DELETE FROM versions')).toThrow(/never deleted/);
    }
  });

  // P5.
  it('end with the same contents whether or not their clocks are right', async () => {
    for (const seed of seeds) {
      const wrong = await simulate(seed, 2);
      const right = await simulate(seed, 2, true);
      expect(contentsWithoutTimes(wrong.simulation.devices[0]!), `seed ${seed}`).toBe(
        contentsWithoutTimes(right.simulation.devices[0]!),
      );
    }
  });
});
