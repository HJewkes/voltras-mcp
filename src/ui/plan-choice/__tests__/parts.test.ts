// The page's parts drawn for the web. The page itself is drawn in the app's own tests.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { Changes } from '../Changes.js';
import { SideCard, Sides } from '../SideCard.js';

const card = (title: string, isPicked: boolean) =>
  createElement(SideCard, {
    ...{ key: title, title, sub: 'Sat, Jan 9', isPicked, onPick: () => undefined },
  });

describe('the parts of a plan question, on the web', () => {
  it('draw the sides as one group where only the picked one is on', () => {
    const html = renderToStaticMarkup(
      createElement(Sides, {
        label: 'Versions',
        children: [card('Mac', false), card('iPad', true)],
      }),
    );

    expect(html).toContain('role="radiogroup"');
    expect(html.match(/role="radio"/g)).toHaveLength(2);
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-label="iPad, Sat, Jan 9"/);
  });

  it('say so when nothing differs, and when something without words does', () => {
    expect(renderToStaticMarkup(createElement(Changes, { groups: [] }))).toContain(
      'Both say the same',
    );
    const groups = [{ where: null, lines: [{ what: 'Program', sides: null }] }];
    const html = renderToStaticMarkup(createElement(Changes, { groups }));
    expect(html).toContain('Whole plan');
    expect(html).toContain('Another setting differs');
  });
});
