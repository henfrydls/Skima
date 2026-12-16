import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import CategoryHealthCard from '../CategoryHealthCard';

describe('CategoryHealthCard', () => {
  const category = { id: 1, nombre: 'Tech', abrev: 'T' };
  const skills = [
    { id: 1, categoria: 1, nombre: 'JS' },
    { id: 2, categoria: 1, nombre: 'Go' },
    { id: 3, categoria: 1, nombre: 'Rust' },
  ];
  const roleProfiles = { Dev: { 1: 'C', 2: 'I', 3: 'N' } };

  // 0 is a level and counts; a skill the role does not need (N/A) does not.
  it('counts a level of 0 and leaves out skills not applicable to the role', () => {
    const collaborators = [
      { id: 1, nombre: 'Ana', rol: 'Dev', skills: { 1: { nivel: 4 }, 2: { nivel: 0 }, 3: { nivel: 1 } } },
    ];
    render(<CategoryHealthCard category={category} collaborators={collaborators} skills={skills} roleProfiles={roleProfiles} />);

    // (4 + 0) / 2 = 2: a beginner. With Rust (N/A) it would be 1.7; without the 0, a strength.
    expect(screen.getByText('Beginners (100%)')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button')[0]);
    expect(screen.getByText('Go')).toBeInTheDocument();
    expect(screen.queryByText('Rust')).not.toBeInTheDocument();
  });
});
