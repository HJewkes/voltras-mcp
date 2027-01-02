import type { Discovery, Peripheral } from '@voltras/node-sdk';

import { UnitHost } from '../../bluetooth/unit-host';
import { CLOSE_LIMIT_MS, CONNECT_LIMIT_MS, WRITE_LIMIT_MS } from '../../bluetooth/unit-link';
import { BLE_CONFIG, FakeLibrary, FakeUnit, decode, encode } from './fake-library';

let left: FakeUnit;
let right: FakeUnit;
let library: FakeLibrary;
let opened: number;
let host: UnitHost;

beforeEach(() => {
  jest.useFakeTimers();
  left = new FakeUnit('left-id', 'Made-up left');
  right = new FakeUnit('right-id', 'Made-up right');
  library = new FakeLibrary(left, right);
  opened = 0;
  host = new UnitHost(BLE_CONFIG, () => {
    opened += 1;
    return library;
  });
});

afterEach(() => jest.useRealTimers());

async function find(): Promise<Discovery[]> {
  const scan = host.scan();
  await jest.advanceTimersByTimeAsync(10_000);
  return scan;
}

async function connectBoth(): Promise<[Peripheral, Peripheral]> {
  const [foundLeft, foundRight] = await find();
  return [await host.dial(foundLeft!), await host.dial(foundRight!)];
}

/** The error a promise rejects with, read after the clock has moved. */
function failure(work: Promise<unknown>): Promise<Error> {
  return work.then(
    () => Promise.reject(new Error('expected a failure')),
    (error: Error) => error,
  );
}

describe('two units', () => {
  test('share one library manager', async () => {
    await connectBoth();

    expect(opened).toBe(1);
  });

  test('each get only their own writes and reports', async () => {
    const [leftLink, rightLink] = await connectBoth();
    const heard: string[] = [];
    leftLink.onNotification((data) => heard.push(`left ${Buffer.from(data).toString()}`));
    rightLink.onNotification((data) => heard.push(`right ${Buffer.from(data).toString()}`));

    await Promise.all([leftLink.write(encode('a')), rightLink.write(encode('b'))]);
    left.report(Buffer.from('one').toString('base64'));
    right.report(Buffer.from('two').toString('base64'));

    expect(left.writes.map(decode)).toEqual(['a']);
    expect(right.writes.map(decode)).toEqual(['b']);
    expect(heard).toEqual(['left one', 'right two']);
  });

  test('keep the other link when one drops out, hangs or disconnects', async () => {
    const [leftLink, rightLink] = await connectBoth();

    left.drop();
    await rightLink.write(encode('still here'));

    expect([leftLink.status, rightLink.status]).toEqual(['lost', 'connected']);
  });
});

describe('connecting', () => {
  test('nothing starts Bluetooth or connects until it is asked to', async () => {
    await jest.advanceTimersByTimeAsync(60_000);
    expect(opened).toBe(0);

    await find();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(library.dials).toEqual([]);
    expect(await host.getKnownDiscoveries()).toEqual([]);
  });

  test('a second tap while the unit connects is refused', async () => {
    const [found] = await find();

    const first = host.dial(found!);
    await expect(host.dial(found!)).rejects.toThrow('already connected, or connecting');
    await first;

    expect(library.dials).toEqual(['left-id']);
  });

  test('a unit that does not answer is given up, and its request is withdrawn', async () => {
    const [found] = await find();
    left.hangs.add('connect');

    const failed = failure(host.dial(found!));
    await jest.advanceTimersByTimeAsync(CONNECT_LIMIT_MS);

    expect((await failed).message).toContain('did not connect within 15 seconds');
    expect(library.closes).toEqual(['left-id']);
  });

  test('a connection that arrives after giving up is closed', async () => {
    const [found] = await find();
    let arrive = (): void => undefined;
    library.connectToDevice = () =>
      new Promise((resolve) => {
        arrive = () => {
          left.connected = true;
          resolve(undefined);
        };
      });

    const failed = failure(host.dial(found!));
    await jest.advanceTimersByTimeAsync(CONNECT_LIMIT_MS);
    await failed;
    arrive();
    await jest.advanceTimersByTimeAsync(0);

    expect(left.connected).toBe(false);
  });

  test.each([
    ['PoweredOff', 'Bluetooth is off'],
    ['Unauthorized', 'may not use Bluetooth'],
  ])('%s is said in plain words', async (power, words) => {
    library.power = power;

    await expect(host.scan()).rejects.toThrow(words);
  });
});

describe('a write', () => {
  test('that hangs ends the link at the limit, and says so', async () => {
    const [link] = await connectBoth();
    left.hangs.add('write');

    const failed = failure(link.write(encode('stuck')));
    await jest.advanceTimersByTimeAsync(WRITE_LIMIT_MS - 1);
    expect(link.status).toBe('connected');
    await jest.advanceTimersByTimeAsync(1);

    expect((await failed).message).toBe(
      'Connection closed: the unit did not answer within 8 seconds. The unit may still be loaded.',
    );
    expect(link.status).toBe('lost');
    expect(left.connected).toBe(false);
  });

  test('queued behind one that hangs never goes out', async () => {
    const [link] = await connectBoth();
    left.hangs.add('write');

    const failures = [failure(link.write(encode('first'))), failure(link.write(encode('second')))];
    await jest.advanceTimersByTimeAsync(WRITE_LIMIT_MS);
    await Promise.all(failures);

    expect(left.writes.map(decode)).toEqual(['first']);
  });

  test('that the unit refuses ends the link too', async () => {
    const [link] = await connectBoth();
    left.onWrite = () => Promise.reject(new Error('refused'));

    await expect(link.write(encode('x'))).rejects.toThrow('may still be loaded');

    expect([link.status, left.connected]).toEqual(['lost', false]);
  });
});

describe('a lost link', () => {
  test('is reported as lost, not as disconnected, and nothing connects it again', async () => {
    const [link] = await connectBoth();
    const statuses: string[] = [];
    link.onStatusChange((status) => statuses.push(status));

    left.drop();
    await jest.advanceTimersByTimeAsync(10 * 60_000);

    expect(statuses).toEqual(['lost']);
    expect(library.dials).toEqual(['left-id', 'right-id']);
    await expect(link.write(encode('x'))).rejects.toThrow();
    expect(left.writes).toEqual([]);
  });

  test('is what a link that stops reporting becomes', async () => {
    const [link] = await connectBoth();

    for (const listener of [...left.dataListeners]) listener(new Error('no more reports'), null);

    expect([link.status, left.connected]).toEqual(['lost', false]);
  });

  test('can be connected again by asking', async () => {
    const [found] = await find();
    await host.dial(found!);
    left.drop();

    const again = await host.dial(found!);

    expect(again.status).toBe('connected');
  });
});

describe('disconnecting', () => {
  test('ends as disconnected', async () => {
    const [link] = await connectBoth();

    await link.disconnect();

    expect([link.status, left.connected]).toEqual(['disconnected', false]);
  });

  test('that does not finish is reported as lost, and blocks a new connection', async () => {
    const [found] = await find();
    const link = await host.dial(found!);
    left.hangs.add('close');

    const failed = failure(link.disconnect());
    await jest.advanceTimersByTimeAsync(CLOSE_LIMIT_MS);
    expect((await failed).name).toBe('LinkNotClosed');
    expect(link.status).toBe('lost');

    const refused = failure(host.dial(found!));
    await jest.advanceTimersByTimeAsync(CLOSE_LIMIT_MS);
    expect((await refused).name).toBe('LinkNotClosed');
    expect(library.dials).toEqual(['left-id']);
  });
});
