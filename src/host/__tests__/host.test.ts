// What every version of the host files must do (VW-1301). Made-up data only.
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { bytesToHex } from '../bytes.js';
import { createCallScope } from '../call-scope.js';
import { sha256Hex } from '../hash.js';
import { environment, homeFolder } from '../environment.js';
import { randomUUID } from '../ids.js';
import { openTextLog, readTextFile, replaceTextFile } from '../text-file.js';
import { delay, onNextTurn, quietTimer } from '../timers.js';

describe('ids', () => {
  it('gives a new version 4 UUID each time', () => {
    const ids = Array.from({ length: 1000 }, () => randomUUID());

    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
  });
});

describe('hash', () => {
  it('gives the published SHA-256 digest of a known text', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it.each(['', '{"load":40}', 'Ünïcode 🏋️', 'x'.repeat(200)])('matches Node for %j', (text) => {
    expect(sha256Hex(text)).toBe(createHash('sha256').update(text, 'utf8').digest('hex'));
  });
});

describe('bytes', () => {
  it('writes two lowercase digits for each byte', () => {
    expect(bytesToHex(Uint8Array.from([0, 9, 10, 255]))).toBe('00090aff');
  });

  it('reads only its own part of a shared buffer', () => {
    expect(bytesToHex(Uint8Array.from([1, 2, 3, 4]).subarray(1, 3))).toBe('0203');
  });
});

describe('timers', () => {
  it('does not hold the process open, and can still be cleared', () => {
    const timer = quietTimer(setTimeout(() => {}, 60_000));

    expect(timer.hasRef()).toBe(false);
    clearTimeout(timer);
  });

  it('runs on the next turn of the event loop, not before the promises of this one', async () => {
    const order: string[] = [];
    const ran = new Promise<void>((resolve) => onNextTurn(() => resolve(void order.push('turn'))));
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    order.push('promises');
    await ran;

    expect(order).toEqual(['promises', 'turn']);
  });

  it('does not run on the next turn once it is called off', async () => {
    let ran = false;
    onNextTurn(() => (ran = true))();
    await delay(5);

    expect(ran).toBe(false);
  });

  it('waits out a delay', async () => {
    await expect(delay(1)).resolves.toBeUndefined();
  });
});

describe('text files', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'host-text-file-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('has no text for a file that does not exist', () => {
    expect(readTextFile(join(dir, 'none.json'))).toBeUndefined();
  });

  it('throws when the path cannot be read as a file', () => {
    expect(() => readTextFile(dir)).toThrow();
  });

  it('replaces the text, creates the folder and leaves no other file', () => {
    const path = join(dir, 'new', 'sides.json');

    replaceTextFile(path, 'first');
    replaceTextFile(path, 'second');

    expect(readTextFile(path)).toBe('second');
    expect(readdirSync(join(dir, 'new'))).toEqual(['sides.json']);
  });
});

describe('text log', () => {
  it('keeps every text in order, in a folder it creates', () => {
    const dir = mkdtempSync(join(tmpdir(), 'host-text-log-'));
    const log = openTextLog(join(dir, 'new'), 'log.jsonl');

    log.append('one\n');
    log.append('two\n');

    expect(log.path).toBe(join(dir, 'new', 'log.jsonl'));
    expect(readTextFile(log.path)).toBe('one\ntwo\n');
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('environment', () => {
  it('has the settings of this process and a folder for its files', () => {
    expect(environment().TZ).toBe(process.env.TZ);
    expect(homeFolder()).toBe(homedir());
  });
});

describe('call scope', () => {
  it('keeps two calls apart through their waits', async () => {
    const scope = createCallScope<string>();
    const read = async (): Promise<string | undefined> => {
      await delay(1);
      return scope.current();
    };

    const seen = await Promise.all([scope.run('one', read), scope.run('two', read)]);

    expect(seen).toEqual(['one', 'two']);
    expect(scope.current()).toBeUndefined();
  });
});
