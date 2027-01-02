// The app's version of src/host/text-file.ts. Texts are rows in a small database, with the path
// as the key: one write either replaces the whole text or leaves the old one.

import { Storage } from 'expo-sqlite/kv-store';

import type { TextLog } from '../../src/host/text-file';

export type { TextLog };

export function readTextFile(path: string): string | undefined {
  return Storage.getItemSync(path) ?? undefined;
}

export function replaceTextFile(path: string, text: string): void {
  Storage.setItemSync(path, text);
}

/**
 * A text that only grows. Each call writes the whole text again, so it suits short ones. Only the
 * frame recorder uses it, and the app has no setting that turns that on.
 */
export function openTextLog(folder: string, name: string): TextLog {
  const path = `${folder}/${name}`;
  return { path, append: (text) => replaceTextFile(path, (readTextFile(path) ?? '') + text) };
}
