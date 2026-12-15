import { describe, it, expect, vi, afterEach } from 'vitest';
import { deferAction, flushDeferredActions } from './deferredActions';

// Archive, deactivate and delete wait out an undo window; closing the window in
// that time used to lose the action (#178).
describe('deferredActions', () => {
  afterEach(() => vi.useRealTimers());

  it('runs after the delay, not before', () => {
    vi.useFakeTimers();
    const run = vi.fn();
    deferAction('a', run, 4100);
    vi.advanceTimersByTime(4000);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(run).toHaveBeenCalledWith(false);
  });

  it('never runs once undone', () => {
    vi.useFakeTimers();
    const run = vi.fn();
    deferAction('b', run, 4100).cancel();
    vi.advanceTimersByTime(10000);
    flushDeferredActions();
    expect(run).not.toHaveBeenCalled();
  });

  it('runs at once, marked as leaving, when the page goes away', () => {
    vi.useFakeTimers();
    const run = vi.fn();
    deferAction('c', run, 4100);
    window.dispatchEvent(new Event('pagehide'));
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(true);
    vi.advanceTimersByTime(10000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('a new action for the same key replaces the waiting one', () => {
    vi.useFakeTimers();
    const first = vi.fn();
    const second = vi.fn();
    deferAction('d', first, 4100);
    deferAction('d', second, 4100);
    vi.advanceTimersByTime(5000);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('the replaced handle cannot cancel its successor', () => {
    vi.useFakeTimers();
    const second = vi.fn();
    const oldHandle = deferAction('e', vi.fn(), 4100);
    deferAction('e', second, 4100);
    oldHandle.cancel();
    flushDeferredActions();
    expect(second).toHaveBeenCalledWith(true);
  });
});
