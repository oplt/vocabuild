import { DEFAULT_BASE_URL, isValidBackendUrl, normalizeBaseUrl } from './api';
import { extensionStorage } from './extension-storage';
import { isTargetLang } from './settings';
import type { TargetLang } from './types';
import type { ThemeMode } from '../theme';

export type AIProviderId =
  | 'groq'
  | 'openai'
  | 'anthropic'
  | 'google'
  | 'local'
  | (string & {});

export interface UnifiedSettings {
  // Languages & level
  learningLanguage: string;
  translationLanguage: TargetLang;
  level: string;

  // Extension behavior & website exclusions
  enabled: boolean;
  apiBaseUrl: string;
  excludedDomains: string[];
  autoCapture: boolean;
  sendContext: boolean;
  localOnly: boolean;
  analytics: boolean;
  /** Opt-in reduced-detail lookup; default remains five examples. */
  fastMode: boolean;

  // AI providers & credentials (stored locally only)
  aiProvider: AIProviderId;
  aiModel: string;
  providerBaseUrl: string;
  groqApiKey: string;
  googleApiKey: string;
  providerApiKey: string;
  localApiKey: string;

  // Appearance
  theme: ThemeMode;

  // Goals & pronunciation
  dailyGoal: number;
  pronunciationAutoPlay: boolean;
  pronunciationRate: number;

  // FSRS parameters
  fsrsDesiredRetention: number;
  fsrsMaximumInterval: number;
  fsrsEnableFuzz: boolean;
}

export const SETTINGS_STORAGE_KEY = 'settings';

export const DEFAULT_UNIFIED_SETTINGS: UnifiedSettings = {
  learningLanguage: 'nl',
  translationLanguage: 'en',
  level: 'B2',
  enabled: true,
  apiBaseUrl: DEFAULT_BASE_URL,
  excludedDomains: [],
  autoCapture: true,
  sendContext: false,
  localOnly: true,
  analytics: false,
  fastMode: false,
  aiProvider: 'groq',
  aiModel: 'openai/gpt-oss-120b',
  providerBaseUrl: '',
  groqApiKey: '',
  googleApiKey: '',
  providerApiKey: '',
  localApiKey: '',
  theme: 'system',
  dailyGoal: 30,
  pronunciationAutoPlay: false,
  pronunciationRate: 1,
  fsrsDesiredRetention: 0.9,
  fsrsMaximumInterval: 36500,
  fsrsEnableFuzz: true,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeExcludedDomains(domains: string[]): string[] {
  return Array.from(
    new Set(
      domains
        .map((d) => d.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
        .filter(Boolean),
    ),
  );
}

export function isHostExcluded(hostname: string, excludedDomains: string[]): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host || excludedDomains.length === 0) return false;
  return excludedDomains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

export function normalizeUnifiedSettings(raw: unknown): UnifiedSettings {
  const src = isRecord(raw) ? raw : {};

  const translationLanguage = isTargetLang(src.translationLanguage)
    ? src.translationLanguage
    : DEFAULT_UNIFIED_SETTINGS.translationLanguage;

  const learningLanguage =
    typeof src.learningLanguage === 'string' && src.learningLanguage.trim()
      ? src.learningLanguage.trim().toLowerCase()
      : DEFAULT_UNIFIED_SETTINGS.learningLanguage;

  const rawBaseUrl =
    typeof src.apiBaseUrl === 'string' ? src.apiBaseUrl : DEFAULT_UNIFIED_SETTINGS.apiBaseUrl;
  const apiBaseUrl = isValidBackendUrl(rawBaseUrl)
    ? normalizeBaseUrl(rawBaseUrl)
    : DEFAULT_UNIFIED_SETTINGS.apiBaseUrl;

  const theme: ThemeMode =
    src.theme === 'light' || src.theme === 'dark' || src.theme === 'system'
      ? src.theme
      : DEFAULT_UNIFIED_SETTINGS.theme;

  const aiProvider: AIProviderId =
    typeof src.aiProvider === 'string' && src.aiProvider.trim()
      ? src.aiProvider.trim()
      : DEFAULT_UNIFIED_SETTINGS.aiProvider;

  const dailyGoal =
    typeof src.dailyGoal === 'number' && Number.isFinite(src.dailyGoal)
      ? Math.min(200, Math.max(5, Math.round(src.dailyGoal)))
      : DEFAULT_UNIFIED_SETTINGS.dailyGoal;

  const pronunciationRate =
    typeof src.pronunciationRate === 'number' && Number.isFinite(src.pronunciationRate)
      ? Math.min(2, Math.max(0.5, src.pronunciationRate))
      : DEFAULT_UNIFIED_SETTINGS.pronunciationRate;

  const fsrsDesiredRetention =
    typeof src.fsrsDesiredRetention === 'number' && Number.isFinite(src.fsrsDesiredRetention)
      ? Math.min(0.97, Math.max(0.7, src.fsrsDesiredRetention))
      : DEFAULT_UNIFIED_SETTINGS.fsrsDesiredRetention;

  const fsrsMaximumInterval =
    typeof src.fsrsMaximumInterval === 'number' && Number.isFinite(src.fsrsMaximumInterval)
      ? Math.min(36500, Math.max(30, Math.round(src.fsrsMaximumInterval)))
      : DEFAULT_UNIFIED_SETTINGS.fsrsMaximumInterval;

  const excludedDomains = Array.isArray(src.excludedDomains)
    ? normalizeExcludedDomains(src.excludedDomains.filter((d): d is string => typeof d === 'string'))
    : DEFAULT_UNIFIED_SETTINGS.excludedDomains;

  return {
    learningLanguage,
    translationLanguage,
    level:
      typeof src.level === 'string' && src.level.trim()
        ? src.level.trim()
        : DEFAULT_UNIFIED_SETTINGS.level,
    enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_UNIFIED_SETTINGS.enabled,
    apiBaseUrl,
    excludedDomains,
    autoCapture:
      typeof src.autoCapture === 'boolean' ? src.autoCapture : DEFAULT_UNIFIED_SETTINGS.autoCapture,
    sendContext:
      typeof src.sendContext === 'boolean' ? src.sendContext : DEFAULT_UNIFIED_SETTINGS.sendContext,
    localOnly:
      typeof src.localOnly === 'boolean' ? src.localOnly : DEFAULT_UNIFIED_SETTINGS.localOnly,
    analytics:
      typeof src.analytics === 'boolean' ? src.analytics : DEFAULT_UNIFIED_SETTINGS.analytics,
    fastMode:
      typeof src.fastMode === 'boolean' ? src.fastMode : DEFAULT_UNIFIED_SETTINGS.fastMode,
    aiProvider,
    aiModel:
      typeof src.aiModel === 'string' && (src.aiModel.trim() || aiProvider === 'local' || aiProvider === 'openai')
        ? src.aiModel.trim()
        : DEFAULT_UNIFIED_SETTINGS.aiModel,
    providerBaseUrl: typeof src.providerBaseUrl === 'string' ? src.providerBaseUrl.trim() : '',
    groqApiKey: typeof src.groqApiKey === 'string' ? src.groqApiKey.trim() : '',
    googleApiKey: typeof src.googleApiKey === 'string' ? src.googleApiKey.trim() : '',
    providerApiKey: typeof src.providerApiKey === 'string' ? src.providerApiKey.trim() : '',
    localApiKey: typeof src.localApiKey === 'string' ? src.localApiKey.trim() : '',
    theme,
    dailyGoal,
    pronunciationAutoPlay:
      typeof src.pronunciationAutoPlay === 'boolean'
        ? src.pronunciationAutoPlay
        : DEFAULT_UNIFIED_SETTINGS.pronunciationAutoPlay,
    pronunciationRate,
    fsrsDesiredRetention,
    fsrsMaximumInterval,
    fsrsEnableFuzz:
      typeof src.fsrsEnableFuzz === 'boolean'
        ? src.fsrsEnableFuzz
        : DEFAULT_UNIFIED_SETTINGS.fsrsEnableFuzz,
  };
}

let migrationPromise: Promise<UnifiedSettings> | null = null;

async function migrateLegacySettingsIfNeeded(): Promise<UnifiedSettings> {
  const existing = await extensionStorage.get<UnifiedSettings | null>(SETTINGS_STORAGE_KEY, null);
  if (existing !== null) {
    return normalizeUnifiedSettings(existing);
  }

  const migrated: Record<string, unknown> = { ...DEFAULT_UNIFIED_SETTINGS };

  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    try {
      const local = await chrome.storage.local.get([
        'groqApiKey',
        'googleApiKey',
        'vocabuild:apiKey',
        'vocabuild:preferences',
        'vocabuild:theme',
      ]);
      const legacyGroq =
        (typeof local.groqApiKey === 'string' && local.groqApiKey.trim()) ||
        (typeof local['vocabuild:apiKey'] === 'string' && local['vocabuild:apiKey'].trim()) ||
        '';
      if (legacyGroq) migrated.groqApiKey = legacyGroq;
      if (typeof local.googleApiKey === 'string' && local.googleApiKey.trim()) {
        migrated.googleApiKey = local.googleApiKey.trim();
      }
      if (
        local['vocabuild:theme'] === 'light' ||
        local['vocabuild:theme'] === 'dark' ||
        local['vocabuild:theme'] === 'system'
      ) {
        migrated.theme = local['vocabuild:theme'];
      }
      if (isRecord(local['vocabuild:preferences'])) {
        const p = local['vocabuild:preferences'];
        if (typeof p.target === 'string') migrated.learningLanguage = p.target;
        if (isTargetLang(p.native)) migrated.translationLanguage = p.native;
        if (typeof p.level === 'string') migrated.level = p.level;
        if (typeof p.goal === 'number') migrated.dailyGoal = p.goal;
        if (typeof p.provider === 'string') migrated.aiProvider = p.provider;
        if (typeof p.model === 'string') migrated.aiModel = p.model;
        if (typeof p.localOnly === 'boolean') migrated.localOnly = p.localOnly;
        if (typeof p.sendContext === 'boolean') migrated.sendContext = p.sendContext;
        if (typeof p.autoCapture === 'boolean') migrated.autoCapture = p.autoCapture;
        if (typeof p.analytics === 'boolean') migrated.analytics = p.analytics;
      }
    } catch {
      // Ignore storage read errors during migration.
    }
  }

  if (typeof chrome !== 'undefined' && chrome.storage?.sync) {
    try {
      const sync = await chrome.storage.sync.get(['targetLang', 'apiBaseUrl', 'enabled']);
      if (isTargetLang(sync.targetLang)) migrated.translationLanguage = sync.targetLang;
      if (typeof sync.apiBaseUrl === 'string') migrated.apiBaseUrl = sync.apiBaseUrl;
      if (typeof sync.enabled === 'boolean') migrated.enabled = sync.enabled;
    } catch {
      // Ignore sync storage read errors during migration.
    }
  }

  const normalized = normalizeUnifiedSettings(migrated);
  await extensionStorage.set(SETTINGS_STORAGE_KEY, normalized);
  return normalized;
}

let settingsCache: UnifiedSettings | null = null;
let settingsCacheBound = false;

function settingsCacheEnabled(): boolean {
  return (
    typeof chrome !== 'undefined' &&
    Boolean(chrome.storage?.onChanged?.addListener)
  );
}

function bindSettingsInvalidation(): void {
  if (settingsCacheBound || !settingsCacheEnabled()) return;
  settingsCacheBound = true;
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (
      (areaName === 'local' && changes['vocabuild:settings']) ||
      (areaName === 'sync' && (changes.targetLang || changes.apiBaseUrl || changes.enabled))
    ) {
      settingsCache = null;
    }
  });
}

export async function loadUnifiedSettings(): Promise<UnifiedSettings> {
  bindSettingsInvalidation();
  if (settingsCacheEnabled() && settingsCache) return settingsCache;
  if (!migrationPromise) {
    migrationPromise = migrateLegacySettingsIfNeeded()
      .then((settings) => {
        if (settingsCacheEnabled()) settingsCache = settings;
        return settings;
      })
      .finally(() => {
        migrationPromise = null;
      });
  }
  return migrationPromise;
}

export async function saveUnifiedSettings(
  next: Partial<UnifiedSettings> | ((prev: UnifiedSettings) => UnifiedSettings),
): Promise<UnifiedSettings> {
  await loadUnifiedSettings(); // finish migration before locked mutation
  const saved = await extensionStorage.update(
    SETTINGS_STORAGE_KEY,
    DEFAULT_UNIFIED_SETTINGS,
    (current) => {
      const base = normalizeUnifiedSettings(current);
      return normalizeUnifiedSettings(
        typeof next === 'function' ? next(base) : { ...base, ...next },
      );
    },
  );
  if (settingsCacheEnabled()) settingsCache = saved;
  return saved;
}

export async function getApiKeys(): Promise<{
  groq: string;
  google: string;
  providerKey: string;
}> {
  const settings = await loadUnifiedSettings();
  return {
    groq: settings.groqApiKey,
    google: settings.googleApiKey,
    providerKey: settings.providerApiKey,
  };
}
