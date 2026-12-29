// How a capture shot opens its route (VW-1187).

/**
 * Open `url` as a new document, whatever the page showed before. The dashboard
 * routes on the hash, so a plain `goto` between two shots stays in the same
 * document: the header drawn for the last shot, at the last viewport, is
 * repainted in part, and its antialiased edges depend on when Chromium does it.
 *
 * `domcontentloaded`, NOT `networkidle`: the live page holds `/api/stream` (SSE)
 * open for as long as it is mounted, so a busy stream can keep bytes flowing past
 * `networkidle`'s quiet window and time the goto out. The caller's state and text
 * waits are the real gates.
 */
export async function openAsNewDocument(page, url) {
  await page.goto('about:blank');
  await page.goto(url, { waitUntil: 'domcontentloaded' });
}
