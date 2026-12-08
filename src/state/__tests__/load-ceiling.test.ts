import { describe, expect, it } from 'vitest';

import { loadConfig } from '../../config.js';
import {
  DEFAULT_LOAD_LIMIT_LBS,
  combinedPeak,
  loadLimitRefusal,
  settingsFromSnapshot,
} from '../load-ceiling.js';

describe('combinedPeak (VW-1052)', () => {
  it('adds chains and a positive eccentric overload to the base weight', () => {
    expect(combinedPeak({ weightLbs: 60, chainsLbs: 20, eccentricLbs: 10 }).peakLbs).toBe(90);
  });

  it('counts chains only up to the base weight, as the firmware caps them', () => {
    expect(combinedPeak({ weightLbs: 30, chainsLbs: 80 }).peakLbs).toBe(60);
  });

  it('does not let an assisted (negative) eccentric lower the peak', () => {
    expect(combinedPeak({ weightLbs: 60, eccentricLbs: -40 }).peakLbs).toBe(60);
  });

  it('assumes the device maximum for an unreported base weight', () => {
    const peak = combinedPeak({ chainsLbs: 5 });
    expect(peak.peakLbs).toBe(205);
    expect(peak.description).toContain('not yet reported');
  });

  it('names each part of a combined peak', () => {
    expect(combinedPeak({ weightLbs: 60, chainsLbs: 20, eccentricLbs: 10 }).description).toBe(
      'a combined peak of 90 lb (60 lb weight + 20 lb chains + 10 lb eccentric overload)',
    );
  });
});

describe('settingsFromSnapshot', () => {
  it('reads the eccentric overload from its tenths field', () => {
    expect(settingsFromSnapshot({ eccentricPercentTenths: 150 }).eccentricLbs).toBe(15);
  });
});

describe('loadLimitRefusal', () => {
  const peak = (peakLbs: number) => ({ peakLbs, description: `a ${peakLbs} lb weight` });

  it('allows a load at the limit and refuses one just over it', () => {
    expect(loadLimitRefusal(120, peak(120))).toBeNull();
    expect(loadLimitRefusal(120, peak(121))).toContain('over the load limit of 120 lb');
  });

  it('applies the default when no limit reaches it, rather than no limit', () => {
    expect(loadLimitRefusal(undefined, peak(DEFAULT_LOAD_LIMIT_LBS + 1))).not.toBeNull();
  });

  it('tells the coach the limit is not something a tool can raise', () => {
    expect(loadLimitRefusal(100, peak(150))).toContain('no tool can raise it');
  });
});

describe('where the limit comes from', () => {
  it('is fixed once the config is loaded', () => {
    const config = loadConfig({ VMCP_LOAD_LIMIT_LBS: '120' });
    expect(() => {
      (config as { loadLimitLbs: number }).loadLimitLbs = 500;
    }).toThrow(TypeError);
    expect(config.loadLimitLbs).toBe(120);
  });
});
