import { File, Paths } from 'expo-file-system';
import type { Keeper } from '../../src/ui/planner/made-up/source';

const file = (): File => new File(Paths.document, 'made-up-answers.json');

/** Keeps the made-up year's answers in the app's own folder. `kept-answers.web.ts` is a browser's. */
export const keptAnswers: Keeper = {
  read: () => (file().exists ? file().textSync() : null),
  write: (text) => file().write(text),
};
