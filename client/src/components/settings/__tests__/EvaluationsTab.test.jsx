import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import EvaluationsTab from '../EvaluationsTab';

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useNavigate: () => vi.fn(), useBlocker: () => ({ state: 'unblocked' }) };
});

vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => ({ getHeaders: () => ({}), authFetch: (...args) => globalThis.fetch(...args) }),
}));

vi.mock('../../../lib/apiBase', () => ({ API_BASE: '' }));

vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

// Ana was evaluated on two skills. GET /api/collaborators does not carry levels;
// /api/data does.
const data = {
  categories: [{ id: 1, nombre: 'Backend', abrev: 'BE', isActive: true }],
  skills: [
    { id: 10, nombre: 'Node.js', categoriaId: 1, isActive: true },
    { id: 11, nombre: 'SQL', categoriaId: 1, isActive: true },
  ],
  roleProfiles: { Developer: { 10: 'C', 11: 'I' } },
  collaborators: [{
    id: 1,
    nombre: 'Ana',
    rol: 'Developer',
    skills: { 10: { nivel: 4, frecuencia: 'D' }, 11: { nivel: 3, frecuencia: 'S' } },
  }],
};

describe('EvaluationsTab', () => {
  beforeEach(() => {
    globalThis.fetch = vi.fn((url) => {
      const json = url.startsWith('/api/data')
        ? data
        : url.startsWith('/api/collaborators?includeArchived')
          ? [{ id: 1, nombre: 'Ana', rol: 'Developer', isActive: true }]
          : [];
      return Promise.resolve({ ok: true, json: () => Promise.resolve(json) });
    });
  });

  it("starts the form from the collaborator's current levels", async () => {
    render(<EvaluationsTab initialContext={{ collaboratorId: 1 }} isActive />);

    const total = await screen.findByText('Total Skills');
    await waitFor(() => expect(total.previousElementSibling.textContent).toBe('2'));
  });

  // #153: /api/data has no levels for an archived person, so a form would start empty.
  it('shows only the history of an archived collaborator', async () => {
    globalThis.fetch = vi.fn((url) => {
      const json = url.startsWith('/api/data')
        ? { ...data, collaborators: [] }
        : url.startsWith('/api/collaborators?includeArchived')
          ? [{ id: 1, nombre: 'Ana', rol: 'Developer', isActive: false }]
          : [];
      return Promise.resolve({ ok: true, json: () => Promise.resolve(json) });
    });
    render(<EvaluationsTab initialContext={{ collaboratorId: 1, view: 'edit' }} isActive />);

    expect(await screen.findByText('Evaluation History')).toBeInTheDocument();
    expect(screen.getByText(/cannot be evaluated/)).toBeInTheDocument();
    expect(screen.queryByText('Total Skills')).not.toBeInTheDocument();
    expect(screen.queryByText('View History')).not.toBeInTheDocument();
  });

  const withData = (overrides) => {
    const next = { ...data, ...overrides };
    globalThis.fetch = vi.fn((url) => {
      const json = url.startsWith('/api/data')
        ? next
        : url.startsWith('/api/collaborators?includeArchived')
          ? [{ id: 1, nombre: 'Ana', rol: 'Developer', isActive: true }]
          : [];
      return Promise.resolve({ ok: true, json: () => Promise.resolve(json) });
    });
  };
  // The summary card's figure sits right before its label ("Not Evaluated" is also a badge).
  const stat = async (label, value) => {
    await waitFor(() => {
      const card = screen.getAllByText(label).find((el) => el.previousElementSibling?.classList.contains('text-2xl'));
      expect(card.previousElementSibling.textContent).toBe(value);
    });
  };

  // #161: profiles store "not applicable" as 'N'.
  it('asks to configure the role profile when every skill is N/A', async () => {
    withData({ roleProfiles: { Developer: { 10: 'N', 11: 'N' } } });
    render(<EvaluationsTab initialContext={{ collaboratorId: 1, view: 'edit' }} isActive />);

    expect(await screen.findByText('Role profile not configured')).toBeInTheDocument();
    expect(screen.queryByText('Total Skills')).not.toBeInTheDocument();
  });

  it('counts a required skill never evaluated as Not Evaluated', async () => {
    withData({
      skills: [...data.skills, { id: 12, nombre: 'Docker', categoriaId: 1, isActive: true }],
      roleProfiles: { Developer: { 10: 'C', 11: 'I', 12: 'D' } },
    });
    render(<EvaluationsTab initialContext={{ collaboratorId: 1, view: 'edit' }} isActive />);

    await stat('Total Skills', '3');
    await stat('Not Evaluated', '1');
  });

  it('counts a critical skill below 3 as a critical gap, whatever its frequency', async () => {
    withData({
      collaborators: [{ ...data.collaborators[0], skills: { 10: { nivel: 2, frecuencia: 'M' }, 11: { nivel: 3, frecuencia: 'S' } } }],
    });
    render(<EvaluationsTab initialContext={{ collaboratorId: 1, view: 'edit' }} isActive />);

    await stat('Critical Gaps', '1');
  });

  // 0 is a level ("No Knowledge"): a critical skill at 0 is a gap, not "Not Evaluated".
  it('counts a critical skill at 0 as a critical gap, not as Not Evaluated', async () => {
    withData({
      collaborators: [{ ...data.collaborators[0], skills: { 10: { nivel: 0, frecuencia: 'D' }, 11: { nivel: 3, frecuencia: 'S' } } }],
    });
    render(<EvaluationsTab initialContext={{ collaboratorId: 1, view: 'edit' }} isActive />);

    await stat('Critical Gaps', '1');
    await stat('Not Evaluated', '0');
  });

  it('does not save a level of 0 when only the frequency of an unrated skill is chosen', async () => {
    withData({
      skills: [...data.skills, { id: 12, nombre: 'Docker', categoriaId: 1, categoria: 1, isActive: true }],
      categories: data.categories,
      roleProfiles: { Developer: { 10: 'C', 11: 'I', 12: 'D' } },
    });
    const user = userEvent.setup();
    render(<EvaluationsTab initialContext={{ collaboratorId: 1, view: 'edit' }} isActive />);

    await stat('Not Evaluated', '1');
    const row = screen.getByText('Docker').closest('.grid');
    await user.click(within(row).getByRole('button', { name: /Not Used/ }));
    await user.click(within(row).getByRole('button', { name: /Daily/ }));

    // Still not evaluated: the frequency did not set a level.
    await stat('Not Evaluated', '1');
    await user.click(screen.getByRole('button', { name: /Save Evaluation/ }));

    await waitFor(() => {
      const post = globalThis.fetch.mock.calls.find(([url, opts]) => url.includes('/api/evaluations') && opts?.method === 'POST');
      expect(post).toBeDefined();
      expect(Object.keys(JSON.parse(post[1].body).skills).sort()).toEqual(['10', '11']);
    });
  });
});
