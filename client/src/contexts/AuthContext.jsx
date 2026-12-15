import { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { API_BASE } from '../lib/apiBase';

const AuthContext = createContext(null);

/**
 * AuthProvider - Manages authentication state across the app
 * 
 * Provides:
 * - token: Current JWT token (or null)
 * - isAuthenticated: boolean
 * - sessionExpired: boolean (true when 401 detected)
 * - login: (token) => void
 * - logout: () => void
 * - getHeaders: () => headers object with Authorization
 * - authFetch: Wrapper around fetch. On a 401 it asks the admin to sign in again
 *   (sessionExpired) and, once they do, repeats the request with the new token, so
 *   a save is not lost to an expired session. Cancelling throws SESSION_EXPIRED.
 * - cancelSignIn: () => void - the admin declined to sign in again
 */
export function AuthProvider({ children, config }) {
  const [token, setToken] = useState(() => {
    return localStorage.getItem('auth_token') || null;
  });
  const [sessionExpired, setSessionExpired] = useState(false);
  // Requests waiting for the admin to sign in again after a 401: { resolve, reject }.
  // Every way the session changes settles them, so no save is left hanging.
  const waiting = useRef([]);
  // The token requests should use now (state lags one render behind a login).
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const configRef = useRef(config);
  configRef.current = config;

  const resumeWaiting = (newToken) => {
    const pending = waiting.current;
    waiting.current = [];
    pending.forEach(({ resolve }) => resolve(newToken));
  };
  const abandonWaiting = () => {
    const pending = waiting.current;
    waiting.current = [];
    pending.forEach(({ reject }) => reject(new Error('SESSION_EXPIRED')));
  };

  const login = (newToken) => {
    tokenRef.current = newToken;
    setToken(newToken);
    setSessionExpired(false);
    localStorage.setItem('auth_token', newToken);
    resumeWaiting(newToken);
  };

  const cancelSignIn = useCallback(() => {
    setSessionExpired(false);
    abandonWaiting();
  }, []);

  const logout = useCallback(() => {
    tokenRef.current = null;
    setToken(null);
    setSessionExpired(false);
    localStorage.removeItem('auth_token');
    abandonWaiting();
  }, []);

  // Auto-authenticate when no password is configured
  useEffect(() => {
    if (!token && config && config.hasPassword === false) {
      fetch(`${API_BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      })
        .then(r => r.json())
        .then(data => {
          if (data.token) login(data.token);
        })
        .catch(() => {});
    }
  }, [config, token]);

  const headersFor = (t) => (t
    ? { 'Authorization': `Bearer ${t}`, 'Content-Type': 'application/json' }
    : { 'Content-Type': 'application/json' });

  const getHeaders = useCallback(() => headersFor(token), [token]);

  // A new token without asking: an install with no password signs in with an empty
  // body. Null when that is not possible.
  const silentToken = async () => {
    if (configRef.current?.hasPassword !== false) return null;
    try {
      const res = await fetch(`${API_BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      return res.ok && data.token ? data.token : null;
    } catch {
      return null;
    }
  };

  const authFetch = useCallback(async (url, options = {}) => {
    const fullUrl = url.startsWith('/') ? `${API_BASE}${url}` : url;
    const send = (t) => fetch(fullUrl, { ...options, headers: { ...headersFor(t), ...(options.headers || {}) } });

    const usedToken = tokenRef.current;
    const response = await send(usedToken);
    if (response.status !== 401) return response;

    let newToken;
    if (tokenRef.current && tokenRef.current !== usedToken) {
      // Signed in again while this request was on its way: just use the new token.
      newToken = tokenRef.current;
    } else {
      newToken = await silentToken();
      if (newToken) {
        login(newToken);
      } else {
        // Ask for the password; login, cancel, logout or another tab settles this.
        setSessionExpired(true);
        newToken = await new Promise((resolve, reject) => waiting.current.push({ resolve, reject }));
      }
    }

    const retried = await send(newToken);
    if (retried.status === 401) {
      setSessionExpired(true);
      throw new Error('SESSION_EXPIRED');
    }
    return retried;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Verify token on mount only (not on every token change)
  useEffect(() => {
    const initialToken = localStorage.getItem('auth_token');
    if (initialToken) {
      fetch(`${API_BASE}/api/auth/verify`, {
        headers: { 'Authorization': `Bearer ${initialToken}` }
      })
        // Only an answer about the token ends the session: a 5xx, with or without
        // JSON, says nothing about it.
        .then(async (res) => {
          if (res.status === 401 || res.status === 403) return logout();
          if (!res.ok) return;
          const data = await res.json();
          if (data.authenticated === false) logout();
        })
        // No answer (the local server is still starting, or offline) says nothing
        // about the token: keep the session (#179).
        .catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Only run on mount


  // Cross-tab session sync
  useEffect(() => {
    const handleStorageChange = (e) => {
      if (e.key === 'auth_token') {
        tokenRef.current = e.newValue;
        setToken(e.newValue);
        setSessionExpired(false);
        // Signed in in another tab: carry on. Signed out there: give up.
        if (e.newValue) resumeWaiting(e.newValue);
        else abandonWaiting();
      }
    };
    
    window.addEventListener('storage', handleStorageChange);
    return () => window.removeEventListener('storage', handleStorageChange);
  }, []);

  const value = {
    token,
    isAuthenticated: !!token,
    sessionExpired,
    login,
    logout,
    cancelSignIn,
    getHeaders,
    authFetch
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
