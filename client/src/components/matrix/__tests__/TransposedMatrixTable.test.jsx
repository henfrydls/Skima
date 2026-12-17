import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import TransposedMatrixTable from '../TransposedMatrixTable';

describe('TransposedMatrixTable', () => {
  // 0 ("No Knowledge") is a level: it shows as 0.0, and only a skill with no level shows a dash.
  it('shows a level of 0 as 0.0 and a skill with no level as a dash', () => {
    const categories = [{ id: 1, nombre: 'Tech', abrev: 'T' }];
    const skills = [{ id: 1, categoria: 1, nombre: 'JS' }, { id: 2, categoria: 1, nombre: 'Go' }];
    const collaborators = [
      { id: 1, nombre: 'Ana Ruiz', rol: 'Dev', skills: { 1: { nivel: 0, criticidad: 'D', frecuencia: 'M' } } },
    ];

    render(<TransposedMatrixTable categories={categories} skills={skills} collaborators={collaborators} />);

    expect(screen.getByLabelText('Ana Ruiz: JS - Level 0')).toHaveTextContent('0.0');
    expect(screen.getByLabelText('Ana Ruiz: Go - No level')).toHaveTextContent('—');
  });

  // A row saved with a level for a skill the role does not need (older seeds, or a
  // frequency saved alone) counts nowhere, so it shows a dash like a skill with no level.
  it('shows a dash for a skill not applicable to the role, even with a stored level', () => {
    const categories = [{ id: 1, nombre: 'Tech', abrev: 'T' }];
    const skills = [{ id: 1, categoria: 1, nombre: 'JS' }, { id: 2, categoria: 1, nombre: 'Go' }];
    const collaborators = [
      {
        id: 1,
        nombre: 'Ana Ruiz',
        rol: 'Dev',
        skills: {
          1: { nivel: 0, criticidad: 'N', frecuencia: 'M' },
          2: { nivel: 3, criticidad: 'N', frecuencia: 'M' },
        },
      },
    ];

    render(<TransposedMatrixTable categories={categories} skills={skills} collaborators={collaborators} />);

    expect(screen.getByLabelText('Ana Ruiz: JS - No level')).toHaveTextContent('—');
    expect(screen.getByLabelText('Ana Ruiz: Go - No level')).toHaveTextContent('—');
  });
});
