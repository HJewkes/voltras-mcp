#!/usr/bin/env node
// Rewrites `path:NNN`<!-- anchor: text --> citations under site/ to the
// committed form, the path and an anchor with no line number (VW-1154).
//
// The old number is used once, to pick which match was meant when the anchor is
// on several lines: the first match inside the cited range wins, and its whole
// line becomes the anchor when that is unique. Anything else is left as it is
// and reported, to be fixed by hand.
//
// Usage: node scripts/anchor-citations.mjs

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { convertCitations } from './lib/convert-citations.mjs';
import { collectMarkdown } from './lib/docs-pages.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoots = new Set(readdirSync(REPO_ROOT));

function readLines(path) {
  const full = join(REPO_ROOT, path);
  return existsSync(full) ? readFileSync(full, 'utf8').split('\n') : [];
}

const totals = { kept: 0, narrowed: 0, unresolved: 0 };
for (const file of collectMarkdown(join(REPO_ROOT, 'site'))) {
  const before = readFileSync(file, 'utf8');
  const { text, kept, narrowed, unresolved } = convertCitations(before, repoRoots, readLines);
  if (text !== before) writeFileSync(file, text);
  totals.kept += kept;
  totals.narrowed += narrowed.length;
  totals.unresolved += unresolved.length;
  const page = relative(REPO_ROOT, file);
  for (const entry of narrowed) console.warn(`${page}:${entry}`);
  for (const entry of unresolved) console.error(`${page}:${entry}  FIX BY HAND`);
}
console.warn(
  `${totals.kept} anchors kept, ${totals.narrowed} made unique, ${totals.unresolved} to fix by hand`,
);
if (totals.unresolved > 0) process.exitCode = 1;
