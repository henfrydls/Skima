import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { UpdateProvider, useUpdate } from '../UpdateContext';

// Mocks for the Tauri plugins
const mockCheck = vi.fn();
const mockDownloadAndInstall = vi.fn();
const mockDownload = vi.fn();
const mockInstall = vi.fn();
const mockRelaunch = vi.fn();
const mockInvoke = vi.fn();

vi.mock('@tauri-apps/plugin-updater', () => ({
  check: () => mockCheck(),
}));

vi.mock('@tauri-apps/plugin-process', () => ({
  relaunch: () => mockRelaunch(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args) => mockInvoke(...args),
}));

vi.mock('../../hooks/useAppVersion', () => ({
  useAppVersion: () => '1.4.0',
}));

// ConfigContext: tests can override isSetup by mutating mockConfig before render
const mockConfig = { isSetup: true };
vi.mock('../ConfigContext', () => ({
  useConfig: () => mockConfig,
}));

// Mock UpdateModal since we test UI in its own file
vi.mock('../../components/common/UpdateModal', () => ({
  default: () => <div data-testid="update-modal" />,
}));

// Test harness: a tiny consumer that exposes the context to the test
function Probe() {
  const ctx = useUpdate();
  return (
    <div>
      <span data-testid="state">{ctx.state}</span>
      <span data-testid="version">{ctx.updateInfo?.version || 'none'}</span>
      <span data-testid="error">{ctx.error || ''}</span>
      <button data-testid="check" onClick={() => ctx.checkNow({ silent: false })}>check</button>
      <button data-testid="install" onClick={() => ctx.installNow()}>install</button>
      <button data-testid="remind" onClick={() => ctx.remindLater()}>remind</button>
      <button data-testid="skip" onClick={() => ctx.skipVersion()}>skip</button>
    </div>
  );
}

const renderWithProvider = () => render(
  <UpdateProvider>
    <Probe />
  </UpdateProvider>
);

describe('UpdateContext', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    // Default: prepare_for_update resolves immediately (sidecar shut down ok)
    mockInvoke.mockResolvedValue(undefined);
    // Default: pretend we're in Tauri so auto-check would normally run
    window.__TAURI_INTERNALS__ = {};
    // Default: setup is complete
    mockConfig.isSetup = true;
    mockConfig.isStoreInstall = false;
  });

  afterEach(() => {
    delete window.__TAURI_INTERNALS__;
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  describe('checkNow (manual)', () => {
    it('transitions to "up-to-date" when no update is available', async () => {
      mockCheck.mockResolvedValue(null);
      renderWithProvider();

      const checkBtn = screen.getByTestId('check');
      await act(async () => { checkBtn.click(); });

      await waitFor(() => {
        expect(screen.getByTestId('state').textContent).toBe('up-to-date');
      });
    });

    it('transitions to "available" with update info when update found', async () => {
      mockCheck.mockResolvedValue({
        version: '1.5.0',
        body: 'Some release notes',
        downloadAndInstall: mockDownloadAndInstall,
      });
      renderWithProvider();

      await act(async () => { screen.getByTestId('check').click(); });

      await waitFor(() => {
        expect(screen.getByTestId('state').textContent).toBe('available');
        expect(screen.getByTestId('version').textContent).toBe('1.5.0');
      });
    });

    // Bug #58: when latest.json doesn't have the user's platform (race in CI publishing
    // or genuinely unsupported), the plugin throws. We surface this as "up-to-date" silently
    // because most of the time it just means the manifest is mid-publishing.
    it('treats "platform not in manifest" error as up-to-date silently', async () => {
      // Tauri error message format observed during v1.4.0 production validation
      mockCheck.mockRejectedValue(new Error(
        'None of the fallback platforms `["darwin-aarch64-app", "darwin-aarch64"]` were found in the response `platforms` object'
      ));
      renderWithProvider();
      await act(async () => { screen.getByTestId('check').click(); });
      await waitFor(() => {
        expect(screen.getByTestId('state').textContent).toBe('up-to-date');
      });
    });

    it('transitions to "check-failed" on check failure (after exhausting retries), without the modal', async () => {
      // checkNow now retries 3x with 1.5s + 3s backoff (~4.5s total) before
      // surfacing the error. Disable auto-check so it doesn't add an extra
      // call during the longer wait window.
      localStorage.setItem('skima.update.autoCheck', 'false');
      mockCheck.mockRejectedValue(new Error('Network error'));
      renderWithProvider();

      await act(async () => { screen.getByTestId('check').click(); });

      await waitFor(() => {
        expect(screen.getByTestId('state').textContent).toBe('check-failed');
      }, { timeout: 8000 });
      // 3 attempts (1 initial + 2 retries before giving up)
      expect(mockCheck).toHaveBeenCalledTimes(3);
      expect(screen.getByTestId('error').textContent).toBe('Network error');
      expect(screen.queryByTestId('update-modal')).not.toBeInTheDocument();
    }, 10_000);

    it('succeeds on the second retry after one transient failure', async () => {
      // Simulates the intermittent pre-TCP failures observed on Windows.
      localStorage.setItem('skima.update.autoCheck', 'false');
      mockCheck
        .mockRejectedValueOnce(new Error('error sending request'))
        .mockResolvedValueOnce(null);
      renderWithProvider();

      await act(async () => { screen.getByTestId('check').click(); });

      await waitFor(() => {
        expect(screen.getByTestId('state').textContent).toBe('up-to-date');
      }, { timeout: 5000 });
      expect(mockCheck).toHaveBeenCalledTimes(2);
    }, 8_000);
  });

  describe('Microsoft Store install', () => {
    it('a manual check does not reach the updater and stays idle', async () => {
      mockConfig.isStoreInstall = true;
      mockCheck.mockResolvedValue({ version: '9.9.9', body: '' });
      renderWithProvider();
      await act(async () => { screen.getByTestId('check').click(); });
      expect(mockCheck).not.toHaveBeenCalled();
      expect(screen.getByTestId('state').textContent).toBe('idle');
      expect(screen.queryByTestId('update-modal')).toBeNull();
    });
  });

  describe('preferences', () => {
    it('remindLater stores snooze timestamp 24h in the future', async () => {
      mockCheck.mockResolvedValue({
        version: '1.5.0',
        body: '',
        downloadAndInstall: mockDownloadAndInstall,
      });
      renderWithProvider();

      await act(async () => { screen.getByTestId('check').click(); });
      await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('available'));

      const before = Date.now();
      await act(async () => { screen.getByTestId('remind').click(); });

      const stored = parseInt(localStorage.getItem('skima.update.snoozeUntil'), 10);
      expect(stored).toBeGreaterThanOrEqual(before + 24 * 60 * 60 * 1000 - 100);
      expect(stored).toBeLessThanOrEqual(before + 24 * 60 * 60 * 1000 + 100);
      expect(screen.getByTestId('state').textContent).toBe('idle');
    });

    it('skipVersion stores the skipped version string', async () => {
      mockCheck.mockResolvedValue({
        version: '1.5.0',
        body: '',
        downloadAndInstall: mockDownloadAndInstall,
      });
      renderWithProvider();

      await act(async () => { screen.getByTestId('check').click(); });
      await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('available'));

      await act(async () => { screen.getByTestId('skip').click(); });

      expect(localStorage.getItem('skima.update.skipVersion')).toBe('1.5.0');
      expect(screen.getByTestId('state').textContent).toBe('idle');
    });
  });

  describe('auto-check on mount', () => {
    it('does not run when not in Tauri', async () => {
      delete window.__TAURI_INTERNALS__;
      vi.useFakeTimers();
      renderWithProvider();
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(mockCheck).not.toHaveBeenCalled();
    });

    it('does not run when autoCheck pref is "false"', async () => {
      localStorage.setItem('skima.update.autoCheck', 'false');
      vi.useFakeTimers();
      renderWithProvider();
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(mockCheck).not.toHaveBeenCalled();
    });

    // DEV gate: `npm run tauri:dev` (MODE=development) hits the real GitHub
    // release, so don't auto-check there — the manual button still works.
    it('does not run in dev mode (tauri:dev)', async () => {
      vi.stubEnv('MODE', 'development');
      vi.useFakeTimers();
      renderWithProvider();
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(mockCheck).not.toHaveBeenCalled();
    });

    it('runs after 4s when in Tauri and autoCheck enabled (default)', async () => {
      mockCheck.mockResolvedValue(null);
      vi.useFakeTimers();
      renderWithProvider();

      await act(async () => { await vi.advanceTimersByTimeAsync(3500); });
      expect(mockCheck).not.toHaveBeenCalled();

      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(mockCheck).toHaveBeenCalledTimes(1);
    });

    it('skips the modal if the found version equals skipVersion pref', async () => {
      localStorage.setItem('skima.update.skipVersion', '1.5.0');
      mockCheck.mockResolvedValue({
        version: '1.5.0',
        body: '',
        downloadAndInstall: mockDownloadAndInstall,
      });
      vi.useFakeTimers();
      renderWithProvider();
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(screen.getByTestId('state').textContent).toBe('idle');
    });

    it('skips the modal while snoozeUntil is in the future', async () => {
      localStorage.setItem('skima.update.snoozeUntil', String(Date.now() + 60 * 60 * 1000));
      mockCheck.mockResolvedValue({
        version: '1.5.0',
        body: '',
        downloadAndInstall: mockDownloadAndInstall,
      });
      vi.useFakeTimers();
      renderWithProvider();
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(screen.getByTestId('state').textContent).toBe('idle');
    });

    it('shows the modal again when snoozeUntil has passed', async () => {
      localStorage.setItem('skima.update.snoozeUntil', String(Date.now() - 1000));
      mockCheck.mockResolvedValue({
        version: '1.5.0',
        body: '',
        downloadAndInstall: mockDownloadAndInstall,
      });
      vi.useFakeTimers();
      renderWithProvider();
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(screen.getByTestId('state').textContent).toBe('available');
    });

    // Bug #57: don't run auto-check while setup wizard is showing on first install
    it('does not run in a Microsoft Store install', async () => {
      mockConfig.isStoreInstall = true;
      mockCheck.mockResolvedValue(null);
      vi.useFakeTimers();
      renderWithProvider();
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(mockCheck).not.toHaveBeenCalled();
    });

    it('does not run when setup is incomplete (config.isSetup=false)', async () => {
      mockConfig.isSetup = false;
      vi.useFakeTimers();
      renderWithProvider();
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(mockCheck).not.toHaveBeenCalled();
    });

    it('runs auto-check after setup completes (config flips to isSetup=true)', async () => {
      // This guards against accidental regression where setup-gating becomes too aggressive
      mockConfig.isSetup = true;
      mockCheck.mockResolvedValue(null);
      vi.useFakeTimers();
      renderWithProvider();
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(mockCheck).toHaveBeenCalledTimes(1);
    });

    it('clears stale skipVersion when a newer version is found', async () => {
      localStorage.setItem('skima.update.skipVersion', '1.4.5');
      mockCheck.mockResolvedValue({
        version: '1.5.0',
        body: '',
        downloadAndInstall: mockDownloadAndInstall,
      });
      vi.useFakeTimers();
      renderWithProvider();
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(screen.getByTestId('state').textContent).toBe('available');
      expect(localStorage.getItem('skima.update.skipVersion')).not.toBe('1.4.5');
    });
  });

  describe('installNow', () => {
    // The update handle as the plugin returns it: download and install are separate.
    const handle = () => ({ version: '1.5.0', body: '', download: mockDownload, install: mockInstall });

    async function clickInstall() {
      mockCheck.mockResolvedValue(handle());
      renderWithProvider();
      await act(async () => { screen.getByTestId('check').click(); });
      await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('available'));
      await act(async () => { screen.getByTestId('install').click(); });
    }

    const invoked = (command) => mockInvoke.mock.calls.some(([name]) => name === command);

    it('downloads, then stops the sidecar, then installs and relaunches', async () => {
      const order = [];
      mockDownload.mockImplementation(async () => { order.push('download'); });
      mockInvoke.mockImplementation(async (command) => { order.push(command); });
      mockInstall.mockImplementation(async () => { order.push('install'); });
      mockRelaunch.mockImplementation(async () => { order.push('relaunch'); });

      await clickInstall();

      await waitFor(() => expect(order).toEqual(['download', 'prepare_for_update', 'install', 'relaunch']));
    });

    it('passes through a "preparing" state while the sidecar stops (#52)', async () => {
      let resolvePrepare;
      mockInvoke.mockReturnValueOnce(new Promise((res) => { resolvePrepare = res; }));
      mockDownload.mockResolvedValue(undefined);
      mockInstall.mockResolvedValue(undefined);
      mockRelaunch.mockResolvedValue(undefined);

      await clickInstall();

      await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('preparing'));
      expect(mockInstall).not.toHaveBeenCalled();
      await act(async () => { resolvePrepare(); });
      await waitFor(() => expect(mockRelaunch).toHaveBeenCalled());
    });

    it('leaves the sidecar running when the download fails', async () => {
      mockDownload.mockRejectedValue(new Error('Network timeout'));

      await clickInstall();

      await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('error'));
      expect(invoked('prepare_for_update')).toBe(false);
      expect(invoked('restart_sidecar')).toBe(false);
      expect(mockInstall).not.toHaveBeenCalled();
    });

    it('starts the sidecar again when the install fails', async () => {
      mockDownload.mockResolvedValue(undefined);
      mockInstall.mockRejectedValue(new Error('Authentication failed or was cancelled'));

      await clickInstall();

      await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('error'));
      expect(invoked('restart_sidecar')).toBe(true);
      expect(screen.getByTestId('error').textContent).not.toMatch(/Restart Skima/);
    });

    it('says to restart Skima when the sidecar cannot be started again', async () => {
      mockDownload.mockResolvedValue(undefined);
      mockInstall.mockRejectedValue(new Error('Disk full'));
      mockInvoke.mockImplementation(async (command) => {
        if (command === 'restart_sidecar') throw new Error('the local server did not start');
      });

      await clickInstall();

      await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('error'));
      expect(screen.getByTestId('error').textContent).toMatch(/Disk full[\s\S]*Restart Skima to continue/);
    });

    it('transitions to "manual-only" on Linux .deb / .rpm unsupported error', async () => {
      // Tauri v2 emits this error message when running outside an AppImage
      mockDownload.mockResolvedValue(undefined);
      mockInstall.mockRejectedValue(new Error('binary for the package format deb is not supported'));

      await clickInstall();

      await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('manual-only'));
      expect(invoked('restart_sidecar')).toBe(true);
    });

    it('matches the unsupported error in alternate phrasings (rpm)', async () => {
      mockDownload.mockResolvedValue(undefined);
      mockInstall.mockRejectedValue(new Error('Linux package format rpm is unsupported'));

      await clickInstall();

      await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('manual-only'));
    });

    it('does NOT route to manual-only for unrelated install errors', async () => {
      mockDownload.mockResolvedValue(undefined);
      mockInstall.mockRejectedValue(new Error('Network timeout'));

      await clickInstall();

      await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('error'));
    });
  });
});
