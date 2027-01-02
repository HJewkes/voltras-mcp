import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { BY_RULE } from '../made-up/reasons.js';

/** From the rollover, which lands after the rules for a draft and a week. */
const ROLLOVER: Record<string, string> = {
  offer_light_block: 'You have trained ',
  offer_priority: 'You have put ',
  offer_more_days: 'You have held ',
  priority_changes: 'Accepting this draft also puts ',
};
/** Codes the coaching rules give (VW-1300), with the sentence up to its first filled-in word. */
const RULES: Record<string, string> = {
  easy_week_planned: 'Ends on ',
  ramp_by_tier: 'Later weeks are estimates. Each week is set again from what you lift.',
  load_last_block: 'Set by what you lifted in your last block.',
  load_find_it: 'No history',
  set_added: 'Your sets were hard, you reached your reps, and you came back recovered.',
  return_window: 'You are just back from a break, so this starts light.',
  load_up: 'Most sets at ',
  load_down: 'Most sets at ',
  load_holds: 'You lifted ',
  load_stays: 'Stays at the ',
  climb_back: 'One step of ',
  load_light_for_fewer_reps:
    'Starts light on purpose: the load of your last block, for fewer reps.',
  not_a_monday: 'A block starts on a Monday.',
  gear_not_asked: 'Lifts cannot be picked before the gear is known.',
  ...ROLLOVER,
};
const reasons = Object.values(BY_RULE).map((one) =>
  typeof one === 'function' ? one('chest-press' as never, 135) : one,
);

describe('a reason in the made-up year that a rule would give', () => {
  it.each(reasons)('$code is the code and the sentence of a rule', ({ code, text }) => {
    expect(Object.keys(RULES)).toContain(code);
    expect(text.startsWith(RULES[code]!)).toBe(true);
  });

  const folder = fileURLToPath(new URL('../../../coaching/', import.meta.url));
  // The rules land after this file. From then on the list above is held to their own source.
  it.runIf(existsSync(`${folder}draft-block.ts`) && existsSync(`${folder}week-loads.ts`))(
    'is still what the rules say',
    () => {
      const files = readdirSync(folder).filter((name) => name.endsWith('.ts'));
      const source = files.map((name) => readFileSync(`${folder}${name}`, 'utf8')).join('\n');
      // `load_${rule}` is put together from the rule's name.
      const has = (code: string): boolean =>
        source.includes(`'${code}'`) ||
        (source.includes('`load_${rule}`') && source.includes(`${code.replace('load_', '')}: '`));
      const isThere = ([code]: [string, string]): boolean =>
        existsSync(`${folder}roll-over.ts`) || !Object.hasOwn(ROLLOVER, code);
      const gone = Object.entries(RULES)
        .filter(isThere)
        .filter(([code, text]) => !has(code) || !source.includes(text));
      expect(gone).toEqual([]);
    },
  );
});
