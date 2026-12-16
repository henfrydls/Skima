import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import DevelopmentPlanDetail from '../DevelopmentPlanDetail';
import { daysUntil } from '../../lib/dateOnly';

vi.mock('react-router-dom', () => ({
  useParams: () => ({ id: 'p1' }),
  useNavigate: () => vi.fn(),
}));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn() } }));

const action = (id, status) => ({ id, title: `Action ${id}`, status, type: 'other' });

// Settings showed 45% (9 of 20 countable) and this page showed 43% (9 of 21, counting the skipped one).
const plan = {
  id: 'p1',
  title: 'Plan',
  status: 'active',
  collaborator: { nombre: 'Ana' },
  goals: [
    {
      id: 'g1', title: 'Goal one', priority: 'medium',
      actions: [...Array(9)].map((_, i) => action(`c${i}`, 'completed')).concat([...Array(10)].map((_, i) => action(`n${i}`, 'not_started'))),
    },
    { id: 'g2', title: 'Goal two', priority: 'medium', actions: [action('s', 'skipped'), action('x', 'not_started')] },
    {
      id: 'g3', title: 'Goal three', priority: 'medium',
      actions: [...Array(5)].map((_, i) => action(`d${i}`, 'completed')).concat(action('s2', 'skipped')),
    },
  ],
};

describe('DevelopmentPlanDetail progress', () => {
  it('leaves skipped actions out of the plan figures, like each goal does', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => plan });
    render(<DevelopmentPlanDetail />);
    // The plan is the mean of its goals: 47% (9/19), 0% (0/1) and 100% (5/5) give 49%.
    // Pooling the actions gave 56% (14/25). The action count leaves the 2 skipped out.
    expect(await screen.findByText('49%')).toBeInTheDocument();
    expect(screen.getByText('14/25')).toBeInTheDocument();
    // Goal three is done: 5 completed + 1 skipped.
    expect(screen.getByText('1/3')).toBeInTheDocument();
  });

  it('counts an all-skipped goal as done and leaves cancelled goals out of the goals total (#197)', async () => {
    const withMore = {
      ...plan,
      goals: [
        ...plan.goals,
        { id: 'g4', title: 'All skipped', priority: 'low', actions: [action('k1', 'skipped')] },
        { id: 'g5', title: 'Cancelled', priority: 'low', status: 'cancelled', actions: [action('z1', 'not_started')] },
      ],
    };
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => withMore });
    render(<DevelopmentPlanDetail />);
    // Goal three and the all-skipped goal are done, of 4 goals that count; the
    // cancelled goal's action does not change the action figures.
    expect(await screen.findByText('2/4')).toBeInTheDocument();
    expect(screen.getByText('14/25')).toBeInTheDocument();
  });
});

// "0 Days left" for an overdue plan, and a countdown on closed ones (#180).
describe('DevelopmentPlanDetail countdown', () => {
  const isoDaysFromToday = (n) => {
    const d = new Date();
    return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate() + n)).toISOString();
  };
  const show = async (extra) => {
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ...plan, ...extra }) });
    render(<DevelopmentPlanDetail />);
    await screen.findByText('49%');
  };

  it('counts calendar days to a date-only end date', () => {
    const now = new Date(2026, 11, 15, 23, 30);
    expect(daysUntil('2026-12-15T00:00:00.000Z', now)).toBe(0);
    expect(daysUntil('2026-12-20T00:00:00.000Z', now)).toBe(5);
    expect(daysUntil('2026-12-10T00:00:00.000Z', now)).toBe(-5);
  });

  it('shows the days left', async () => {
    await show({ endDate: isoDaysFromToday(3) });
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getByText('Days left')).toBeInTheDocument();
  });

  it('says how overdue an active plan is', async () => {
    await show({ endDate: isoDaysFromToday(-4) });
    expect(screen.getByText('4')).toBeInTheDocument();
    expect(screen.getByText('Days overdue')).toBeInTheDocument();
  });

  it.each(['completed', 'cancelled'])('shows no countdown for a %s plan', async (status) => {
    await show({ status, endDate: isoDaysFromToday(-4) });
    expect(screen.queryByText(/overdue|left/i)).not.toBeInTheDocument();
  });
});
