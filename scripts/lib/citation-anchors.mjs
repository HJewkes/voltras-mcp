// How a docs page cites a place in the code (VW-925, VW-1154): the path, then
// an anchor, a piece of text that is on exactly one line of that file.
//
//     (`src/schemas/isometric.ts`<!-- anchor: DEFAULT_DURATION_MS = -->)
//
// No line number is committed, so an edit that only moves code needs no docs
// edit. `npm run docs:check` fails unless the anchor names exactly one line, and
// the site build adds that line's number to what the reader sees.

/** Matched against the text directly after a cited path, so an anchor travels with its citation. */
export const ANCHOR_AFTER_CITATION = /^`?<!-- anchor: (.+?) -->/;
export const ANCHOR_COMMENT = /<!-- anchor: .+? -->/g;
const ANCHOR_TOKEN = /^<!-- anchor: (.+?) -->$/;

/** An HTML comment ends its hiding at a double hyphen: the page would print the anchor as text. */
export function isHiddenAnchor(anchor) {
  return !anchor.includes('--');
}

/** The 1-based lines of `source` (an array of lines) that contain `anchor`. */
export function anchorLines(source, anchor) {
  return source.flatMap((line, index) => (line.includes(anchor) ? [index + 1] : []));
}

/**
 * A markdown-it plugin that renders an anchored citation as `path:line`.
 * `readLines(path)` returns the cited file's lines, or null when there is no
 * such file. An anchor that does not name exactly one line leaves the path as
 * written: `docs:check` reports it, and the page never shows a guess.
 */
export function citationLines(md, { readLines }) {
  md.core.ruler.push('citation-lines', (state) => {
    for (const { children } of state.tokens) {
      for (const [index, token] of (children ?? []).entries()) {
        if (token.type !== 'code_inline') continue;
        const next = children[index + 1];
        const anchor = next?.type === 'html_inline' && ANCHOR_TOKEN.exec(next.content)?.[1];
        if (!anchor) continue;
        const lines = anchorLines(readLines(token.content) ?? [], anchor);
        if (lines.length === 1) token.content += `:${lines[0]}`;
      }
    }
  });
}
