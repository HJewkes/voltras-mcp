// The dashboard as a Home Screen app (VW-1127): the page links a manifest and icons that the
// sidecar really serves, with the right type and size, wherever the page is hosted.

import type * as NodeFs from 'node:fs';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { startDashboardServer, type DashboardServerState } from '../server.js';
import { DashboardChrome, frameStyle } from '../spa/panels/DashboardChrome.js';

// The server reads the built bundle in `dist/spa`, which a unit run does not have. Vite copies
// `public/` there unchanged, so this serves the source files from the same request paths.
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof NodeFs>();
  const fromSource = (path: unknown): unknown =>
    typeof path === 'string'
      ? path.replace(/([\\/]src[\\/])spa([\\/])/, '$1dashboard$2spa$2public$2')
      : path;
  const read = fs.readFileSync as (path: unknown, options?: unknown) => unknown;
  const readFileSync = (path: unknown, options?: unknown): unknown =>
    read(fromSource(path), options);
  return { ...fs, readFileSync, default: { ...fs, readFileSync } };
});

const SPA_BASE = '/app/';
const INDEX_HTML = readFileSync(new URL('../spa/index.html', import.meta.url), 'utf8');
const THEME_CSS = readFileSync(
  new URL('../../../node_modules/@titan-design/react-ui/src/theme/global.css', import.meta.url),
  'utf8',
);

interface Manifest {
  start_url: string;
  scope: string;
  display: string;
  background_color: string;
  theme_color: string;
  icons: { src: string; sizes: string; type: string; purpose: string }[];
}

let origin = '';
let close: () => Promise<void> = async () => {};

beforeAll(async () => {
  const handle = await startDashboardServer({ port: 0, state: {} as DashboardServerState });
  origin = `http://127.0.0.1:${handle.port}`;
  close = () => handle.close();
});
afterAll(() => close());

/** A `<link>`'s URL as the built page carries it: Vite prefixes a public path with the base. */
function linkUrl(rel: string): string {
  const href = new RegExp(`<link rel="${rel}"[^>]*href="/([^"]+)"`).exec(INDEX_HTML)?.[1];
  if (href === undefined) throw new Error(`index.html has no ${rel} link`);
  return `${origin}${SPA_BASE}${href}`;
}

function metaContent(name: string): string | undefined {
  return new RegExp(`<meta name="${name}" content="([^"]+)"`).exec(INDEX_HTML)?.[1];
}

async function fetchManifest(): Promise<Manifest> {
  return (await (await fetch(linkUrl('manifest'))).json()) as Manifest;
}

/** Width and height from a PNG's header, which a mislabelled or empty file does not have. */
async function pngSize(url: string): Promise<string> {
  const res = await fetch(url);
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('image/png');
  const body = Buffer.from(await res.arrayBuffer());
  expect(body.toString('latin1', 1, 4)).toBe('PNG');
  return `${body.readUInt32BE(16)}x${body.readUInt32BE(20)}`;
}

describe('the web app manifest', () => {
  it('is served as a manifest and asks for a standalone window', async () => {
    const res = await fetch(linkUrl('manifest'));

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/manifest+json; charset=utf-8');
    expect(((await res.json()) as Manifest).display).toBe('standalone');
  });

  it('names only icons that exist at the size and type it states', async () => {
    const { icons } = await fetchManifest();

    expect(icons.map((icon) => icon.purpose)).toEqual(['any', 'any', 'maskable']);
    for (const icon of icons) {
      expect(icon.type).toBe('image/png');
      expect(await pngSize(new URL(icon.src, linkUrl('manifest')).href)).toBe(icon.sizes);
    }
  });

  it.each(['http://127.0.0.1:7723', 'https://dashboard.example'])(
    'starts at /app and keeps the page in scope on %s',
    async (host) => {
      const { start_url, scope } = await fetchManifest();
      const manifestUrl = `${host}${SPA_BASE}manifest.webmanifest`;

      expect(new URL(start_url, manifestUrl).href).toBe(`${host}/app`);
      expect(new URL(scope, manifestUrl).href).toBe(`${host}/app`);
    },
  );
});

describe('the page head', () => {
  it('links an apple-touch-icon at the size it states', async () => {
    expect(await pngSize(linkUrl('apple-touch-icon'))).toBe('180x180');
  });

  it('uses the theme background for the status bar and the launch screen', async () => {
    const themed = /--color-background-base:\s*(#\w{6})/.exec(THEME_CSS)?.[1]?.toLowerCase();
    const manifest = await fetchManifest();

    expect(metaContent('theme-color')).toBe(themed);
    expect(manifest.theme_color).toBe(themed);
    expect(manifest.background_color).toBe(themed);
  });

  it('lets the page draw behind the notch, which is what turns the insets on', () => {
    expect(metaContent('viewport')).toContain('viewport-fit=cover');
  });

  it('registers no service worker', () => {
    expect(INDEX_HTML).not.toMatch(/serviceWorker\s*\.\s*register/);
    expect(readFileSync(new URL('../spa/main.tsx', import.meta.url), 'utf8')).not.toContain(
      'serviceWorker',
    );
  });
});

describe('the page frame', () => {
  it('pads by the insets alone, so a desktop with none keeps its layout', () => {
    const markup = renderToStaticMarkup(
      createElement(DashboardChrome, { route: { name: 'live' }, children: null }),
    );
    const { paddingTop, paddingRight, paddingBottom, paddingLeft } = frameStyle(1920);

    expect([paddingTop, paddingRight, paddingBottom, paddingLeft]).toEqual([
      'env(safe-area-inset-top)',
      'env(safe-area-inset-right)',
      'env(safe-area-inset-bottom)',
      'env(safe-area-inset-left)',
    ]);
    expect(markup).toContain('height:100vh;width:100vw');
    expect(markup).toContain('padding-top:env(safe-area-inset-top)');
  });

  it('leaves the bottom inset to the nav bar on a phone, so it is not added twice', () => {
    expect(frameStyle(393).paddingBottom).toBe(0);
    expect(frameStyle(820).paddingBottom).toBe('env(safe-area-inset-bottom)');
  });
});
