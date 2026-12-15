import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SetupView from '../SetupView';

vi.mock('../../lib/apiBase', () => ({ API_BASE: '' }));
vi.mock('../../lib/dataPreload', () => ({ invalidatePreload: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

vi.mock('../../contexts/ConfigContext', () => ({
  useConfig: () => ({ isDemo: false, refetchConfig: vi.fn().mockResolvedValue(undefined) }),
}));

const mockLogin = vi.fn();
const mockLogout = vi.fn();
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ login: mockLogin, logout: mockLogout, getHeaders: () => ({ 'Content-Type': 'application/json' }), authFetch: (...args) => fetch(...args) }),
}));

const okJson = (body) => ({ ok: true, json: () => Promise.resolve(body) });

function submitSetup() {
  render(<MemoryRouter><SetupView onSetupComplete={vi.fn()} /></MemoryRouter>);
  fireEvent.change(screen.getByLabelText(/organization name/i), { target: { value: 'Acme' } });
  fireEvent.change(screen.getByLabelText(/your name/i), { target: { value: 'Owner' } });
  fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'new-secret' } });
  fireEvent.submit(screen.getByLabelText(/organization name/i).closest('form'));
}

// Setup replaces the password and so ends any earlier (demo) session: the new admin
// is signed in with the token the server returns, not asked for the password again.
describe('SetupView session', () => {
  beforeEach(() => {
    mockLogin.mockClear();
    mockLogout.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('signs the new admin in with the token setup returns', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ success: true, isSetup: true, token: 'setup-token' })));
    submitSetup();

    await waitFor(() => expect(mockLogin).toHaveBeenCalledWith('setup-token'));
    expect(mockLogout).not.toHaveBeenCalled();
  });

  it('clears the old session when no token comes back', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ success: true, isSetup: true })));
    submitSetup();

    await waitFor(() => expect(mockLogout).toHaveBeenCalled());
    expect(mockLogin).not.toHaveBeenCalled();
  });
});
