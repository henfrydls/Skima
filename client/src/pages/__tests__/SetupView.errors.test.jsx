import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SetupView from '../SetupView';

vi.mock('../../lib/apiBase', () => ({ API_BASE: '' }));
vi.mock('../../lib/dataPreload', () => ({ invalidatePreload: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../../contexts/ConfigContext', () => ({
  useConfig: () => ({ isDemo: false, refetchConfig: vi.fn() }),
}));

const mockAuthFetch = vi.fn();
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ login: vi.fn(), logout: vi.fn(), authFetch: mockAuthFetch }),
}));

// The server explains a refused setup in `message`; the screen shows it (#150).
describe('SetupView errors', () => {
  it("shows the server's message", async () => {
    mockAuthFetch.mockResolvedValue({
      ok: false,
      json: async () => ({ message: 'Too many attempts. Try again in 15 minutes.', code: 'RATE_LIMITED' }),
    });
    render(<MemoryRouter><SetupView onSetupComplete={vi.fn()} /></MemoryRouter>);

    fireEvent.change(screen.getByLabelText(/organization name/i), { target: { value: 'Acme' } });
    fireEvent.change(screen.getByLabelText(/your name/i), { target: { value: 'Owner' } });
    fireEvent.submit(screen.getByLabelText(/organization name/i).closest('form'));

    expect(await screen.findByText('Too many attempts. Try again in 15 minutes.')).toBeInTheDocument();
  });
});
