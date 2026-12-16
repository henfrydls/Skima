import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import DashboardHeader from '../DashboardHeader';

describe('DashboardHeader team count (#149)', () => {
  it('shows everyone and how many are evaluated', () => {
    render(<DashboardHeader headcount={5} evaluatedCount={4} />);
    expect(screen.getByText('5 collaborators · 4 evaluated')).toBeInTheDocument();
  });

  it('uses the singular for one collaborator', () => {
    render(<DashboardHeader headcount={1} evaluatedCount={0} />);
    expect(screen.getByText('1 collaborator · 0 evaluated')).toBeInTheDocument();
  });

  it('shows no count without a headcount', () => {
    render(<DashboardHeader />);
    expect(screen.queryByText(/collaborator/)).not.toBeInTheDocument();
  });
});
