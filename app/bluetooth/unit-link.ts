import {
  PeripheralLost,
  type BLEServiceConfig,
  type ConnectOptions,
  type NotificationCallback,
  type Peripheral,
  type PeripheralStatus,
  type PeripheralStatusCallback,
  type PeripheralWriteOptions,
} from '@voltras/node-sdk';

import { fromBase64, toBase64 } from './base64';
import type { BleLibrary } from './library';
import { withLimit } from './with-limit';

/** The same limit the SDK uses on the Mac. */
export const WRITE_LIMIT_MS = 8_000;
/** iOS never gives up on a connection by itself, so an old tap could connect much later. */
export const CONNECT_LIMIT_MS = 15_000;
export const CLOSE_LIMIT_MS = 5_000;

const MAY_BE_LOADED = 'The unit may still be loaded.';

/** The unit was told to disconnect and has not, so a write may still be on its way to it. */
export class LinkNotClosed extends Error {
  override readonly name = 'LinkNotClosed';

  constructor(readonly unitId: string) {
    super(
      `The last connection to this unit has not closed. ${MAY_BE_LOADED} ` +
        'Turn Bluetooth off and on, then connect again.',
    );
  }
}

/**
 * One connection to one unit. It never connects again by itself: once it is `lost` or
 * `disconnected` it stays so, and only another `UnitHost.dial()` makes a new one.
 */
export class UnitLink implements Peripheral {
  private current: PeripheralStatus = 'connecting';
  private closing: Promise<void> | null = null;
  private lastWrite: Promise<void> = Promise.resolve();
  private readonly subscriptions: { remove(): void }[] = [];
  private readonly statusListeners = new Set<PeripheralStatusCallback>();
  private readonly dataListeners = new Set<NotificationCallback>();

  constructor(
    private readonly library: BleLibrary,
    private readonly ble: BLEServiceConfig,
    readonly id: string,
    readonly name: string | null,
  ) {}

  get status(): PeripheralStatus {
    return this.current;
  }

  /** Called once, by `UnitHost.dial()`. */
  async open(options: ConnectOptions = {}): Promise<void> {
    try {
      await withLimit(
        this.connect(options),
        CONNECT_LIMIT_MS,
        () => new Error(`The unit did not connect within ${CONNECT_LIMIT_MS / 1000} seconds.`),
      );
      this.setStatus('connected');
    } catch (error) {
      void this.close();
      if (this.current === 'connecting') this.setStatus('disconnected');
      this.stopListening();
      throw error;
    }
  }

  async write(data: Uint8Array, options?: PeripheralWriteOptions): Promise<void> {
    // One at a time: iOS reports an answer per channel, so two writes at once share the first one.
    const turn = this.lastWrite.then(() => {
      if (this.current !== 'connected') throw new PeripheralLost(this.id, this.current);
      return this.send(data, options);
    });
    this.lastWrite = turn.catch(() => undefined);
    return turn;
  }

  onNotification(callback: NotificationCallback): () => void {
    this.dataListeners.add(callback);
    return () => this.dataListeners.delete(callback);
  }

  onStatusChange(callback: PeripheralStatusCallback): () => void {
    this.statusListeners.add(callback);
    return () => this.statusListeners.delete(callback);
  }

  async disconnect(): Promise<void> {
    if (this.current === 'disconnected' || this.current === 'lost') return;
    this.setStatus('disconnecting');
    try {
      await this.waitUntilClosed();
      this.setStatus('disconnected');
    } catch (error) {
      this.setStatus('lost');
      throw error;
    } finally {
      this.stopListening();
    }
  }

  /** Closes the link if nothing has yet, and rejects with `LinkNotClosed` if it stays open. */
  waitUntilClosed(): Promise<void> {
    return withLimit(this.close(), CLOSE_LIMIT_MS, () => new LinkNotClosed(this.id));
  }

  private async connect(options: ConnectOptions): Promise<void> {
    await this.library.connectToDevice(this.id, { autoConnect: false });
    if (this.current !== 'connecting') {
      // Connected after we gave up, so the first close may have come too early.
      this.closing = null;
      void this.close();
      throw new PeripheralLost(this.id, this.current);
    }
    this.subscriptions.push(this.library.onDeviceDisconnected(this.id, () => this.lose()));
    await this.library.discoverAllServicesAndCharacteristicsForDevice(this.id);
    await this.listen();
    if (options.immediateWrite) await this.send(options.immediateWrite);
    if (this.current !== 'connecting') throw new PeripheralLost(this.id, this.current);
  }

  /** Listens on the write channel too when it can notify, as the SDK's own adapters do. */
  private async listen(): Promise<void> {
    const channels = await this.library.characteristicsForDevice(this.id, this.ble.serviceUUID);
    if (this.current !== 'connecting') return;
    const find = (uuid: string) =>
      channels.find((channel) => channel.uuid.toLowerCase() === uuid.toLowerCase());
    const notify = find(this.ble.notifyCharUUID);
    const write = find(this.ble.writeCharUUID);
    if (!notify || !write) throw new Error('This device does not answer like a training unit.');
    this.monitor(notify.uuid);
    if (write.isNotifiable) this.monitor(write.uuid);
  }

  private monitor(channel: string): void {
    const { id, ble } = this;
    const subscription = this.library.monitorCharacteristicForDevice(
      id,
      ble.serviceUUID,
      channel,
      (error, update) => {
        // A link that no longer reports would hide reps and load, so it does not stay open.
        if (error) this.lose();
        else if (update?.value) this.emit(this.dataListeners, fromBase64(update.value));
      },
    );
    this.subscriptions.push(subscription);
  }

  private async send(data: Uint8Array, options?: PeripheralWriteOptions): Promise<void> {
    const { serviceUUID, writeCharUUID } = this.ble;
    const args = [this.id, serviceUUID, writeCharUUID, toBase64(data)] as const;
    const write =
      options?.withResponse === false
        ? this.library.writeCharacteristicWithoutResponseForDevice(...args)
        : this.library.writeCharacteristicWithResponseForDevice(...args);
    try {
      await withLimit(
        write,
        WRITE_LIMIT_MS,
        () => new Error(`the unit did not answer within ${WRITE_LIMIT_MS / 1000} seconds`),
      );
    } catch (error) {
      this.lose();
      const reason = error instanceof Error ? error.message : String(error);
      const message = `Connection closed: ${reason}. ${MAY_BE_LOADED}`;
      throw new PeripheralLost(this.id, this.current, message);
    }
  }

  /** The link ended without being asked to. Closing it also ends a write that still hangs. */
  private lose(): void {
    if (this.current !== 'connected' && this.current !== 'connecting') return;
    // Before the status changes, so a listener that dials at once finds the link closing.
    void this.close();
    this.setStatus('lost');
    this.stopListening();
  }

  private close(): Promise<void> {
    // The library refuses only when there is no link left to close.
    this.closing ??= this.library.cancelDeviceConnection(this.id).then(
      () => undefined,
      () => undefined,
    );
    return this.closing;
  }

  private stopListening(): void {
    for (const subscription of this.subscriptions.splice(0)) subscription.remove();
  }

  private setStatus(next: PeripheralStatus): void {
    this.current = next;
    this.emit(this.statusListeners, next);
  }

  private emit<T>(listeners: Set<(value: T) => void>, value: T): void {
    for (const listener of [...listeners]) {
      try {
        listener(value);
      } catch (error) {
        console.error('A Bluetooth listener failed:', error);
      }
    }
  }
}
