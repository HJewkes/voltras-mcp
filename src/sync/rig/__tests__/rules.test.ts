import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { sha256 } from '../../__tests__/sha256.js';
import { openVersion, sealVersion, verifyVersion } from '../../document/version.js';
import { mergeRigs } from '../rules.js';
import { RIG_DOCUMENT, RIG_SCHEMA, RIG_UPGRADES, rigProblems, type RigBody } from '../schema.js';
import { madeUpRig, weighed } from './made-up-rig.js';

const BAR = madeUpRig('Long bar');
const side = (seq: number, body: RigBody) => ({
  versionId: `v${seq}`,
  rank: seq,
  seq,
  body,
});

describe('a rig document', () => {
  it.each([
    ['one that was never weighed', BAR],
    ['one that was weighed', { ...BAR, ...weighed(12) }],
    ['one whose weight was only stated', { ...BAR, ...weighed(12), friction_lbs: null }],
  ])('holds %s', (_name, body) => {
    expect(rigProblems(body)).toEqual([]);
  });

  it.each<[string, object, string]>([
    ['a missing column', { ...BAR, method: undefined }, 'body.method is not text or null'],
    ['a column it does not know', { ...BAR, colour: 'red' }, 'body.colour is not a known field'],
    ['a weight without its method', { ...BAR, ...weighed(12), method: null }, 'part of a'],
    ['friction without a weight', { ...BAR, friction_lbs: 1 }, 'part of a measurement'],
    ['a negative uncertainty', { ...BAR, ...weighed(12), uncertainty_lbs: -1 }, 'below 0'],
  ])('refuses %s', (_name, body, problem) => {
    expect(rigProblems(body).join()).toContain(problem);
  });
});

describe('a rig changed on two devices', () => {
  const renamed = { ...BAR, name: 'Long bar, black' };

  it('keeps a new name from one and a weight from the other', () => {
    const [a, b] = [side(1, renamed), side(2, { ...BAR, ...weighed(12) })];

    const merged = mergeRigs(BAR, a, b);

    expect(merged).toEqual({ body: { ...renamed, ...weighed(12) }, notes: [] });
    expect(mergeRigs(BAR, b, a)).toEqual(merged);
  });

  it('takes the whole of the later measurement, and notes the other', () => {
    const first = { ...BAR, ...weighed(12) };
    const second = { ...BAR, ...weighed(14), friction_lbs: null, method: 'stated' };

    const merged = mergeRigs(BAR, side(2, second), side(1, first));

    expect(merged.body).toEqual(second);
    expect(rigProblems(merged.body)).toEqual([]);
    expect(merged.notes).toEqual([
      {
        at: ['rig'],
        used: { ...weighed(14), friction_lbs: null, method: 'stated' },
        kept: weighed(12),
        keptFrom: 'v1',
      },
    ]);
  });

  it('goes by the server when no shared version is known', () => {
    const merged = mergeRigs(null, side(1, { ...renamed, ...weighed(12) }), side(2, BAR));

    expect(merged.body).toEqual(BAR);
    expect(merged.notes).toHaveLength(2);
  });
});

// A saved example never changes. One that fails here has changed the format, and needs a new schema
// number and an upgrade step.
describe('saved examples', () => {
  const pathOf = (schema: number): URL =>
    new URL(`./fixtures/rig-schema-${schema}.json`, import.meta.url);
  const schemas = Array.from({ length: RIG_SCHEMA }, (_, i) => i + 1);

  it('has an upgrade step for every older schema', () => {
    expect(RIG_UPGRADES.map((step) => step.from).sort()).toEqual(schemas.slice(0, -1));
  });

  it.each(schemas)('still opens the one for schema %i', async (schema) => {
    expect(existsSync(pathOf(schema))).toBe(true);
    const saved: unknown = JSON.parse(readFileSync(pathOf(schema), 'utf8'));

    expect(await verifyVersion(saved, sha256)).toMatchObject({ ok: true, version: { schema } });
    expect(await openVersion(RIG_DOCUMENT, saved, sha256)).toMatchObject({ ok: true });
  });

  it('writes the current one again with the same ids', async () => {
    const saved = JSON.parse(readFileSync(pathOf(RIG_SCHEMA), 'utf8')) as { body: RigBody };

    const again = await sealVersion(
      RIG_DOCUMENT,
      { docId: 'rig-1', body: saved.body, parents: [] },
      sha256,
    );

    expect(again).toEqual(saved);
  });
});
