// One counted bodyweight reading per local day (VW-1009). The file runs west of UTC because
// grouping by the UTC date passes every case below under UTC; the 23:30 case is the one that
// tells the two apart. Every person and weight here is invented.

const ORIGINAL_TZ = process.env.TZ;
process.env.TZ = 'America/Denver';

import { afterAll, describe, expect, it } from 'vitest';

import type { BodyMetricSource } from '../../store/body-metric-source.js';
import { dailyWeights, trendWeight } from '../daily-weight.js';

afterAll(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

/** A reading at a LOCAL wall-clock time on a September 2026 day. */
function reading(day: number, hour: number, lbs: number, source?: BodyMetricSource) {
  const measuredAt = new Date(2026, 8, day, hour, hour === 23 ? 30 : 0).toISOString();
  return { measuredAt, bodyweightLbs: lbs, ...(source === undefined ? {} : { source }) };
}

describe('the zone this file runs in', () => {
  it('is six hours west of UTC in September', () => {
    expect(new Date('2026-09-21T00:00:00.000Z').getTimezoneOffset()).toBe(360);
  });
});

describe('dailyWeights', () => {
  it('counts a scale reading and a hand entry on one day once, and the scale wins', () => {
    const handEntry = reading(10, 7, 181.0);
    const scale = reading(10, 9, 182.0, 'scale_export');

    expect(dailyWeights([handEntry, scale])).toEqual([scale]);
  });

  it('takes the earliest reading when one source logged a day twice', () => {
    const morning = reading(10, 7, 181.0);
    const evening = reading(10, 20, 183.5);

    expect(dailyWeights([evening, morning])).toEqual([morning]);
  });

  it('counts a check-in weight only on a day nothing better was logged', () => {
    const checkinWithHand = reading(10, 8, 179.0, 'checkin_report');
    const hand = reading(10, 9, 181.0);
    const checkinAlone = reading(11, 8, 180.5, 'checkin_report');

    expect(dailyWeights([checkinWithHand, hand, checkinAlone])).toEqual([hand, checkinAlone]);
  });

  it('keeps a 23:30 local reading on its own day, not the next UTC one', () => {
    const lateNight = reading(10, 23, 182.0);
    const nextMorning = reading(11, 7, 180.8);

    expect(dailyWeights([lateNight, nextMorning])).toEqual([lateNight, nextMorning]);
  });

  it('never counts a lab weight, even on a day with nothing else', () => {
    const lab = reading(10, 10, 176.0, 'lab');

    expect(dailyWeights([lab])).toEqual([]);
  });

  it('counts the home scale over a clinic scale on the same day (VW-1101)', () => {
    const clinic = reading(10, 8, 189.5, 'clinic_scale');
    const scale = reading(10, 9, 181.0, 'scale_export');

    expect(dailyWeights([clinic, scale])).toEqual([scale]);
  });

  it('never counts a clinic weight, even on a day with nothing else (VW-1101)', () => {
    const clinic = reading(10, 8, 189.5, 'clinic_scale');

    expect(dailyWeights([clinic])).toEqual([]);
  });

  it('counts a personal-log weight over a check-in, and below a hand entry (VW-1101)', () => {
    const logWithCheckin = reading(10, 9, 180.6, 'personal_log');
    const checkin = reading(10, 8, 179.0, 'checkin_report');
    const logWithHand = reading(11, 7, 180.2, 'personal_log');
    const hand = reading(11, 9, 180.4);

    expect(dailyWeights([logWithCheckin, checkin, logWithHand, hand])).toEqual([
      logWithCheckin,
      hand,
    ]);
  });

  it('returns the counted readings oldest first', () => {
    const rows = [reading(12, 7, 180.0), reading(10, 7, 181.0), reading(11, 7, 180.5)];

    expect(dailyWeights(rows).map((r) => r.bodyweightLbs)).toEqual([181.0, 180.5, 180.0]);
  });
});

describe('trendWeight', () => {
  const now = new Date(2026, 8, 14, 12, 0).toISOString();

  it('is the plain mean of one counted reading a day over the trailing week', () => {
    const rows = [
      reading(10, 7, 181.0),
      reading(10, 9, 190.0, 'checkin_report'),
      reading(11, 7, 180.0),
      reading(12, 7, 179.0),
    ];

    expect(trendWeight(rows, now)).toEqual({ lbs: 180.0, readingCount: 3 });
  });

  it('never lets a lab weight into the trend', () => {
    const rows = [
      reading(10, 7, 181.0),
      reading(11, 7, 180.0),
      reading(12, 7, 179.0),
      reading(13, 10, 150.0, 'lab'),
    ];

    expect(trendWeight(rows, now)).toEqual({ lbs: 180.0, readingCount: 3 });
  });

  it('reports no trend when a lab weight would have been the third reading', () => {
    const rows = [reading(10, 7, 181.0), reading(11, 7, 180.0), reading(13, 10, 176.0, 'lab')];

    expect(trendWeight(rows, now)).toBeNull();
  });

  it('reports no trend from two readings on one day', () => {
    const rows = [reading(12, 7, 180.0), reading(12, 8, 180.2), reading(13, 7, 179.8)];

    expect(trendWeight(rows, now)).toBeNull();
  });

  it('leaves out readings older than seven days and any after now', () => {
    const rows = [
      reading(6, 7, 170.0),
      reading(10, 7, 181.0),
      reading(11, 7, 180.0),
      reading(12, 7, 179.0),
      reading(15, 7, 170.0),
    ];

    expect(trendWeight(rows, now)).toEqual({ lbs: 180.0, readingCount: 3 });
  });
});
