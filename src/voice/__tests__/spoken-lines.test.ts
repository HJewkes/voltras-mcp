// No line the server speaks, and no exercise name, holds a stop phrase (VW-173).
//
// A microphone that hears the line can take a stop phrase in it for the lifter's, and a
// lifter who says the same word over the line cannot be told apart from it. What the coach
// writes for `system.speak` is not covered: that text does not exist until it is spoken.

import { readFileSync } from 'node:fs';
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

/** Every sentence in these files can be the spoken answer to a spoken weight change. */
const SPOKEN_ANSWER_FILES = [
  'control/spoken-load.ts',
  'control/offered-load.ts',
  'control/read-offer.ts',
  'control/run-command.ts',
  'control/apply-load.ts',
  'control/workout-sessions.ts',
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

function textsIn(file: string): SourceText[] {
  const path = fileURLToPath(new URL(`../../${file}`, import.meta.url));
  const source = ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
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
  visit(source);
  return found;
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
