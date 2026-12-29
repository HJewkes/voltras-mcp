import { describe, it, expect } from 'vitest';
import { openAsNewDocument } from '../../../scripts/lib/open-route.mjs';

const ORIGIN = 'http://127.0.0.1:4000';

/**
 * A page that keeps Chromium's rule: a `goto` to the open URL loads a new
 * document, and one that changes only the hash stays in the document it has.
 */
function fakePage(startUrl: string) {
  let url = startUrl;
  let documentId = 0;
  const withoutHash = (value: string): string => value.split('#')[0] ?? '';
  return {
    url: () => url,
    documentId: () => documentId,
    goto: async (next: string): Promise<void> => {
      const hashOnly = next !== url && next.includes('#') && withoutHash(next) === withoutHash(url);
      if (!hashOnly) documentId += 1;
      url = next;
    },
  };
}

describe('opening a capture shot', () => {
  it.each([
    ['another hash route on the same server', `${ORIGIN}/app#/summary`, `${ORIGIN}/app#/plan`],
    ['a hash route after the bare page', `${ORIGIN}/app`, `${ORIGIN}/app#/checkin`],
    ['the route that is already open', `${ORIGIN}/app#/goals`, `${ORIGIN}/app#/goals`],
  ])('loads a new document for %s', async (_case, from, to) => {
    const page = fakePage(from);
    const before = page.documentId();

    await openAsNewDocument(page, to);

    expect(page.url()).toBe(to);
    expect(page.documentId()).toBeGreaterThan(before);
  });
});
