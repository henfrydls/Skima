import { describe, it, expect } from 'vitest';
import { criticalGapSkillIds, CRITICAL_REQUIRED_LEVEL } from '../criticalGaps.js';

const active = (...ids) => new Set(ids.map(String));

describe('criticalGapSkillIds', () => {
  it('the required level of a critical skill is 3', () => {
    expect(CRITICAL_REQUIRED_LEVEL).toBe(3);
  });

  it('flags critical skills below 3 and nothing else', () => {
    const profile = { 1: 'C', 2: 'C', 3: 'I', 4: 'D', 5: 'N' };
    const levels = new Map([['1', 2.9], ['2', 3], ['3', 1], ['4', 1], ['5', 0]]);
    expect(criticalGapSkillIds(profile, levels, active(1, 2, 3, 4, 5))).toEqual(['1']);
  });

  it('counts a critical skill with no level as a gap', () => {
    expect(criticalGapSkillIds({ 7: 'C' }, new Map(), active(7))).toEqual(['7']);
  });

  it('leaves archived skills out', () => {
    expect(criticalGapSkillIds({ 7: 'C' }, new Map([['7', 1]]), active())).toEqual([]);
  });

  it('reads a missing profile as no requirements', () => {
    expect(criticalGapSkillIds(undefined, new Map(), active(1))).toEqual([]);
  });
});
