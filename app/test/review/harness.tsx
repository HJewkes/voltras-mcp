import { render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@titan-design/react-ui/theme';
import { Linking } from 'react-native';
import { createMadeUpSource } from '../../../src/ui/planner/made-up/source';
import type { MadeUpDay } from '../../../src/ui/planner/made-up/year';
import type { PlannerSource } from '../../../src/ui/planner/source';
import type {
  AnswerResult,
  PlannerAnswer,
  PlannerQuery,
  PlannerRead,
  PlannerViews,
  ViewOf,
} from '../../../src/ui/planner/types';
import { PlannerProvider } from '../../../src/ui/planner/use-planner';
import { ReviewScreen } from '../../screens/review/ReviewScreen';
import { NavigationProvider, useNavigation } from '../../src/frame/navigation';
import { pathOf } from '../../src/frame/routes';
import { Text } from 'react-native';

/** One view that a test can change, and every answer that was sent. */
export class OneView<
  P extends 'week_review' | 'block_end' | 'next_block',
> implements PlannerSource {
  readonly sent: { answer: PlannerAnswer; id: string }[] = [];
  private readonly listeners = new Set<() => void>();
  reply: () => Promise<AnswerResult> = () => Promise.resolve({ outcome: 'done' });

  constructor(public view: PlannerViews[P] | null | 'unreadable') {}

  read<Q extends PlannerQuery>(): Promise<PlannerRead<ViewOf<Q>>> {
    if (this.view === 'unreadable') return Promise.reject(new Error('unreadable'));
    if (this.view === null) return Promise.resolve({ kind: 'none' });
    return Promise.resolve({ kind: 'found', view: this.view } as PlannerRead<ViewOf<Q>>);
  }
  subscribe(onChange: () => void): () => void {
    this.listeners.add(onChange);
    return () => void this.listeners.delete(onChange);
  }
  answer(answer: PlannerAnswer, id: string): Promise<AnswerResult> {
    this.sent.push({ answer, id });
    return this.reply();
  }
  change(view: PlannerViews[P]): void {
    this.view = view;
    for (const listener of this.listeners) listener();
  }
}

export async function madeUp<P extends 'week_review' | 'block_end' | 'next_block'>(
  page: P,
  day: MadeUpDay,
): Promise<PlannerViews[P]> {
  const read = await createMadeUpSource(day).read({ page } as PlannerQuery);
  if (read.kind === 'none') throw new Error(`nothing to read for ${page}`);
  return read.view as PlannerViews[P];
}

function Open() {
  const { route } = useNavigation();
  return (
    <>
      <Text testID="path">{pathOf(route)}</Text>
      {route.screen === 'review' && <ReviewScreen route={route} />}
    </>
  );
}

/** Opens a link into the review pages, as a phone would. */
export async function openAt(path: string, source: PlannerSource): Promise<void> {
  jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(`practice-workout:/${path}`);
  await render(
    <ThemeProvider mode="dark">
      <PlannerProvider source={source}>
        <NavigationProvider>
          <Open />
        </NavigationProvider>
      </PlannerProvider>
    </ThemeProvider>,
  );
}
export const pathNow = (): string => screen.getByTestId('path').props.children as string;
