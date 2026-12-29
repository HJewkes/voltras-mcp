// @vitest-environment happy-dom
//
// `#/devices` (VW-854) mounted against a small fake of the Mac's pairing routes. The QR code is
// read back by a decoder from the shapes the page drew.
//
// MUTATIONS (spa-devices-page-dom.test.mutations.json).

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DevicesReply, ListedDevice } from '../remote/pairing-routes.js';
import { forgetWriteToken } from '../spa/api-client.js';
import { codeStateOf, countdown, deviceDetail, OFF_REASONS } from '../spa/devices/devices-model.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// See spa-stop-line-dom.test.ts: the store reads `localStorage` at import.
vi.hoisted(() => {
  if (typeof globalThis.localStorage?.getItem === 'function') return;
  const storage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
});

const { default: jsQR } = await import('jsqr');
const { dashboardStore } = await import('../spa/store.js');
const { DevicesPage } = await import('../spa/devices/DevicesPage.js');

const ADDRESS = 'https://mac.example.ts.net/app';
const CODE_LIFETIME_MS = 5 * 60 * 1000;
const PHONE: ListedDevice = {
  id: 'id-1',
  label: 'Phone',
  kind: 'phone',
  createdAt: '2026-12-01T12:00:00.000Z',
  expiresAt: '2027-03-01T12:00:00.000Z',
  lastSeenAt: null,
};

/** The Mac's routes. `reply: null` is a server without them, which answers 404. */
class FakeMac {
  reply: DevicesReply | null = {
    remoteAccess: { listening: true, reason: null },
    address: ADDRESS,
    codeExpiresAt: null,
    devices: [],
  };
  codesFor: string[] = [];
  failCodes = false;

  fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const method = init.method ?? 'GET';
    if (url === '/api/bootstrap') return Response.json({ token: 'tok' });
    if (this.reply === null) return Response.json({ error: 'not_found' }, { status: 404 });
    if (method === 'POST') return this.issue(JSON.parse(init.body as string) as { kind: string });
    if (method === 'DELETE') {
      const id = url.split('/').pop();
      this.reply.devices = this.reply.devices.filter((device) => device.id !== id);
      return Response.json({ ok: true });
    }
    return Response.json(this.reply);
  };

  private issue({ kind }: { kind: string }): Response {
    if (this.failCodes) return Response.json({ error: 'internal_error' }, { status: 500 });
    this.codesFor.push(kind);
    const expiresAt = new Date(Date.now() + CODE_LIFETIME_MS).toISOString();
    (this.reply as DevicesReply).codeExpiresAt = expiresAt;
    return Response.json({ code: `ABCD234${this.codesFor.length + 1}`, expiresAt });
  }
}

let mac: FakeMac;
let root: Root;

const pass = (ms: number): Promise<void> =>
  act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const text = (): string => document.body.textContent ?? '';
const find = (selector: string): HTMLElement | null => document.querySelector(selector);
const shownCode = (): string | undefined =>
  find('[data-testid="pairing-code"]')?.textContent ?? undefined;

async function press(selector: string): Promise<void> {
  await act(async () => find(selector)?.click());
  await pass(1100);
}

async function mount(): Promise<void> {
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root') as HTMLElement);
  await act(async () => root.render(createElement(DevicesPage)));
  await pass(50);
}

beforeEach(() => {
  vi.useFakeTimers();
  forgetWriteToken();
  mac = new FakeMac();
  vi.stubGlobal('fetch', mac.fetch);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Paint the drawn modules at 8 px each and read them as a camera would. */
function decodeQr(): string | undefined {
  const svg = find('[data-testid="qr"]') as HTMLElement;
  const modules = Number(svg.getAttribute('viewBox')?.split(' ')[2]);
  const px = 8;
  const width = modules * px;
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
  const path = svg.querySelector('path')?.getAttribute('d') ?? '';
  for (const [, x, y] of path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) {
    for (let i = 0; i < px * px; i += 1) {
      const row = Number(y) * px + Math.floor(i / px);
      const at = (row * width + Number(x) * px + (i % px)) * 4;
      pixels.fill(0, at, at + 3);
    }
  }
  return jsQR(pixels, width, width)?.data;
}

describe('the Phones page', () => {
  it('draws a QR code that reads back as the address alone', async () => {
    await mount();
    expect(decodeQr()).toBe(ADDRESS);
    expect(text()).toContain('Or open mac.example.ts.net/app in Safari');
  });

  it('keeps the code out of every address and attribute on the page', async () => {
    await mount();
    expect(shownCode()).toBe('ABCD 2342');
    const html = document.body.innerHTML.replace('>ABCD 2342<', '');
    expect(html).not.toMatch(/ABCD ?2342/);
    expect(window.location.href).not.toContain('ABCD');
  });

  it('counts down and makes a new code when the old one runs out', async () => {
    await mount();
    expect(text()).toMatch(/Works once\. New code in (5:00|4:59)/);
    await pass(CODE_LIFETIME_MS + 1000);
    expect(shownCode()).toBe('ABCD 2343');
  });

  it('makes no new code while nobody can see the page', async () => {
    await mount();
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await pass(CODE_LIFETIME_MS * 3);
    expect(mac.codesFor).toHaveLength(1);
    expect(shownCode()).toBeUndefined();
    hidden.mockRestore();
    await pass(1100);
    expect(shownCode()).toBe('ABCD 2343');
  });

  it('stops showing a used code, and makes another only when asked', async () => {
    await mount();
    Object.assign(mac.reply as DevicesReply, { codeExpiresAt: null, devices: [PHONE] });
    await pass(5000);
    expect(shownCode()).toBeUndefined();
    expect(text()).toContain('That code has been used or no longer works.');
    expect(find('[data-testid="paired-device"]')?.textContent).toContain('Phone');
    expect(mac.codesFor).toHaveLength(1);
    const button = [...document.querySelectorAll<HTMLElement>('[role="button"], button')].find(
      (el) => el.textContent === 'New code',
    );
    await act(async () => button?.click());
    await pass(50);
    expect(shownCode()).toBe('ABCD 2343');
  });

  it('makes a code for an iPad when iPad is chosen', async () => {
    await mount();
    await press('[data-testid="kind-ipad"]');
    expect(mac.codesFor).toEqual(['phone', 'ipad']);
    expect(shownCode()).toBe('ABCD 2343');
    expect(text()).toContain('Turn on Tailscale on the iPad');
  });

  it('does not keep asking when a code cannot be made', async () => {
    mac.failCodes = true;
    const spy = vi.spyOn(mac, 'fetch');
    vi.stubGlobal('fetch', mac.fetch);
    await mount();
    await pass(10_000);
    expect(text()).toContain('Could not make a code.');
    expect(spy.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });

  it('revokes a device', async () => {
    (mac.reply as DevicesReply).devices = [PHONE];
    await mount();
    await press('[aria-label="Revoke Phone"]');
    expect(mac.reply?.devices).toEqual([]);
    expect(text()).toContain('No phone or iPad is paired');
  });

  it('says what a paired device can and cannot do', async () => {
    await mount();
    expect(text()).toContain(
      'They can see the workout, change the rest, and save effort, bodyweight and check-ins. ' +
        'They cannot load or release a unit.',
    );
  });

  it('says a paired device can release the load where the server allows it', async () => {
    const live = {
      session: null,
      devices: [],
      sets: { active: null },
      control: 'release' as const,
    };
    dashboardStore.getState().applySnapshot(live, 0);
    await mount();
    expect(text()).toContain(
      'They can also release the load during a set. They cannot load a unit.',
    );
    dashboardStore.setState(dashboardStore.getInitialState(), true);
  });

  it.each(Object.keys(OFF_REASONS) as (keyof typeof OFF_REASONS)[])(
    'says remote access is off and why for %s, and still lists devices',
    async (reason) => {
      mac.reply = {
        remoteAccess: { listening: false, reason },
        address: null,
        codeExpiresAt: null,
        devices: [PHONE],
      };
      await mount();
      expect(text()).toContain('Remote access is off');
      expect(text()).toContain(OFF_REASONS[reason].why);
      expect(text()).toContain(OFF_REASONS[reason].fix);
      expect(find('[data-testid="qr"]')).toBeNull();
      expect(mac.codesFor).toEqual([]);
      expect(find('[aria-label="Revoke Phone"]')).not.toBeNull();
    },
  );

  it('sends a paired phone to the Mac', async () => {
    mac.reply = null;
    await mount();
    expect(text()).toContain('Open this page on the Mac.');
    expect(mac.codesFor).toEqual([]);
  });
});

describe('the words on the page', () => {
  const at = Date.parse('2026-12-28T12:00:00.000Z');
  const seen = (msAgo: number) => ({ ...PHONE, lastSeenAt: new Date(at - msAgo).toISOString() });

  it.each([
    [seen(5_000), 'Last seen just now'],
    [seen(60_000), 'Last seen 1 minute ago'],
    [seen(2 * 60_000), 'Last seen 2 minutes ago'],
    [seen(3 * 3_600_000), 'Last seen 3 hours ago'],
    [seen(30 * 3_600_000), 'Last seen 1 day ago'],
    [PHONE, 'Paired Dec 1'],
  ])('describe a device', (device, words) => {
    expect(deviceDetail(device, at)).toBe(words);
  });

  it('count down in minutes and seconds', () => {
    const end = new Date(at + 281_000).toISOString();
    expect(countdown(end, at)).toBe('4:41');
    expect(countdown(end, at + 400_000)).toBe('0:00');
  });

  it('tell a live, a used and an expired code apart', () => {
    const expiresAt = new Date(at + 1000).toISOString();
    expect(codeStateOf({ expiresAt }, { codeExpiresAt: expiresAt }, at)).toBe('live');
    expect(codeStateOf({ expiresAt }, { codeExpiresAt: null }, at)).toBe('spent');
    expect(codeStateOf({ expiresAt }, { codeExpiresAt: null }, at + 1000)).toBe('expired');
  });
});
