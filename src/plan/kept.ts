// What the lifter chose in the app that no table has a column for (VW-1298): today's own changes,
// the answers in Build a block, the draft open there, and which rollover the next block shows.
//
// Each is an `advisory_decisions` row with a code of its own, as a weekly review's answers are. A
// row is added for each choice and none is changed, so two devices that both answer keep both.

import {
  LOCAL_USER_ID,
  type ListAdvisoryDecisionsFilter,
  type SessionStore,
} from '../store/types.js';

export type KeptCode = 'app_today' | 'app_build_answers' | 'app_draft' | 'app_next_block';

type ReadStore = Pick<SessionStore, 'listAdvisoryDecisions'>;
type KeptStore = ReadStore & Pick<SessionStore, 'putAdvisoryDecision'>;

/** Raised when the shape of what is kept changes, so that an older row can be told apart. */
const FORMAT = 'app-1';

type Issued = Pick<ListAdvisoryDecisionsFilter, 'issuedFrom' | 'issuedBefore'>;

interface Numbered<T> {
  readonly n: number;
  readonly kept: T;
}

async function readRows<T>(
  store: ReadStore,
  code: KeptCode,
  issued: Issued = {},
): Promise<Numbered<T>[]> {
  const rows = await store.listAdvisoryDecisions(LOCAL_USER_ID, { code, ...issued });
  return rows
    .filter(({ algorithmVersion }) => algorithmVersion === FORMAT)
    .map(({ inputs }) => inputs as unknown as Numbered<T>)
    .reverse()
    .sort((a, b) => a.n - b.n);
}

/** Oldest first. */
export const readKept = async <T>(
  store: ReadStore,
  code: KeptCode,
  issued?: Issued,
): Promise<T[]> => (await readRows<T>(store, code, issued)).map(({ kept }) => kept);

export async function keep<T>(
  store: KeptStore,
  code: KeptCode,
  kept: T,
  nowIso: string,
): Promise<void> {
  // Two taps can land in one millisecond, so the clock alone does not say which came last.
  const n = ((await readRows<T>(store, code)).at(-1)?.n ?? 0) + 1;
  await store.putAdvisoryDecision({
    userId: LOCAL_USER_ID,
    code,
    issuedAt: nowIso,
    inputs: { n, kept },
    thresholds: {},
    algorithmVersion: FORMAT,
    verdict: 'chosen',
  });
}
