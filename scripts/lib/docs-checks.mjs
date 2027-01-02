// Pure rules behind `npm run docs:check` (scripts/check-docs.mjs).
//
// The site's hard constraint is that every claim cites a file, a tool name or a
// PR that exists on `main`. A constraint nobody checks is a wish, so these are
// the mechanisable parts of it: a cited path resolves, the anchor recorded
// beside it names exactly one line of that file, a cited tool is registered,
// and no encoded device value appears on a page.
//
// FALSE POSITIVES are what get a guard deleted, so every extractor here is
// deliberately narrow and each exclusion says why. Nothing in this module
// touches the filesystem or git; the caller supplies what exists.

import {
  ANCHOR_AFTER_CITATION,
  ANCHOR_COMMENT,
  anchorLines,
  isHiddenAnchor,
} from './citation-anchors.mjs';

/** Extensions a citation may end in. An unknown one is prose, not a path. */
const CITED_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'mts',
  'json',
  'md',
  'yml',
  'yaml',
  'sh',
  'sql',
  'sqlite',
  'css',
  'html',
  'toml',
  'lock',
]);

/**
 * Build output and installed dependencies. Both are cited legitimately
 * (`dist/bin.js` is the thing a user runs) and neither exists in a clean
 * checkout, so their absence says nothing about the doc.
 */
const GENERATED_ROOTS = new Set(['dist', 'node_modules', 'coverage']);

/** A glob, a placeholder or a truncation: not a claim about one file. */
const NOT_A_LITERAL_PATH = /[*?<>{}…]/;

const URL_SHAPE = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;
const PATH_SHAPE = /(?<![\w~./-])((?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]*)(?::(\d+(?:[-,]\d+)*))?/g;
const TOOL_SHAPE = /(?<![\w./-])[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]+)+(?![\w/*-])/g;

/** Lines of a document, with URLs blanked so their paths are not cited paths. */
function documentLines(text) {
  return text.split('\n').map((line) => line.replace(URL_SHAPE, ' '));
}

/** Document lines without their anchors, which quote code rather than name tools. */
function proseLines(text) {
  return documentLines(text).map((line) => line.replace(ANCHOR_COMMENT, ' '));
}

/** Markdown and sentence punctuation the path shape swallows at the end. */
function trimTrailingPunctuation(token) {
  return token.replace(/[.,:;_-]+$/, '');
}

/**
 * Path-shaped tokens with a repo-relative look: rooted at a real top-level
 * entry, and either a directory (trailing `/`) or a file with a known
 * extension. Everything else — `example.com/docs`, `v1.2/notes`, an exercise
 * name with a slash — is prose that happens to contain a slash.
 *
 * An anchor or a line number is proof enough that a token is a citation, so
 * with one of those a root file (`package.json`) and a file with no extension
 * (`scripts/voltra-pt`) count too.
 */
export function extractPathCitations(text, repoRoots) {
  const citations = [];
  for (const [index, line] of documentLines(text).entries()) {
    for (const match of line.matchAll(PATH_SHAPE)) {
      const raw = match[1];
      const isDirectory = raw.endsWith('/');
      const token = isDirectory ? raw : trimTrailingPunctuation(raw);
      if (NOT_A_LITERAL_PATH.test(token) || token === '') continue;
      // `src/**/*.test.ts` matches as far as `src/`; the glob starts where the
      // match stopped, and a glob is not a citation of its own first segment.
      if (NOT_A_LITERAL_PATH.test(line[match.index + match[0].length] ?? '')) continue;
      const [root] = token.split('/');
      if (!repoRoots.has(root) || GENERATED_ROOTS.has(root)) continue;
      const after = line.slice(match.index + match[0].length);
      const anchor = ANCHOR_AFTER_CITATION.exec(after)?.[1];
      const pinned = match[2] !== undefined || anchor !== undefined;
      if (!pinned && !isDirectory && !looksLikeFile(token)) continue;
      citations.push({
        line: index + 1,
        path: token,
        lines: parseLineSpec(match[2]),
        ranges: parseLineRanges(match[2]),
        anchor,
      });
    }
  }
  return citations;
}

/** A path below the root with a known extension; a bare `README.md` in prose is not a citation. */
function looksLikeFile(token) {
  const extension = token.split('/').at(-1).split('.').at(-1);
  return token.includes('/') && CITED_EXTENSIONS.has(extension.toLowerCase());
}

/** `36` is one line, `5-6` is a range, and `28-45` plus `94` is a list — each reduces to the numbers it names. */
function parseLineSpec(spec) {
  if (spec === undefined) return [];
  return spec.split(/[-,]/).map(Number);
}

/** The same spec as inclusive `[first, last]` pairs: `28-45,94` is `[[28, 45], [94, 94]]`. */
function parseLineRanges(spec) {
  if (spec === undefined) return [];
  return spec.split(',').map((part) => {
    const [first, last = first] = part.split('-').map(Number);
    return [first, last];
  });
}

/**
 * Findings for path and line citations. `resolve` reports what the repo has:
 * `{ kind: 'file' | 'directory' | 'missing', lineCount, source }`, where
 * `source` is a file's lines and is only read for a citation with an anchor.
 * A line number is only judged where one is still allowed, outside `site/`.
 */
export function checkPathCitations(citations, resolve) {
  const findings = [];
  for (const citation of citations) {
    const target = resolve(citation.path);
    if (target.kind === 'missing') {
      findings.push({ ...citation, check: 'path', message: `no such file: ${citation.path}` });
      continue;
    }
    if (target.kind !== 'file' && citation.anchor === undefined) continue;
    const problem = lineRangeProblem(citation, target.lineCount) ?? anchorProblem(citation, target);
    if (problem !== null) findings.push({ ...citation, ...problem });
  }
  return findings;
}

function lineRangeProblem(citation, lineCount) {
  const cited = Math.max(0, ...citation.lines);
  if (cited > lineCount) {
    return {
      check: 'line',
      message: `${citation.path} has ${lineCount} lines; cited line ${cited}`,
    };
  }
  const backwards = citation.ranges.find(([first, last]) => first < 1 || last < first);
  if (backwards === undefined) return null;
  return { check: 'line', message: `${citation.path}: ${backwards.join('-')} is not a line range` };
}

/** An anchor must name one line: none means the code is gone, several means nobody can say which. */
function anchorProblem({ path, anchor }, { source = [] }) {
  if (anchor === undefined) return null;
  if (!isHiddenAnchor(anchor)) {
    return { check: 'anchor', message: `"${anchor}" holds "--", so the page would print it` };
  }
  const lines = anchorLines(source, anchor);
  if (lines.length === 1) return null;
  const message =
    lines.length === 0
      ? `${path} does not contain "${anchor}"`
      : `"${anchor}" is on lines ${lines.join(', ')} of ${path}; use text found on one line`;
  return { check: 'anchor', message };
}

function citedSpec({ path, ranges }) {
  const parts = ranges.map(([first, last]) => (first === last ? first : `${first}-${last}`));
  return `${path}:${parts.join(',')}`;
}

/**
 * Findings for the anchor rule's other two halves: a citation that commits a
 * line number, and an anchor comment no citation owns (one that drifted away
 * from its citation when the sentence was edited). `allowLineNumbers` is for
 * pages outside the site, which may carry a bare number; a number beside an
 * anchor is wrong on any page, because the anchor already says where.
 */
export function checkAnchorPlacement(text, citations, { allowLineNumbers }) {
  const findings = [];
  for (const citation of citations) {
    if (citation.lines.length === 0) continue;
    if (allowLineNumbers && citation.anchor === undefined) continue;
    findings.push({
      line: citation.line,
      check: 'anchor',
      message: `${citedSpec(citation)} commits a line number; cite the path and an anchor`,
    });
  }
  for (const [index, line] of text.split('\n').entries()) {
    const comments = line.match(ANCHOR_COMMENT)?.length ?? 0;
    const owned = citations.filter((citation) => citation.line === index + 1 && citation.anchor);
    if (comments <= owned.length) continue;
    findings.push({
      line: index + 1,
      check: 'anchor',
      message: 'an anchor comment does not directly follow a citation',
    });
  }
  return findings;
}

/**
 * The exclusions check 3 needs, each standing for a real shape in these pages:
 *
 *   - a file name whose stem is a namespace — `server.ts`, `set.json`;
 *   - a truncation, from markdown eating the `*` in `system.lease_*`;
 *   - a PREFIX of a registered name, which is what markdown escaping leaves
 *     behind: `device.set*isokinetic*\*` reaches the reader as `device.set`;
 *   - a FIELD of a registered tool's output — `device.get_state.load_state`;
 *   - a SUFFIX of a registered name, which is how prose shortens inside a row
 *     that already named the namespace: `exercise.create` under `plan.*`.
 *
 * Each one weakens the check a little. They are the price of it surviving: a
 * guard that cries wolf on prose gets deleted, and then nothing is checked.
 */
function isExcludedToolToken(token, registry) {
  if (token.endsWith('_')) return true;
  if (CITED_EXTENSIONS.has(token.split('.').at(-1))) return true;
  for (const name of registry) {
    if (name.startsWith(`${token}.`) || name.startsWith(`${token}_`)) return true;
    if (token.startsWith(`${name}.`)) return true;
    if (name.endsWith(`.${token}`)) return true;
  }
  return false;
}

/**
 * Findings for `namespace.tool_name` tokens. Only namespaces the registry
 * actually has are judged: a dotted token in a namespace that does not exist
 * is somebody else's vocabulary, and guessing at it is how a guard earns its
 * reputation for noise. `known` carries dotted names that are not tools but
 * open with a tool namespace — the `metrics.compute` pipeline ids.
 */
export function checkToolNames(text, registry, known = new Set()) {
  const namespaces = new Set([...registry].map((name) => name.split('.')[0]));
  const findings = [];
  for (const [index, line] of proseLines(text).entries()) {
    for (const match of line.matchAll(TOOL_SHAPE)) {
      const token = match[0];
      if (!namespaces.has(token.split('.')[0])) continue;
      if (registry.has(token) || known.has(token)) continue;
      if (isExcludedToolToken(token, registry)) continue;
      findings.push({ line: index + 1, check: 'tool', message: `no such tool: ${token}` });
    }
  }
  return findings;
}

/**
 * The inverse of check 3, for the coach skill (VW-503): a registered tool the
 * skill never names is a tool the coach cannot reach. `ignored` carries the
 * reviewed exclusions — a name in it is a decision, not a threshold.
 *
 * The parser is the one check 3 uses, so the two halves agree about what
 * counts as naming a tool.
 */
export function checkToolCoverage(texts, registry, ignored) {
  const named = new Set();
  for (const text of texts) {
    for (const line of proseLines(text)) {
      for (const match of line.matchAll(TOOL_SHAPE)) named.add(match[0]);
    }
  }
  return [...registry]
    .filter((name) => !named.has(name) && !ignored.has(name))
    .map((name) => ({ check: 'coverage', message: `no page of the skill names ${name}` }));
}

/** The offset of `index` within `text`, as a 1-based line number. */
function lineOf(text, index) {
  let line = 1;
  for (let cursor = text.indexOf('\n'); cursor !== -1 && cursor < index; ) {
    line += 1;
    cursor = text.indexOf('\n', cursor + 1);
  }
  return line;
}

/**
 * Findings for encoded device values, using the shared guard in
 * `src/docs/protocol-guard.ts` — the same detector the generated capability
 * reference runs, so the two layers cannot disagree about what a value is.
 *
 * Never reports the token: a CI log is as public as the page it refused.
 * `allowed` holds reviewed exceptions as `path:token`.
 */
export function checkProtocolLeakage(text, { path, findEncodedValues, allowed }) {
  const findings = [];
  for (const match of findEncodedValues(text)) {
    if (allowed.has(`${path}:${match.token}`)) continue;
    findings.push({
      line: lineOf(text, match.start),
      check: 'protocol',
      message: `${match.kind} shaped token on a published page`,
    });
  }
  return findings;
}

/** The frontmatter vocabulary every hand-written site page declares (VMCP-07.02). */
export const PAGE_STATUSES = ['available', 'experimental', 'coming-soon'];
const DIATAXIS_KINDS = ['tutorial', 'how-to', 'reference', 'explanation', 'overview'];
const AUDIENCES = ['lifter', 'coach', 'developer'];
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function unquote(value) {
  return value.trim().replace(/^(['"])(.*)\1$/, '$2');
}

function parseScalarOrList(value) {
  if (!/^\[.*\]$/.test(value)) return unquote(value);
  const inner = value.slice(1, -1).trim();
  return inner === '' ? [] : inner.split(',').map(unquote);
}

/**
 * The top-level keys of a page's YAML frontmatter, each with the line it sits
 * on. Deliberately narrow: scalars, inline lists and block lists of scalars,
 * which is all the schema uses. A nested map (the home page's `hero`) is kept
 * as an empty list and never judged. Returns null when there is no block.
 */
export function parseFrontmatter(text) {
  const block = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  if (block === null) return null;
  const fields = new Map();
  let listKey = null;
  for (const [index, line] of block[1].split('\n').entries()) {
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item !== null && listKey !== null) {
      fields.get(listKey).value.push(unquote(item[1]));
      continue;
    }
    const pair = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (pair === null) continue;
    const [, key, raw] = pair;
    listKey = raw.trim() === '' ? key : null;
    fields.set(key, { line: index + 2, value: listKey ? [] : parseScalarOrList(raw.trim()) });
  }
  return fields;
}

function isRealDate(value) {
  const parts = ISO_DATE.exec(value);
  if (parts === null) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

function enumFinding(field, key, allowed) {
  if (field === undefined) return `${key}: missing`;
  if (allowed.includes(field.value)) return null;
  return `${key}: "${field.value}" is not one of ${allowed.join(', ')}`;
}

function audienceFinding(field) {
  if (field === undefined) return 'audience: missing';
  const values = Array.isArray(field.value) ? field.value : [field.value];
  if (values.length === 0) return 'audience: names nobody';
  const unknown = values.filter((value) => !AUDIENCES.includes(value));
  if (unknown.length === 0) return null;
  return `audience: "${unknown.join(', ')}" is not one of ${AUDIENCES.join(', ')}`;
}

function statusFindings(fields) {
  const status = fields.get('status');
  const problem = enumFinding(status, 'status', PAGE_STATUSES);
  if (problem !== null) return [problem];
  const findings = [];
  if (status.value !== 'available' && !fields.get('statusNote')?.value) {
    findings.push(`statusNote: required when status is ${status.value}`);
  }
  if (status.value === 'coming-soon' && !fields.get('tracking')?.value) {
    findings.push('tracking: required when status is coming-soon');
  }
  return findings;
}

function sourcesFindings(field, exists) {
  if (field === undefined) return ['sources: missing'];
  if (!Array.isArray(field.value)) return ['sources: must be a list of repo paths'];
  return field.value
    .filter((path) => !exists(path))
    .map((path) => `sources: no such path: ${path}`);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The latest date a page may claim; one day past UTC today, because an author east of UTC is already there. */
function latestAllowedDate(now) {
  return new Date(now.getTime() + DAY_MS).toISOString().slice(0, 10);
}

/** Null for a real date that is not in the future; otherwise the message for `key`. */
function dateFinding(key, field, now) {
  const value = String(field.value);
  if (!isRealDate(value)) return `${key}: "${field.value}" is not a YYYY-MM-DD date`;
  if (value > latestAllowedDate(now)) return `${key}: "${field.value}" is in the future`;
  return null;
}

function lastVerifiedFinding(field, now) {
  if (field === undefined) return 'lastVerified: missing';
  return dateFinding('lastVerified', field, now);
}

/** Optional: the date every behavioural claim on the page was checked against source, one by one (VW-219). */
function sourcedFinding(field, now) {
  if (field === undefined) return null;
  return dateFinding('sourced', field, now);
}

/**
 * Findings for a hand-written site page's frontmatter. Each message opens with
 * the field it is about; `exists` reports whether a repo path is on disk, and
 * `now` is the clock a verification date may not run ahead of.
 */
export function checkPageFrontmatter(text, exists, now = new Date()) {
  const fields = parseFrontmatter(text) ?? new Map();
  const messages = [
    ...statusFindings(fields),
    enumFinding(fields.get('diataxis'), 'diataxis', DIATAXIS_KINDS),
    audienceFinding(fields.get('audience')),
    ...sourcesFindings(fields.get('sources'), exists),
    lastVerifiedFinding(fields.get('lastVerified'), now),
    sourcedFinding(fields.get('sourced'), now),
  ].filter((message) => message !== null);
  return messages.map((message) => ({
    line: fields.get(message.split(':')[0])?.line ?? 1,
    check: 'frontmatter',
    message,
  }));
}
