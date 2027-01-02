// No line the server speaks, and no exercise name, holds a stop phrase (VW-173).
//
// A microphone that hears the line can take a stop phrase in it for the lifter's, and a
// lifter who says the same word over the line cannot be told apart from it. What the coach
// writes for `system.speak` is not covered: that text does not exist until it is spoken.

import { existsSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { HISTORY_SEED_EXERCISES } from '../../exercises/history-seed-catalog.js';
import { SEED_CABLE_EXERCISES } from '../../exercises/seed-catalog.js';
import { SAFETY_ACK_PHRASES, unconfirmedStopAck } from '../../tools/voice-tools.js';
import { FOCUS_PHRASES } from '../cue-delivery/focus-phrases.js';
import { CUE_CATALOG } from '../cue-templates.js';
import { SAFETY_PHRASES } from '../transcript-router.js';

const STOP_PHRASE = new RegExp(`\\b(?:${SAFETY_PHRASES.join('|')})\\b`, 'i');

const PLANNER_FILE = 'control/spoken-load.ts';

/**
 * Every sentence in these files is checked: each can be the answer to a spoken weight change.
 * A module that refuses one and is missing here fails the test below.
 */
const SPOKEN_ANSWER_FILES = [
  PLANNER_FILE,
  'control/offered-load.ts',
  'control/read-offer.ts',
  'control/run-command.ts',
  'control/apply-load.ts',
  'control/workout-sessions.ts',
  'control/next-exercise.ts',
  'control/bar-on-one-unit.ts',
  'errors.ts',
  'tools/voice-weight.ts',
];

const STALL_RELEASE_FILE = 'state/stall-release.ts';

/** Known, and left as it is: a change to what is spoken is the owner's to approve. */
const KNOWN_LINES_WITH_A_STOP_PHRASE = ["Release not confirmed. Use the unit's own controls."];

interface SourceText {
  text: string;
  /** The constant the text is assigned to, when it is assigned to one. */
  constant: string | undefined;
}

function parse(file: string): ts.SourceFile {
  const text = readFileSync(pathOf(file), 'utf8');
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
}

function pathOf(file: string): string {
  return fileURLToPath(new URL(`../../${file}`, import.meta.url));
}

function textsUnder(root: ts.Node): SourceText[] {
  const found: SourceText[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
      const constant = ts.isVariableDeclaration(node.parent)
        ? node.parent.name.getText()
        : undefined;
      found.push({ text: ts.isTemplateExpression(node) ? node.getText() : node.text, constant });
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  return found;
}

const textsIn = (file: string): SourceText[] => textsUnder(parse(file));

/** The files in `src` that `file` loads when it runs. An import of types only loads nothing. */
function importsOf(file: string): string[] {
  return parse(file).statements.flatMap((node) => {
    const isImport = ts.isImportDeclaration(node) && node.importClause?.isTypeOnly !== true;
    const isReExport = ts.isExportDeclaration(node) && !node.isTypeOnly;
    if (!isImport && !isReExport) return [];
    const from = node.moduleSpecifier;
    if (from === undefined || !ts.isStringLiteral(from) || !from.text.startsWith('.')) return [];
    const loaded = posix.join(posix.dirname(file), from.text).replace(/\.js$/, '.ts');
    return existsSync(pathOf(loaded)) ? [loaded] : [];
  });
}

function reachableFrom(file: string): string[] {
  const reached = new Set([file]);
  // A set also visits what is added while it is walked.
  for (const each of reached) importsOf(each).forEach((loaded) => reached.add(loaded));
  return [...reached];
}

/** Each place an error gets its words: `new SomeError(...)`, `new Refusal(...)`, `super(...)`. */
function errorsMadeIn(file: string): ts.Node[] {
  const made: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    const isNew = ts.isNewExpression(node) && /(?:Refusal|Error)$/.test(node.expression.getText());
    const isSuper =
      ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword;
    if (isNew || isSuper) made.push(node);
    ts.forEachChild(node, visit);
  };
  visit(parse(file));
  return made;
}

function withStopPhrase(lines: readonly string[]): string[] {
  return lines.filter((line) => STOP_PHRASE.test(line));
}

describe('spoken lines hold no stop phrase', () => {
  it.each(SAFETY_PHRASES)('the check finds "%s" in a line', (phrase) => {
    expect(withStopPhrase([`Now ${phrase.toUpperCase()}, please.`])).toHaveLength(1);
  });

  it('in the automatic cues', () => {
    const lines = Object.values(CUE_CATALOG).flat();
    expect(lines.length).toBeGreaterThan(0);
    expect(withStopPhrase(lines)).toEqual([]);
  });

  it('in the technique cues', () => {
    const lines = Object.values(FOCUS_PHRASES).flatMap((phrases) =>
      Object.values(phrases).map(({ text }) => text),
    );
    expect(lines.length).toBeGreaterThan(0);
    expect(withStopPhrase(lines)).toEqual([]);
  });

  it('in the answers to a spoken stop', () => {
    const unconfirmed = [[], ['primary'], ['left'], ['left', 'right']].map(unconfirmedStopAck);
    expect(withStopPhrase([...SAFETY_ACK_PHRASES, ...unconfirmed])).toEqual([]);
  });

  it.each(SPOKEN_ANSWER_FILES)('in the answers to a spoken weight change from %s', (file) => {
    const sentences = textsIn(file)
      .map(({ text }) => text)
      .filter((text) => text.includes(' '));
    expect(sentences.length).toBeGreaterThan(0);
    expect(withStopPhrase(sentences)).toEqual([]);
  });

  // The planner passes on what any module below it throws, so the list above is checked, not trusted.
  it('in any error a spoken weight change can answer with', () => {
    const files = reachableFrom(PLANNER_FILE);
    const refusing = files.filter((file) =>
      errorsMadeIn(file).some((made) => made.getText().startsWith('new Refusal(')),
    );
    expect(refusing).toContain('control/next-exercise.ts');
    expect(refusing.filter((file) => !SPOKEN_ANSWER_FILES.includes(file))).toEqual([]);

    const wording = files.flatMap(errorsMadeIn).flatMap(textsUnder);
    expect(withStopPhrase(wording.map(({ text }) => text))).toEqual([]);
  });

  it('in the stall release lines, apart from the one that is known', () => {
    const lines = textsIn(STALL_RELEASE_FILE).flatMap(({ text, constant }) =>
      constant?.endsWith('_LINE') === true ? [text] : [],
    );
    expect(lines).toContain('Released.');
    expect(withStopPhrase(lines)).toEqual(KNOWN_LINES_WITH_A_STOP_PHRASE);
  });
});

describe('exercise names hold no stop phrase', () => {
  it.each([
    ['cable', SEED_CABLE_EXERCISES],
    ['free-weight and machine', HISTORY_SEED_EXERCISES],
  ])('in the %s catalog', (_catalog, exercises) => {
    const names = exercises.flatMap(({ name, aliases = [] }) => [name, ...aliases]);
    expect(names.length).toBeGreaterThan(0);
    expect(withStopPhrase(names)).toEqual([]);
  });
});
