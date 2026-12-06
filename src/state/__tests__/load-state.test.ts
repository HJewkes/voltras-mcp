// VW-998: a guided load whose poll window closed may still be loaded. These
// pin what the load verdict reads after a timeout and what settles it.

import { describe, expect, it } from 'vitest';
import type { GuidedLoadState, VoltraClient } from '@voltras/node-sdk';

import {
  deriveLoadState,
  forgetMotorStateOnDisconnect,
  markGuidedLoadTimeout,
  noteMotorCommandResult,
  readSlotLoadState,
  type LoadStateSlot,
} from '../load-state.js';

type MotorState = VoltraClient['motorState'];

function guided(phase: GuidedLoadState['phase']): GuidedLoadState {
  return { phase, countdownRemainingMs: null, fitnessModeRaw: null } as GuidedLoadState;
}

function timedOutSlot(motorAtTimeout: MotorState): LoadStateSlot {
  const slot: LoadStateSlot = {
    client: {
      isConnected: true,
      isRowingActive: false,
      guidedLoadState: guided('timeout'),
      motorState: motorAtTimeout,
    },
  };
  markGuidedLoadTimeout(slot, 1_000);
  return slot;
}

function setMotor(slot: LoadStateSlot, motorState: MotorState): void {
  slot.client = { ...slot.client, motorState };
}

describe('deriveLoadState without a timeout', () => {
  it('reads unloaded for a connected idle unit, as before', () => {
    expect(deriveLoadState(true, guided('idle'), false)).toBe('unloaded');
  });

  it('reads loaded for an active guided load', () => {
    expect(deriveLoadState(true, guided('active'), false)).toBe('loaded');
  });
});

describe('load state after a guided-load timeout', () => {
  it('reads unknown when the only motor report predates the timeout', () => {
    const slot = timedOutSlot('unloaded');
    expect(readSlotLoadState(slot)).toBe('unknown');
    expect(slot.loadUncertainty).toBeDefined();
  });

  it('reads loaded when the device reports the motor engaged', () => {
    const slot = timedOutSlot('unloaded');
    setMotor(slot, 'engaged');
    expect(readSlotLoadState(slot)).toBe('loaded');
  });

  it('settles on a release the device reports after the timeout', () => {
    const slot = timedOutSlot('engaged');
    setMotor(slot, 'unloaded');
    expect(readSlotLoadState(slot)).toBe('unloaded');
    expect(slot.loadUncertainty).toBeUndefined();
  });

  it('reads unknown, not unloaded, while disconnected', () => {
    const slot = timedOutSlot('unloaded');
    slot.client = { ...slot.client, isConnected: false };
    expect(readSlotLoadState(slot)).toBe('unknown');
  });

  it('after a disconnect, stays unknown until the next connection reports a release', () => {
    const slot = timedOutSlot('unloaded');
    forgetMotorStateOnDisconnect(slot);
    setMotor(slot, 'unknown');
    expect(readSlotLoadState(slot)).toBe('unknown');
    setMotor(slot, 'unloaded');
    expect(readSlotLoadState(slot)).toBe('unloaded');
  });

  it('is settled by a confirmed unload even when the old report also read unloaded', () => {
    const slot = timedOutSlot('unloaded');
    noteMotorCommandResult(slot);
    expect(slot.loadUncertainty).toBeUndefined();
    expect(readSlotLoadState(slot)).toBe('unloaded');
  });

  it('is not settled by an unload the device did not confirm', () => {
    const slot = timedOutSlot('unloaded');
    setMotor(slot, 'unknown');
    noteMotorCommandResult(slot);
    expect(readSlotLoadState(slot)).toBe('unknown');
  });
});
