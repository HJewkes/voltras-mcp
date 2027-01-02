import { describe, expect, it } from 'vitest';

import { attachmentLabel, needsLine } from '../attachment-words.js';

describe('what a lift needs, in words', () => {
  it('names each need, and any that will do for it', () => {
    expect(needsLine([['rope', 'straight_bar'], ['low_block']])).toBe(
      'Needs rope or straight bar, and low block.',
    );
  });

  it('says nothing when nothing is left to ask', () => {
    expect(needsLine([])).toBeNull();
  });

  it('has a label for a chip', () => {
    expect([attachmentLabel('ankle_strap'), attachmentLabel('v_bar')]).toEqual([
      'Ankle strap',
      'V-bar',
    ]);
  });
});
