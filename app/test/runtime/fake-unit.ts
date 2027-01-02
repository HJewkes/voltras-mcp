import type { VoltraClient } from '@voltras/node-sdk';

import type { LeavingUnit } from '../../runtime/leaving';

type Motor = VoltraClient['motorState'];
type SettingsListener = Parameters<VoltraClient['onSettingsUpdate']>[0];
type LinkListener = Parameters<VoltraClient['onConnectionStateChange']>[0];

/** A made-up unit that behaves as the SDK's client does, with every call it gets written down. */
export class FakeUnit {
  connected = true;
  motorState: Motor = 'unloaded';
  /** What the unit itself holds, which the client learns only from a report. */
  holds: 'engaged' | 'released' = 'released';
  /** The client repeats it to each new listener, however old it is. */
  lastReport: 'engaged' | 'released' = 'released';
  isSilent = false;
  isRecording = false;
  device: ReturnType<LeavingUnit['live']['snapshotDevice']> = { weightLbs: 40 };
  askError: Error | null = null;
  onAsk: () => Promise<void> = async () => undefined;
  readonly settings = new Set<SettingsListener>();
  readonly links = new Set<LinkListener>();
  readonly slot: LeavingUnit & { set?: object };

  constructor(
    public id: string,
    readonly slotId: string,
    readonly log: string[],
  ) {
    const client = fakeClient(this);
    this.slot = {
      slotId,
      // Any other call to a unit is written down, so a test can say that none was made.
      client: new Proxy(client, {
        get: (target, key) =>
          key in target
            ? Reflect.get(target, key)
            : () => void log.push(`${slotId} ${String(key)}`),
      }) as unknown as LeavingUnit['client'],
      live: {
        snapshotDevice: () => this.device,
        snapshotSet: () => this.slot.set,
      },
    };
  }

  /** As the SDK: this ends with the write. What the unit says comes by itself, a little later. */
  async ask(): Promise<void> {
    this.log.push(`${this.slotId} asked`);
    if (this.askError !== null) throw this.askError;
    await this.onAsk();
    if (!this.isSilent) setTimeout(() => this.connected && this.report(this.holds), 20);
  }

  report(motorState: 'engaged' | 'released'): void {
    for (const listener of [...this.settings]) listener({ motorState });
    this.motorState = motorState === 'released' ? 'unloaded' : 'engaged';
  }

  load(): void {
    this.holds = 'engaged';
    this.motorState = 'engaged';
  }

  drop(): void {
    this.connected = false;
    this.motorState = 'unknown';
    for (const listener of [...this.links]) listener('disconnected');
  }
}

function fakeClient(unit: FakeUnit) {
  return {
    isRowingActive: false,
    get isRecording() {
      return unit.isRecording;
    },
    guidedLoadState: { phase: 'idle' },
    get isConnected() {
      return unit.connected;
    },
    get connectedDeviceId() {
      return unit.connected ? unit.id : null;
    },
    get motorState() {
      return unit.motorState;
    },
    refreshDeviceState: () => unit.ask(),
    onSettingsUpdate: (listener: SettingsListener) => {
      unit.settings.add(listener);
      listener({ motorState: unit.lastReport });
      return () => unit.settings.delete(listener);
    },
    onConnectionStateChange: (listener: LinkListener) => {
      unit.links.add(listener);
      return () => unit.links.delete(listener);
    },
  };
}
