import path from 'node:path';
import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { registerCSS, setupAllComponents } from 'react-native-css-interop/test';
import tailwindcss from 'tailwindcss';

const APP_DIR = path.resolve(__dirname, '..');

/** The app's real stylesheet, compiled as the bundler does it, from the app's Tailwind settings. */
export async function compileStyles(): Promise<string> {
  const input = readFileSync(path.join(APP_DIR, 'global.css'), 'utf8');
  const tailwind = tailwindcss({ config: path.join(APP_DIR, 'tailwind.config.js') });
  const { css } = await postcss([tailwind]).process(input, { from: undefined });
  return css;
}

export function loadStyles(css: string): void {
  // NativeWind styles nothing in a test until told to.
  setupAllComponents();
  registerCSS(css, { inlineRem: 14 });
}
