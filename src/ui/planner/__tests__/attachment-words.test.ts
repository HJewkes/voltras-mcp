import { describe, expect, it } from 'vitest';

import { attachmentLabel, needsLine } from '../attachment-words.js';

describe('what a lift needs, in words', () => {
  it('names each need, and any that will do for it', () => {
    expect(needsLine([['rope', 'straight_bar'], ['low_block']])).toBe(
      'Needs a rope or a straight bar, and a low block.',
    );
  });

  it('says "an" where the name asks for it', () => {
    expect(needsLine([['ankle_strap']])).toBe('Needs an ankle strap.');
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
