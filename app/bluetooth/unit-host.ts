import type {
  BLEServiceConfig,
  BluetoothHost,
  ConnectOptions,
  Discovery,
  HostScanOptions,
  Peripheral,
} from '@voltras/node-sdk';

import { openLibrary, type BleLibrary, type FoundUnit } from './library';
import { UnitLink } from './unit-link';
import { withLimit } from './with-limit';

const SCAN_MS = 10_000;
/** Long enough to read and answer the iOS permission question. */
const POWER_LIMIT_MS = 30_000;

const WHY_NOT: Record<string, string> = {
  PoweredOff: 'Bluetooth is off. Turn it on, then try again.',
  Unauthorized: 'This app may not use Bluetooth. Allow it in Settings, then try again.',
  Unsupported: 'This device has no Bluetooth that the app can use.',
};

/**
 * Finds units and connects to them, through one library manager for every unit. Nothing starts
 * until `scan()`, `dial()` or `isAvailable()` is called, and it never connects by itself.
 */
export class UnitHost implements BluetoothHost {
  private library: BleLibrary | null = null;
  private readonly links = new Map<string, UnitLink>();
  private scanning = false;
  private disposed = false;

  constructor(
    private readonly ble: BLEServiceConfig,
    private readonly open: () => BleLibrary = openLibrary,
  ) {}

  async scan(options: HostScanOptions = {}): Promise<Discovery[]> {
    if (this.scanning) throw new Error('The app is already looking for units.');
    this.scanning = true;
    const prefix = options.deviceNamePrefix ?? this.ble.deviceNamePrefix ?? '';
    const found = new Map<string, Discovery>();
    try {
      const library = await this.ready();
      await this.collect(library, options.timeout ?? SCAN_MS, (unit) => {
        const name = unit.name ?? unit.localName;
        if (!(name ?? '').startsWith(prefix)) return;
        found.set(unit.id, { id: unit.id, name, rssi: unit.rssi, _origin: this, _payload: null });
      });
    } finally {
      this.scanning = false;
    }
    return [...found.values()];
  }

  async dial(discovery: Discovery, options?: ConnectOptions): Promise<Peripheral> {
    if (discovery._origin !== this) throw new Error('This unit was found by another search.');
    const { id, name } = discovery;
    const library = await this.ready();
    const previous = this.links.get(id);
    if (previous && ['connecting', 'connected'].includes(previous.status)) {
      throw new Error('This unit is already connected, or connecting.');
    }
    const link = new UnitLink(library, this.ble, id, name);
    // Kept before the wait, so a second tap meanwhile is refused.
    this.links.set(id, link);
    try {
      await previous?.waitUntilClosed();
    } catch (error) {
      this.links.set(id, previous!);
      throw error;
    }
    await link.open(options);
    return link;
  }

  async isAvailable(): Promise<boolean> {
    return this.ready().then(
      () => true,
      () => false,
    );
  }

  /** Always empty: the app remembers no unit here, so nothing can connect without a search. */
  async getKnownDiscoveries(): Promise<Discovery[]> {
    return [];
  }

  /** The library's manager stays, because links may still be closing through it. */
  async dispose(): Promise<void> {
    this.disposed = true;
  }

  private async ready(): Promise<BleLibrary> {
    if (this.disposed) throw new Error('This Bluetooth host has been shut down.');
    this.library ??= this.open();
    await this.waitForPower(this.library);
    return this.library;
  }

  private async waitForPower(library: BleLibrary): Promise<void> {
    let subscription: { remove(): void } | undefined;
    const power = new Promise<void>((resolve, reject) => {
      subscription = library.onStateChange((state) => {
        if (state === 'PoweredOn') resolve();
        else if (WHY_NOT[state]) reject(new Error(WHY_NOT[state]));
      }, true);
    });
    try {
      await withLimit(power, POWER_LIMIT_MS, () => new Error('Bluetooth did not start.'));
    } finally {
      subscription?.remove();
    }
  }

  private async collect(
    library: BleLibrary,
    ms: number,
    onFound: (unit: FoundUnit) => void,
  ): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        timer = setTimeout(resolve, ms);
        library
          .startDeviceScan([this.ble.serviceUUID], { allowDuplicates: false }, (error, unit) => {
            if (error) reject(error);
            else if (unit) onFound(unit);
          })
          .catch(reject);
      });
    } finally {
      clearTimeout(timer);
      await library.stopDeviceScan().catch(() => undefined);
    }
  }
}
