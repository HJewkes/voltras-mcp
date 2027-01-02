// The app's version of src/host/environment.ts. An app is started with no settings of its own, so
// each one keeps its default unless the app passes another.

export function environment(): Record<string, string | undefined> {
  return {};
}

/** Not a folder. It starts the names that `text-file.ts` keeps texts under. */
export function homeFolder(): string {
  return 'app';
}
