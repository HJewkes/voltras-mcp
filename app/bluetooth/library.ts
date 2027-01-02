import { BleManager } from 'react-native-ble-plx';

interface Subscription {
  remove(): void;
}

export interface FoundUnit {
  id: string;
  name: string | null;
  localName: string | null;
  rssi: number | null;
}

export interface Channel {
  uuid: string;
  isNotifiable: boolean;
}

/** The part of react-native-ble-plx the app uses. Tests pass a fake. */
export interface BleLibrary {
  onStateChange(listener: (state: string) => void, emitCurrentState: boolean): Subscription;
  startDeviceScan(
    services: string[],
    options: { allowDuplicates: boolean },
    listener: (error: Error | null, unit: FoundUnit | null) => void,
  ): Promise<void>;
  stopDeviceScan(): Promise<void>;
  connectToDevice(id: string, options: { autoConnect: boolean }): Promise<unknown>;
  cancelDeviceConnection(id: string): Promise<unknown>;
  onDeviceDisconnected(id: string, listener: () => void): Subscription;
  discoverAllServicesAndCharacteristicsForDevice(id: string): Promise<unknown>;
  characteristicsForDevice(id: string, service: string): Promise<Channel[]>;
  writeCharacteristicWithResponseForDevice(
    id: string,
    service: string,
    channel: string,
    base64: string,
  ): Promise<unknown>;
  writeCharacteristicWithoutResponseForDevice(
    id: string,
    service: string,
    channel: string,
    base64: string,
  ): Promise<unknown>;
  monitorCharacteristicForDevice(
    id: string,
    service: string,
    channel: string,
    listener: (error: Error | null, update: { value: string | null } | null) => void,
  ): Subscription;
}

/**
 * Starts Bluetooth, which makes iOS ask for permission the first time. The library keeps one
 * manager per app and hands the same one back on every call.
 */
export function openLibrary(): BleLibrary {
  return new BleManager();
}
