import { useEffect, useState } from 'react';
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { useConfig } from '../../contexts/ConfigContext';

const isDesktop = () => Boolean(window.__TAURI_INTERNALS__);

/**
 * StartupError - shown when the app cannot reach its server at start-up.
 *
 * On the desktop the reason comes from the app itself (port in use, the local server
 * stopped while starting, ...), and Retry starts the local server again before asking
 * for the configuration. In a browser, Retry only asks again.
 */
export default function StartupError() {
  const { error, refetchConfig } = useConfig();
  const [reason, setReason] = useState(null);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    if (!isDesktop()) return;
    invoke('startup_error').then((r) => setReason(r || null)).catch(() => {});
  }, []);

  const retry = async () => {
    setRetrying(true);
    try {
      if (isDesktop()) {
        try {
          await invoke('restart_sidecar');
          setReason(null);
        } catch (err) {
          setReason(typeof err === 'string' ? err : err?.message || String(err));
          return;
        }
      }
      await refetchConfig();
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 p-6">
      <div role="alert" className="bg-white rounded-xl shadow-sm border border-gray-100 p-8 max-w-md w-full text-center">
        <div className="w-14 h-14 rounded-full bg-warning/20 flex items-center justify-center mx-auto mb-4">
          <AlertTriangle className="w-7 h-7 text-warning" />
        </div>
        <h1 className="text-lg font-semibold text-gray-900 mb-2">Skima could not start</h1>
        <p className="text-sm text-gray-600 mb-6">
          {reason || `Skima's server is not responding${error ? ` (${error})` : ''}.`}
        </p>
        <button
          type="button"
          onClick={retry}
          disabled={retrying}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-primary text-white text-sm font-medium hover:bg-primary/90 disabled:opacity-60"
        >
          {retrying ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
          Retry
        </button>
      </div>
    </div>
  );
}
