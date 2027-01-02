// Opens Today on a made-up day, with every answer written down.

import { act, render, screen, userEvent } from '@testing-library/react-native';
import { Text } from 'react-native';
import { createMadeUpSource, type Keeper } from '../../../src/ui/planner/made-up/source';
import type { MadeUpDay } from '../../../src/ui/planner/made-up/year';
import type { PlannerSource } from '../../../src/ui/planner/source';
import type {
  AnswerResult,
  PlannerAnswer,
  ReviewNews,
  TodayView,
  ViewOf,
} from '../../../src/ui/planner/types';
import { PlannerProvider } from '../../../src/ui/planner/use-planner';
import { TodayScreen } from '../../screens/today/TodayScreen';
import { NavigationProvider, useNavigation } from '../../src/frame/navigation';
import { pathOf, type Route } from '../../src/frame/routes';

export const WIDTHS = { phone: 393, tall: 834, wide: 1194 } as const;
const dimensions = jest.requireActual<{ default: () => object }>(
  'react-native/Libraries/Utilities/useWindowDimensions',
);

interface Options {
  day?: MadeUpDay;
  size?: keyof typeof WIDTHS;
  /** Changes what the made-up day gives. */
  change?: (view: TodayView) => TodayView;
  /** What the weekly review gives. */
  review?: ReviewNews;
  /** What the source says to each answer in turn, before it takes one. */
  replies?: AnswerResult[];
  keeper?: Keeper;
  at?: Route;
}

interface Sent {
  answer: PlannerAnswer;
  id: string;
}

function watched(options: Options, sent: Sent[]): PlannerSource {
  const { day = 'workout', change, replies = [], keeper, review } = options;
  const source = createMadeUpSource(day, keeper);
  return {
    subscribe: (onChange) => source.subscribe(onChange),
    async read(query) {
      if (query.page === 'today_review' && review !== undefined) {
        return { kind: 'found', view: review as ViewOf<typeof query> };
      }
      const read = await source.read(query);
      if (read.kind === 'none' || query.page !== 'today' || change === undefined) return read;
      return { kind: 'found', view: change(read.view as TodayView) as typeof read.view };
    },
    answer(answer, id) {
      sent.push({ answer, id });
      const reply = replies.shift();
      return reply === undefined ? source.answer(answer, id) : Promise.resolve(reply);
    },
  };
}

let goTo: (route: Route) => void = () => undefined;
function Opened() {
  const { route, go } = useNavigation();
  goTo = go;
  return (
    <>
      <Text testID="path">{pathOf(route)}</Text>
      {route.screen === 'today' && <TodayScreen route={route} />}
    </>
  );
}

export const pathNow = (): string => String(screen.getByTestId('path').props.children);

export async function openToday(options: Options = {}) {
  const width = WIDTHS[options.size ?? 'phone'];
  jest.spyOn(dimensions, 'default').mockReturnValue({ width, height: 900, scale: 1, fontScale: 1 });
  const sent: Sent[] = [];
  const source = watched(options, sent);
  await render(
    <PlannerProvider source={source}>
      <NavigationProvider>
        <Opened />
      </NavigationProvider>
    </PlannerProvider>,
  );
  await screen.findByText(/^\w{3}, \w{3} \d+\. /);
  const { at } = options;
  if (at !== undefined) await act(async () => goTo(at));
  const user = userEvent.setup();
  const tap = (name: string) => user.press(screen.getByRole('button', { name }));
  return { sent, source, tap, answers: () => sent.map(({ answer }) => answer) };
}
