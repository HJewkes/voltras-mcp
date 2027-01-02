import { bytesToHex } from '../../host/bytes';
import { createCallScope } from '../../host/call-scope';
import { openDriver } from '../../host/database';
import { environment, homeFolder } from '../../host/environment';
import { sha256Hex } from '../../host/hash';
import { randomUUID } from '../../host/ids';
import { openTextLog, readTextFile, replaceTextFile } from '../../host/text-file';
import { delay, onNextTurn, quietTimer } from '../../host/timers';
import { parseUrl, steadyNow } from '../../host/web';
import type { Kit } from '../kit';

export const TEXTS_TO_HASH = ['abc', '', '{"load":40}', 'Ünïcode 🏋️', 'x'.repeat(200)];

const HEX = '[0-9a-f]';
const UUID_V4 = new RegExp(`^${HEX}{8}-${HEX}{4}-4${HEX}{3}-[8-9ab]${HEX}{3}-${HEX}{12}$`);

async function browserDigest(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Run in a browser, where expo-crypto and expo-sqlite are real. */
export function hostContract({ describe, it, expect }: Kit): void {
  describe("the app's host files", () => {
    it('give a new version 4 UUID each time', () => {
      const ids = Array.from({ length: 1000 }, () => randomUUID());

      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) expect(id).toMatch(UUID_V4);
    });

    it("give the browser's own digests", async () => {
      for (const text of TEXTS_TO_HASH) expect(sha256Hex(text)).toBe(await browserDigest(text));
    });

    it('write two lowercase digits for each byte of their own part of a buffer', () => {
      expect(bytesToHex(Uint8Array.from([1, 0, 9, 10, 255]).subarray(1))).toBe(
        ['00', '09', '0a', 'ff'].join(''),
      );
    });

    it('keep the latest text, and have none for a path never written', () => {
      replaceTextFile('made-up/sides.json', 'first');
      replaceTextFile('made-up/sides.json', '');
      expect(readTextFile('made-up/sides.json')).toBe('');
      replaceTextFile('made-up/sides.json', 'Zoë 💪');

      expect(readTextFile('made-up/sides.json')).toBe('Zoë 💪');
      expect(readTextFile('made-up/none.json')).toBe(undefined);
    });

    it('keep a log of everything added to it, in order', () => {
      const log = openTextLog('made-up', 'log.jsonl');
      replaceTextFile(log.path, '');
      log.append('one\n');
      openTextLog('made-up', 'log.jsonl').append('two\n');

      expect(readTextFile(log.path)).toBe('one\ntwo\n');
    });

    it('have no settings, and no database that opens by path', () => {
      expect(environment()).toEqual({});
      expect(homeFolder()).toBe('app');
      expect(() => openDriver('made-up.sqlite')).toThrow('openAppDriver');
    });

    it('run what waits for the next turn after the work in hand, unless it is called off', async () => {
      const ran: string[] = [];
      onNextTurn(() => ran.push('next'));
      onNextTurn(() => ran.push('called off'))();
      await Promise.resolve();
      ran.push('now');
      await delay(20);

      expect(ran).toEqual(['now', 'next']);
    });

    it('wait out a delay, and give back a timer that can be cleared', async () => {
      let fired = false;
      clearTimeout(quietTimer(setTimeout(() => (fired = true), 1)));
      await delay(20);

      expect(fired).toBe(false);
    });

    it('read an address, and have a clock that only goes up', async () => {
      expect(parseUrl('https://server.example.ts.net/a')?.pathname).toBe('/a');
      expect(parseUrl('server')).toBe(null);
      const before = steadyNow();
      await delay(5);
      expect(steadyNow() > before).toBe(true);
    });

    it('run a call and pass on its result, without following it', async () => {
      const scope = createCallScope<string>();

      expect(await scope.run('one', async () => scope.current() ?? 'nothing')).toBe('nothing');
    });
  });
}
