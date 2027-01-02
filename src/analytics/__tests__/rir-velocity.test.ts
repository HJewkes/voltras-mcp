// Unit tests for src/analytics/rir-velocity.ts (VW-298).
//
// What matters here is the judgement, not the arithmetic: which sets qualify,
// which minimum stops a fit, and whether a known curve comes back out of the
// regression that went in.

import { describe, expect, it } from 'vitest';

import {
  failureOnlyModel,
  fitRirVelocityModel,
  isTrustedRirModel,
  REPORTED_POINT_WEIGHT,
  velocityForRir,
  RIR_VELOCITY_MINIMUMS,
  type RirVelocityObservation,
} from '../rir-velocity.js';

/** A synthetic set on a known line, so the fit has a right answer to find. */
function setOnCurve(
  id: string,
  sessionId: string,
  options: {
    intercept: number;
    slope: number;
    reps: number;
    relativeIntensity?: number;
    /** Alternating +/- offset in m/s, so the points are not perfectly collinear. */
    noise?: number;
  },
): RirVelocityObservation {
  const { intercept, slope, reps, relativeIntensity = 0.8, noise = 0 } = options;
  return {
    setId: id,
    sessionId,
    performedAt: `2026-09-0${sessionId.slice(-1)}T10:00:00.000Z`,
    relativeIntensity,
    anchorSource: 'failure',
    points: Array.from({ length: reps }, (_, i) => {
      const rir = reps - 1 - i;
      return { rir, velocityMps: intercept + slope * rir + (i % 2 === 0 ? noise : -noise) };
    }),
  };
}

/** Three sessions of six-rep sets to failure on one line. */
function corpus(intercept: number, slope: number, noise = 0): RirVelocityObservation[] {
  return ['s1', 's2', 's3'].map((session, i) =>
    setOnCurve(`set-${String(i)}`, session, { intercept, slope, reps: 6, noise }),
  );
}

describe('fitRirVelocityModel', () => {
  it('reproduces a known synthetic curve within tolerance', () => {
    // Arrange: velocity 0.20 m/s at failure, rising 0.05 m/s per rep in reserve.
    const observations = corpus(0.2, 0.05, 0.01);

    // Act
    const fit = fitRirVelocityModel(observations);

    // Assert
    expect(fit.model).not.toBeNull();
    expect(fit.model?.interceptMps).toBeCloseTo(0.2, 2);
    expect(fit.model?.slopeMpsPerRir).toBeCloseTo(0.05, 2);
    expect(fit.model?.form).toBe('linear');
    expect(fit.model?.r2).toBeGreaterThan(0.95);
  });

  it('reports its error in reps in reserve, the unit the source paper uses', () => {
    // Arrange
    const fit = fitRirVelocityModel(corpus(0.2, 0.05, 0.01));

    // Assert: 0.01 m/s of scatter over a 0.05 m/s-per-rep slope is well under
    // the sub-2-rep figure Jukic 2024 reports for individual models.
    expect(fit.model?.rirErrorReps).toBeLessThan(2);
  });

  it('gives two lifters with different curves different targets for the same RIR', () => {
    // Arrange: one lifter grinds slowly, the other moves fast and decays hard.
    const slow = fitRirVelocityModel(corpus(0.15, 0.03));
    const fast = fitRirVelocityModel(corpus(0.35, 0.09));
    if (slow.model === null || fast.model === null) throw new Error('both corpora should fit');

    // Act
    const slowTarget = velocityForRir(slow.model, 2);
    const fastTarget = velocityForRir(fast.model, 2);

    // Assert
    expect(slowTarget.velocityMps).toBeCloseTo(0.21, 2);
    expect(fastTarget.velocityMps).toBeCloseTo(0.53, 2);
    expect(fastTarget.velocityMps).toBeGreaterThan(slowTarget.velocityMps);
  });

  it('excludes sets outside the 70-90% band', () => {
    // Arrange: three qualifying sets, all too light to be in the band.
    const observations = corpus(0.2, 0.05).map((o) => ({ ...o, relativeIntensity: 0.55 }));

    // Act
    const fit = fitRirVelocityModel(observations);

    // Assert
    expect(fit.model).toBeNull();
    expect(fit.qualification.observedSets).toBe(3);
    expect(fit.qualification.qualifyingSets).toBe(0);
    expect(fit.reason).toContain('70-90% band');
  });

  it('refuses a fit from too few sets and names the minimum', () => {
    // Arrange
    const fit = fitRirVelocityModel(corpus(0.2, 0.05).slice(0, 2));

    // Assert
    expect(fit.model).toBeNull();
    expect(fit.reason).toContain(String(RIR_VELOCITY_MINIMUMS.minSets));
  });

  it('refuses a fit whose sets all come from one session', () => {
    // Arrange: three qualifying sets, one bout — correlated evidence.
    const observations = corpus(0.2, 0.05).map((o) => ({ ...o, sessionId: 'one-bout' }));

    // Act
    const fit = fitRirVelocityModel(observations);

    // Assert
    expect(fit.model).toBeNull();
    expect(fit.qualification.qualifyingSessions).toBe(1);
    expect(fit.reason).toContain('sessions');
  });

  it('refuses a fit whose reps in reserve barely vary', () => {
    // Arrange: five sets of three reps each clears the set, session and point
    // floors, but spans only RIR 0-2.
    const observations = ['s1', 's2', 's3', 's4', 's5'].map((session, i) =>
      setOnCurve(`set-${String(i)}`, session, { intercept: 0.2, slope: 0.05, reps: 3 }),
    );

    // Act
    const fit = fitRirVelocityModel(observations);

    // Assert
    expect(fit.model).toBeNull();
    expect(fit.qualification.rirSpread).toBe(2);
    expect(fit.reason).toContain('reps in reserve span');
  });

  it('refuses a fit where velocity does not rise with reps in reserve', () => {
    // Arrange: an inverted curve carries no RIR signal, however tight its fit.
    const fit = fitRirVelocityModel(corpus(0.5, -0.04));

    // Assert
    expect(fit.model).toBeNull();
    expect(fit.reason).toContain('does not rise');
  });

  it('records which anchor backed each qualifying set', () => {
    // Arrange: two measured failures and one self-report.
    const observations = corpus(0.2, 0.05);
    observations[2] = { ...observations[2], anchorSource: 'self_report' };

    // Act
    const fit = fitRirVelocityModel(observations);

    // Assert
    expect(fit.model?.anchorSources).toEqual({ failure: 2, selfReport: 1 });
  });
});

describe('velocityForRir', () => {
  it('flags an answer that extrapolates past the fitted range', () => {
    // Arrange: sets to failure of six reps span RIR 0-5.
    const fit = fitRirVelocityModel(corpus(0.2, 0.05));
    if (fit.model === null) throw new Error('corpus should fit');

    // Act
    const inside = velocityForRir(fit.model, 3);
    const outside = velocityForRir(fit.model, 8);

    // Assert
    expect(inside.withinFittedRange).toBe(true);
    expect(outside.withinFittedRange).toBe(false);
    expect(outside.velocityMps).toBeGreaterThan(inside.velocityMps);
  });
});

describe('the held-out figure on a fitted curve (VW-538)', () => {
  it('reads zero when the newest set sits on the curve the older sets draw', () => {
    // Arrange: four sessions on one line, so three remain once the newest is held out.
    const observations = [
      ...corpus(0.2, 0.05),
      setOnCurve('set-3', 's4', { intercept: 0.2, slope: 0.05, reps: 6 }),
    ];

    // Act
    const fit = fitRirVelocityModel(observations);

    // Assert
    expect(fit.model?.heldOutErrorReps).toBe(0);
  });

  it('measures how far the older sets miss the newest set anchor', () => {
    // Arrange: the newest set fails 0.05 m/s faster, one rep in reserve off the line.
    const observations = [
      ...corpus(0.2, 0.05),
      setOnCurve('set-3', 's4', { intercept: 0.25, slope: 0.05, reps: 6 }),
    ];

    // Act
    const fit = fitRirVelocityModel(observations);

    // Assert
    expect(fit.model?.heldOutErrorReps).toBeCloseTo(1, 2);
  });

  it('is null when the curve without the newest set does not stand', () => {
    expect(fitRirVelocityModel(corpus(0.2, 0.05, 0.01)).model?.heldOutErrorReps).toBeNull();
  });
});

describe('reported sets in the fit (VW-499)', () => {
  /** A set whose lifter reported `rir` left at its last rep. */
  function reported(
    id: string,
    session: string,
    line: { intercept: number; slope: number; noise?: number },
    rir = 2,
  ): RirVelocityObservation {
    const set = setOnCurve(id, session, { ...line, reps: 6 });
    return {
      ...set,
      anchorSource: 'self_report',
      points: set.points.map((p) => ({ rir: p.rir + rir, velocityMps: p.velocityMps })),
    };
  }
  const FASTER = { intercept: 0.45, slope: 0.05 };

  it('moves the curve, by half of what the same set would as a failure', () => {
    // Two points at each of RIR 0 and 6, so a weighted mean at each end is the answer.
    const ends = (id: string, session: string, low: number, high: number) => ({
      ...setOnCurve(id, session, { intercept: 0, slope: 0, reps: 1 }),
      points: [0, 0, 6, 6].map((rir) => ({ rir, velocityMps: rir === 0 ? low : high })),
    });
    const failures = [ends('a', 's1', 0.2, 0.5), ends('b', 's2', 0.2, 0.5)];
    const extra = { ...ends('c', 's3', 0.4, 0.7), anchorSource: 'self_report' as const };

    const fit = fitRirVelocityModel([...failures, extra]);

    const expected = (2 * 0.2 + REPORTED_POINT_WEIGHT * 0.4) / (2 + REPORTED_POINT_WEIGHT);
    expect(REPORTED_POINT_WEIGHT).toBe(0.5);
    expect(fit.model?.interceptMps).toBeCloseTo(expected, 3);
  });

  it('counts the points used by kind', () => {
    const fit = fitRirVelocityModel([...corpus(0.2, 0.05, 0.01), reported('r', 's4', FASTER)]);

    expect(fit.pointsUsed).toEqual({ failure: 18, reported: 6 });
  });

  it('carries the failure-only fit, equal to the fit with no report at all', () => {
    const failures = corpus(0.2, 0.05, 0.01);
    const alone = fitRirVelocityModel(failures);
    const mixed = fitRirVelocityModel([...failures, reported('r', 's4', FASTER)]);

    expect(alone.model).not.toHaveProperty('failureOnly');
    expect(failureOnlyModel(alone.model!)).toBe(alone.model);
    expect(mixed.model?.interceptMps).not.toBe(alone.model?.interceptMps);
    expect(failureOnlyModel(mixed.model!)).toEqual(alone.model);
  });

  it('reproduces the unweighted fit from before reports existed', () => {
    const model = fitRirVelocityModel(corpus(0.2, 0.05, 0.01)).model;

    // Pinned from the ordinary least squares this replaced.
    expect(model).toMatchObject({
      interceptMps: 0.196,
      slopeMpsPerRir: 0.052,
      r2: 0.988,
      seeMps: 0.01,
      rirErrorReps: 0.2,
    });
  });

  it('never trusts a curve built on reports alone, however tight', () => {
    const line = { intercept: 0.2, slope: 0.05 };
    const fit = fitRirVelocityModel(['s1', 's2', 's3'].map((s) => reported(s, s, line)));

    expect(fit.model?.rirErrorReps).toBeLessThan(0.1);
    expect(fit.model?.failureOnly).toBeNull();
    expect(isTrustedRirModel(fit.model!)).toBe(false);
  });

  it('does not let reports lift one failure set, or a loose failure fit, into trust', () => {
    const line = { intercept: 0.2, slope: 0.05 };
    const reports = Array.from({ length: 30 }, (_, i) =>
      reported(`r${String(i)}`, `s${String((i % 3) + 1)}`, line),
    );
    const oneFailure = fitRirVelocityModel([corpus(0.2, 0.05)[0], ...reports]).model;
    const looseFailures = corpus(0.2, 0.05, 0.1);
    const loose = fitRirVelocityModel([...looseFailures, ...reports]).model;

    expect(isTrustedRirModel(fitRirVelocityModel(looseFailures).model!)).toBe(false);
    for (const model of [oneFailure, loose]) {
      expect(model?.rirErrorReps).toBeLessThanOrEqual(1.5);
      expect(isTrustedRirModel(model!)).toBe(false);
    }
  });

  it('trusts a mixed curve whose failure sets pass by themselves', () => {
    const model = fitRirVelocityModel([
      ...corpus(0.2, 0.05, 0.01),
      reported('r', 's4', { intercept: 0.2, slope: 0.05 }),
    ]).model;

    expect(isTrustedRirModel(model!)).toBe(true);
  });

  it('keeps the failure curve when reports would leave none', () => {
    const inverted = Array.from({ length: 9 }, (_, i) =>
      reported(`r${String(i)}`, 's4', { intercept: 0.9, slope: -0.1 }, 0),
    );
    const failures = corpus(0.2, 0.05, 0.01);

    const fit = fitRirVelocityModel([...failures, ...inverted]);

    expect(fit.model).toEqual(fitRirVelocityModel(failures).model);
    expect(fit.pointsUsed).toEqual({ failure: 18, reported: 0 });
    expect(fit.reason).toContain('reported sets left out');
  });

  it('neither trusts nor pins a mixed curve stored without its failure-only fit', () => {
    const mixed = fitRirVelocityModel([
      ...corpus(0.2, 0.05, 0.01),
      reported('r', 's4', { intercept: 0.2, slope: 0.05 }),
    ]).model!;
    const { failureOnly: _dropped, ...stored } = mixed;

    expect(failureOnlyModel(stored)).toBeUndefined();
    expect(isTrustedRirModel(stored)).toBe(false);
  });
});
