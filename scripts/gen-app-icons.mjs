#!/usr/bin/env node
// gen-app-icons: draw the dashboard's Home Screen icons, two linked diamonds, one per unit
// (VW-1127). The PNGs are committed; rerun only if the drawing or theme changes.
//
// Usage: node scripts/gen-app-icons.mjs   (needs the browser from docs/screenshot-harness.md)

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const OUT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../src/dashboard/spa/public/icons',
);
// `--color-brand-primary` on `--color-background-base`, with an off-white second diamond.
const BRAND = '#ff7900';
const LIGHT = '#f5f1ec';
const BACKGROUND = '#1c1916';

const BOX = 512;
const LINE = 42;
// Wider than LINE, so a background-coloured stroke leaves a gap where one diamond passes under.
const GAP = 72;
const LEFT_DIAMOND = 'M196 134L318 256L196 378L74 256Z';
const RIGHT_DIAMOND = 'M316 134L438 256L316 378L194 256Z';

// The drawing fits the centred circle, 80% wide, that a maskable icon keeps, so all share it.
const ICONS = [
  { file: 'icon-192.png', size: 192 },
  { file: 'icon-512.png', size: 512 },
  { file: 'icon-maskable-512.png', size: 512 },
  { file: 'apple-touch-icon.png', size: 180 },
];

function stroke(d, color, width, cap = 'round') {
  return `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}"
    stroke-linecap="${cap}" stroke-linejoin="round"/>`;
}

// The right diamond covers the left, then a short piece of the left is redrawn on top to link them.
function iconSvg(size) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${BOX} ${BOX}"
    width="${size}" height="${size}" style="display:block">
    <rect width="${BOX}" height="${BOX}" fill="${BACKGROUND}"/>
    ${stroke(LEFT_DIAMOND, BRAND, LINE)}
    ${stroke(RIGHT_DIAMOND, BACKGROUND, GAP)}
    ${stroke(RIGHT_DIAMOND, LIGHT, LINE)}
    ${stroke('M239 177L273 211', BACKGROUND, GAP, 'butt')}
    ${stroke('M221 159L291 229', BRAND, LINE, 'butt')}
  </svg>`;
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  for (const icon of ICONS) {
    await page.setViewportSize({ width: icon.size, height: icon.size });
    await page.setContent(`<body style="margin:0">${iconSvg(icon.size)}</body>`);
    await page.screenshot({ path: path.join(OUT_DIR, icon.file) });
    console.log(`wrote ${icon.file}`);
  }
} finally {
  await browser.close();
}
