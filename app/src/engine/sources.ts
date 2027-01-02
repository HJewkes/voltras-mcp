// What stands behind the pages: this phone's own store, or in development a made-up year.

import { log } from '../../../src/logger';
import { dashboardStore } from '../../../src/dashboard/spa/store';
import { createMadeUpPlanChoices } from '../../../src/ui/plan-choice/made-up/source';
import type { PlanChoiceSource } from '../../../src/ui/plan-choice/types';
import { createMadeUpSource } from '../../../src/ui/planner/made-up/source';
import type { PlannerSource } from '../../../src/ui/planner/source';
import { createStoreSource } from '../../../src/ui/planner/store/source';
import type { SyncSource } from '../../../src/sync/host/sync-view';
import { UNIT_CONTROLS } from '../../runtime/real-units';
import type { Runtime } from '../../runtime/runtime';
import { createMadeUpSync } from '../../screens/sync/made-up-sync';
import { appSync } from '../../sync/app-sync';
import { keptAnswers } from '../kept-answers';
import { madeUpDay } from '../made-up-day';
import { madeUpQuestion } from '../made-up-question';
import { madeUpSyncState } from '../made-up-sync-state';
import { openPlanChoices } from './plan-choices';
import { whenFree } from './when-free';

export interface Sources {
  readonly planner: PlannerSource;
  readonly sync: SyncSource;
  readonly planChoices: PlanChoiceSource;
}

export const madeUpSources = (): Sources => ({
  planner: createMadeUpSource(madeUpDay(), keptAnswers),
  sync: createMadeUpSync(madeUpSyncState()),
  planChoices: createMadeUpPlanChoices(madeUpQuestion()),
});

export function storeSources({ state }: Runtime): Sources {
  const { store, exercises } = state;
  const planner = createStoreSource({
    ...{ store, exercises, now: () => new Date() },
    isPractice: UNIT_CONTROLS.units === 'practice',
  });
  return {
    planner: withNews(planner, [(onChange) => appSync.subscribe(onChange), onWorkoutChange]),
    sync: appSync,
    planChoices: openPlanChoices(state, appSync),
  };
}

type Listen = (onChange: () => void) => () => void;

/** A page is also read again after what was not an answer of its own. */
const withNews = (source: PlannerSource, news: readonly Listen[]): PlannerSource => ({
  read: (query) =>
    whenFree(() => source.read(query)).catch((error: unknown) => {
      log.error(`the page ${query.page} could not be read`, error);
      throw error;
    }),
  answer: (answer, answerId) => source.answer(answer, answerId),
  subscribe(onChange) {
    const stops = [source.subscribe(onChange), ...news.map((listen) => listen(onChange))];
    return () => stops.forEach((stop) => stop());
  },
});

/** A workout was started or has ended. */
const onWorkoutChange: Listen = (onChange) =>
  dashboardStore.subscribe(({ snapshot }, { snapshot: before }) => {
    if (snapshot?.session?.sessionId !== before?.session?.sessionId) onChange();
  });
