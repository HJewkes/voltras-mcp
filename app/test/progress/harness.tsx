import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@titan-design/react-ui/theme';
import { Dimensions } from 'react-native';
import { ProgressScreen } from '../../screens/progress/ProgressScreen';
import { createMadeUpSync } from '../../screens/sync/made-up-sync';
import { SyncProvider } from '../../screens/sync/use-sync';
import * as links from '../../src/frame/links';
import { NavigationProvider, useNavigation } from '../../src/frame/navigation';
import { pathOf } from '../../src/frame/routes';
import { createMadeUpSource } from '../../../src/ui/planner/made-up/source';
import type { PlannerSource } from '../../../src/ui/planner/source';
import type { PlannerQuery, PlannerViews, ViewOf } from '../../../src/ui/planner/types';
import { PlannerProvider } from '../../../src/ui/planner/use-planner';

export const WIDTHS = { phone: 393, tall: 834, wide: 1194 } as const;
type Size = keyof typeof WIDTHS;

/** Pages that answer with something else than the made-up year. `null`: nothing like it. */
type Changed = { [P in keyof PlannerViews]?: PlannerViews[P] | null | Error };

/** The made-up year, with some of its pages changed. */
export function sourceWith(changed: Changed = {}): PlannerSource {
  const year = createMadeUpSource();
  return {
    read: (query) => {
      const view = changed[query.page];
      if (view === undefined) return year.read(query);
      if (view instanceof Error) return Promise.reject(view);
      if (view === null) return Promise.resolve({ kind: 'none' });
      return Promise.resolve({ kind: 'found', view: view as ViewOf<typeof query> });
    },
    subscribe: (onChange) => year.subscribe(onChange),
    answer: (answer, id) => year.answer(answer, id),
  };
}

export async function madeUp<Q extends PlannerQuery>(query: Q): Promise<ViewOf<Q>> {
  const read = await createMadeUpSource().read(query);
  if (read.kind === 'none') throw new Error(`nothing for ${query.page}`);
  return read.view;
}

let openPath = '';
export const pathNow = (): string => openPath;

function Opened() {
  const { route } = useNavigation();
  openPath = pathOf(route);
  return route.screen === 'progress' ? <ProgressScreen route={route} /> : null;
}

/** Opens a link at one of the three sizes, and waits for what it reads. */
export async function open(
  path: string,
  { size = 'phone', source = sourceWith() }: { size?: Size; source?: PlannerSource } = {},
): Promise<void> {
  const window = { width: WIDTHS[size], height: 900, scale: 2, fontScale: 1 };
  jest.spyOn(Dimensions, 'get').mockReturnValue(window);
  jest.spyOn(links, 'firstPath').mockReturnValue(path);
  await render(
    <ThemeProvider mode="dark">
      <PlannerProvider source={source}>
        <SyncProvider source={createMadeUpSync('paired')}>
          <NavigationProvider>
            <Opened />
          </NavigationProvider>
        </SyncProvider>
      </PlannerProvider>
    </ThemeProvider>,
  );
  await settle();
}

export const settle = (): Promise<void> => act(() => Promise.resolve());

export async function tap(label: string | RegExp): Promise<void> {
  await fireEvent.press(screen.getAllByLabelText(label)[0]!);
  await settle();
}
