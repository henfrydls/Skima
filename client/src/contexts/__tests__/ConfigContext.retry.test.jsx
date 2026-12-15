import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { ConfigProvider, useConfig } from '../ConfigContext';

// Desktop mode: the API lives on the local server, which may still be starting.
vi.mock('../../lib/apiBase', () => ({ API_BASE: 'http://127.0.0.1:11420' }));

function Probe() {
  const { isLoading, isSetup, error } = useConfig();
  return <div data-testid="state">{isLoading ? 'loading' : `${isSetup ? 'setup' : 'not-setup'}|${error || 'ok'}`}</div>;
}

describe('ConfigContext while the local server starts (#174)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('stays loading through the retries instead of showing "not set up"', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue({ ok: true, json: async () => ({ isSetup: true }) });
    vi.stubGlobal('fetch', fetchMock);

    render(<ConfigProvider><Probe /></ConfigProvider>);
    await act(async () => {});
    expect(screen.getByTestId('state')).toHaveTextContent('loading');

    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(screen.getByTestId('state')).toHaveTextContent('loading');

    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(screen.getByTestId('state')).toHaveTextContent('setup|ok');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('ends with an error, not with Setup, when the server never answers', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    render(<ConfigProvider><Probe /></ConfigProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(11000); });

    expect(screen.getByTestId('state')).toHaveTextContent('not-setup|Failed to fetch');
  });
});
