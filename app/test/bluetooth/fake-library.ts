import type { BleLibrary, Channel, FoundUnit } from '../../bluetooth/library';

type DataListener = Parameters<BleLibrary['monitorCharacteristicForDevice']>[3];
type Step = 'connect' | 'write' | 'close';

export const BLE_CONFIG = {
  serviceUUID: 'service',
  notifyCharUUID: 'notify',
  writeCharUUID: 'write',
};
export const encode = (text: string): Uint8Array => Uint8Array.from(Buffer.from(text));
export const decode = (base64: string): string => Buffer.from(base64, 'base64').toString();

/** One made-up unit. A step named in `hangs` never settles. */
export class FakeUnit {
  connected = false;
  readonly hangs = new Set<Step>();
  readonly writes: string[] = [];
  readonly dataListeners = new Set<DataListener>();
  readonly disconnectListeners = new Set<() => void>();
  onWrite: (base64: string) => Promise<void> = async () => undefined;

  constructor(
    readonly id: string,
    readonly name: string,
  ) {}

  /** Runs `work`, or never settles when this step hangs. */
  async step<T>(name: Step, work: () => T | Promise<T>): Promise<T> {
    return this.hangs.has(name) ? new Promise<never>(() => undefined) : work();
  }

  report(base64: string): void {
    for (const listener of [...this.dataListeners]) listener(null, { value: base64 });
  }

  /** iOS gives no reason, whether the unit dropped out or was asked to disconnect. */
  drop(): void {
    this.connected = false;
    for (const listener of [...this.disconnectListeners]) listener();
  }
}

function subscribe<T>(listeners: Set<T>, listener: T): { remove(): void } {
  listeners.add(listener);
  return { remove: () => void listeners.delete(listener) };
}

/** Stands in for react-native-ble-plx, as its iOS half behaves. It has no radio. */
export class FakeLibrary implements BleLibrary {
  power = 'PoweredOn';
  channels: Channel[] = [
    { uuid: BLE_CONFIG.notifyCharUUID, isNotifiable: true },
    { uuid: BLE_CONFIG.writeCharUUID, isNotifiable: false },
  ];
  readonly dials: string[] = [];
  readonly closes: string[] = [];
  private readonly units: Map<string, FakeUnit>;

  constructor(...units: FakeUnit[]) {
    this.units = new Map(units.map((unit) => [unit.id, unit]));
  }

  onStateChange(listener: (state: string) => void): { remove(): void } {
    void Promise.resolve().then(() => listener(this.power));
    return { remove: () => undefined };
  }

  async startDeviceScan(
    _services: string[],
    _options: object,
    listener: (error: Error | null, unit: FoundUnit | null) => void,
  ): Promise<void> {
    for (const { id, name } of this.units.values()) {
      listener(null, { id, name, localName: null, rssi: -50 });
    }
  }

  async stopDeviceScan(): Promise<void> {}

  connectToDevice(id: string): Promise<unknown> {
    this.dials.push(id);
    const unit = this.unit(id);
    return unit.step('connect', () => (unit.connected = true));
  }

  cancelDeviceConnection(id: string): Promise<unknown> {
    this.closes.push(id);
    const unit = this.unit(id);
    return unit.step('close', () => {
      if (!unit.connected) throw new Error('Operation was cancelled');
      unit.drop();
    });
  }

  onDeviceDisconnected(id: string, listener: () => void): { remove(): void } {
    return subscribe(this.unit(id).disconnectListeners, listener);
  }

  async discoverAllServicesAndCharacteristicsForDevice(): Promise<void> {}

  async characteristicsForDevice(): Promise<Channel[]> {
    return this.channels;
  }

  writeCharacteristicWithResponseForDevice(
    id: string,
    _service: string,
    _channel: string,
    base64: string,
  ): Promise<unknown> {
    const unit = this.unit(id);
    unit.writes.push(base64);
    return unit.step('write', () => unit.onWrite(base64));
  }

  writeCharacteristicWithoutResponseForDevice = this.writeCharacteristicWithResponseForDevice;

  monitorCharacteristicForDevice(
    id: string,
    _service: string,
    _channel: string,
    listener: DataListener,
  ): { remove(): void } {
    return subscribe(this.unit(id).dataListeners, listener);
  }

  private unit(id: string): FakeUnit {
    const unit = this.units.get(id);
    if (!unit) throw new Error(`No fake unit ${id}`);
    return unit;
  }
}
