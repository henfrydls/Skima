import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import SessionExpiredModal from '../SessionExpiredModal';

vi.mock('../../../lib/apiBase', () => ({ API_BASE: '' }));
vi.mock('../../../contexts/ConfigContext', () => ({ useConfig: () => ({ config: { isDemo: false } }) }));

const mockLogin = vi.fn();
const mockCancel = vi.fn();
const auth = { sessionExpired: false };
vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => ({ sessionExpired: auth.sessionExpired, login: mockLogin, cancelSignIn: mockCancel }),
}));

// The session ended while working: sign in where you are, nothing reloads, and the
// refused request is sent again (authFetch). Closing gives up on that request.
describe('SessionExpiredModal', () => {
  beforeEach(() => {
    mockLogin.mockClear();
    mockCancel.mockClear();
    auth.sessionExpired = false;
  });

  it('renders nothing while the session is valid', () => {
    render(<SessionExpiredModal />);
    expect(screen.queryByText('Session expired')).not.toBeInTheDocument();
  });

  it('asks for the password in place when the session expired', () => {
    auth.sessionExpired = true;
    render(<SessionExpiredModal />);
    expect(screen.getByText('Session expired')).toBeInTheDocument();
    expect(screen.getByText('Sign in again to save your changes')).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
  });

  it('hands the new token to login, which resumes the refused request', async () => {
    auth.sessionExpired = true;
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ token: 'new-token' }) });
    render(<SessionExpiredModal />);

    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret' } });
    fireEvent.click(screen.getByText('Sign In'));

    await waitFor(() => expect(mockLogin).toHaveBeenCalledWith('new-token'));
  });

  it('closing cancels the waiting request', () => {
    auth.sessionExpired = true;
    render(<SessionExpiredModal />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(mockCancel).toHaveBeenCalled();
  });
});
