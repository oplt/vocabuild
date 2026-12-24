import { DEFAULT_BASE_URL, isValidBackendUrl, normalizeBaseUrl } from './api';
import { TARGET_LANGS, type Settings, type TargetLang } from './types';

export const DEFAULT_SETTINGS: Settings = {
  targetLang: 'en',
  apiBaseUrl: DEFAULT_BASE_URL,
  enabled: true,
};

const langDisplay = new Intl.DisplayNames(['en'], { type: 'language' });

export function getLanguageName(targetLang: TargetLang): string {
  return langDisplay.of(targetLang) ?? 'English';
}

export const TARGET_LANG_OPTIONS: ReadonlyArray<{
  value: TargetLang;
  label: string;
  translationLabel: string;
}> = TARGET_LANGS.map((value) => {
  const label = value === 'nl' ? 'Nederlands' : (langDisplay.of(value) ?? value.toUpperCase());
  return { value, label, translationLabel: label };
});

export function isTargetLang(value: unknown): value is TargetLang {
  return typeof value === 'string' && (TARGET_LANGS as readonly string[]).includes(value);
}

export function getTargetLangLabel(targetLang: TargetLang): string {
  return (
    TARGET_LANG_OPTIONS.find((option) => option.value === targetLang)?.label ?? 'English'
  );
}

export function getTranslationLabel(targetLang: TargetLang): string {
  return (
    TARGET_LANG_OPTIONS.find((option) => option.value === targetLang)?.translationLabel ??
    'English'
  );
}

/** Reads popup settings and repairs missing/invalid values with defaults. */
export async function loadSettings(): Promise<Settings> {
  try {
    const stored = await chrome.storage.sync.get({
      targetLang: DEFAULT_SETTINGS.targetLang,
      apiBaseUrl: DEFAULT_SETTINGS.apiBaseUrl,
      enabled: DEFAULT_SETTINGS.enabled,
    });
    const targetLang = isTargetLang(stored.targetLang)
      ? stored.targetLang
      : DEFAULT_SETTINGS.targetLang;
    const rawBaseUrl =
      typeof stored.apiBaseUrl === 'string' ? stored.apiBaseUrl : DEFAULT_SETTINGS.apiBaseUrl;
    const apiBaseUrl = isValidBackendUrl(rawBaseUrl)
      ? normalizeBaseUrl(rawBaseUrl)
      : DEFAULT_SETTINGS.apiBaseUrl;
    const enabled =
      typeof stored.enabled === 'boolean' ? stored.enabled : DEFAULT_SETTINGS.enabled;
    return { targetLang, apiBaseUrl, enabled };
  } catch (error) {
    console.warn('[Vocabuild] Could not read settings; using defaults.', error);
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(settings: Settings): Promise<void> {
  const normalized: Settings = {
    targetLang: isTargetLang(settings.targetLang)
      ? settings.targetLang
      : DEFAULT_SETTINGS.targetLang,
    apiBaseUrl: normalizeBaseUrl(settings.apiBaseUrl) || DEFAULT_SETTINGS.apiBaseUrl,
    enabled:
      typeof settings.enabled === 'boolean' ? settings.enabled : DEFAULT_SETTINGS.enabled,
  };
  await chrome.storage.sync.set(normalized);
}
