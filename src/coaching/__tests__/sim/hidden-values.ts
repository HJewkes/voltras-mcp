// Compile-time proof that no rule can be handed a lifter's hidden strength. `npm run typecheck`
// reads this file; nothing imports it. A new input field that could carry a `HiddenBody`, at any
// depth, turns one of the `false` lines into an error.

import type { BlockDraftInput, CoachInput, RolloverInput, WeekInput } from '../../types.js';
import type { HiddenBody } from './hidden-body.js';
import type { CoachRules } from './rules.js';

type Leaf = string | number | boolean | bigint | symbol | null | undefined | Date;

type Carries<T, Depth extends readonly unknown[] = []> = Depth['length'] extends 12
  ? never
  : T extends HiddenBody
    ? 'hidden'
    : T extends Leaf
      ? never
      : T extends readonly (infer Item)[]
        ? Carries<Item, [...Depth, unknown]>
        : { [K in keyof T]-?: Carries<T[K], [...Depth, unknown]> }[keyof T];

type IsSafe<T> = [Carries<T>] extends [never] ? true : false;

type RuleArguments = Parameters<Required<CoachRules>[keyof CoachRules]>;

export const NO_RULE_INPUT_CARRIES_A_BODY: {
  coach: IsSafe<CoachInput>;
  draft: IsSafe<BlockDraftInput>;
  week: IsSafe<WeekInput>;
  rollover: IsSafe<RolloverInput>;
  rules: IsSafe<RuleArguments>;
} = { coach: true, draft: true, week: true, rollover: true, rules: true };

/** The proof itself can fail: a body three levels down is found. */
export const A_BURIED_BODY_IS_FOUND: IsSafe<{ lifts: { owner: { body: HiddenBody } }[] }> = false;

export function hiddenValuesCannotBeRead(body: HiddenBody): unknown[] {
  return [
    // @ts-expect-error a hidden value has no public name
    body.strength,
    // @ts-expect-error nor does the record it was built from
    body.facts,
  ];
}
