// VW-998: a guided load whose poll window closed may still be loaded. These
// pin what the load verdict reads after a timeout and what settles it.

import { describe, expect, it } from 'vitest';
import type { GuidedLoadState, VoltraClient } from '@voltras/node-sdk';

import {
  clientMayHoldLoad,
  deriveLoadState,
  loadUnknownNote,
  markGuidedLoadExitFailed,
  markGuidedLoadTimeout,
  noteGuidedLoadExitSent,
  noteMotorCommandResult,
  noteSetStopResult,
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

function setMotor(slot: LoadStateSlot, motorState: MotorState): void {
  slot.client = { ...slot.client, motorState };
}

describe('deriveLoadState without an uncertainty mark (VW-1026)', () => {
  it.each<[MotorState | undefined, string]>([
    ['engaged', 'loaded'],
    ['unloaded', 'unloaded'],
    ['pending', 'unknown'],
    ['unknown', 'unknown'],
    [undefined, 'unknown'],
  ])('reads a reported motor state of %s as %s', (motorState, verdict) => {
    expect(deriveLoadState(true, guided('idle'), false, motorState as MotorState)).toBe(verdict);
  });

  it('reads loaded for an active guided load whatever the motor report says', () => {
    expect(deriveLoadState(true, guided('active'), false, 'unloaded')).toBe('loaded');
  });

  it('still reads unloaded for a disconnected slot that carries no mark', () => {
    expect(deriveLoadState(false, guided('idle'), false, 'unknown')).toBe('unloaded');
  });

  it('stores no mark for a missing report, so the next released report ends it', () => {
    const slot = linkedSlot();
    expect(readSlotLoadState(slot)).toBe('unknown');
    expect(slot.loadUncertainty).toBeUndefined();
    setMotor(slot, 'unloaded');
    expect(readSlotLoadState(slot)).toBe('unloaded');
  });

  it('explains a missing report without claiming a drop or a timeout', () => {
    const note = loadUnknownNote(linkedSlot());
    expect(note).toMatch(/unit's own screen.*device\.unload/s);
    expect(note).not.toMatch(/dropped|reconnect|timed out/i);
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

  it('after a disconnect, stays unknown through a reported release until an exit is sent', () => {
    const slot = timedOutSlot('unloaded');
    noteSlotDisconnect(slot, false);
    setMotor(slot, 'unloaded');
    expect(readSlotLoadState(slot)).toBe('unknown');
    noteGuidedLoadExitSent(slot, true);
    expect(readSlotLoadState(slot)).toBe('unloaded');
  });

  it('a timeout already settled raises no doubt on a later disconnect', () => {
    const slot = timedOutSlot('unloaded');
    noteMotorCommandResult(slot);
    noteSlotDisconnect(slot, false);
    expect(slot.loadUncertainty).toBeUndefined();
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

  it('leaves no mark when nothing was held before the drop, and reads the new report', () => {
    const slot = linkedSlot();
    dropAndReconnect(slot, false);
    setMotor(slot, 'unloaded');
    expect(slot.loadUncertainty).toBeUndefined();
    expect(readSlotLoadState(slot)).toBe('unloaded');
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

describe('a guided load whose exit failed (VW-1180)', () => {
  function exitFailedSlot(): LoadStateSlot {
    const slot = linkedSlot();
    setMotor(slot, 'unloaded');
    markGuidedLoadExitFailed(slot, 1_000);
    return slot;
  }

  it.each<[string, (slot: LoadStateSlot) => void]>([
    ['a confirmed unload', (slot) => noteMotorCommandResult(slot)],
    ['a confirmed set stop', (slot) => noteSetStopResult(slot, true)],
    [
      'an engagement and a newer release',
      (slot) => {
        setMotor(slot, 'engaged');
        readSlotLoadState(slot);
        setMotor(slot, 'unloaded');
      },
    ],
    ['a link drop and a later release', (slot) => noteSlotDisconnect(slot, false)],
    ['a guided-load timeout', (slot) => markGuidedLoadTimeout(slot)],
  ])('stays unknown through %s', (_name, settle) => {
    const slot = exitFailedSlot();
    settle(slot);
    noteMotorCommandResult(slot);
    expect(readSlotLoadState(slot)).toBe('unknown');
  });

  it('settles on an exit sent after a confirmed release', () => {
    const slot = exitFailedSlot();
    noteGuidedLoadExitSent(slot, true);
    expect(readSlotLoadState(slot)).toBe('unloaded');
  });

  it('still needs a newer release when the exit went out without one', () => {
    const slot = exitFailedSlot();
    noteGuidedLoadExitSent(slot, false);
    expect(readSlotLoadState(slot)).toBe('unknown');
    noteMotorCommandResult(slot);
    expect(readSlotLoadState(slot)).toBe('unloaded');
  });
});
