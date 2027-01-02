// A practice unit that says whether its cable is loaded (VW-1280).
//
// The SDK's own mock reads as loaded from the moment it connects, so every tap that needs slack
// cables is refused after a mock connect. This one reports its cable as a real unit does: slack
// when it connects, loaded once a set starts, slack again after a stop. What reads the report is
// the same for both, so nothing about a real unit's check changes.

import { decodeNotification, VoltraManager, Workout } from '@voltras/node-sdk';
import {
  buildCoreStateReply,
  DEFAULT_SIMULATED_STATE,
  MockBLEAdapter,
} from '@voltras/node-sdk/testing';

export class ReportingMockAdapter extends MockBLEAdapter {
  private state = { ...DEFAULT_SIMULATED_STATE, motorEngaged: false };

  override async write(data: Uint8Array): Promise<void> {
    await super.write(data);
    const isStart = isSame(data, Workout.GO);
    if (!isStart && !isSame(data, Workout.STOP)) return;
    this.state.motorEngaged = isStart;
    // A real unit answers after the write has ended, and the client counts on that order.
    setTimeout(() => this.reportCable(this.state.motorEngaged), 0);
  }

  /** What the cable holds now, loaded or not. */
  protected get cable(): { isLoaded: boolean; weightLbs: number } {
    return { isLoaded: this.state.motorEngaged, weightLbs: this.state.weight };
  }

  /** As when the lifter loads or unloads the cable on the unit itself. */
  protected reportCable(isLoaded: boolean): void {
    this.state.motorEngaged = isLoaded;
    if (this.isLinkAlive()) super.emitNotification(buildCoreStateReply(this.state));
  }

  /** The SDK's mock puts its own idea of the motor in its state report. This one replaces it. */
  protected override emitNotification(data: Uint8Array): void {
    const decoded = decodeNotification(data);
    if (decoded?.type === 'mode_confirmation') this.state.trainingMode = decoded.mode;
    if (decoded?.type !== 'settings_update') return super.emitNotification(data);
    const { baseWeight, trainingMode, motorState } = decoded.settings;
    if (baseWeight !== undefined) this.state.weight = baseWeight;
    if (trainingMode !== undefined) this.state.trainingMode = trainingMode;
    super.emitNotification(motorState === undefined ? data : buildCoreStateReply(this.state));
  }
}

export function reportingMockManager(): VoltraManager {
  return new VoltraManager({
    platform: 'mock',
    adapterFactory: () => new ReportingMockAdapter(),
  });
}

const isSame = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((value, i) => value === b[i]);
