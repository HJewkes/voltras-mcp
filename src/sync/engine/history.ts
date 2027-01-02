// The stored versions behind a document, read from the server as they are needed (VW-1304). Used to
// find what two open versions have in common, and which workout got a set last.

import { compareText } from '../document/canonical-json.js';
import { openVersion, type DocumentVersion, type Sha256 } from '../document/version.js';
import { compareByRank, type ServerStamp } from '../protocol.js';
import { SyncRefusedError } from '../version-server.js';
import { type MergeSide } from '../workout/merge.js';
import { type ParkReason, type SyncServer } from './ports.js';
import { type DocumentRules } from './rules.js';

/** A version this build could read, its body upgraded to the current schema. */
export interface OpenedVersion<Body> extends MergeSide<Body> {
  readonly version: DocumentVersion;
  readonly receivedAt: string;
}

interface Node<Body> {
  readonly parents: readonly string[];
  readonly opened: OpenedVersion<Body> | null;
  readonly failure: ParkReason | null;
}

/** One or more versions seen as one: a real version, or the merge of several shared ones. */
interface Side<Body> {
  readonly ids: readonly string[];
  readonly merged: MergeSide<Body>;
}

export interface History<Body> {
  /** Reads one version of this document, or says why it cannot be read. */
  open(versionId: string): Promise<OpenedVersion<Body> | ParkReason>;
  /** The body both versions were made from, or `null` when none is known or it cannot be read. */
  sharedBody(a: OpenedVersion<Body>, b: OpenedVersion<Body>): Promise<Body | null>;
  /**
   * When `id` last came into this document: the stamp of the latest version that holds it while
   * none of its parents does.
   */
  gained(versionId: string, id: string): Promise<(ServerStamp & { versionId: string }) | null>;
  /**
   * For a row that one side deleted and the other kept alive: how the latest merge to settle that
   * came about. `null` when there was none.
   */
  keptAgainstDelete(versionId: string, id: string): Promise<KeptRow<Body> | null>;
}

export interface KeptRow<Body> {
  /** The merge that kept the row. */
  readonly mergeId: string;
  /** What both sides were made from, or `null` when that cannot be read. */
  readonly base: Body | null;
  /** The side that still had the row. */
  readonly holder: OpenedVersion<Body>;
}

/** Reads each version once. Make a new one for each document handled; it holds bodies in memory. */
export function createHistory<Body>(
  server: Pick<SyncServer, 'version'>,
  rules: DocumentRules<Body>,
  sha256: Sha256,
  docId: string,
): History<Body> {
  const nodes = new Map<string, Promise<Node<Body>>>();
  const stamps = new Map<string, ServerStamp>();

  const failed = (failure: ParkReason): Node<Body> => ({ parents: [], opened: null, failure });

  async function load(versionId: string): Promise<Node<Body>> {
    const reply = await server.version(versionId).catch((error: unknown) => {
      if (error instanceof SyncRefusedError && error.code === 'not_found') return null;
      throw error;
    });
    if (reply === null) return failed('missing');
    const { version, stamp } = reply;
    const result = await openVersion(rules.type, version, sha256);
    const damaged =
      !result.ok && (result.reason === 'malformed' || result.reason === 'hash_mismatch');
    if (damaged) return failed(result.reason);
    if (version.versionId !== versionId || version.docId !== docId) return failed('malformed');
    if (!result.ok) return { parents: version.parents, opened: null, failure: result.reason };
    stamps.set(versionId, stamp);
    const { rank, seq, receivedAt } = stamp;
    const opened = { versionId, version, rank, seq, receivedAt, body: result.body };
    return { parents: version.parents, opened, failure: null };
  }

  const node = (versionId: string): Promise<Node<Body>> => {
    const known = nodes.get(versionId) ?? load(versionId);
    nodes.set(versionId, known);
    return known;
  };

  /** These versions and everything they were made from. */
  async function lineage(ids: readonly string[]): Promise<Set<string>> {
    const seen = new Set<string>();
    const waiting = [...ids];
    for (let id = waiting.pop(); id !== undefined; id = waiting.pop()) {
      if (seen.has(id)) continue;
      seen.add(id);
      waiting.push(...(await node(id)).parents);
    }
    return seen;
  }

  /** The shared versions that are not behind another shared one. Usually exactly one. */
  async function latestShared(a: readonly string[], b: readonly string[]): Promise<string[]> {
    const [left, right] = [await lineage(a), await lineage(b)];
    const shared = [...left].filter((id) => right.has(id));
    const parents = await Promise.all(shared.map(async (id) => (await node(id)).parents));
    const behind = await lineage(parents.flat());
    return shared.filter((id) => !behind.has(id)).sort(compareText);
  }

  /**
   * When two devices merged the same versions in different company, there are several latest shared
   * versions. Merging those gives what both sides had seen.
   */
  async function sharedBy(a: readonly string[], b: readonly string[]): Promise<Body | null> {
    const ids = await latestShared(a, b);
    const opened = await Promise.all(ids.map(async (id) => (await node(id)).opened));
    const readable = opened.filter((version) => version !== null).sort(compareByRank);
    if (readable.length === 0 || readable.length < ids.length) return null;
    const sides = readable.map((merged): Side<Body> => ({ ids: [merged.versionId], merged }));
    let all = sides[0]!;
    for (const next of sides.slice(1)) {
      const base = await sharedBy(all.ids, next.ids);
      const both = rules.merge(base, all.merged, next.merged);
      if (both === null) return null;
      all = { ids: [...all.ids, ...next.ids], merged: { ...next.merged, body: both.body } };
    }
    return all.merged.body;
  }

  /**
   * Whether `side` was made from a version that says exactly what `other` says, though the two came
   * about apart, as when both devices merged the same things. What `side` changed since is then a
   * change to `other` as well.
   */
  async function hasSeen(side: OpenedVersion<Body>, other: OpenedVersion<Body>): Promise<boolean> {
    const before = await lineage([other.versionId]);
    for (const id of await lineage([side.versionId])) {
      const version = before.has(id) ? undefined : (await node(id)).opened?.version;
      if (version === undefined || version.schema !== other.version.schema) continue;
      if (version.bodyHash === other.version.bodyHash) return true;
    }
    return false;
  }

  const holds = async (versionId: string, id: string): Promise<boolean> => {
    const { opened } = await node(versionId);
    return opened !== null && rules.ownedIds(opened.body).has(id);
  };

  async function sharedBody(a: OpenedVersion<Body>, b: OpenedVersion<Body>): Promise<Body | null> {
    if (await hasSeen(b, a)) return a.body;
    if (await hasSeen(a, b)) return b.body;
    return sharedBy([a.versionId], [b.versionId]);
  }

  async function keptAgainstDelete(versionId: string, id: string): Promise<KeptRow<Body> | null> {
    const merges: { merge: OpenedVersion<Body>; parents: OpenedVersion<Body>[] }[] = [];
    for (const at of await lineage([versionId])) {
      const merge = (await node(at)).opened;
      if (merge === null || !rules.ownedIds(merge.body).has(id)) continue;
      const read = merge.version.parents.map(async (parent) => (await node(parent)).opened);
      const parents = (await Promise.all(read)).filter((parent) => parent !== null);
      const deleted = parents.some(({ body }) => rules.deletedIds(body).has(id));
      if (parents.length === 2 && deleted) merges.push({ merge, parents });
    }
    const latest = merges.sort((a, b) => compareByRank(a.merge, b.merge)).at(-1);
    const holder = latest?.parents.find(({ body }) => rules.ownedIds(body).has(id));
    if (latest === undefined || holder === undefined) return null;
    const base = await sharedBody(latest.parents[0]!, latest.parents[1]!);
    return { mergeId: latest.merge.versionId, base, holder };
  }

  return {
    async open(versionId) {
      const { opened, failure } = await node(versionId);
      return opened ?? failure!;
    },
    sharedBody,
    keptAgainstDelete,
    async gained(versionId, id) {
      const gains: (ServerStamp & { versionId: string })[] = [];
      for (const at of await lineage([versionId])) {
        if (!(await holds(at, id))) continue;
        const { parents } = await node(at);
        const inherited = await Promise.all(parents.map((parent) => holds(parent, id)));
        if (!inherited.includes(true)) gains.push({ versionId: at, ...stamps.get(at)! });
      }
      return gains.sort(compareByRank).at(-1) ?? null;
    },
  };
}
