// @vitest-environment happy-dom
//
// The page an unpaired phone sees (VW-854), with its own script run against its own markup.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { PAIR_SCRIPT, renderPairPage } from '../pair-page.js';

interface Device {
  /** Media queries that match. */
  media?: string[];
  /** Safari's own flag for a Home Screen app. */
  standalone?: boolean;
}

function open({ media = [], standalone }: Device = {}): void {
  document.documentElement.innerHTML = renderPairPage('nonce').html.replace(/<script.*/s, '');
  const matchMedia = (query: string) => ({ matches: media.includes(query) });
  vi.stubGlobal('matchMedia', matchMedia);
  Object.assign(window, { matchMedia });
  Object.defineProperty(navigator, 'standalone', { value: standalone, configurable: true });
  new Function(PAIR_SCRIPT)();
}

const APP: Device = { media: ['(display-mode: standalone)'] };
const at = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const shown = (): string[] =>
  ['install', 'enter', 'paired'].filter((id) => !(at(id) as HTMLElement).hidden);

/** Submit a code against a server that answers `reply`. Resolves to what was sent. */
async function submit(code: string, reply: () => Promise<Response>): Promise<unknown[]> {
  const fetch = vi.fn(reply);
  vi.stubGlobal('fetch', fetch);
  (at('code') as HTMLInputElement).value = code;
  at('pair').dispatchEvent(new Event('submit', { cancelable: true }));
  await vi.waitFor(() => expect(at('status').textContent !== 'Pairing' || shown()[0] === 'paired'));
  await new Promise((resolve) => setTimeout(resolve, 0));
  return fetch.mock.calls[0] as unknown[];
}

afterEach(() => vi.unstubAllGlobals());

describe('the pairing page', () => {
  it('explains Add to Home Screen in a browser and shows no code field', () => {
    open();
    expect(shown()).toEqual(['install']);
    expect(at('install').querySelector('input')).toBeNull();
    expect(at('install').textContent).toContain('Tap Add to Home Screen');
  });

  it.each([
    ['display-mode', APP],
    ['fullscreen', { media: ['(display-mode: fullscreen)'] }],
    ["Safari's own flag", { standalone: true }],
  ])('asks for the code in the installed app, told by %s', (_name, device) => {
    open(device);
    expect(shown()).toEqual(['enter']);
  });

  it('leaves a way to the code field when the app is mistaken for a browser', () => {
    open();
    at('installed').click();
    expect(shown()).toEqual(['enter']);
  });

  it('names the iPad on a large screen', () => {
    open({ media: ['(min-width: 600px) and (min-height: 600px)', '(display-mode: standalone)'] });
    expect(at('enter').querySelector('h1')?.textContent).toBe('Pair this iPad');
    open(APP);
    expect(at('enter').querySelector('h1')?.textContent).toBe('Pair this phone');
  });

  it('sends the code in the body, never in the address, then says what it can do', async () => {
    open(APP);
    const [url, init] = await submit('ABCD 2345', async () => new Response('{}'));
    expect(url).toBe('/api/pair');
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({ code: 'ABCD 2345' });
    expect(shown()).toEqual(['paired']);
    const text = at('paired').textContent ?? '';
    for (const line of [
      'Show the workout',
      'Add rest time or skip a rest',
      'Save effort after a set',
      'Save bodyweight and check-ins',
      'Load, release or stop a unit',
    ]) {
      expect(text).toContain(line);
    }
  });

  it.each([
    ['a refused code', async () => new Response('{}', { status: 403 }), 'did not work'],
    ['a failed save', async () => new Response('{}', { status: 500 }), 'could not save'],
    ['no answer', () => Promise.reject(new Error('offline')), 'did not answer'],
  ])('says so and lets them try again after %s', async (_name, reply, words) => {
    open(APP);
    await submit('ABCD 2345', reply);
    expect(at('status').textContent).toContain(words);
    expect(shown()).toEqual(['enter']);
    expect((at('send') as HTMLButtonElement).disabled).toBe(false);
  });

  it('runs only its own script', () => {
    const page = renderPairPage('abc');
    expect(page.html.match(/<script/g)).toHaveLength(1);
    expect(page.html).toContain('<script nonce="abc">');
    expect(page.contentSecurityPolicy).toContain("script-src 'nonce-abc'");
  });
});
