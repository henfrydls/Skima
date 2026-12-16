import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import CollaboratorList from '../CollaboratorList';

const person = (id, nombre, promedio) => ({
  id, nombre, rol: 'Dev', promedio, hasEvaluations: true, skills: {}, brechas: [], fortalezas: [],
  sparklineData: { points: [], trend: 'stable' },
});

describe('CollaboratorList', () => {
  // An average of 0 is real ("No Knowledge"); null means no level counts yet.
  it('lists an average of 0 under Need Attention, and not a person with no average', () => {
    render(
      <CollaboratorList
        initialFilter="attention"
        onSelect={() => {}}
        collaborators={[person(1, 'Ana Zero', 0), person(2, 'Luis None', null)]}
      />
    );

    expect(screen.getByText('Ana Zero')).toBeInTheDocument();
    expect(screen.getByText('0.0')).toBeInTheDocument();
    expect(screen.queryByText('Luis None')).not.toBeInTheDocument();
  });
});
