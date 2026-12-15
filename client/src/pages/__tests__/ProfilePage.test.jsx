import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ProfilePage from '../ProfilePage';

vi.mock('../../lib/apiBase', () => ({ API_BASE: '' }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

vi.mock('../../contexts/ConfigContext', () => ({
  useConfig: () => ({ companyName: 'Acme', adminName: 'Owner', isDemo: false, refetchConfig: vi.fn() }),
}));

const mockLogin = vi.fn();
const mockAuthFetch = vi.fn();
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ login: mockLogin, logout: vi.fn(), authFetch: mockAuthFetch }),
}));

const okJson = (body) => ({ ok: true, json: () => Promise.resolve(body) });

function renderPage() {
  return render(<MemoryRouter><ProfilePage /></MemoryRouter>);
}

// Changing the password ends every earlier session on the server, this one too:
// the page keeps the admin signed in with the token the server hands back.
describe('ProfilePage password change', () => {
  beforeEach(() => {
    mockLogin.mockClear();
    mockAuthFetch.mockReset();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson({ hasPassword: false })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('stores the new token returned with a password change', async () => {
    mockAuthFetch.mockResolvedValue(okJson({ success: true, hasPassword: true, token: 'fresh-token' }));
    renderPage();

    fireEvent.click(screen.getByText('Change Password / Advanced Options'));
    fireEvent.change(screen.getByLabelText(/new password/i), { target: { value: 'new-secret' } });
    fireEvent.change(screen.getByLabelText(/confirm/i), { target: { value: 'new-secret' } });
    fireEvent.click(screen.getByText('Save Changes'));

    await waitFor(() => expect(mockLogin).toHaveBeenCalledWith('fresh-token'));
  });

  it('keeps the current session when no token comes back', async () => {
    mockAuthFetch.mockResolvedValue(okJson({ success: true, hasPassword: false }));
    renderPage();

    fireEvent.click(screen.getByText('Save Changes'));

    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalled());
    expect(mockLogin).not.toHaveBeenCalled();
  });
});
