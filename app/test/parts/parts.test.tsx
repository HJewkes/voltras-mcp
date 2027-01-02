import { fireEvent, render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@titan-design/react-ui/theme';
import type { ReactElement } from 'react';
import { Dimensions } from 'react-native';
import { createMadeUpSource } from '../../../src/ui/planner/made-up/source';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Cells } from '../../../src/ui/planner/parts/Cells';
import { Checklist } from '../../../src/ui/planner/parts/Checklist';
import { Choice } from '../../../src/ui/planner/parts/Choice';
import { LiftRow } from '../../../src/ui/planner/parts/LiftRow';
import { OpenRow } from '../../../src/ui/planner/parts/OpenRow';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Row } from '../../../src/ui/planner/parts/Row';
import { Sheet } from '../../../src/ui/planner/parts/Sheet';
import { Stepper } from '../../../src/ui/planner/parts/Stepper';
import { Tag } from '../../../src/ui/planner/parts/Tag';
import { WeekStrip } from '../../../src/ui/planner/parts/WeekStrip';
import { Words } from '../../../src/ui/planner/parts/Words';
import { YearBar } from '../../../src/ui/planner/parts/YearBar';
import type { PlannerQuery, ViewOf } from '../../../src/ui/planner/types';

const draw = (piece: ReactElement) => render(<ThemeProvider mode="dark">{piece}</ThemeProvider>);

async function view<Q extends PlannerQuery>(query: Q): Promise<ViewOf<Q>> {
  const read = await createMadeUpSource().read(query);
  if (read.kind === 'none') throw new Error('nothing there');
  return read.view;
}

test('a lift row draws its load and its reason', async () => {
  const { workout } = await view({ page: 'today' });
  const row = workout!.lifts[0];
  await draw(<LiftRow row={row} />);

  expect(screen.getByText(row.lift.name)).toBeOnTheScreen();
  expect(screen.getByLabelText(/^\d+ sets of .* reps, \d+ lb/)).toBeOnTheScreen();
  expect(screen.getByText('Reached your reps at 135 lb.')).toBeOnTheScreen();
  expect(screen.queryByText(row.reason!.text)).toBeNull();
});

test('a lift row says only once that the weight is to find', async () => {
  const { workout } = await view({ page: 'today' });
  const load = { kind: 'find_it', start: null, topSetRir: 3 } as const;
  const reason = { code: 'load_find_it', text: 'No history for this lift.', numbers: [] };
  await draw(<LiftRow row={{ ...workout!.lifts[0], load, reason }} />);

  expect(screen.getByLabelText(/weight to find$/)).toBeOnTheScreen();
  expect(screen.queryByText("You'll find the weight.")).toBeNull();
});

test.each([
  [393, 320, false],
  [1194, 600, true],
  [1194, 250, false],
])('a %i wide window with a %i wide row says what each side is: %s', async (...at) => {
  const [width, rowWidth, hasEach] = at;
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 900, scale: 2, fontScale: 1 });
  const { workout } = await view({ page: 'today' });
  const load = { kind: 'projected', lbs: 190, scale: 'bar_total', reads: 'bar_total' } as const;
  await draw(<LiftRow row={{ ...workout!.lifts[0], load }} />);

  const line = screen.getByTestId('sets-reps-load').parent!;
  await fireEvent(line, 'layout', { nativeEvent: { layout: { width: rowWidth } } });

  expect(screen.queryByText(/\(95 each\)/) !== null).toBe(hasEach);
  expect(screen.getByText(/lb total/)).toBeOnTheScreen();
});

test('a day of the week strip opens its workout', async () => {
  const { week, today } = await view({ page: 'today' });
  const onOpen = jest.fn();
  await draw(<WeekStrip week={week!} today={today} onOpen={onOpen} />);

  await fireEvent.press(screen.getByLabelText(/, today$/));

  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ on: today }));
});

test('a block of the year bar opens it', async () => {
  const { blocks, today } = await view({ page: 'program' });
  const onPick = jest.fn();
  await draw(<YearBar blocks={blocks} today={today} onPick={onPick} />);

  await fireEvent.press(screen.getByLabelText(/, now$/));

  expect(onPick).toHaveBeenCalledWith('b9');
});

test('the small pieces draw and answer a tap', async () => {
  const onPress = jest.fn();
  const onPick = jest.fn();
  const onChange = jest.fn();
  await draw(
    <Panel title="Panel" side={<Tag>tag</Tag>} tone="brand">
      <Act onPress={onPress}>Save</Act>
      <Row label="Open" onPress={onPress}>
        <Words>row</Words>
      </Row>
      <Choice label="Days" value={3} options={[{ value: 4, label: '4' }]} onPick={onPick} />
      <Stepper label="Sets" value={1} step={1} min={1} onChange={onChange} />
    </Panel>,
  );

  await fireEvent.press(screen.getByLabelText('Save'));
  await fireEvent.press(screen.getByLabelText('Open'));
  await fireEvent.press(screen.getByLabelText('4'));
  await fireEvent.press(screen.getByLabelText('Sets, less'));
  await fireEvent.press(screen.getByLabelText('Sets, more'));

  expect(onPress).toHaveBeenCalledTimes(2);
  expect(onPick).toHaveBeenCalledWith(4);
  expect(onChange.mock.calls).toEqual([[2]]);
});

test('a choice can be spoken by a clearer name than the one it shows', async () => {
  const onPick = jest.fn();
  const options = [
    { value: 'back', label: 'Back', spoken: 'Back first' },
    { value: 'legs', label: 'Legs' },
  ];
  await draw(<Choice label="Priorities" value={null} options={options} onPick={onPick} />);

  expect(screen.getByText('Back')).toBeOnTheScreen();
  expect(screen.queryByLabelText('Back')).toBeNull();
  expect(screen.getByLabelText('Legs')).toBeOnTheScreen();
  await fireEvent.press(screen.getByLabelText('Back first'));

  expect(onPick).toHaveBeenCalledWith('back');
});

test('a sheet draws what is in it only while it is open', async () => {
  const sheet = (isOpen: boolean) => (
    <Sheet title="Swap" isOpen={isOpen} onClose={() => undefined}>
      <Words>inside</Words>
    </Sheet>
  );
  await draw(sheet(false));
  expect(screen.queryByText('inside')).toBeNull();

  await draw(sheet(true));
  expect(screen.getByText('inside')).toBeOnTheScreen();
});

test('cells say which is on, draw a note, and answer a tap with its value', async () => {
  const onPick = jest.fn();
  const options = [
    { value: 4, label: '4', spoken: 'Week 4' },
    { value: 5, label: '5', note: 'easy', spoken: 'Week 5, easy' },
  ];
  await draw(<Cells label="Week" hasLabel options={options} value={[5]} onPick={onPick} />);

  expect(screen.getByText('Week')).toBeOnTheScreen();
  expect(screen.getByText('easy')).toBeOnTheScreen();
  expect(screen.getByLabelText('Week 5, easy')).toBeSelected();
  expect(screen.getByLabelText('Week 4')).not.toBeSelected();
  await fireEvent.press(screen.getByLabelText('Week 4'));
  expect(onPick.mock.calls).toEqual([[4]]);
});

test('cells never wrap, and are high enough to touch', async () => {
  const options = [
    { value: 'a', label: 'A' },
    { value: 'b', label: 'B' },
  ];
  await draw(<Cells label="Letters" options={options} value={[]} onPick={() => undefined} />);

  expect(screen.getByLabelText('Letters')).toHaveStyle({ flexDirection: 'row' });
  expect(screen.getByLabelText('Letters')).not.toHaveStyle({ flexWrap: 'wrap' });
  expect(screen.getByLabelText('A')).toHaveStyle({ minHeight: 48, minWidth: 0 });
});

test('a row that opens a sheet says what is picked and what is still open', async () => {
  const onPress = jest.fn();
  await draw(<OpenRow title="Gear" summary="Rope" open="2 not answered" onPress={onPress} />);

  await fireEvent.press(screen.getByLabelText('Gear, Rope, 2 not answered'));
  expect(onPress).toHaveBeenCalledTimes(1);
  expect(screen.getByText('2 not answered')).toBeOnTheScreen();
});

test('a checklist ticks what is picked and answers a tap with its value', async () => {
  const onPick = jest.fn();
  const options = [
    { value: 'rope', label: 'Rope' },
    { value: 'bar', label: 'Bar' },
  ];
  await draw(<Checklist label="Gear" options={options} value={['rope']} onPick={onPick} />);

  expect(screen.getByLabelText('Rope')).toBeChecked();
  expect(screen.getByLabelText('Bar')).not.toBeChecked();
  await fireEvent.press(screen.getByLabelText('Bar'));
  expect(onPick.mock.calls).toEqual([['bar']]);
});

test('what stands under a sheet is drawn and can be pressed', async () => {
  const onDone = jest.fn();
  await draw(
    <Sheet title="Gear" isOpen onClose={() => undefined} footer={<Act onPress={onDone}>Done</Act>}>
      <Words>Rope</Words>
    </Sheet>,
  );

  await fireEvent.press(screen.getByText('Done'));
  expect(onDone).toHaveBeenCalledTimes(1);
});
