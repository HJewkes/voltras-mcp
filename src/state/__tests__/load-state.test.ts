// VW-998: a guided load whose poll window closed may still be loaded. These
// pin what the load verdict reads after a timeout and what settles it.

import { describe, expect, it } from 'vitest';
import type { GuidedLoadState, VoltraClient } from '@voltras/node-sdk';

import {
  clientMayHoldLoad,
  deriveLoadState,
  loadUnknownNote,
  markGuidedLoadTimeout,
  noteMotorCommandResult,
  noteSlotDisconnect,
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
    noteSlotDisconnect(slot, false);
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

// VW-1012: the SDK resets its recording and motor readings on every drop, so a
// unit that held a load before a disconnect reads idle after the reconnect.
describe('load state after a link drop', () => {
  function linkedSlot(): LoadStateSlot {
    return {
      client: {
        isConnected: true,
        isRowingActive: false,
        guidedLoadState: guided('idle'),
        motorState: 'unknown',
      },
    };
  }

  function dropAndReconnect(slot: LoadStateSlot, mayHoldLoad: boolean): void {
    slot.client = { ...slot.client, isConnected: false, motorState: 'unknown' };
    noteSlotDisconnect(slot, mayHoldLoad, 2_000);
    slot.client = { ...slot.client, isConnected: true };
  }

  it('reads unknown after reconnecting from a drop that may have been loaded', () => {
    const slot = linkedSlot();
    dropAndReconnect(slot, true);
    expect(readSlotLoadState(slot)).toBe('unknown');
    expect(loadUnknownNote(slot)).toMatch(/connection dropped.*device\.unload/s);
  });

  it('reads unloaded after a reconnect when nothing was held before the drop', () => {
    const slot = linkedSlot();
    dropAndReconnect(slot, false);
    expect(readSlotLoadState(slot)).toBe('unloaded');
    expect(slot.loadUncertainty).toBeUndefined();
  });

  it('settles on the first release the new connection reports', () => {
    const slot = linkedSlot();
    dropAndReconnect(slot, true);
    setMotor(slot, 'unloaded');
    expect(readSlotLoadState(slot)).toBe('unloaded');
    expect(slot.loadUncertainty).toBeUndefined();
  });

  it('reads loaded on a reported engagement, then settles on the release after it', () => {
    const slot = linkedSlot();
    dropAndReconnect(slot, true);
    setMotor(slot, 'engaged');
    expect(readSlotLoadState(slot)).toBe('loaded');
    setMotor(slot, 'unloaded');
    expect(readSlotLoadState(slot)).toBe('unloaded');
  });

  it('keeps a guided-load timeout reason through a drop', () => {
    const slot = timedOutSlot('unloaded');
    dropAndReconnect(slot, false);
    expect(slot.loadUncertainty?.reason).toBe('guided_load_timeout');
    expect(readSlotLoadState(slot)).toBe('unknown');
  });
});

describe('clientMayHoldLoad', () => {
  const idle = {
    isRecording: false,
    isRowingActive: false,
    motorState: 'unloaded' as MotorState,
    guidedLoadState: guided('idle'),
  };

  it('is false for an idle, released unit', () => {
    expect(clientMayHoldLoad(idle)).toBe(false);
  });

  it.each([
    ['recording', { isRecording: true }],
    ['rowing', { isRowingActive: true }],
    ['an engaged motor', { motorState: 'engaged' as MotorState }],
    ['an active guided load', { guidedLoadState: guided('active') }],
  ])('is true for %s', (_label, overrides) => {
    expect(clientMayHoldLoad({ ...idle, ...overrides })).toBe(true);
  });
});
