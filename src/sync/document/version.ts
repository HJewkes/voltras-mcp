// The envelope every synced document travels in (VW-1304).
//
// A version is immutable and names itself: `versionId` is a hash of what it holds and what it was
// made from. So a repeated push is harmless, and two devices that do the same merge make the same
// version. Three ways in, one per job:
//
//   sealVersion    a device that built or merged a body makes a version from it
//   verifyVersion  the server checks one it was sent, without understanding the body
//   openVersion    a device reads one it pulled, upgrading an older body
//
// Nothing here touches Node, SQLite or a clock. The hash is passed in.

import {
  CanonicalJsonError,
  canonicalJson,
  compareText,
  isPlainObject,
  type JsonObject,
  type JsonValue,
} from './canonical-json.js';
import { upgradeBody, type UpgradeStep } from './upgrade.js';

/**
 * SHA-256 of the text's UTF-8 bytes, as 64 lower-case hex digits. May be synchronous or not, since
 * hosts differ. Hash before opening a database transaction: a transaction cannot wait for it.
 */
export type Sha256 = (text: string) => string | Promise<string>;

/**
 * One place where a merge had to choose. Columns that move together share one note.
 *
 * Notes are for showing to the lifter. They are not part of `versionId`, and both values can also
 * be read from the two parent versions.
 */
export interface MergeNote {
  /** Where: the part, then the row's key. `['session']`, `['sets', setId]`. */
  readonly at: readonly string[];
  /**
   * The values now in the body, by field name. When a whole row was at stake, as in an edit that
   * beat a delete, use the one field `deleted`.
   */
  readonly used: JsonObject;
  /** The values that lost, under the same field names as `used`. */
  readonly kept: JsonObject;
  /** The parent version the kept values came from. */
  readonly keptFrom: string;
}

/**
 * One version of one document, exactly as sent and stored.
 *
 * `body` is `unknown` on purpose: it may have been written by an older or a newer build. Only
 * `openVersion` turns it into a typed body. Never cast it.
 */
export interface DocumentVersion {
  /** `workout`, later `plan` and others. Text, because a server passes on kinds it does not know. */
  readonly kind: string;
  /** Which document. For a workout, the session id. Unique within its kind only. */
  readonly docId: string;
  /**
   * The schema number the body was written in, from 1. Counts changes to the document's contents
   * and is unrelated to the store's schema version. `versionId` covers it, so a body given another
   * number fails `verifyVersion` instead of being upgraded twice.
   */
  readonly schema: number;
  readonly body: unknown;
  /** SHA-256 of the body's canonical JSON. Equal hashes mean equal contents. */
  readonly bodyHash: string;
  /**
   * The version ids this was made from, sorted and distinct: none for a first version, one for an
   * edit, two for a merge. The order says nothing about which side won.
   */
  readonly parents: readonly string[];
  /** SHA-256 over `kind`, `docId`, `schema`, `parents` and `bodyHash`. */
  readonly versionId: string;
  /** What a merge had to choose between. Empty unless there are two parents. */
  readonly notes: readonly MergeNote[];
}

/** A version made or opened by this build, so its body is typed and checked. */
export interface TypedVersion<Body> extends DocumentVersion {
  readonly body: Body;
}

/** What one kind of document must supply. `WORKOUT_DOCUMENT` is the first. */
export interface DocumentType<Body> {
  readonly kind: string;
  /** The schema number this build writes, and the newest it can read. */
  readonly schema: number;
  /** One step for every schema number below `schema`. */
  readonly upgrades: readonly UpgradeStep[];
  /** Puts rows in their one agreed order, so that order never changes the hash. Drops nothing. */
  readonly arrange: (body: Body) => Body;
  /**
   * Everything wrong with a body of the current schema; empty when it is good. Names places, never
   * values. Must not throw, whatever it is given.
   */
  readonly problems: (body: unknown) => readonly string[];
}

export interface VersionInput<Body> {
  readonly docId: string;
  readonly body: Body;
  /** Version ids this was made from, in any order. */
  readonly parents: readonly string[];
  /** Only with two parents. */
  readonly notes?: readonly MergeNote[];
}

/** Thrown by `sealVersion`. Names places, never values. */
export class InvalidDocumentError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`the document cannot be sealed: ${problems.join('; ')}`);
    this.name = 'InvalidDocumentError';
  }
}

/**
 * Makes a version from a body of the current schema. Arranges the rows first, so a caller need not.
 *
 * @throws {InvalidDocumentError} when the body, parents or notes break a rule.
 * @throws {CanonicalJsonError} when a value cannot be carried exactly.
 */
export async function sealVersion<Body>(
  type: DocumentType<Body>,
  input: VersionInput<Body>,
  sha256: Sha256,
): Promise<TypedVersion<Body>> {
  const body = type.arrange(input.body);
  const bodyProblems = type.problems(body);
  if (bodyProblems.length > 0) throw new InvalidDocumentError(bodyProblems);
  const unsigned = {
    kind: type.kind,
    docId: input.docId,
    schema: type.schema,
    body,
    bodyHash: await hashBody(body, sha256),
    parents: [...input.parents].sort(compareText),
    notes: input.notes ?? [],
  };
  const version = { ...unsigned, versionId: await hashVersionId(unsigned, sha256) };
  const problems = envelopeProblems(version);
  if (problems.length > 0) throw new InvalidDocumentError(problems);
  return version;
}

/** The hash `bodyHash` holds. Compare it with the last agreed hash to learn if a mark is real. */
export async function hashBody(body: unknown, sha256: Sha256): Promise<string> {
  return sha256(canonicalJson(body));
}

/** The hash `versionId` holds. `parents` may be in any order. */
export async function hashVersionId(
  version: Pick<DocumentVersion, 'kind' | 'docId' | 'schema' | 'parents' | 'bodyHash'>,
  sha256: Sha256,
): Promise<string> {
  const { kind, docId, schema, bodyHash } = version;
  const parents = [...version.parents].sort(compareText);
  return sha256(canonicalJson({ kind, docId, schema, parents, bodyHash }));
}

export type VerifyResult =
  | { readonly ok: true; readonly version: DocumentVersion }
  | {
      readonly ok: false;
      readonly reason: 'malformed' | 'hash_mismatch';
      readonly problems: readonly string[];
    };

/**
 * Checks an envelope from outside: its shape, then both hashes worked out again. Knows nothing
 * about the body, so it accepts any kind and any schema number. An unknown parent is not a fault.
 */
export async function verifyVersion(value: unknown, sha256: Sha256): Promise<VerifyResult> {
  const problems = envelopeProblems(value);
  if (problems.length > 0) return { ok: false, reason: 'malformed', problems };
  const version = value as DocumentVersion;
  try {
    if ((await hashBody(version.body, sha256)) !== version.bodyHash) return mismatch('bodyHash');
    if ((await hashVersionId(version, sha256)) !== version.versionId) return mismatch('versionId');
  } catch (error) {
    if (!(error instanceof CanonicalJsonError)) throw error;
    return { ok: false, reason: 'malformed', problems: [error.message] };
  }
  return { ok: true, version };
}

/**
 * Why a pulled version could not be opened. Park it with this reason; never drop it.
 *
 * - `malformed`, `hash_mismatch`: damaged on the way or at rest.
 * - `unknown_kind`: not the kind asked for.
 * - `newer_schema`: written by a newer build. Opens after an update.
 * - `invalid_body`: an upgrade step failed, or the contents break the kind's rules.
 */
export type OpenFailure =
  | 'malformed'
  | 'hash_mismatch'
  | 'unknown_kind'
  | 'newer_schema'
  | 'invalid_body';

export type OpenResult<Body> =
  | {
      readonly ok: true;
      /**
       * A body of the CURRENT schema. When `upgraded`, its hash is no longer the version's
       * `bodyHash`, so do not compare the two.
       */
      readonly body: Body;
      readonly upgraded: boolean;
    }
  | {
      readonly ok: false;
      readonly reason: OpenFailure;
      readonly problems: readonly string[];
    };

/** Verifies a pulled version, upgrades an older body step by step, and checks the result. */
export async function openVersion<Body>(
  type: DocumentType<Body>,
  value: unknown,
  sha256: Sha256,
): Promise<OpenResult<Body>> {
  const verified = await verifyVersion(value, sha256);
  if (!verified.ok) return verified;
  const { kind, schema, body } = verified.version;
  if (kind !== type.kind) return closed('unknown_kind', `kind is not ${type.kind}`);
  if (schema > type.schema) {
    return closed('newer_schema', `schema ${schema} is newer than ${type.schema}`);
  }
  let current: JsonObject;
  try {
    current = upgradeBody(body as JsonObject, schema, type.schema, type.upgrades);
  } catch {
    // The step's own message could quote the contents, so it is not passed on.
    return closed('invalid_body', `upgrading from schema ${schema} failed`);
  }
  const problems = type.problems(current);
  if (problems.length > 0) return { ok: false, reason: 'invalid_body', problems };
  return { ok: true, body: current as unknown as Body, upgraded: schema < type.schema };
}

const HASH = /^[0-9a-f]{64}$/;
const ENVELOPE_KEYS = [
  'body',
  'bodyHash',
  'docId',
  'kind',
  'notes',
  'parents',
  'schema',
  'versionId',
];

const isHash = (value: unknown): value is string => typeof value === 'string' && HASH.test(value);
const isName = (value: unknown): value is string => typeof value === 'string' && value !== '';

function envelopeProblems(value: unknown): string[] {
  if (!isPlainObject(value)) return ['the version is not an object'];
  const keys = Object.keys(value).sort(compareText);
  if (keys.join() !== ENVELOPE_KEYS.join()) return ['the version has missing or unknown fields'];
  const problems: string[] = [];
  const need = (ok: boolean, problem: string): void => void (ok || problems.push(problem));
  need(isName(value['kind']), 'kind is not a name');
  need(isName(value['docId']), 'docId is not a name');
  need(
    Number.isSafeInteger(value['schema']) && Number(value['schema']) >= 1,
    'schema is not 1 or more',
  );
  need(isPlainObject(value['body']), 'body is not an object');
  need(isHash(value['bodyHash']), 'bodyHash is not a hash');
  need(isHash(value['versionId']), 'versionId is not a hash');
  return [...problems, ...lineageProblems(value['parents'], value['notes'])];
}

function lineageProblems(parents: unknown, notes: unknown): string[] {
  if (!Array.isArray(parents) || !parents.every(isHash)) return ['parents are not version ids'];
  const problems: string[] = [];
  if (parents.length > 2) problems.push('there are more than two parents');
  if (parents.some((id, i) => i > 0 && compareText(parents[i - 1]!, id) >= 0)) {
    problems.push('parents are not sorted and distinct');
  }
  if (!Array.isArray(notes)) return [...problems, 'notes are not a list'];
  if (notes.length > 0 && parents.length !== 2) problems.push('only a merge has notes');
  notes.forEach((note: unknown, i) => {
    if (!isMergeNote(note, parents)) problems.push(`notes[${i}] is not a merge note`);
  });
  return problems;
}

function isMergeNote(note: unknown, parents: readonly string[]): boolean {
  if (!isPlainObject(note)) return false;
  const { at, used, kept, keptFrom, ...rest } = note;
  if (Object.keys(rest).length > 0) return false;
  if (!Array.isArray(at) || at.length === 0 || !at.every(isName)) return false;
  if (!isPlainObject(used) || !isPlainObject(kept)) return false;
  const fields = (side: JsonObject | Record<string, unknown>): string =>
    JSON.stringify(Object.keys(side).sort(compareText));
  if (fields(used) !== fields(kept)) return false;
  return typeof keptFrom === 'string' && parents.includes(keptFrom) && isCarriable(note);
}

function isCarriable(value: unknown): value is JsonValue {
  try {
    canonicalJson(value);
    return true;
  } catch {
    return false;
  }
}

const mismatch = (field: string): VerifyResult => ({
  ok: false,
  reason: 'hash_mismatch',
  problems: [`${field} does not match the contents`],
});

const closed = (
  reason: OpenFailure,
  problem: string,
): { ok: false; reason: OpenFailure; problems: string[] } => ({
  ok: false,
  reason,
  problems: [problem],
});
