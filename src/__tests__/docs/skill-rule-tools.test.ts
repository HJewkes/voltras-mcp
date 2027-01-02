// The coach skill hands planning to the rule tools (VW-1300). These three pages must name only tools
// the server has, in their call sequences as well as in their prose, and must reach every rule tool.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { CORE_TOOL_NAMES } from '../../tool-registry.js';

const SKILL = '../../../plugins/voltras-channel/skills/pt-session/references/';
const read = (page: string): string =>
  readFileSync(fileURLToPath(new URL(`${SKILL}${page}`, import.meta.url)), 'utf8');

const PROGRAMMING = read('03-workout-programming.md');
const GOALS = read('09-goals-and-weekly-review.md');
const BLOCKS = read('11-dated-blocks-and-planning-sitting.md');

const TOOLS: ReadonlySet<string> = new Set(CORE_TOOL_NAMES);
const PLANNING_CALL = /\b(?:plan|goal)(?:\.[a-z_]+)+/g;

const callsIn = (text: string): string[] => [...new Set(text.match(PLANNING_CALL) ?? [])];

describe('the pages where the coach plans', () => {
  it.each([
    ['programming', PROGRAMMING],
    ['goals', GOALS],
    ['blocks', BLOCKS],
  ])('name only tools the server has: %s', (_page, text) => {
    expect(callsIn(text).length).toBeGreaterThan(0);
    expect(callsIn(text).filter((name) => !TOOLS.has(name))).toEqual([]);
  });

  it.each([
    ['programming', PROGRAMMING, ['plan.block.draft', 'plan.week.review', 'plan.block.roll_over']],
    ['programming', PROGRAMMING, ['plan.block.answer_draft', 'plan.week.answer_change']],
    ['goals', GOALS, ['plan.week.review', 'plan.week.answer_change', 'plan.block.roll_over']],
    ['blocks', BLOCKS, ['plan.block.draft', 'plan.block.roll_over', 'plan.block.answer_draft']],
  ])('send the coach to the rules: %s', (_page, text, needed) => {
    expect(callsIn(text)).toEqual(expect.arrayContaining(needed));
  });
});
