// A sync server that keeps its versions in memory (VW-1304). It runs the same contract test as the
// real one, so what the simulator proves here also says something about that.

import { verifyVersion, type DocumentVersion, type Sha256 } from '../document/version.js';
import {
  compareByRank,
  rankFor,
  type DocumentHeads,
  type PushReply,
  type ServerStamp,
  type VersionHeader,
} from '../protocol.js';
import { SyncRefusedError, type VersionServer } from '../version-server.js';

export interface MemoryServerOptions {
  readonly sha256: Sha256;
  readonly epoch?: string;
  /** Versions in one page of changes. Small, so that tests page. */
  readonly pageSize?: number;
}

interface Stored {
  readonly stamp: ServerStamp;
  /** As text, so that no caller can change what is stored, and only JSON survives the trip. */
  readonly json: string;
  readonly header: VersionHeader;
}

const EPOCH_START = Date.parse('2026-03-01T00:00:00.000Z');

export function createMemoryServer(options: MemoryServerOptions): VersionServer {
  const { sha256, epoch = 'epoch-1', pageSize = 3 } = options;
  const stored = new Map<string, Stored>();

  const sameDocument = (a: VersionHeader, b: VersionHeader): boolean =>
    a.kind === b.kind && a.docId === b.docId;

  function add(deviceId: string, version: DocumentVersion): Stored {
    const known = stored.get(version.versionId);
    if (known !== undefined) return known;
    const { kind, docId, schema, bodyHash, parents, versionId } = version;
    const seq = stored.size + 1;
    const ranks = parents.map((id) => {
      const parent = stored.get(id)?.header;
      return parent?.kind === kind && parent.docId === docId ? parent.rank : undefined;
    });
    const receivedAt = new Date(EPOCH_START + seq * 1000).toISOString();
    const stamp = { seq, rank: rankFor(seq, ranks), deviceId, receivedAt };
    const header = { kind, docId, schema, bodyHash, parents, versionId, ...stamp };
    const entry = { stamp, json: JSON.stringify(version), header };
    stored.set(versionId, entry);
    return entry;
  }

  /** The open versions of each document that `wanted` names. */
  function headsOf(wanted: readonly VersionHeader[]): DocumentHeads[] {
    const all = [...stored.values()].map((entry) => entry.header);
    const documents = wanted.filter((header, i) => {
      return wanted.findIndex((other) => sameDocument(other, header)) === i;
    });
    return documents.map((document) => {
      const own = all.filter((header) => sameDocument(header, document));
      const named = new Set(own.flatMap((header) => header.parents));
      const heads = own.filter((header) => !named.has(header.versionId)).sort(compareByRank);
      return { kind: document.kind, docId: document.docId, heads };
    });
  }

  return {
    async push(deviceId, request): Promise<PushReply> {
      const result = await verifyVersion(request.version, sha256);
      if (!result.ok) {
        const code = result.reason === 'hash_mismatch' ? 'hash_mismatch' : 'bad_request';
        throw new SyncRefusedError(code, result.problems.join('; '));
      }
      const { stamp } = add(deviceId, result.version);
      return { epoch, versionId: result.version.versionId, stamp };
    },
    async changes(after) {
      if (!Number.isSafeInteger(after) || after < 0) {
        throw new SyncRefusedError('bad_request', 'after is not a position');
      }
      const later = [...stored.values()].map((entry) => entry.header).slice(after);
      const versions = later.slice(0, pageSize);
      return Promise.resolve({
        epoch,
        versions,
        documents: headsOf(versions),
        next: versions.at(-1)?.seq ?? after,
        more: later.length > versions.length,
      });
    },
    async version(versionId) {
      const entry = stored.get(versionId);
      if (entry === undefined) throw new SyncRefusedError('not_found', 'no such version');
      const version = JSON.parse(entry.json) as DocumentVersion;
      return Promise.resolve({ epoch, version, stamp: entry.stamp });
    },
    async documents() {
      const documents = headsOf([...stored.values()].map((entry) => entry.header));
      return Promise.resolve({ epoch, documents });
    },
  };
}
