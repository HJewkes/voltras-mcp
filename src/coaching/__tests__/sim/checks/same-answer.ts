// 8. The same input gives the same output, and the rule leaves its input alone.

import { isDeepStrictEqual } from 'node:util';

import type { Finding } from './finding.js';

/**
 * Asks twice with one frozen copy, so a rule that writes to its input throws. The copy is plain
 * data: a private field does not survive it, so nothing hidden can ride along.
 */
export function askTwice<Input, Output>(
  rule: (input: Input) => Output,
  input: Input,
): { answer: Output; findings: Finding[] } {
  const copy = freeze(structuredClone(input));
  const answer = rule(copy);
  const again = rule(copy);
  const findings: Finding[] = isDeepStrictEqual(answer, again)
    ? []
    : [{ check: 8, where: rule.name, text: 'the same input gave two answers' }];
  return { answer, findings };
}

/** As {@link askTwice}, with a rule that writes to its input reported rather than thrown. */
export function checkSameAnswer<Input>(rule: (input: Input) => unknown, input: Input): Finding[] {
  try {
    return askTwice(rule, input).findings;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return [{ check: 8, where: rule.name, text: `the rule changed its input: ${error.message}` }];
  }
}

function freeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value;
  for (const held of Object.values(value)) freeze(held);
  return Object.freeze(value);
}
