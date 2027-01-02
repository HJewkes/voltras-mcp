import type { Keeper } from '../../src/ui/planner/made-up/source';

const KEY = 'made-up-answers';

export const keptAnswers: Keeper = {
  read: () => window.localStorage.getItem(KEY),
  write: (text) => window.localStorage.setItem(KEY, text),
};
