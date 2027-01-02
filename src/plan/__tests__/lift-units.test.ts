// When a lift is a shared bar, for a load about to be set (VW-1176). Every card is invented.
//
// MUTATION CONTROL: `planned-load.test.mutations.json`.

import { describe, expect, it } from 'vitest';

import { BAR_LIFT_KINDS } from '../../exercises/bar-lift.js';
import type { Exercise } from '../../exercises/exercise-service.js';
import { LOCAL_USER_ID, type SetupCard, type StoredExerciseSetup } from '../../store/types.js';
import { readLiftUnits, type LiftUnitsSource } from '../lift-units.js';

const BARBELL_ID = 'synthetic-barbell-squat';

function setup(day: number, card: Partial<SetupCard>, confirmed = true): StoredExerciseSetup {
  const at = `2026-03-0${day}T12:00:00.000Z`;
  return {
    id: `setup-${day}`,
    userId: LOCAL_USER_ID,
    exerciseId: 'any',
    label: 'synthetic',
    detectedAt: at,
    ...(confirmed ? { confirmedAt: at } : {}),
    clusterVersion: 'setup@1.0.0',
    card: { anchor: 'high', ...card },
  };
}

function source(...setups: StoredExerciseSetup[]): LiftUnitsSource {
  return {
    store: { listExerciseSetups: () => Promise.resolve(setups) },
    exercises: {
      getById: (id) =>
        id === BARBELL_ID
          ? ({
              id,
              cableEquivalent: false,
              equipment: [{ category: 'barbell' }],
            } as Exercise)
          : undefined,
    },
  };
}

describe('readLiftUnits (VW-1176)', () => {
  it('reads a card that says rigid as a shared bar, on a cable lift too', async () => {
    const cards = source(setup(1, { units: 2, coupling: 'rigid' }));

    expect(await readLiftUnits(cards, 'cable-row')).toBe('shared_bar');
  });

  it.each(Object.keys(BAR_LIFT_KINDS))(
    'reads %s with nothing stated as a shared bar',
    async (id) => {
      expect(await readLiftUnits(source(), id)).toBe('shared_bar');
    },
  );

  it('reads a card that says independent as separate, even on a catalog bar lift', async () => {
    const cards = source(setup(1, { units: 2, coupling: 'independent' }));

    expect(await readLiftUnits(cards, 'vts-row')).toBe('separate');
  });

  it('says so when no card states how a cable lift is joined', async () => {
    expect(await readLiftUnits(source(), 'cable-row')).toBe('not_stated');
  });

  it('reads a latest unit count of 1 as one unit, even on a catalog bar lift', async () => {
    const cards = source(
      setup(1, { units: 2, coupling: 'rigid' }),
      setup(2, { units: 1, unitSlot: 'left' }),
    );

    expect(await readLiftUnits(cards, 'vts-squat')).toBe('one_unit');
  });

  it('reads a latest unit count of 2 over an older 1', async () => {
    const cards = source(
      setup(1, { units: 1, unitSlot: 'left' }),
      setup(2, { units: 2, coupling: 'rigid' }),
    );

    expect(await readLiftUnits(cards, 'cable-row')).toBe('shared_bar');
  });

  it('refuses to choose when a coupling was stated after a one-unit card', async () => {
    const cards = source(setup(1, { units: 1, unitSlot: 'left' }), setup(2, { coupling: 'rigid' }));

    expect(await readLiftUnits(cards, 'cable-row')).toBe('unreadable');
  });

  it('says so when a card gives two units and not how they are joined', async () => {
    expect(await readLiftUnits(source(setup(1, { units: 2 })), 'cable-row')).toBe('not_stated');
  });

  it('ignores a card nobody confirmed', async () => {
    const cards = source(setup(1, { units: 2, coupling: 'rigid' }, false));

    expect(await readLiftUnits(cards, 'cable-row')).toBe('not_stated');
  });

  it.each(['cable-row', 'vts-squat'])(
    'reads %s as unreadable when the card fails to read',
    async (id) => {
      const failing: LiftUnitsSource = {
        ...source(),
        store: { listExerciseSetups: () => Promise.reject(new Error('synthetic read failure')) },
      };

      expect(await readLiftUnits(failing, id)).toBe('unreadable');
    },
  );

  it('reads a free-weight lift as on no unit', async () => {
    expect(await readLiftUnits(source(), BARBELL_ID)).toBe('no_unit');
  });
});
