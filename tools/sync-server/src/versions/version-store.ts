// Keeps every version a device sends, for good (VW-1304). Two versions of one document that do not
// descend from each other are both stored; settling them is the devices' work, done afterwards. The
// current version is always worked out from what is stored, so there is nothing to fall out of step.

import { type DatabaseSync, type SQLOutputValue } from 'node:sqlite';
import { deflateSync, inflateSync } from 'node:zlib';

import { canonicalJson } from '../../../../src/sync/document/canonical-json.js';
import {
  verifyVersion,
  type DocumentVersion,
  type Sha256,
} from '../../../../src/sync/document/version.js';
import {
  compareByRank,
  rankFor,
  type ChangesReply,
  type DocumentHeads,
  type DocumentsReply,
  type PushReply,
  type PushRequest,
  type ServerStamp,
  type VersionHeader,
  type VersionReply,
} from '../../../../src/sync/protocol.js';
import { SyncRefusedError, type VersionServer } from '../../../../src/sync/version-server.js';
import { inWriteTransaction, readEpoch } from './database.js';

/** Ids, counts and sizes. Nothing from a body, a note or a refused request belongs here. */
export type VersionLogEvent =
  | {
      readonly event: 'version_stored' | 'version_repeated';
      readonly versionId: string;
      readonly deviceId: string;
      readonly seq: number;
      readonly parents: number;
      readonly storedBytes: number;
    }
  | {
      readonly event: 'version_refused';
      readonly deviceId: string;
      readonly code: 'bad_request' | 'hash_mismatch';
      readonly problems: number;
    };

export interface VersionStoreOptions {
  readonly db: DatabaseSync;
  readonly sha256: Sha256;
  readonly now: () => Date;
  readonly log: (event: VersionLogEvent) => void;
  /** The most versions in one page of changes. */
  readonly pageSize?: number;
}

const DEFAULT_PAGE_SIZE = 200;

const HEADER_COLUMNS = `v.seq, v.version_id, v.kind, v.doc_id, v.schema, v.body_hash, v.parent_a,
  v.parent_b, v.rank, v.device_id, v.received_at`;

// A child counts only within its own document, so no document can close another's versions. Two
// lookups rather than one OR, so that each uses its own index.
const IS_HEAD = ['parent_a', 'parent_b']
  .map(
    (parent) => `NOT EXISTS (SELECT 1 FROM versions AS c
      WHERE c.${parent} = v.version_id AND c.kind = v.kind AND c.doc_id = v.doc_id)`,
  )
  .join(' AND ');

type Row = Record<string, SQLOutputValue>;

export function createVersionStore(options: VersionStoreOptions): VersionServer {
  const { db, sha256, now, log, pageSize = DEFAULT_PAGE_SIZE } = options;
  const statements = prepareStatements(db);

  const insert = (version: DocumentVersion, deviceId: string, content: Uint8Array): ServerStamp => {
    const seq = Number(statements.lastSeq.get()?.['seq']) + 1;
    const ranks = version.parents.map((id) => {
      const parent = statements.rank.get(id, version.kind, version.docId);
      return parent === undefined ? undefined : Number(parent['rank']);
    });
    const stamp = { seq, rank: rankFor(seq, ranks), deviceId, receivedAt: now().toISOString() };
    const { versionId, kind, docId, schema, bodyHash, parents } = version;
    statements.insert.run(
      ...[seq, versionId, kind, docId, schema, bodyHash, parents[0] ?? null, parents[1] ?? null],
      ...[stamp.rank, deviceId, stamp.receivedAt, content],
    );
    return stamp;
  };

  const headsOf = (kind: string, docId: string): DocumentHeads => ({
    kind,
    docId,
    heads: statements.heads.all(kind, docId).map(toHeader).sort(compareByRank),
  });

  return {
    async push(deviceId, request: PushRequest): Promise<PushReply> {
      const checked = await verifyVersion(request.version, sha256);
      if (!checked.ok) {
        const code = checked.reason === 'malformed' ? 'bad_request' : 'hash_mismatch';
        log({ event: 'version_refused', deviceId, code, problems: checked.problems.length });
        throw new SyncRefusedError(code, REFUSALS[code]);
      }
      const { version } = checked;
      const { versionId, parents } = version;
      const content = pack(version);
      const { stamp, repeated, epoch } = inWriteTransaction(db, () => {
        const first = statements.header.get(versionId);
        return {
          stamp: first === undefined ? insert(version, deviceId, content) : toStamp(first),
          repeated: first !== undefined,
          epoch: readEpoch(db),
        };
      });
      log({
        event: repeated ? 'version_repeated' : 'version_stored',
        ...{ versionId, deviceId, seq: stamp.seq },
        ...{ parents: parents.length, storedBytes: content.byteLength },
      });
      return { epoch, versionId, stamp };
    },

    async changes(after): Promise<ChangesReply> {
      if (!Number.isSafeInteger(after) || after < 0) {
        throw new SyncRefusedError('bad_request', 'the position is not a whole number from 0');
      }
      // One row more than a page tells whether there is another.
      const rows = statements.changes.all(after, pageSize + 1);
      const versions = rows.slice(0, pageSize).map(toHeader);
      const documents = new Map(
        versions.map(({ kind, docId }) => [JSON.stringify([kind, docId]), { kind, docId }]),
      );
      return {
        epoch: readEpoch(db),
        versions,
        documents: [...documents.values()].map(({ kind, docId }) => headsOf(kind, docId)),
        next: versions.at(-1)?.seq ?? after,
        more: rows.length > pageSize,
      };
    },

    async version(versionId): Promise<VersionReply> {
      const row = statements.whole.get(versionId);
      if (row === undefined) throw new SyncRefusedError('not_found', 'no such version');
      return { epoch: readEpoch(db), version: toVersion(row), stamp: toStamp(row) };
    },

    async documents(): Promise<DocumentsReply> {
      return { epoch: readEpoch(db), documents: groupHeads(statements.allHeads.all()) };
    },
  };
}

// Fixed texts: the checker's own message can name a key of the body.
const REFUSALS = {
  bad_request: 'the version has the wrong shape',
  hash_mismatch: 'the contents do not match a hash',
} as const;

function prepareStatements(db: DatabaseSync) {
  return {
    lastSeq: db.prepare('SELECT coalesce(max(seq), 0) AS seq FROM versions'),
    rank: db.prepare('SELECT rank FROM versions WHERE version_id = ? AND kind = ? AND doc_id = ?'),
    insert: db.prepare(`INSERT INTO versions (seq, version_id, kind, doc_id, schema, body_hash,
      parent_a, parent_b, rank, device_id, received_at, content)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    header: db.prepare(`SELECT ${HEADER_COLUMNS} FROM versions AS v WHERE v.version_id = ?`),
    whole: db.prepare('SELECT * FROM versions WHERE version_id = ?'),
    changes: db.prepare(
      `SELECT ${HEADER_COLUMNS} FROM versions AS v WHERE v.seq > ? ORDER BY v.seq LIMIT ?`,
    ),
    heads: db.prepare(
      `SELECT ${HEADER_COLUMNS} FROM versions AS v WHERE v.kind = ? AND v.doc_id = ? AND ${IS_HEAD}`,
    ),
    allHeads: db.prepare(
      `SELECT ${HEADER_COLUMNS} FROM versions AS v WHERE ${IS_HEAD} ORDER BY v.kind, v.doc_id`,
    ),
  };
}

/** Rows sorted by document, as one entry a document. */
function groupHeads(rows: readonly Row[]): DocumentHeads[] {
  const documents: { kind: string; docId: string; heads: VersionHeader[] }[] = [];
  for (const head of rows.map(toHeader)) {
    const last = documents.at(-1);
    if (last?.kind === head.kind && last.docId === head.docId) last.heads.push(head);
    else documents.push({ kind: head.kind, docId: head.docId, heads: [head] });
  }
  for (const { heads } of documents) heads.sort(compareByRank);
  return documents;
}

const pack = ({ body, notes }: DocumentVersion): Uint8Array =>
  deflateSync(canonicalJson({ body, notes }));

function toVersion(row: Row): DocumentVersion {
  const text = inflateSync(row['content'] as Uint8Array).toString('utf8');
  const { body, notes } = JSON.parse(text) as Pick<DocumentVersion, 'body' | 'notes'>;
  return { ...toIdentity(row), body, notes };
}

function toIdentity(row: Row): Omit<DocumentVersion, 'body' | 'notes'> {
  return {
    kind: String(row['kind']),
    docId: String(row['doc_id']),
    schema: Number(row['schema']),
    bodyHash: String(row['body_hash']),
    parents: [row['parent_a'], row['parent_b']].filter((id) => typeof id === 'string'),
    versionId: String(row['version_id']),
  };
}

function toStamp(row: Row): ServerStamp {
  return {
    seq: Number(row['seq']),
    rank: Number(row['rank']),
    deviceId: String(row['device_id']),
    receivedAt: String(row['received_at']),
  };
}

const toHeader = (row: Row): VersionHeader => ({ ...toIdentity(row), ...toStamp(row) });
