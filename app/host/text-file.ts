// The app's version of src/host/text-file.ts. Texts are rows in a small database, with the path
// as the key: one write either replaces the whole text or leaves the old one.

import { Storage } from 'expo-sqlite/kv-store';

export function readTextFile(path: string): string | undefined {
  return Storage.getItemSync(path) ?? undefined;
}

export function replaceTextFile(path: string, text: string): void {
  Storage.setItemSync(path, text);
}
