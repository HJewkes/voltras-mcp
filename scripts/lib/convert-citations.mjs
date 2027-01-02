// The rule behind scripts/anchor-citations.mjs, kept free of the filesystem.

import { anchorLines, isHiddenAnchor } from './citation-anchors.mjs';
import { extractPathCitations } from './docs-checks.mjs';

/** The anchor to commit, or null when the old number and anchor do not settle on one line. */
function uniqueAnchor(citation, source) {
  if (citation.anchor === undefined) return null;
  const matches = anchorLines(source, citation.anchor);
  const cited = matches.filter((line) =>
    citation.ranges.some(([first, last]) => line >= first && line <= last),
  );
  if (cited.length === 0) return null;
  if (matches.length === 1 && isHiddenAnchor(citation.anchor)) return citation.anchor;
  const candidates = cited.map((line) => source[line - 1].trim());
  return (
    candidates.find((text) => isHiddenAnchor(text) && anchorLines(source, text).length === 1) ??
    null
  );
}

/** `text` with every citation that carries a line number converted, and what happened to each. */
export function convertCitations(text, repoRoots, readLines) {
  const lines = text.split('\n');
  const result = { kept: 0, narrowed: [], unresolved: [] };
  for (const citation of extractPathCitations(text, repoRoots)) {
    if (citation.lines.length === 0) continue;
    const numbers = citation.ranges.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(',');
    const where = `${citation.line}  ${citation.path}:${numbers}`;
    const anchor = uniqueAnchor(citation, readLines(citation.path));
    if (anchor === null) {
      result.unresolved.push(`${where}  "${citation.anchor ?? 'no anchor'}"`);
      continue;
    }
    const comment = (value) => `\`<!-- anchor: ${value} -->`;
    lines[citation.line - 1] = lines[citation.line - 1].replace(
      `${citation.path}:${numbers}${comment(citation.anchor)}`,
      () => `${citation.path}${comment(anchor)}`,
    );
    if (anchor === citation.anchor) result.kept += 1;
    else result.narrowed.push(`${where}  "${citation.anchor}" -> "${anchor}"`);
  }
  return { text: lines.join('\n'), ...result };
}
