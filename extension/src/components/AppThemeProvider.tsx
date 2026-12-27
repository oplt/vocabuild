import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ThemeProvider } from '@mui/material/styles';

import { extensionStorage } from '../lib/extension-storage';
import {
  loadUnifiedSettings,
  saveUnifiedSettings,
  SETTINGS_STORAGE_KEY,
  type UnifiedSettings,
} from '../lib/settings-repository';
import {
  createAppTheme,
  isRtlLanguage,
  resolveThemeMode,
  type ResolvedThemeMode,
  type TextDirection,
  type ThemeMode,
} from '../theme';

interface ThemeContextValue {
  mode: ThemeMode;
  resolvedMode: ResolvedThemeMode;
  direction: TextDirection;
  setMode: (mode: ThemeMode) => Promise<void>;
}

const AppThemeContext = createContext<ThemeContextValue>({
  mode: 'system',
  resolvedMode: 'light',
  direction: 'ltr',
  setMode: async () => {},
});

export function useAppTheme() {
  return useContext(AppThemeContext);
}

export function AppThemeProvider({
  children,
  language,
  applyToDocument = false,
}: {
  children: ReactNode;
  language?: string | null;
  applyToDocument?: boolean;
}) {
  const [mode, setModeState] = useState<ThemeMode>('system');
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches,
  );

  useEffect(() => {
    let active = true;
    void loadUnifiedSettings()
      .then((unified) => {
        if (active) setModeState(unified.theme);
      })
      .catch(() => undefined);
    const unsubscribe = extensionStorage.subscribe((key, value) => {
      if (key === SETTINGS_STORAGE_KEY && value && typeof value === 'object') {
        const nextTheme = (value as Partial<UnifiedSettings>).theme;
        if (nextTheme === 'light' || nextTheme === 'dark' || nextTheme === 'system') {
          setModeState(nextTheme);
        }
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const resolvedMode: ResolvedThemeMode = resolveThemeMode(mode, systemDark);
  const direction: TextDirection = isRtlLanguage(language) ? 'rtl' : 'ltr';

  useEffect(() => {
    if (!applyToDocument || typeof document === 'undefined') return;
    document.documentElement.setAttribute('data-theme', resolvedMode);
    document.documentElement.setAttribute('dir', direction);
  }, [applyToDocument, resolvedMode, direction]);

  const setMode = async (nextMode: ThemeMode) => {
    setModeState(nextMode);
    await saveUnifiedSettings({ theme: nextMode });
  };

  const muiTheme = useMemo(
    () => createAppTheme(resolvedMode, direction),
    [resolvedMode, direction],
  );

  const value = useMemo<ThemeContextValue>(
    () => ({ mode, resolvedMode, direction, setMode }),
    [mode, resolvedMode, direction],
  );

  return (
    <AppThemeContext.Provider value={value}>
      <ThemeProvider theme={muiTheme}>{children}</ThemeProvider>
    </AppThemeContext.Provider>
  );
}
