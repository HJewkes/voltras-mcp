import type { ScreenSource } from '../../ui/source/screen-source.js';
import type { Snapshot } from './adapter';
import { webSource } from './web-source';

let inUse: ScreenSource<Snapshot> = webSource;

/** What stands behind every shared screen: the dashboard's server, unless an app says otherwise. */
export const screenSource = (): ScreenSource<Snapshot> => inUse;

/** An app calls this before it draws a shared screen, with the engine it runs itself (VW-1298). */
export function setScreenSource(source: ScreenSource<Snapshot>): void {
  inUse = source;
}
