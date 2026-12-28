#!/usr/bin/env node
// gen-app-icons: draw the dashboard's Home Screen icons from titan's `VoltrasMark`, the outlined
// diamond in the top bar (VW-1127). The PNGs are committed; rerun only if the mark or theme changes.
//
// Usage: node scripts/gen-app-icons.mjs   (needs the browser from docs/screenshot-harness.md)

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const OUT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../src/dashboard/spa/public/icons',
);
// titan `VoltrasMark` on its 24-unit box, with `--color-brand-primary` on `--color-background-base`.
const MARK_PATH = 'M12 2L22 12L12 22L2 12Z';
const MARK_BOX = 24;
const BRAND = '#ff7900';
const BACKGROUND = '#1c1916';

// `markShare` is the mark's box as a share of the canvas. A maskable icon may lose everything
// outside a centred circle 80% wide, so its mark is smaller.
const ICONS = [
  { file: 'icon-192.png', size: 192, markShare: 0.7 },
  { file: 'icon-512.png', size: 512, markShare: 0.7 },
  { file: 'icon-maskable-512.png', size: 512, markShare: 0.56 },
  { file: 'apple-touch-icon.png', size: 180, markShare: 0.7 },
];

function iconSvg({ size, markShare }) {
  const scale = (size * markShare) / MARK_BOX;
  const offset = (size * (1 - markShare)) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" style="display:block">
    <rect width="100%" height="100%" fill="${BACKGROUND}"/>
    <path transform="translate(${offset} ${offset}) scale(${scale})" d="${MARK_PATH}"
      fill="none" stroke="${BRAND}" stroke-width="2" stroke-linejoin="round"/>
  </svg>`;
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  for (const icon of ICONS) {
    await page.setViewportSize({ width: icon.size, height: icon.size });
    await page.setContent(`<body style="margin:0">${iconSvg(icon)}</body>`);
    await page.screenshot({ path: path.join(OUT_DIR, icon.file) });
    console.log(`wrote ${icon.file}`);
  }
} finally {
  await browser.close();
}
