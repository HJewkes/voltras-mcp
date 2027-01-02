import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Dimensions, Linking } from 'react-native';
import { createMadeUpSource } from '../../../src/ui/planner/made-up/source';
import type { PlannerSource } from '../../../src/ui/planner/source';
import type {
  AnswerResult,
  BuildView,
  DraftLiftView,
  DraftView,
  PlannerAnswer,
  PlannerQuery,
} from '../../../src/ui/planner/types';
import { PlannerProvider } from '../../../src/ui/planner/use-planner';
import { BuildScreen } from '../../screens/build/BuildScreen';
import { NavigationProvider, useNavigation } from '../../src/frame/navigation';
import { pathOf } from '../../src/frame/routes';

// The first test of a file also loads titan, which is slow on a busy computer.
jest.setTimeout(30_000);

const WIDTHS = { phone: [393, 852], tall: [834, 1194], wide: [1194, 834] } as const;
export type Size = keyof typeof WIDTHS;

export interface Sent {
  readonly answer: PlannerAnswer;
  readonly id: string;
}

/** The made-up year, with every answer written down and, when asked, another view or result. */
export class SpySource implements PlannerSource {
  readonly sent: Sent[] = [];
  /** Results for the next answers, before the made-up year gives its own. */
  readonly results: (AnswerResult | Promise<AnswerResult>)[] = [];
  buildView: BuildView | null = null;
  draftView: DraftView | null = null;
  readonly inner = createMadeUpSource();

  async read<Q extends PlannerQuery>(query: Q) {
    const read = await this.inner.read(query);
    const other = { build: this.buildView, draft: this.draftView }[query.page as 'build' | 'draft'];
    return other ? ({ kind: 'found', view: other } as unknown as typeof read) : read;
  }
  subscribe(onChange: () => void) {
    return this.inner.subscribe(onChange);
  }
  async answer(answer: PlannerAnswer, id: string): Promise<AnswerResult> {
    this.sent.push({ answer, id });
    return this.results.shift() ?? this.inner.answer(answer, id);
  }
  /** Sets the stage without counting as an answer the screen sent. */
  async given(...answers: PlannerAnswer[]): Promise<this> {
    for (const answer of answers) {
      await this.inner.answer(answer, `stage-${Math.random()}`);
    }
    return this;
  }
}

export async function buildView(source: PlannerSource): Promise<BuildView> {
  const read = await source.read({ page: 'build' });
  if (read.kind !== 'found') throw new Error('no build view');
  return read.view;
}
export async function draftView(source: PlannerSource): Promise<DraftView> {
  const read = await source.read({ page: 'draft' });
  if (read.kind !== 'found') throw new Error('no draft');
  return read.view;
}

/** The draft with one lift of week 1 changed by hand, for kinds the made-up year never makes. */
export function withFirstLift(draft: DraftView, part: Partial<DraftLiftView>): DraftView {
  const [week, ...weeks] = draft.weeks;
  const [day, ...days] = week!.days;
  const [lift, ...lifts] = day!.lifts;
  const first = { ...day!, lifts: [{ ...lift!, ...part }, ...lifts] };
  return { ...draft, weeks: [{ ...week!, days: [first, ...days] }, ...weeks] };
}

export let path = '';
function Shown() {
  const { route } = useNavigation();
  path = pathOf(route);
  return route.screen === 'build' ? <BuildScreen route={route} /> : null;
}

/** Opens a link into the app on a screen of that size. */
export async function open(source: PlannerSource, link: string, size: Size = 'phone') {
  const [width, height] = WIDTHS[size];
  const window = { width, height, scale: 2, fontScale: 1 };
  jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(`practice-workout:/${link}`);
  await act(async () => Dimensions.set({ window, screen: window }));
  await render(
    <PlannerProvider source={source}>
      <NavigationProvider>
        <Shown />
      </NavigationProvider>
    </PlannerProvider>,
  );
  await act(async () => undefined);
}

export async function tap(name: string | RegExp, index = 0) {
  await fireEvent.press((await screen.findAllByLabelText(name))[index]!);
  await act(async () => undefined);
}
