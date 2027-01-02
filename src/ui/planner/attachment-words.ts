// Words for what a lift needs beside a unit, the bar or a free weight.

import type { Attachment, AttachmentNeed } from '../../coaching/types.js';

const NAMES: Readonly<Record<Attachment, string>> = {
  ankle_strap: 'ankle strap',
  belt: 'belt',
  bench: 'bench',
  handle: 'handle',
  low_block: 'low block',
  rope: 'rope',
  straight_bar: 'straight bar',
  thigh_strap: 'thigh strap',
  v_bar: 'V-bar',
};

/** For a chip: "Ankle strap". */
export function attachmentLabel(attachment: Attachment): string {
  const name = NAMES[attachment];
  return name[0]!.toUpperCase() + name.slice(1);
}

const withA = (name: string): string => `${/^[aeiou]/.test(name) ? 'an' : 'a'} ${name}`;

/** For a lift: "Needs a rope or a straight bar, and a low block." `null`: nothing left to ask. */
export function needsLine(unconfirmed: readonly AttachmentNeed[]): string | null {
  if (unconfirmed.length === 0) return null;
  const needs = unconfirmed.map((need) => need.map((one) => withA(NAMES[one])).join(' or '));
  return `Needs ${needs.join(', and ')}.`;
}
