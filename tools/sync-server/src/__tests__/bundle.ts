import { join } from 'node:path';
import { build } from 'vite';

/**
 * Bundles a TypeScript file so that a test can run it in a process of its own, where Vitest is not
 * there to translate it. Returns the script's path.
 */
export async function bundleScript(entry: string, folder: string): Promise<string> {
  await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      ssr: entry,
      outDir: folder,
      emptyOutDir: false,
      target: 'node22',
      rollupOptions: { output: { entryFileNames: 'script.mjs' } },
    },
  });
  return join(folder, 'script.mjs');
}
