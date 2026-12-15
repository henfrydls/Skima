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
  // A new action for the same key replaces the waiting one: its timer is cleared so
  // it neither fires later nor is left behind when the map entry is overwritten.
  const previous = pending.get(key);
  if (previous) clearTimeout(previous.timer);

  const entry = { run };
  entry.timer = setTimeout(() => {
    if (pending.get(key) === entry) pending.delete(key);
    run(false);
  }, delay);
  pending.set(key, entry);
  return {
    cancel() {
      clearTimeout(entry.timer);
      // An older handle must not remove the action that replaced it.
      if (pending.get(key) === entry) pending.delete(key);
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
