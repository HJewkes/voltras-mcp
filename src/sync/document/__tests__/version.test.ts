import { describe, expect, it } from 'vitest';

import { sha256 } from '../../__tests__/sha256.js';
import { type JsonObject } from '../canonical-json.js';
import { upgradeBody } from '../upgrade.js';
import {
  InvalidDocumentError,
  openVersion,
  sealVersion,
  verifyVersion,
  type DocumentType,
  type MergeNote,
} from '../version.js';

interface Memo {
  readonly words: readonly string[];
  readonly colour: string | null;
}

/** A made-up kind at its third schema: 2 added `colour`, 3 renamed `text` to `words`. */
const MEMO: DocumentType<Memo> = {
  kind: 'memo',
  schema: 3,
  upgrades: [
    { from: 2, upgrade: ({ text, ...rest }) => ({ ...rest, words: text! }) },
    { from: 1, upgrade: (body) => ({ ...body, colour: null }) },
  ],
  arrange: (body) => ({ ...body, words: [...body.words].sort() }),
  problems: (body) => (Array.isArray((body as Partial<Memo>).words) ? [] : ['words is missing']),
};
const atSchema = (schema: number): DocumentType<JsonObject> => ({
  kind: 'memo',
  schema,
  upgrades: [],
  arrange: (body) => body,
  problems: () => [],
});

const BODY: Memo = { words: ['a', 'b'], colour: 'red' };
const P1 = sha256('parent one');
const P2 = sha256('parent two');
const NOTE: MergeNote = {
  at: ['memo'],
  used: { colour: 'red' },
  kept: { colour: 'blue' },
  keptFrom: P1,
};
const seal = (input: { parents?: string[]; notes?: MergeNote[]; body?: Memo; docId?: string }) =>
  sealVersion(MEMO, { docId: 'memo-1', body: BODY, parents: [], ...input }, sha256);

describe('sealing a version', () => {
  it('gives the same id for the same content, whatever the order of rows, keys and parents', async () => {
    const one = await seal({ parents: [P1, P2] });
    const two = await seal({ parents: [P2, P1], body: { colour: 'red', words: ['b', 'a'] } });

    expect(two).toEqual(one);
  });

  it('accepts a hash that answers later', async () => {
    const later = (text: string): Promise<string> => Promise.resolve(sha256(text));
    const input = { docId: 'memo-1', body: BODY, parents: [] };

    expect(await sealVersion(MEMO, input, later)).toEqual(await seal({}));
  });

  it('gives another id when the document, its parents or its contents differ', async () => {
    const versions = await Promise.all([
      seal({}),
      seal({ docId: 'memo-2' }),
      seal({ parents: [P1] }),
      seal({ parents: [P1, P2] }),
      seal({ body: { ...BODY, colour: null } }),
    ]);

    expect(new Set(versions.map((v) => v.versionId)).size).toBe(5);
  });

  it('does not let notes change the id, so the same merge is the same version', async () => {
    const plain = await seal({ parents: [P1, P2] });
    const noted = await seal({ parents: [P1, P2], notes: [NOTE] });

    expect(noted.versionId).toBe(plain.versionId);
    expect(noted.notes).toEqual([NOTE]);
  });

  it.each<[string, Parameters<typeof seal>[0]]>([
    ['the same parent twice', { parents: [P1, P1] }],
    ['three parents', { parents: [P1, P2, sha256('three')] }],
    ['a parent that is not an id', { parents: ['latest'] }],
    ['an empty document id', { docId: '' }],
    ['notes without a merge', { parents: [P1], notes: [NOTE] }],
    ['a note from a stranger', { parents: [P1, P2], notes: [{ ...NOTE, keptFrom: sha256('x') }] }],
    ['a note whose sides differ', { parents: [P1, P2], notes: [{ ...NOTE, kept: { size: 1 } }] }],
    ['a body its kind refuses', { body: { words: [], colour: undefined } as unknown as Memo }],
  ])('refuses %s', async (_name, input) => {
    await expect(seal(input)).rejects.toThrow();
  });

  it('refuses a hash function that does not answer in lower-case hex', async () => {
    const shouting = (text: string): string => sha256(text).toUpperCase();

    await expect(
      sealVersion(MEMO, { docId: 'memo-1', body: BODY, parents: [] }, shouting),
    ).rejects.toThrow(InvalidDocumentError);
  });
});

describe('verifying a version from outside', () => {
  it('accepts a sealed version after a trip through JSON, whatever its kind or schema', async () => {
    const version = await sealVersion(
      { ...atSchema(99), kind: 'from-the-future' },
      { docId: 'x', body: { anything: [1, null] }, parents: [P1] },
      sha256,
    );

    const result = await verifyVersion(JSON.parse(JSON.stringify(version)), sha256);

    expect(result).toEqual({ ok: true, version });
  });

  it.each<[string, object]>([
    ['the body', { body: { ...BODY, colour: 'green' } }],
    ['the body hash', { bodyHash: P1 }],
    ['the document id', { docId: 'memo-2' }],
    ['the kind', { kind: 'note' }],
    ['the schema label', { schema: 2 }],
    ['the parents', { parents: [P1] }],
  ])('refuses a version when %s was changed', async (_name, change) => {
    const result = await verifyVersion({ ...(await seal({})), ...change }, sha256);

    expect(result).toMatchObject({ ok: false, reason: 'hash_mismatch' });
  });

  it.each<[string, unknown]>([
    ['nothing', null],
    ['a list', []],
    ['a missing field', { notes: undefined }],
    ['an extra field', { seq: 4 }],
    ['unsorted parents', { parents: [P1, P2].sort().reverse() }],
    ['a schema of 0', { schema: 0 }],
    ['text that cannot be hashed', { docId: 'a\ud83d' }],
  ])('calls %s malformed', async (_name, change) => {
    const value =
      change === null || Array.isArray(change)
        ? change
        : { ...(await seal({})), ...(change as object) };

    expect(await verifyVersion(value, sha256)).toMatchObject({ ok: false, reason: 'malformed' });
  });
});

describe('opening a pulled version', () => {
  const sealedAt = (schema: number, body: JsonObject) =>
    sealVersion(atSchema(schema), { docId: 'memo-1', body, parents: [] }, sha256);

  it('opens a version of the current schema as it is', async () => {
    const result = await openVersion(MEMO, await seal({}), sha256);

    expect(result).toEqual({ ok: true, body: BODY, upgraded: false });
  });

  it('runs every step, in order, on an older body', async () => {
    const result = await openVersion(MEMO, await sealedAt(1, { text: ['a'] }), sha256);

    expect(result).toEqual({ ok: true, body: { words: ['a'], colour: null }, upgraded: true });
  });

  it('leaves a newer document unopened', async () => {
    const result = await openVersion(MEMO, await sealedAt(4, { shape: 'unknown' }), sha256);

    expect(result).toMatchObject({ ok: false, reason: 'newer_schema' });
  });

  it('says why it cannot open another kind, a damaged version or a broken body', async () => {
    const version = await seal({});
    const other = await sealVersion(
      { ...MEMO, kind: 'other' },
      { docId: 'memo-1', body: BODY, parents: [] },
      sha256,
    );
    const reasonOf = async (value: unknown) => {
      const result = await openVersion(MEMO, value, sha256);
      return result.ok ? 'opened' : result.reason;
    };

    expect(await reasonOf(other)).toBe('unknown_kind');
    expect(await reasonOf({ ...version, body: {} })).toBe('hash_mismatch');
    expect(await reasonOf(await sealedAt(3, { colour: null }))).toBe('invalid_body');
  });

  it('reports a step that fails instead of throwing, without quoting it', async () => {
    const failing: DocumentType<Memo> = {
      ...MEMO,
      upgrades: [
        {
          from: 2,
          upgrade: () => {
            throw new Error('private words');
          },
        },
      ],
    };

    const result = await openVersion(failing, await sealedAt(2, { text: [] }), sha256);

    expect(result).toMatchObject({ ok: false, reason: 'invalid_body' });
    expect(JSON.stringify(result)).not.toContain('private');
  });
});

describe('upgradeBody', () => {
  it('refuses a missing step, a doubled step and going backwards', () => {
    const step = { from: 1, upgrade: (body: JsonObject) => body };

    expect(() => upgradeBody({}, 1, 3, [step])).toThrow('from schema 2, found 0');
    expect(() => upgradeBody({}, 1, 2, [step, step])).toThrow('from schema 1, found 2');
    expect(() => upgradeBody({}, 3, 2, [])).toThrow('newer');
  });
});
