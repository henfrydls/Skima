import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { API_BASE } from '../lib/apiBase';

// A program that holds the port, accepts the connection and never answers would keep a
// plain fetch waiting for ever, behind the loading spinner.
export const CONFIG_TIMEOUT_MS = 5000;

async function getJson(url, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('The local server did not answer in time')), ms);
  try {
    const response = await fetch(url, { signal: controller.signal });
    return { response, data: await response.json() };
  } finally {
    clearTimeout(timer);
  }
}

// The desktop app records why its local server could not start (its port held by
// another program, the server exited). Nothing will answer then: stop waiting.
async function desktopStartupError() {
  if (!API_BASE) return null;
  try {
    return (await invoke('startup_error')) || null;
  } catch {
    return null; // not running inside the desktop app
  }
}

/**
 * ConfigContext - Manages system configuration state
 * 
 * Checks if the system is set up on load and provides config data
 * to all components (company name, admin name).
 */

const ConfigContext = createContext(null);

export function ConfigProvider({ children }) {
  const [config, setConfig] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);

  // Fetch config, retrying while the desktop app's local server starts. Each retry is
  // awaited, so loading lasts until there is an answer (#174). Without one, config is
  // left as it was (null on first load) and error is set: the app shows why it cannot
  // start instead of the Setup wizard, which an unanswered request does not mean.
  const fetchConfig = useCallback(async () => {
    const maxRetries = API_BASE ? 10 : 0; // Only retry in Tauri mode (sidecar may be starting)
    for (let attempt = 0; ; attempt++) {
      const reason = await desktopStartupError();
      if (reason) {
        setError(reason);
        setIsLoading(false);
        return;
      }
      try {
        const { response, data } = await getJson(`${API_BASE}/api/config`, CONFIG_TIMEOUT_MS);

        if (!response.ok) {
          throw new Error(data.error || 'Failed to fetch config');
        }

        setConfig(data);
        setError(null);
        setIsLoading(false);
        return;
      } catch (err) {
        if (attempt < maxRetries) {
          console.log(`[Config] Server not ready, retrying (${attempt + 1}/${maxRetries})...`);
          await new Promise(r => setTimeout(r, 1000));
          continue;
        }
        console.error('Error fetching config:', err);
        setError((await desktopStartupError()) || err.message);
        setIsLoading(false);
        return;
      }
    }
  }, []);

  useEffect(() => {
    fetchConfig();
  }, [fetchConfig]);

  // Called after setup is complete
  const onSetupComplete = useCallback((newConfig) => {
    setConfig({
      isSetup: true,
      companyName: newConfig.companyName,
      adminName: newConfig.adminName,
      hasPassword: !!newConfig.hasPassword
    });
  }, []);

  const value = {
    config,
    isLoading,
    error,
    isSetup: config?.isSetup ?? false,
    isDemo: config?.isDemo ?? false,
    isOnlineDemo: config?.isOnlineDemo ?? false,
    isStoreInstall: config?.isStoreInstall ?? false,
    companyName: config?.companyName ?? 'Skima',
    adminName: config?.adminName ?? 'Admin',
    onSetupComplete,
    refetchConfig: fetchConfig
  };

  return (
    <ConfigContext.Provider value={value}>
      {children}
    </ConfigContext.Provider>
  );
}

export function useConfig() {
  const context = useContext(ConfigContext);
  if (!context) {
    throw new Error('useConfig must be used within a ConfigProvider');
  }
  return context;
}
