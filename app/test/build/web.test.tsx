// The same pages as the browser draws them, with react-native-web in place of the native parts.

import type { ReactElement } from 'react';
import { createMadeUpSource } from '../../../src/ui/planner/made-up/source';
import { PlannerProvider } from '../../../src/ui/planner/use-planner';
import { Draft } from '../../screens/build/Draft';
import { Questions } from '../../screens/build/Questions';
import { NavigationProvider } from '../../src/frame/navigation';
import { useFrameSize, type FrameSize } from '../../src/frame/sizes';
import { buildView, draftView } from './harness';

jest.mock('react-native', () => jest.requireActual('react-native-web'));
jest.mock('../../src/frame/sizes', () => ({ useFrameSize: jest.fn() }));

// Required by hand: the app has no types for react-dom.
const { renderToStaticMarkup } = jest.requireActual<{
  renderToStaticMarkup: (page: ReactElement) => string;
}>('react-dom/server');

const source = createMadeUpSource();

function draw(size: FrameSize, page: ReactElement): string {
  jest.mocked(useFrameSize).mockReturnValue(size);
  return renderToStaticMarkup(
    <PlannerProvider source={source}>
      <NavigationProvider>{page}</NavigationProvider>
    </PlannerProvider>,
  );
}

test.each<FrameSize>(['phone', 'tall', 'wide'])('the questions draw on %s', async (size) => {
  const view = await buildView(source);
  const html = draw(size, <Questions view={view} hasDraft={false} />);

  expect(html).toContain('<div');
  expect(html).toContain('Any movement to leave out?');
  expect(html.includes('Week 1 of 5')).toBe(size !== 'phone');
});

test.each<FrameSize>(['phone', 'tall', 'wide'])('the weeks draw on %s', async (size) => {
  await source.answer({ kind: 'make_draft' }, 'made');
  const html = draw(size, <Draft draft={await draftView(source)} asksOnce={false} />);

  expect(html).toContain('<div');
  expect(html).toContain('Cable Chest Press');
  expect(html.includes('~190')).toBe(size !== 'phone');
  expect(html.includes('aria-label="Week 2"')).toBe(size === 'phone');
});
