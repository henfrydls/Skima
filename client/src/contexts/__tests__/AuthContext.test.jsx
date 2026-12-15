import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AuthProvider, useAuth } from '../AuthContext';

// Test component that consumes AuthContext
function TestConsumer() {
  const auth = useAuth();

  return (
    <div>
      <div data-testid="token">{auth.token || 'null'}</div>
      <div data-testid="isAuthenticated">{String(auth.isAuthenticated)}</div>
      <div data-testid="sessionExpired">{String(auth.sessionExpired)}</div>
      <button onClick={() => auth.login('test-token-123')}>Login</button>
      <button onClick={() => auth.logout()}>Logout</button>
      <button
        onClick={async () => {
          try {
            await auth.authFetch('/api/test');
          } catch (err) {
            // Error will be visible in sessionExpired state
          }
        }}
      >
        Fetch
      </button>
      <div data-testid="headers">{JSON.stringify(auth.getHeaders())}</div>
    </div>
  );
}

describe('AuthContext', () => {
  let localStorageMock;
  let fetchMock;

  beforeEach(() => {
    // Mock localStorage
    localStorageMock = {
      getItem: vi.fn(),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
    };
    global.localStorage = localStorageMock;

    // Mock fetch
    fetchMock = vi.fn();
    global.fetch = fetchMock;

    // Reset all mocks
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Initial State', () => {
    it('should have isAuthenticated false when no token in localStorage', () => {
      localStorageMock.getItem.mockReturnValue(null);

      render(
        <AuthProvider>
          <TestConsumer />
        </AuthProvider>
      );

      expect(screen.getByTestId('token')).toHaveTextContent('null');
      expect(screen.getByTestId('isAuthenticated')).toHaveTextContent('false');
      expect(screen.getByTestId('sessionExpired')).toHaveTextContent('false');
    });

    it('should have isAuthenticated true when token exists in localStorage', async () => {
      const mockToken = 'stored-token-456';
      localStorageMock.getItem.mockReturnValue(mockToken);

      // Mock successful verification
      fetchMock.mockResolvedValueOnce({
        json: async () => ({ authenticated: true }),
      });

      render(
        <AuthProvider>
          <TestConsumer />
        </AuthProvider>
      );

      expect(screen.getByTestId('token')).toHaveTextContent(mockToken);
      expect(screen.getByTestId('isAuthenticated')).toHaveTextContent('true');

      // Wait for verification call
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          '/api/auth/verify',
          {
            headers: { 'Authorization': `Bearer ${mockToken}` }
          }
        );
      });
    });
  });

  describe('Login', () => {
    it('should set token, update localStorage, and set isAuthenticated to true', async () => {
      localStorageMock.getItem.mockReturnValue(null);
      const user = userEvent.setup();

      render(
        <AuthProvider>
          <TestConsumer />
        </AuthProvider>
      );

      expect(screen.getByTestId('isAuthenticated')).toHaveTextContent('false');

      await user.click(screen.getByText('Login'));

      expect(screen.getByTestId('token')).toHaveTextContent('test-token-123');
      expect(screen.getByTestId('isAuthenticated')).toHaveTextContent('true');
      expect(localStorageMock.setItem).toHaveBeenCalledWith('auth_token', 'test-token-123');
    });

    it('should reset sessionExpired flag on login', async () => {
      localStorageMock.getItem.mockReturnValue('existing-token');
      const user = userEvent.setup();

      // Mock verification on mount (first call)
      fetchMock.mockResolvedValueOnce({
        json: async () => ({ authenticated: true }),
      });

      // Mock 401 response to trigger sessionExpired (second call)
      fetchMock.mockResolvedValueOnce({ status: 401 });

      render(
        <AuthProvider>
          <TestConsumer />
        </AuthProvider>
      );

      // Wait for mount verification
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          '/api/auth/verify',
          expect.any(Object)
        );
      });

      // Trigger a 401 by clicking Fetch
      await user.click(screen.getByText('Fetch'));

      await waitFor(() => {
        expect(screen.getByTestId('sessionExpired')).toHaveTextContent('true');
      });

      // Now login again
      await user.click(screen.getByText('Login'));

      expect(screen.getByTestId('sessionExpired')).toHaveTextContent('false');
    });
  });

  describe('Logout', () => {
    it('should clear token, remove from localStorage, and set isAuthenticated to false', async () => {
      const mockToken = 'token-to-logout';
      localStorageMock.getItem.mockReturnValue(mockToken);

      // Mock successful verification
      fetchMock.mockResolvedValueOnce({
        json: async () => ({ authenticated: true }),
      });

      const user = userEvent.setup();

      render(
        <AuthProvider>
          <TestConsumer />
        </AuthProvider>
      );

      expect(screen.getByTestId('isAuthenticated')).toHaveTextContent('true');

      await user.click(screen.getByText('Logout'));

      expect(screen.getByTestId('token')).toHaveTextContent('null');
      expect(screen.getByTestId('isAuthenticated')).toHaveTextContent('false');
      expect(localStorageMock.removeItem).toHaveBeenCalledWith('auth_token');
    });

    it('should reset sessionExpired flag on logout', async () => {
      localStorageMock.getItem.mockReturnValue('existing-token');
      const user = userEvent.setup();

      // Mock verification on mount (first call)
      fetchMock.mockResolvedValueOnce({
        json: async () => ({ authenticated: true }),
      });

      // Mock 401 response (second call)
      fetchMock.mockResolvedValueOnce({ status: 401 });

      render(
        <AuthProvider>
          <TestConsumer />
        </AuthProvider>
      );

      // Wait for mount verification
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          '/api/auth/verify',
          expect.any(Object)
        );
      });

      // Trigger 401
      await user.click(screen.getByText('Fetch'));

      await waitFor(() => {
        expect(screen.getByTestId('sessionExpired')).toHaveTextContent('true');
      });

      // Logout
      await user.click(screen.getByText('Logout'));

      expect(screen.getByTestId('sessionExpired')).toHaveTextContent('false');
    });
  });

  describe('getHeaders', () => {
    it('should return Authorization header when authenticated', async () => {
      const mockToken = 'auth-token-789';
      localStorageMock.getItem.mockReturnValue(mockToken);

      // Mock verification on mount
      fetchMock.mockResolvedValueOnce({
        json: async () => ({ authenticated: true }),
      });

      render(
        <AuthProvider>
          <TestConsumer />
        </AuthProvider>
      );

      // Wait for mount verification
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalled();
      });

      const headers = JSON.parse(screen.getByTestId('headers').textContent);
      expect(headers).toEqual({
        'Authorization': `Bearer ${mockToken}`,
        'Content-Type': 'application/json'
      });
    });

    it('should not include Authorization header when not authenticated', () => {
      localStorageMock.getItem.mockReturnValue(null);

      render(
        <AuthProvider>
          <TestConsumer />
        </AuthProvider>
      );

      const headers = JSON.parse(screen.getByTestId('headers').textContent);
      expect(headers).toEqual({
        'Content-Type': 'application/json'
      });
      expect(headers.Authorization).toBeUndefined();
    });
  });

  describe('authFetch', () => {
    it('should make fetch with auth headers when authenticated', async () => {
      const mockToken = 'fetch-token-101';
      localStorageMock.getItem.mockReturnValue(mockToken);

      // Mock verification on mount (first call)
      fetchMock.mockResolvedValueOnce({
        json: async () => ({ authenticated: true }),
      });

      // Mock successful fetch response (second call)
      fetchMock.mockResolvedValueOnce({
        status: 200,
        json: async () => ({ data: 'success' }),
      });

      const user = userEvent.setup();

      render(
        <AuthProvider>
          <TestConsumer />
        </AuthProvider>
      );

      // Wait for mount verification
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          '/api/auth/verify',
          expect.any(Object)
        );
      });

      await user.click(screen.getByText('Fetch'));

      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          '/api/test',
          expect.objectContaining({
            headers: expect.objectContaining({
              'Authorization': `Bearer ${mockToken}`,
              'Content-Type': 'application/json'
            })
          })
        );
      });
    });

    it('should set sessionExpired to true on 401 response and throw error', async () => {
      const mockToken = 'expired-token';
      localStorageMock.getItem.mockReturnValue(mockToken);

      // Mock verification on mount (first call)
      fetchMock.mockResolvedValueOnce({
        json: async () => ({ authenticated: true }),
      });

      // Mock 401 response (second call)
      fetchMock.mockResolvedValueOnce({
        status: 401,
      });

      const user = userEvent.setup();

      render(
        <AuthProvider>
          <TestConsumer />
        </AuthProvider>
      );

      // Wait for mount verification
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          '/api/auth/verify',
          expect.any(Object)
        );
      });

      expect(screen.getByTestId('sessionExpired')).toHaveTextContent('false');

      await user.click(screen.getByText('Fetch'));

      await waitFor(() => {
        expect(screen.getByTestId('sessionExpired')).toHaveTextContent('true');
      });
    });

    it('should pass through non-401 responses normally', async () => {
      const mockToken = 'valid-token';
      localStorageMock.getItem.mockReturnValue(mockToken);

      // Mock verification on mount (first call)
      fetchMock.mockResolvedValueOnce({
        json: async () => ({ authenticated: true }),
      });

      const mockResponse = {
        status: 200,
        json: async () => ({ data: 'test-data' }),
      };
      // Mock authFetch call (second call)
      fetchMock.mockResolvedValueOnce(mockResponse);

      let capturedResponse;

      function TestFetchConsumer() {
        const auth = useAuth();

        return (
          <button
            onClick={async () => {
              capturedResponse = await auth.authFetch('/api/data');
            }}
          >
            Fetch Data
          </button>
        );
      }

      const user = userEvent.setup();

      render(
        <AuthProvider>
          <TestFetchConsumer />
        </AuthProvider>
      );

      // Wait for mount verification
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          '/api/auth/verify',
          expect.any(Object)
        );
      });

      await user.click(screen.getByText('Fetch Data'));

      await waitFor(() => {
        expect(capturedResponse).toBe(mockResponse);
      });
    });

    it('should merge custom headers with auth headers', async () => {
      const mockToken = 'custom-header-token';
      localStorageMock.getItem.mockReturnValue(mockToken);

      // Mock verification on mount (first call)
      fetchMock.mockResolvedValueOnce({
        json: async () => ({ authenticated: true }),
      });

      // Mock custom fetch (second call)
      fetchMock.mockResolvedValueOnce({
        status: 200,
        json: async () => ({ data: 'success' }),
      });

      function TestCustomHeadersConsumer() {
        const auth = useAuth();

        return (
          <button
            onClick={async () => {
              await auth.authFetch('/api/custom', {
                headers: { 'X-Custom-Header': 'custom-value' }
              });
            }}
          >
            Custom Fetch
          </button>
        );
      }

      const user = userEvent.setup();

      render(
        <AuthProvider>
          <TestCustomHeadersConsumer />
        </AuthProvider>
      );

      // Wait for mount verification
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          '/api/auth/verify',
          expect.any(Object)
        );
      });

      await user.click(screen.getByText('Custom Fetch'));

      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          '/api/custom',
          expect.objectContaining({
            headers: expect.objectContaining({
              'Authorization': `Bearer ${mockToken}`,
              'Content-Type': 'application/json',
              'X-Custom-Header': 'custom-value'
            })
          })
        );
      });
    });
  });

  describe('Mount Verification', () => {
    it('should trigger logout when token verification fails', async () => {
      const invalidToken = 'invalid-token';
      localStorageMock.getItem.mockReturnValue(invalidToken);

      // Mock failed verification
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ authenticated: false }),
      });

      render(
        <AuthProvider>
          <TestConsumer />
        </AuthProvider>
      );

      // Initially authenticated (token from localStorage)
      expect(screen.getByTestId('isAuthenticated')).toHaveTextContent('true');

      // Wait for verification to complete and trigger logout
      await waitFor(() => {
        expect(screen.getByTestId('isAuthenticated')).toHaveTextContent('false');
      });

      expect(localStorageMock.removeItem).toHaveBeenCalledWith('auth_token');
    });

    it('keeps the session when the verification request fails (server not up yet, #179)', async () => {
      localStorageMock.getItem.mockReturnValue('kept-token');
      fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));

      render(
        <AuthProvider>
          <TestConsumer />
        </AuthProvider>
      );

      await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/auth/verify', expect.any(Object)));
      await new Promise((r) => setTimeout(r, 20));

      expect(screen.getByTestId('isAuthenticated')).toHaveTextContent('true');
      expect(localStorageMock.removeItem).not.toHaveBeenCalled();
    });

    it('should stay logged in when token verification succeeds', async () => {
      const validToken = 'valid-token-success';
      localStorageMock.getItem.mockReturnValue(validToken);

      // Mock successful verification
      fetchMock.mockResolvedValueOnce({
        json: async () => ({ authenticated: true }),
      });

      render(
        <AuthProvider>
          <TestConsumer />
        </AuthProvider>
      );

      expect(screen.getByTestId('isAuthenticated')).toHaveTextContent('true');

      // Wait for verification to complete
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          '/api/auth/verify',
          {
            headers: { 'Authorization': `Bearer ${validToken}` }
          }
        );
      });

      // Should still be authenticated
      expect(screen.getByTestId('isAuthenticated')).toHaveTextContent('true');
      expect(localStorageMock.removeItem).not.toHaveBeenCalled();
    });

    it('should not verify when no token exists on mount', () => {
      localStorageMock.getItem.mockReturnValue(null);

      render(
        <AuthProvider>
          <TestConsumer />
        </AuthProvider>
      );

      expect(screen.getByTestId('isAuthenticated')).toHaveTextContent('false');
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('Cross-tab Sync', () => {
    it('should update token when storage event fires with new token', () => {
      localStorageMock.getItem.mockReturnValue(null);

      render(
        <AuthProvider>
          <TestConsumer />
        </AuthProvider>
      );

      expect(screen.getByTestId('isAuthenticated')).toHaveTextContent('false');

      // Simulate storage event from another tab
      act(() => {
        const storageEvent = new StorageEvent('storage', {
          key: 'auth_token',
          newValue: 'new-tab-token',
          oldValue: null,
        });
        window.dispatchEvent(storageEvent);
      });

      expect(screen.getByTestId('token')).toHaveTextContent('new-tab-token');
      expect(screen.getByTestId('isAuthenticated')).toHaveTextContent('true');
    });

    it('should clear token when storage event fires with null value', async () => {
      const mockToken = 'token-to-clear';
      localStorageMock.getItem.mockReturnValue(mockToken);

      // Mock verification on mount
      fetchMock.mockResolvedValueOnce({
        json: async () => ({ authenticated: true }),
      });

      render(
        <AuthProvider>
          <TestConsumer />
        </AuthProvider>
      );

      // Wait for mount verification
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalled();
      });

      expect(screen.getByTestId('isAuthenticated')).toHaveTextContent('true');

      // Simulate storage event from another tab (logout)
      act(() => {
        const storageEvent = new StorageEvent('storage', {
          key: 'auth_token',
          newValue: null,
          oldValue: mockToken,
        });
        window.dispatchEvent(storageEvent);
      });

      expect(screen.getByTestId('token')).toHaveTextContent('null');
      expect(screen.getByTestId('isAuthenticated')).toHaveTextContent('false');
      expect(screen.getByTestId('sessionExpired')).toHaveTextContent('false');
    });

    // Every step is awaited: an un-awaited waitFor would outlive the test and fail the
    // run later, against an empty document.
    it('should reset sessionExpired when another tab logs out', async () => {
      const mockToken = 'session-expired-token';
      localStorageMock.getItem.mockReturnValue(mockToken);

      // Verification on mount, then a 401 for the request
      fetchMock.mockResolvedValueOnce({
        json: async () => ({ authenticated: true }),
      });
      fetchMock.mockResolvedValueOnce({ status: 401 });

      const user = userEvent.setup();

      render(
        <AuthProvider>
          <TestConsumer />
        </AuthProvider>
      );

      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith('/api/auth/verify', expect.any(Object));
      });

      await user.click(screen.getByText('Fetch'));
      await waitFor(() => {
        expect(screen.getByTestId('sessionExpired')).toHaveTextContent('true');
      });

      // Another tab logs out
      act(() => {
        window.dispatchEvent(new StorageEvent('storage', {
          key: 'auth_token',
          newValue: null,
          oldValue: mockToken,
        }));
      });

      expect(screen.getByTestId('sessionExpired')).toHaveTextContent('false');
    });

    it('should ignore storage events for other keys', async () => {
      const mockToken = 'unchanged-token';
      localStorageMock.getItem.mockReturnValue(mockToken);

      // Mock verification on mount
      fetchMock.mockResolvedValueOnce({
        json: async () => ({ authenticated: true }),
      });

      render(
        <AuthProvider>
          <TestConsumer />
        </AuthProvider>
      );

      // Wait for mount verification
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalled();
      });

      const initialToken = screen.getByTestId('token').textContent;

      // Simulate storage event for different key
      act(() => {
        const storageEvent = new StorageEvent('storage', {
          key: 'other_key',
          newValue: 'other_value',
          oldValue: null,
        });
        window.dispatchEvent(storageEvent);
      });

      // Token should remain unchanged
      expect(screen.getByTestId('token')).toHaveTextContent(initialToken);
    });
  });

  describe('useAuth Hook', () => {
    it('should throw error when used outside AuthProvider', () => {
      // Suppress console.error for this test
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

      function InvalidConsumer() {
        useAuth(); // This should throw
        return <div>Should not render</div>;
      }

      expect(() => {
        render(<InvalidConsumer />);
      }).toThrow('useAuth must be used within an AuthProvider');

      consoleError.mockRestore();
    });

    it('should work correctly when used inside AuthProvider', () => {
      localStorageMock.getItem.mockReturnValue(null);

      expect(() => {
        render(
          <AuthProvider>
            <TestConsumer />
          </AuthProvider>
        );
      }).not.toThrow();

      expect(screen.getByTestId('isAuthenticated')).toBeInTheDocument();
    });
  });

  describe('sign in again after a 401 (#160)', () => {
    function Saver({ onResult }) {
      const auth = useAuth();
      return (
        <div>
          <div data-testid="expired">{String(auth.sessionExpired)}</div>
          <button onClick={() => auth.authFetch('/api/save', { method: 'POST', body: '{}' }).then((r) => onResult(r.status), (e) => onResult(e.message))}>Save</button>
          <button onClick={() => auth.login('fresh-token')}>SignIn</button>
          <button onClick={() => auth.cancelSignIn()}>Cancel</button>
          <button onClick={() => auth.logout()}>SignOut</button>
        </div>
      );
    }

    beforeEach(() => {
      localStorageMock.getItem.mockReturnValue(null);
    });

    it('repeats the refused request with the new token once the admin signs in', async () => {
      fetchMock
        .mockResolvedValueOnce({ status: 401 })
        .mockResolvedValueOnce({ status: 200 });
      const onResult = vi.fn();
      render(<AuthProvider><Saver onResult={onResult} /></AuthProvider>);

      fireEvent.click(screen.getByText('Save'));
      await waitFor(() => expect(screen.getByTestId('expired')).toHaveTextContent('true'));
      expect(onResult).not.toHaveBeenCalled();

      fireEvent.click(screen.getByText('SignIn'));

      await waitFor(() => expect(onResult).toHaveBeenCalledWith(200));
      expect(fetchMock).toHaveBeenLastCalledWith('/api/save', expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer fresh-token' }),
      }));
      expect(screen.getByTestId('expired')).toHaveTextContent('false');
    });

    it('gives up with SESSION_EXPIRED when the admin cancels', async () => {
      fetchMock.mockResolvedValueOnce({ status: 401 });
      const onResult = vi.fn();
      render(<AuthProvider><Saver onResult={onResult} /></AuthProvider>);

      fireEvent.click(screen.getByText('Save'));
      await waitFor(() => expect(screen.getByTestId('expired')).toHaveTextContent('true'));
      fireEvent.click(screen.getByText('Cancel'));

      await waitFor(() => expect(onResult).toHaveBeenCalledWith('SESSION_EXPIRED'));
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('one sign-in resumes every request refused meanwhile', async () => {
      fetchMock.mockImplementation(async (_url, opts) => (
        opts.headers.Authorization === 'Bearer fresh-token' ? { status: 200 } : { status: 401 }
      ));
      const onResult = vi.fn();
      render(<AuthProvider><Saver onResult={onResult} /></AuthProvider>);

      fireEvent.click(screen.getByText('Save'));
      fireEvent.click(screen.getByText('Save'));
      fireEvent.click(screen.getByText('Save'));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
      expect(onResult).not.toHaveBeenCalled();

      fireEvent.click(screen.getByText('SignIn'));

      await waitFor(() => expect(onResult).toHaveBeenCalledTimes(3));
      expect(onResult.mock.calls.every(([r]) => r === 200)).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(6);
    });

    it('signing out while a request waits ends it instead of leaving it hanging', async () => {
      fetchMock.mockResolvedValueOnce({ status: 401 });
      const onResult = vi.fn();
      render(<AuthProvider><Saver onResult={onResult} /></AuthProvider>);

      fireEvent.click(screen.getByText('Save'));
      await waitFor(() => expect(screen.getByTestId('expired')).toHaveTextContent('true'));
      fireEvent.click(screen.getByText('SignOut'));

      await waitFor(() => expect(onResult).toHaveBeenCalledWith('SESSION_EXPIRED'));
      expect(screen.getByTestId('expired')).toHaveTextContent('false');
    });

    it('another tab signing out ends a waiting request', async () => {
      fetchMock.mockResolvedValueOnce({ status: 401 });
      const onResult = vi.fn();
      render(<AuthProvider><Saver onResult={onResult} /></AuthProvider>);

      fireEvent.click(screen.getByText('Save'));
      await waitFor(() => expect(screen.getByTestId('expired')).toHaveTextContent('true'));
      act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'auth_token', newValue: null })); });

      await waitFor(() => expect(onResult).toHaveBeenCalledWith('SESSION_EXPIRED'));
    });

    it('another tab signing in resumes a waiting request with its token', async () => {
      fetchMock
        .mockResolvedValueOnce({ status: 401 })
        .mockResolvedValueOnce({ status: 200 });
      const onResult = vi.fn();
      render(<AuthProvider><Saver onResult={onResult} /></AuthProvider>);

      fireEvent.click(screen.getByText('Save'));
      await waitFor(() => expect(screen.getByTestId('expired')).toHaveTextContent('true'));
      act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'auth_token', newValue: 'tab-token' })); });

      await waitFor(() => expect(onResult).toHaveBeenCalledWith(200));
      expect(fetchMock).toHaveBeenLastCalledWith('/api/save', expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer tab-token' }),
      }));
    });

    it('an install with no password gets a new token without asking', async () => {
      localStorageMock.getItem.mockReturnValue('old-token');
      fetchMock.mockImplementation(async (url, opts) => {
        if (url === '/api/auth/verify') return { status: 200, ok: true, json: async () => ({ authenticated: true }) };
        if (url === '/api/auth/login') return { ok: true, json: async () => ({ token: 'open-token' }) };
        return opts.headers.Authorization === 'Bearer open-token' ? { status: 200 } : { status: 401 };
      });
      const onResult = vi.fn();
      render(<AuthProvider config={{ hasPassword: false }}><Saver onResult={onResult} /></AuthProvider>);

      fireEvent.click(screen.getByText('Save'));

      await waitFor(() => expect(onResult).toHaveBeenCalledWith(200));
      expect(screen.getByTestId('expired')).toHaveTextContent('false');
      expect(fetchMock).toHaveBeenCalledWith('/api/auth/login', expect.objectContaining({ body: '{}' }));
      expect(localStorageMock.setItem).toHaveBeenCalledWith('auth_token', 'open-token');
    });
  });

  describe('token check at start-up', () => {
    it('keeps the session when the server answers 5xx without JSON', async () => {
      localStorageMock.getItem.mockReturnValue('kept-token');
      fetchMock.mockResolvedValueOnce({ status: 502, ok: false, json: async () => { throw new SyntaxError('Unexpected token <'); } });

      render(<AuthProvider><TestConsumer /></AuthProvider>);

      await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/auth/verify', expect.any(Object)));
      await new Promise((r) => setTimeout(r, 20));
      expect(screen.getByTestId('isAuthenticated')).toHaveTextContent('true');
      expect(localStorageMock.removeItem).not.toHaveBeenCalled();
    });

    it('signs out when the server says the token is not valid', async () => {
      localStorageMock.getItem.mockReturnValue('stale-token');
      fetchMock.mockResolvedValueOnce({ status: 200, ok: true, json: async () => ({ authenticated: false }) });

      render(<AuthProvider><TestConsumer /></AuthProvider>);

      await waitFor(() => expect(screen.getByTestId('isAuthenticated')).toHaveTextContent('false'));
    });
  });
});
