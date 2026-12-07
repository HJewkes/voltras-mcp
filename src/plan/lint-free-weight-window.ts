// A free-weight row in a week that starts inside the return window (VW-1041). Nothing
// free-weight starts before the window closes: the device can release a cable, and nothing can
// release a bar. Advisory, like every plan lint; it never refuses the row.
//
// Pure: the caller resolves the week's start date and the window's last day.

import type { PlanWarning } from './lint-plan.js';

export interface LintFreeWeightWindowInput {
  /** The free-weight rows of the template just written to. */
  freeWeightRows: readonly { exerciseId: string; name: string }[];
  /** The first local date of the row's calendar week, or `null` when its block is undated. */
  weekStartsOn: string | null;
  /** The last day of an open return window, or `null` when none is open. */
  windowEndsOn: string | null;
}

/** One warning per free-weight row when its week starts on or before the window's last day. */
export function lintFreeWeightInReturnWindow(input: LintFreeWeightWindowInput): PlanWarning[] {
  const { weekStartsOn, windowEndsOn } = input;
  if (weekStartsOn === null || windowEndsOn === null || weekStartsOn > windowEndsOn) return [];
  return input.freeWeightRows.map((row) => ({
    code: 'free_weight_row_in_return_window',
    exerciseId: row.exerciseId,
    message:
      `${row.name} is a free-weight lift in the week starting ${weekStartsOn}, inside the ` +
      `return window that ends ${windowEndsOn}. Nothing free-weight starts before the window ` +
      'closes, because nothing can release a bar. Move it to a week that starts after ' +
      `${windowEndsOn}.`,
  }));
}
