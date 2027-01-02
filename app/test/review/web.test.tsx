// The same pages drawn by react-native-web, as a browser gets them.

import { createElement, type ReactElement } from 'react';
import type { LiftGoal } from '../../../src/ui/planner/types';

jest.mock('react-native', () => jest.requireActual('react-native-web'));
jest.mock('../../src/frame/links', () => jest.requireActual('../../src/frame/links.web'));
(globalThis as { window?: unknown }).window ??= {};
Object.assign(window, { location: { hash: '' } });

import { BlockEndPage } from '../../screens/review/BlockEndPage';
import { NextBlockPage } from '../../screens/review/NextBlockPage';
import { WeekPage } from '../../screens/review/WeekPage';
import { createMadeUpSource } from '../../../src/ui/planner/made-up/source';
import { PlannerProvider } from '../../../src/ui/planner/use-planner';
import { NavigationProvider } from '../../src/frame/navigation';
import { madeUp } from './harness';

// Required, not imported: an import would take its types from the root's packages.
const { renderToStaticMarkup } = jest.requireActual<{
  renderToStaticMarkup: (page: ReactElement) => string;
}>('react-dom/server');

const draw = (page: ReactElement): string =>
  renderToStaticMarkup(
    <PlannerProvider source={createMadeUpSource('rest')}>
      <NavigationProvider>{page}</NavigationProvider>
    </PlannerProvider>,
  );

test('the weekly review puts next week above this week', async () => {
  const html = draw(createElement(WeekPage, { view: await madeUp('week_review', 'rest') }));

  expect(html.indexOf('Next week')).toBeGreaterThan(0);
  expect(html.indexOf('Next week')).toBeLessThan(html.indexOf('This week'));
  expect(html).toContain('140 lb');
});

test('the end of a block and the next one draw', async () => {
  const end = await madeUp('block_end', 'end');
  const goals: LiftGoal[] = [{ ...end.goals[0], verdict: 'too_little_data' }];

  expect(draw(createElement(BlockEndPage, { view: { ...end, goals } }))).toContain('not known');
  const view = await madeUp('next_block', 'end');
  const next = draw(
    createElement(NextBlockPage, { view, refused: null, onRefused: () => undefined }),
  );
  expect(next).toContain('Week 1 of 5');
});
