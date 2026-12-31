// A scan that could not start because Bluetooth is not ready (VW-1280). No adapter is opened.
//
// MUTATION CONTROL: `bluetooth-ready.test.mutations.json`.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import type { VoltraManager } from '@voltras/node-sdk';

import { mapSdkError } from '../../errors.js';
import { nameBluetoothNotReady, NOT_READY } from '../bluetooth-ready.js';

const scanFailingWith = (err: Error) =>
  nameBluetoothNotReady({ scan: () => Promise.reject(err) } as unknown as VoltraManager)
    .scan()
    .catch((thrown: unknown) => mapSdkError(thrown).code);

it('is named, and any other failure is left as it was', async () => {
  expect(await scanFailingWith(new Error(NOT_READY))).toBe('BLUETOOTH_UNAVAILABLE');
  expect(await scanFailingWith(new Error('something else'))).toBe('UNKNOWN');
});

it('is still what the Bluetooth library says', () => {
  const path = createRequire(import.meta.url).resolve('@stoprocent/noble/lib/noble.js');
  expect(readFileSync(path, 'utf8')).toContain(`new Error('${NOT_READY}')`);
});
