// What a device remembers about syncing one kind of document (VW-1304): marks, agreed versions, the
// version being sent, parked documents and the place in the server's feed. Call it in a transaction.

import { type SqlDriver } from '../../store/driver.js';
import { type DocumentVersion, type MergeNote } from '../document/version.js';
import {
  type AgreedVersion,
  type LocalDocument,
  type OpenQuestion,
  type ParkedDocument,
  type ParkReason,
} from '../engine/ports.js';
import { type DocumentHeads } from '../protocol.js';

type Tracking = Pick<LocalDocument<unknown>, 'changes' | 'agreed' | 'sending'>;

export function readPosition(
  db: SqlDriver,
  kind: string,
): { epoch: string | null; position: number } {
  const row = db
    .prepare(
      'SELECT server_epoch AS epoch, pull_position AS position FROM sync_state WHERE kind = ?',
    )
    .get(kind) as { epoch: string | null; position: number } | undefined;
  return row === undefined ? { epoch: null, position: 0 } : { ...row };
}

export function savePosition(db: SqlDriver, kind: string, position: number): void {
  db.prepare(
    `INSERT INTO sync_state (kind, pull_position) VALUES (?, ?)
     ON CONFLICT (kind) DO UPDATE SET pull_position = excluded.pull_position`,
  ).run(kind, position);
}

/** Saves the epoch and forgets everything that was true of the server before, for this kind. */
export function startEpoch(db: SqlDriver, kind: string, epoch: string): void {
  db.prepare(
    `INSERT INTO sync_state (kind, server_epoch, pull_position) VALUES (?, ?, 0)
     ON CONFLICT (kind) DO UPDATE SET server_epoch = excluded.server_epoch, pull_position = 0`,
  ).run(kind, epoch);
  for (const table of ['sync_docs', 'sync_sending', 'sync_parked']) {
    db.prepare(`DELETE FROM ${table} WHERE kind = ?`).run(kind);
  }
}

export function readTracking(db: SqlDriver, kind: string, docId: string): Tracking {
  const one = <Row>(sql: string): Row | undefined =>
    db.prepare(`${sql} WHERE kind = ? AND doc_id = ?`).get(kind, docId) as Row | undefined;
  const agreed = one<AgreedVersion>(
    'SELECT version_id AS versionId, body_hash AS bodyHash FROM sync_docs',
  );
  const sending = one<{ json: string }>('SELECT version_json AS json FROM sync_sending');
  return {
    changes: one<{ changes: number }>('SELECT changes FROM sync_marks')?.changes ?? null,
    agreed: agreed === undefined ? null : { ...agreed },
    sending: sending === undefined ? null : (JSON.parse(sending.json) as DocumentVersion),
  };
}

export const markedDocuments = (db: SqlDriver, kind: string): string[] =>
  (
    db.prepare('SELECT doc_id AS id FROM sync_marks WHERE kind = ? ORDER BY rowid').all(kind) as {
      id: string;
    }[]
  ).map(({ id }) => id);

export function mark(db: SqlDriver, kind: string, docId: string): void {
  db.prepare(
    `INSERT INTO sync_marks (kind, doc_id, changes) VALUES (?, ?, 1)
     ON CONFLICT (kind, doc_id) DO UPDATE SET changes = changes + 1`,
  ).run(kind, docId);
}

/** Clears the mark only if nothing changed since its counter read `changes`. */
export function clearMark(db: SqlDriver, kind: string, docId: string, changes: number): void {
  db.prepare('DELETE FROM sync_marks WHERE kind = ? AND doc_id = ? AND changes = ?').run(
    kind,
    docId,
    changes,
  );
}

/** Runs `work`, then puts every mark back as it was: writing what was pulled is no edit. */
export function withoutMarking<T>(db: SqlDriver, work: () => T): T {
  const before = db
    .prepare('SELECT kind, doc_id AS docId, changes FROM sync_marks ORDER BY rowid')
    .all() as { kind: string; docId: string; changes: number }[];
  const result = work();
  db.exec('DELETE FROM sync_marks');
  const insert = db.prepare('INSERT INTO sync_marks (kind, doc_id, changes) VALUES (?, ?, ?)');
  for (const { kind, docId, changes } of before) insert.run(kind, docId, changes);
  return result;
}

export function saveAgreed(
  db: SqlDriver,
  kind: string,
  docId: string,
  { versionId, bodyHash }: AgreedVersion,
): void {
  db.prepare(
    `INSERT INTO sync_docs (kind, doc_id, version_id, body_hash) VALUES (?, ?, ?, ?)
     ON CONFLICT (kind, doc_id) DO UPDATE SET
       version_id = excluded.version_id, body_hash = excluded.body_hash`,
  ).run(kind, docId, versionId, bodyHash);
}

export function saveSending(
  db: SqlDriver,
  kind: string,
  docId: string,
  version: DocumentVersion | null,
): void {
  db.prepare('DELETE FROM sync_sending WHERE kind = ? AND doc_id = ?').run(kind, docId);
  if (version === null) return;
  db.prepare('INSERT INTO sync_sending (kind, doc_id, version_json) VALUES (?, ?, ?)').run(
    kind,
    docId,
    JSON.stringify(version),
  );
}

/** Marks the document and forgets that any version of it was sent. */
export function forgetSent(db: SqlDriver, kind: string, docId: string): void {
  db.prepare('DELETE FROM sync_docs WHERE kind = ? AND doc_id = ?').run(kind, docId);
  saveSending(db, kind, docId, null);
  mark(db, kind, docId);
}

/** Keeps the notes of earlier merges, and whether a note was seen. */
export function saveNotes(
  db: SqlDriver,
  kind: string,
  docId: string,
  versionId: string,
  notes: readonly MergeNote[],
): void {
  const insert = db.prepare(
    `INSERT INTO sync_notes (version_id, note_index, kind, doc_id, note_json)
     VALUES (?, ?, ?, ?, ?) ON CONFLICT (version_id, note_index) DO NOTHING`,
  );
  notes.forEach((note, index) => insert.run(versionId, index, kind, docId, JSON.stringify(note)));
}

/** Replaces the whole entry, its question included. */
export function park(
  db: SqlDriver,
  { kind, docId, heads, reason, question }: ParkedDocument,
): void {
  db.prepare(
    `INSERT INTO sync_parked (kind, doc_id, heads_json, reason, question_json)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (kind, doc_id) DO UPDATE SET
       heads_json = excluded.heads_json, reason = excluded.reason,
       question_json = excluded.question_json`,
  ).run(
    kind,
    docId,
    JSON.stringify(heads),
    reason,
    question === null ? null : JSON.stringify(question),
  );
}

export function unpark(db: SqlDriver, kind: string, docId: string): void {
  db.prepare('DELETE FROM sync_parked WHERE kind = ? AND doc_id = ?').run(kind, docId);
}

interface ParkedRow {
  readonly kind: string;
  readonly docId: string;
  readonly heads: string;
  readonly reason: ParkReason;
  readonly question: string | null;
}

export const parkedDocuments = (db: SqlDriver): ParkedDocument[] =>
  (
    db
      .prepare(
        `SELECT kind, doc_id AS docId, heads_json AS heads, reason, question_json AS question
           FROM sync_parked ORDER BY rowid`,
      )
      .all() as unknown as ParkedRow[]
  ).map(({ question, heads, ...row }) => ({
    ...row,
    heads: JSON.parse(heads) as DocumentHeads['heads'],
    question: question === null ? null : (JSON.parse(question) as OpenQuestion),
  }));
