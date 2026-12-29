// How an anchored citation reaches the reader, and how an old numbered one is
// converted (VW-1154). Rendering goes through VitePress's own markdown
// renderer, because what counts as a hidden comment is its decision.
import { createMarkdownRenderer } from 'vitepress';
import { beforeAll, describe, expect, it } from 'vitest';

import { citationLines } from '../../../scripts/lib/citation-anchors.mjs';
import { convertCitations } from '../../../scripts/lib/convert-citations.mjs';

const FILES: Record<string, string[]> = {
  'src/a.ts': ['// LIMIT is a cap', 'export const LIMIT = 3;', 'retry(LIMIT);', 'done();'],
};
const readLines = (path: string): string[] | null => FILES[path] ?? null;

describe('citationLines', () => {
  let render: (text: string) => string;

  beforeAll(async () => {
    const md = await createMarkdownRenderer('.', {
      config: (instance) => void instance.use(citationLines, { readLines }),
    });
    render = (text) => md.render(text);
  });

  it('shows the reader the line the anchor is on', () => {
    expect(render('(`src/a.ts`<!-- anchor: export const LIMIT -->)')).toContain('src/a.ts:2<');
  });

  it('adds the line inside a table cell', () => {
    const table = '| a |\n| - |\n| `src/a.ts`<!-- anchor: done() --> |\n';
    expect(render(table)).toContain('src/a.ts:4<');
  });

  it.each([
    ['is on several lines', '`src/a.ts`<!-- anchor: LIMIT -->'],
    ['is on no line', '`src/a.ts`<!-- anchor: GONE -->'],
    ['cites a file that does not exist', '`src/b.ts`<!-- anchor: LIMIT -->'],
  ])('shows the bare path when the anchor %s', (_case, text) => {
    expect(render(text)).not.toMatch(/src\/[ab]\.ts:/);
  });

  it('leaves a code span with no anchor alone', () => {
    expect(render('`src/a.ts`')).toContain('src/a.ts<');
  });
});

describe('convertCitations', () => {
  const convert = (text: string) =>
    convertCitations(text, new Set(['src']), (path: string) => readLines(path) ?? []);

  it('drops the number and keeps an anchor that is already unique', () => {
    const result = convert('see (`src/a.ts:4`<!-- anchor: done() -->).');
    expect(result.text).toBe('see (`src/a.ts`<!-- anchor: done() -->).');
    expect(result.kept).toBe(1);
  });

  it('uses the cited range to replace an ambiguous anchor with its whole line', () => {
    const result = convert('`src/a.ts:2-3`<!-- anchor: LIMIT -->');
    expect(result.text).toBe('`src/a.ts`<!-- anchor: export const LIMIT = 3; -->');
    expect(result.narrowed).toHaveLength(1);
  });

  it.each([
    ['the cited lines no longer hold the anchor', '`src/a.ts:4`<!-- anchor: LIMIT -->'],
    ['there is no anchor', '`src/a.ts:4`'],
  ])('leaves the citation and reports it when %s', (_case, text) => {
    const result = convert(text);
    expect(result.text).toBe(text);
    expect(result.unresolved).toHaveLength(1);
  });

  it('changes nothing on a second run', () => {
    const once = convert('`src/a.ts:2-3`<!-- anchor: LIMIT -->').text;
    expect(convert(once)).toMatchObject({ text: once, kept: 0, narrowed: [], unresolved: [] });
  });
});
