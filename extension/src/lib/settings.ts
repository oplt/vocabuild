import { DEFAULT_BASE_URL } from './api';
import { loadUnifiedSettings, saveUnifiedSettings } from './settings-repository';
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

/** Reads popup settings from the unified settings repository. */
export async function loadSettings(): Promise<Settings> {
  try {
    const unified = await loadUnifiedSettings();
    return {
      targetLang: unified.translationLanguage,
      apiBaseUrl: unified.apiBaseUrl,
      enabled: unified.enabled,
    };
  } catch (error) {
    if (!(error instanceof Error && /Extension context invalidated/i.test(error.message))) {
      console.warn('[Vocabuild] Could not read settings; using defaults.', error);
    }
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(settings: Settings): Promise<void> {
  await saveUnifiedSettings({
    translationLanguage: isTargetLang(settings.targetLang)
      ? settings.targetLang
      : DEFAULT_SETTINGS.targetLang,
    apiBaseUrl: settings.apiBaseUrl || DEFAULT_SETTINGS.apiBaseUrl,
    enabled:
      typeof settings.enabled === 'boolean' ? settings.enabled : DEFAULT_SETTINGS.enabled,
  });
}
