// VW-1102: the rest recap's note under the set table when two units on one bar counted
// differently. Same `renderToStaticMarkup` technique as `spa-coach-caption.test.ts`.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { exerciseFatigueStop } from '../../state/velocity-loss-intent.js';
import { BarUnitsNotes } from '../spa/live-page/RestView.js';
import type { CompletedSet } from '../spa/live-page/model.js';

function set(barNote: string | null): CompletedSet {
  return {
    exerciseName: 'VTS Squat',
    weightLbs: 40,
    mode: 'weight',
    repCount: 8,
    reps: [],
    peakForceLbs: null,
    setPurpose: 'working',
    fatigueStop: exerciseFatigueStop(undefined),
    fatigueVerdict: null,
    barNote,
  };
}

function render(sets: CompletedSet[]): string {
  return renderToStaticMarkup(createElement(BarUnitsNotes, { sets }));
}

describe('rest recap: the units on a bar (VW-1102)', () => {
  it('names the set and the units note for each set where they disagreed', () => {
    const html = render([set(null), set('units 8/9, counted 8 (left unit 8, right unit 9)')]);

    expect(html).toContain('data-testid="bar-units-notes"');
    expect(html).toContain('Set 2 · units 8/9, counted 8 (left unit 8, right unit 9)');
    expect(html).not.toContain('Set 1');
  });

  it('renders nothing when every set agreed', () => {
    expect(render([set(null), set(null)])).toBe('');
  });
});
