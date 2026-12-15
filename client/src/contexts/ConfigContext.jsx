import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { API_BASE } from '../lib/apiBase';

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
      try {
        const response = await fetch(`${API_BASE}/api/config`);
        const data = await response.json();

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
        setError(err.message);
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
