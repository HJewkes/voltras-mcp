// What every `VersionServer` must do (VW-1304). The real server and the simulator's stand-in both
// run this, so a test passed against the stand-in also says something about the real one.

import { describe, expect, it } from 'vitest';

import { type JsonObject } from '../document/canonical-json.js';
import {
  hashVersionId,
  openVersion,
  sealVersion,
  type DocumentType,
  type DocumentVersion,
  type MergeNote,
} from '../document/version.js';
import { compareByRank, type ChangesReply, type PushReply } from '../protocol.js';
import { type SyncRefusedError, type VersionServer } from '../version-server.js';
import { madeUpWorkout } from '../workout/__tests__/made-up-workout.js';
import { WORKOUT_DOCUMENT } from '../workout/schema.js';
import { sha256 } from './sha256.js';

/** A kind no server knows, which it has to carry all the same. */
const MADE_UP: DocumentType<JsonObject> = {
  kind: 'made-up',
  schema: 3,
  upgrades: [],
  arrange: (body) => body,
  problems: () => [],
};

export interface MadeUpVersion {
  readonly kind?: string;
  readonly docId?: string;
  readonly body?: JsonObject;
  readonly parents?: readonly DocumentVersion[];
  readonly notes?: readonly MergeNote[];
}

export function madeUpVersion(input: MadeUpVersion = {}): Promise<DocumentVersion> {
  const { kind = 'made-up', docId = 'doc-1', body = {}, parents = [], notes = [] } = input;
  const parentIds = parents.map((parent) => parent.versionId);
  return sealVersion({ ...MADE_UP, kind }, { docId, body, parents: parentIds, notes }, sha256);
}

/** Every change from the start, one page after another. */
async function allChanges(server: VersionServer): Promise<ChangesReply[]> {
  const pages = [await server.changes(0)];
  while (pages.at(-1)!.more) pages.push(await server.changes(pages.at(-1)!.next));
  return pages;
}

async function headIds(server: VersionServer, docId = 'doc-1'): Promise<string[] | undefined> {
  const { documents } = await server.documents();
  return documents.find((doc) => doc.docId === docId)?.heads.map((head) => head.versionId);
}

const refusal = (code: SyncRefusedError['code']) =>
  expect.objectContaining({ name: 'SyncRefusedError', code });

/** `makeServer` gives a new, empty server each time. */
export function describeVersionServer(
  name: string,
  makeServer: () => VersionServer | Promise<VersionServer>,
): void {
  describe(`${name}: storing`, () => {
    it('gives back a workout exactly as it was sent', async () => {
      const server = await makeServer();
      const body = madeUpWorkout();
      const sent = await sealVersion(
        WORKOUT_DOCUMENT,
        { docId: 'session-1', body, parents: [] },
        sha256,
      );

      const { stamp } = await server.push('ipad', { version: sent });
      const reply = await server.version(sent.versionId);

      expect(reply.version).toEqual(sent);
      expect(reply.stamp).toEqual(stamp);
      expect(await openVersion(WORKOUT_DOCUMENT, reply.version, sha256)).toMatchObject({
        ok: true,
        body: sent.body,
      });
    });

    it('answers a repeated push with the first stamp and stores nothing more', async () => {
      const server = await makeServer();
      const version = await madeUpVersion();
      const first = await server.push('ipad', { version });

      await server.push('mac', { version: await madeUpVersion({ docId: 'doc-2' }) });
      const again = await server.push('mac', { version });

      expect(again).toEqual(first);
      expect((await server.changes(0)).versions).toHaveLength(2);
    });

    it('keeps the first notes when the same merge arrives with others', async () => {
      const server = await makeServer();
      const parents = [await madeUpVersion({ body: { n: 1 } }), await madeUpVersion()];
      const note = { at: ['n'], used: { n: 1 }, kept: { n: 2 }, keptFrom: parents[0]!.versionId };
      const merge = await madeUpVersion({ parents, notes: [note] });

      await server.push('ipad', { version: merge });
      await server.push('mac', { version: { ...merge, notes: [] } });

      expect((await server.version(merge.versionId)).version.notes).toEqual([note]);
    });

    it('stores one copy when the same version is sent twice at once', async () => {
      const server = await makeServer();
      const version = await madeUpVersion();

      const [a, b] = await Promise.all([
        server.push('ipad', { version }),
        server.push('mac', { version }),
      ]);

      expect(b).toEqual(a);
      expect((await server.changes(0)).versions).toHaveLength(1);
    });
  });

  describe(`${name}: refusing`, () => {
    const refused = async (version: unknown, code: SyncRefusedError['code']): Promise<void> => {
      const server = await makeServer();
      const request = { version: version as DocumentVersion };
      await expect(server.push('ipad', request)).rejects.toEqual(refusal(code));
      expect((await server.changes(0)).versions).toEqual([]);
    };

    it('refuses a body that does not match its hash', async () => {
      const version = await madeUpVersion({ body: { load: 40 } });
      await refused({ ...version, body: { load: 45 } }, 'hash_mismatch');
    });

    it('refuses a version id that does not match, such as one given another schema', async () => {
      await refused({ ...(await madeUpVersion()), schema: 4 }, 'hash_mismatch');
      await refused({ ...(await madeUpVersion()), docId: 'doc-2' }, 'hash_mismatch');
    });

    it('refuses a version of the wrong shape', async () => {
      const { notes: _notes, ...withoutNotes } = await madeUpVersion();
      await refused(withoutNotes, 'bad_request');
      await refused(undefined, 'bad_request');
    });

    it('says so when it does not hold a version', async () => {
      const server = await makeServer();
      const { versionId } = await madeUpVersion();
      await expect(server.version(versionId)).rejects.toEqual(refusal('not_found'));
    });

    it('refuses a position that is not a whole number from 0', async () => {
      const server = await makeServer();
      for (const after of [-1, 0.5, Number.NaN]) {
        await expect(server.changes(after)).rejects.toEqual(refusal('bad_request'));
      }
    });
  });

  describe(`${name}: two versions of one document`, () => {
    it('keeps both sides of a clash as open versions, the later one last', async () => {
      const server = await makeServer();
      const base = await madeUpVersion({ body: { load: 40 } });
      const ours = await madeUpVersion({ body: { load: 45 }, parents: [base] });
      const theirs = await madeUpVersion({ body: { load: 50 }, parents: [base] });

      for (const version of [base, ours, theirs]) await server.push('ipad', { version });

      expect(await headIds(server)).toEqual([ours.versionId, theirs.versionId]);
      for (const sent of [base, ours, theirs]) {
        expect((await server.version(sent.versionId)).version).toEqual(sent);
      }
    });

    it('closes both with a merge, which takes the rank of its later parent', async () => {
      const server = await makeServer();
      const ours = await madeUpVersion({ body: { load: 45 } });
      const theirs = await madeUpVersion({ body: { load: 50 } });
      const other = await madeUpVersion({ docId: 'doc-2' });
      const merge = await madeUpVersion({ body: { load: 50 }, parents: [ours, theirs] });

      const replies: PushReply[] = [];
      for (const version of [ours, theirs, other, merge]) {
        replies.push(await server.push('ipad', { version }));
      }

      expect(await headIds(server)).toEqual([merge.versionId]);
      expect(replies[3]!.stamp.rank).toBe(replies[1]!.stamp.seq);
    });

    it('orders open versions by rank, not by arrival', async () => {
      const server = await makeServer();
      const a = await madeUpVersion({ body: { n: 1 } });
      const b = await madeUpVersion({ body: { n: 2 } });
      const later = await madeUpVersion({ body: { n: 3 } });
      const merge = await madeUpVersion({ body: { n: 4 }, parents: [a, b] });

      for (const version of [a, b, later, merge]) await server.push('ipad', { version });

      expect(await headIds(server)).toEqual([merge.versionId, later.versionId]);
    });

    it('accepts an unknown parent, and does not reopen it when it arrives later', async () => {
      const server = await makeServer();
      const parent = await madeUpVersion({ body: { n: 1 } });
      const child = await madeUpVersion({ body: { n: 2 }, parents: [parent] });

      const early = await server.push('ipad', { version: child });
      await server.push('mac', { version: parent });

      expect(await headIds(server)).toEqual([child.versionId]);
      expect((await server.version(child.versionId)).stamp).toEqual(early.stamp);
    });

    it('lets no document close or rank the versions of another', async () => {
      const server = await makeServer();
      const first = await madeUpVersion();
      const second = await madeUpVersion({ body: { n: 2 } });
      const sameIdOtherKind = await madeUpVersion({ kind: 'other', parents: [first, second] });
      const otherDocument = await madeUpVersion({ docId: 'doc-2', parents: [first, second] });

      for (const version of [first, second]) await server.push('ipad', { version });
      for (const version of [sameIdOtherKind, otherDocument]) {
        const { stamp } = await server.push('ipad', { version });
        expect(stamp.rank).toBe(stamp.seq);
      }

      const { documents } = await server.documents();
      const openIn = (kind: string, docId: string): string[] =>
        documents
          .filter((doc) => doc.kind === kind && doc.docId === docId)
          .flatMap((doc) => doc.heads.map((head) => head.versionId));
      expect(documents).toHaveLength(3);
      expect(openIn('made-up', 'doc-1')).toEqual([first.versionId, second.versionId]);
      expect(openIn('other', 'doc-1')).toEqual([sameIdOtherKind.versionId]);
      expect(openIn('made-up', 'doc-2')).toEqual([otherDocument.versionId]);
    });
  });

  describe(`${name}: listing`, () => {
    it('has nothing to list at first', async () => {
      const server = await makeServer();
      const { epoch, ...changes } = await server.changes(0);

      expect(epoch).not.toBe('');
      expect(changes).toEqual({ versions: [], documents: [], next: 0, more: false });
      expect(await server.documents()).toEqual({ epoch, documents: [] });
    });

    it('lists every version once in arrival order, with each document as it is now', async () => {
      const server = await makeServer();
      const first = await madeUpVersion({ body: { n: 1 } });
      const edit = await madeUpVersion({ body: { n: 2 }, parents: [first] });
      const other = await madeUpVersion({ docId: 'doc-2' });
      for (const version of [first, other, edit]) await server.push('ipad', { version });

      const pages = await allChanges(server);
      const versions = pages.flatMap((page) => page.versions);

      expect(versions.map((v) => v.versionId)).toEqual(
        [first, other, edit].map((v) => v.versionId),
      );
      expect(versions.map((v) => v.seq)).toEqual(versions.map((v) => v.seq).sort((a, b) => a - b));
      expect(Object.keys(versions[0]!)).not.toContain('body');
      for (const page of pages) {
        const doc1 = page.documents.find((doc) => doc.docId === 'doc-1');
        if (doc1) expect(doc1.heads.map((head) => head.versionId)).toEqual([edit.versionId]);
      }
    });

    it('gives only what came after a position, and stays there when there is nothing', async () => {
      const server = await makeServer();
      const { stamp } = await server.push('ipad', { version: await madeUpVersion() });
      const later = await madeUpVersion({ docId: 'doc-2' });
      const { stamp: laterStamp } = await server.push('ipad', { version: later });

      expect((await server.changes(stamp.seq)).versions.map((v) => v.versionId)).toEqual([
        later.versionId,
      ]);
      expect(await server.changes(laterStamp.seq)).toMatchObject({
        versions: [],
        next: laterStamp.seq,
        more: false,
      });
    });

    it('misses nothing that is stored while a device pages through', async () => {
      const server = await makeServer();
      const first = await madeUpVersion();
      await server.push('ipad', { version: first });
      const { next } = await server.changes(0);

      const edits = await Promise.all(
        [1, 2, 3].map((n) => madeUpVersion({ body: { n }, parents: [first] })),
      );
      const replies = await Promise.all(edits.map((version) => server.push('mac', { version })));
      const page = await server.changes(next);

      for (const { stamp } of replies) expect(stamp.seq).toBeGreaterThan(next);
      expect(page.versions.length).toBeGreaterThan(0);
      expect(page.documents[0]!.heads.map((head) => head.versionId).sort()).toEqual(
        edits.map((version) => version.versionId).sort(),
      );
    });

    it('gives the same epoch in every reply', async () => {
      const server = await makeServer();
      const version = await madeUpVersion();
      const epochs = [
        await server.push('ipad', { version }),
        await server.changes(0),
        await server.version(version.versionId),
        await server.documents(),
      ].map((reply) => reply.epoch);

      expect(new Set(epochs).size).toBe(1);
    });
  });

  describe(`${name}: keeping`, () => {
    it('still holds every confirmed version unchanged after a long tangle of edits', async () => {
      const server = await makeServer();
      const sent: DocumentVersion[] = [];
      const replies: PushReply[] = [];
      const pick = seededPicker(1304);
      for (let n = 0; n < 60; n += 1) {
        const docId = `doc-${pick(4)}`;
        const known = sent.filter((version) => version.docId === docId);
        const parents = [...new Set([known[pick(known.length)], known[pick(known.length)]])]
          .filter((parent) => parent !== undefined)
          .slice(0, pick(3));
        const version = await madeUpVersion({ docId, body: { n }, parents });
        sent.push(version);
        replies.push(await server.push(`device-${pick(3)}`, { version }));
      }

      for (const [i, version] of sent.entries()) {
        const { stamp } = replies[i]!;
        expect(await server.version(version.versionId)).toMatchObject({ version, stamp });
        expect(await hashVersionId(version, sha256)).toBe(version.versionId);
      }
      const named = new Set(sent.flatMap((version) => version.parents));
      const open = (await server.documents()).documents.flatMap((doc) => doc.heads);
      expect(open.map((head) => head.versionId).sort()).toEqual(
        sent
          .map((version) => version.versionId)
          .filter((id) => !named.has(id))
          .sort(),
      );
      for (const { heads } of (await server.documents()).documents) {
        expect(heads).toEqual([...heads].sort(compareByRank));
      }
    });
  });
}

/** A repeatable stand-in for chance: whole numbers from 0 up to, not including, `below`. */
function seededPicker(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % Math.max(below, 1);
  };
}
