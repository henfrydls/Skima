/**
 * Actions that wait out an undo window (archive, deactivate, delete) before they
 * reach the server. If the window closes or the page reloads before the timer
 * fires, they are sent at once instead of being lost (#178): the user saw the
 * change happen and did not undo it.
 *
 * `run(leaving)` gets true when it runs because the page is going away; it should
 * then pass `keepalive: true` to fetch so the request outlives the page.
 */
const pending = new Map();

export function deferAction(key, run, delay) {
  const timer = setTimeout(() => {
    pending.delete(key);
    run(false);
  }, delay);
  pending.set(key, { timer, run });
  return {
    cancel() {
      clearTimeout(timer);
      pending.delete(key);
    },
  };
}

export function flushDeferredActions() {
  const all = [...pending.values()];
  pending.clear();
  all.forEach(({ timer, run }) => {
    clearTimeout(timer);
    run(true);
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushDeferredActions);
  window.addEventListener('beforeunload', flushDeferredActions);
}
