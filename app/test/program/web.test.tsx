// The same screen as a browser draws it, with react-native-web in place of the native parts.

import type { ReactElement } from 'react';
import { createMadeUpSource } from '../../../src/ui/planner/made-up/source';
import type { BlockView, PlannerQuery, ViewOf, WorkoutView } from '../../../src/ui/planner/types';
import { PlannerProvider } from '../../../src/ui/planner/use-planner';
import { BlockWeeks } from '../../screens/program/BlockWeeks';
import { MovePanel } from '../../screens/program/MovePanel';
import { ProgramScreen } from '../../screens/program/ProgramScreen';
import { WorkoutDetail } from '../../screens/program/WorkoutDetail';
import { NavigationProvider } from '../../src/frame/navigation';
import { useFrameSize, type FrameSize } from '../../src/frame/sizes';

jest.mock('react-native', () => jest.requireActual('react-native-web'));
jest.mock('../../src/frame/sizes', () => ({ useFrameSize: jest.fn() }));

// Required by hand: the app has no types for react-dom.
const { renderToStaticMarkup } = jest.requireActual<{
  renderToStaticMarkup: (page: ReactElement) => string;
}>('react-dom/server');

const source = createMadeUpSource('missed');
async function view<Q extends PlannerQuery>(query: Q): Promise<ViewOf<Q>> {
  const read = await source.read(query);
  if (read.kind === 'none') throw new Error('nothing there');
  return read.view;
}
function draw(page: ReactElement, size: FrameSize = 'phone'): string {
  jest.mocked(useFrameSize).mockReturnValue(size);
  return renderToStaticMarkup(
    <PlannerProvider source={source}>
      <NavigationProvider>{page}</NavigationProvider>
    </PlannerProvider>,
  );
}

test.each<FrameSize>(['phone', 'tall', 'wide'])('Program draws on %s', (size) => {
  const html = draw(<ProgramScreen route={{ screen: 'program', at: 'year' }} />, size);

  expect(html).toContain('<div');
  expect(html).toContain('Build a block');
});

test('a block draws its weeks, with the missed day marked', async () => {
  const block: BlockView = await view({ page: 'block', blockId: 'b9' });
  const html = draw(<BlockWeeks view={block} openWeekId="b9-w3" />);

  expect(html).toContain('Week 1');
  expect(html).toContain('easy week');
  expect(html).toContain('>Missed<');
});

test('a workout draws its lifts, and its free days while it moves', async () => {
  const workout: WorkoutView = await view({ page: 'workout', dayId: 'd-2027-01-11' });
  const nothing = () => undefined;
  const panel = <MovePanel view={workout} isSending={false} onSend={nothing} onCancel={nothing} />;

  expect(draw(<WorkoutDetail view={workout} />)).toContain('Cable Chest Press');
  expect(draw(panel)).toContain('>Free<');
});
