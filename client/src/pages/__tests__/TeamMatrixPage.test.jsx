import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const data = {
  categories: [{ id: 1, nombre: 'Tech', abrev: 'T' }],
  skills: [
    { id: 1, categoria: 1, nombre: 'JS' },
    { id: 2, categoria: 1, nombre: 'Go' },
  ],
  roleProfiles: { Dev: { 1: 'C', 2: 'I' } },
  collaborators: [
    {
      id: 1,
      nombre: 'Ana',
      rol: 'Dev',
      promedio: 4,
      skills: { 1: { nivel: 4 }, 2: { nivel: 4 } },
      evaluationSessions: [
        {
          id: 's1',
          evaluatedAt: '2026-11-01T00:00:00.000Z',
          collaboratorRol: 'Dev',
          assessments: [
            { skillId: 1, nivel: 4 },
            { skillId: 2, nivel: 4 },
          ],
        },
      ],
    },
  ],
};

vi.mock('../../lib/dataPreload', () => ({ preloadData: () => Promise.resolve(data) }));

const { default: TeamMatrixPage } = await import('../TeamMatrixPage');

describe('TeamMatrixPage', () => {
  // The By Area cards count a skill only when the collaborator's role needs it, so they
  // need the role profiles: without them every card read as "No evaluations yet".
  it('fills the By Area cards from evaluated collaborators', async () => {
    render(
      <MemoryRouter initialEntries={['/team-matrix?tab=categorias']}>
        <TeamMatrixPage />
      </MemoryRouter>
    );

    expect(await screen.findByText('Strengths (100%)')).toBeInTheDocument();
    expect(screen.queryByText('No evaluations yet')).not.toBeInTheDocument();
    expect(screen.queryByText('No evaluations yet for this category.')).not.toBeInTheDocument();
  });
});
