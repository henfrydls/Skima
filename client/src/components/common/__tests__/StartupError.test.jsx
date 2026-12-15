import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import StartupError from '../StartupError';

const mockInvoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args) => mockInvoke(...args) }));

const mockRefetch = vi.fn();
vi.mock('../../../contexts/ConfigContext', () => ({
  useConfig: () => ({ error: 'Failed to fetch', refetchConfig: mockRefetch }),
}));

describe('StartupError', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    mockRefetch.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    delete window.__TAURI_INTERNALS__;
  });

  it('in a browser, says the server is not responding and Retry asks again', async () => {
    render(<StartupError />);

    expect(screen.getByRole('alert')).toHaveTextContent("Skima's server is not responding (Failed to fetch).");
    fireEvent.click(screen.getByText('Retry'));

    await waitFor(() => expect(mockRefetch).toHaveBeenCalled());
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  describe('on the desktop', () => {
    beforeEach(() => {
      window.__TAURI_INTERNALS__ = {};
    });

    it('shows the reason the app reports', async () => {
      mockInvoke.mockImplementation((cmd) =>
        Promise.resolve(cmd === 'startup_error' ? 'Port 11420 is in use by another program.' : undefined));
      render(<StartupError />);

      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Port 11420 is in use by another program.'));
    });

    it('Retry starts the local server again, then asks for the configuration', async () => {
      mockInvoke.mockResolvedValue(null);
      render(<StartupError />);

      fireEvent.click(screen.getByText('Retry'));

      await waitFor(() => expect(mockRefetch).toHaveBeenCalled());
      expect(mockInvoke).toHaveBeenCalledWith('restart_sidecar');
    });

    it('a failed Retry shows the new reason and does not ask for the configuration', async () => {
      mockInvoke.mockImplementation((cmd) =>
        cmd === 'restart_sidecar' ? Promise.reject("Skima's local server stopped while starting: disk full") : Promise.resolve(null));
      render(<StartupError />);

      fireEvent.click(screen.getByText('Retry'));

      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('disk full'));
      expect(mockRefetch).not.toHaveBeenCalled();
    });
  });
});
