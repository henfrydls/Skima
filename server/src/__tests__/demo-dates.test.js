import { describe, it, expect, beforeEach } from 'vitest';
import request from './helpers/request.js';
import { createApp, prisma } from '../index.js';
import { resetSeedRateLimiter } from '../routes/demo.js';
import { COLLABORATORS, demoTimeline, monthsToToday, shiftMonths } from '../data/seedData.js';

const DAY = 24 * 60 * 60 * 1000;

// The demo's history must sit where Evolution looks by default (the last 12 months),
// whenever it is seeded, not end in a fixed month that drifts into the past (#157).
describe('demo dates relative to today', () => {
  it('moves dates by whole months and keeps month-ends at month-ends', () => {
    expect(shiftMonths('2025-12-31', 2)).toBe('2026-02-28');
    expect(shiftMonths('2025-02-28', 1)).toBe('2025-03-31');
    expect(shiftMonths('2025-10-30', 4)).toBe('2026-02-28');
    expect(shiftMonths('2025-06-15', 13)).toBe('2026-07-15');
    expect(shiftMonths(new Date('2023-05-15'), 0)).toBe('2023-05-15');
  });

  it('puts the latest evaluation at the end of last month', () => {
    const now = new Date('2026-12-15T10:00:00Z');
    expect(monthsToToday(now)).toBe(11);
    const dates = demoTimeline(now).snapshots.map((s) => s.date).sort();
    expect(dates.at(-1)).toBe('2026-11-30');
  });

  it('keeps the history covering the last 12 months, with nothing in the future', () => {
    for (const iso of ['2026-01-01T00:00:00Z', '2026-12-15T00:00:00Z', '2028-07-31T23:00:00Z']) {
      const now = new Date(iso);
      const { snapshots, collaborators } = demoTimeline(now);
      const times = snapshots.map((s) => new Date(s.date).getTime());
      expect(Math.max(...times)).toBeLessThan(now.getTime());
      expect(Math.max(...times)).toBeGreaterThan(now.getTime() - 32 * DAY);
      expect(Math.min(...times)).toBeLessThan(now.getTime() - 365 * DAY);
      expect(collaborators.every((c) => c.joinedAt.getTime() < now.getTime())).toBe(true);
      expect(collaborators).toHaveLength(COLLABORATORS.length);
    }
  });

  describe('POST /api/seed-demo', () => {
    beforeEach(async () => {
      resetSeedRateLimiter();
      await prisma.systemConfig.deleteMany();
    });

    it('seeds evaluations whose latest is within the last month', async () => {
      const res = await request(createApp()).post('/api/seed-demo');
      expect(res.status).toBe(200);

      const latest = await prisma.evaluationSession.findFirst({ orderBy: { evaluatedAt: 'desc' } });
      const age = Date.now() - latest.evaluatedAt.getTime();
      expect(age).toBeGreaterThan(0);
      expect(age).toBeLessThan(32 * DAY);
    }, 30000);
  });
});
