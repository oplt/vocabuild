import Dexie from 'dexie';
import {afterAll, afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import type {
    ExerciseAttemptEntry,
    FSRSReviewLogEntry,
    ReviewGrade,
} from '../src/lib/fsrs';
import type {DailyReviewStats} from '../src/lib/local-database';
import type {SerializedFSRSCard, Word} from '../src/lib/vocab-data';

const DB_NAME = 'vocabuild-vocab';
const LEGACY_HISTORY_DB_NAME = 'vocabuild-history';
const TEST_TIMEZONE = 'America/New_York';
const ORIGINAL_TIMEZONE = process.env.TZ;

type ModuleSet = {
    settings: typeof import('../src/lib/settings');
    settingsRepository: typeof import('../src/lib/settings-repository');
    stats: typeof import('../src/lib/stats');
    localDatabase: typeof import('../src/lib/local-database');
    reviewHistory: typeof import('../src/lib/review-history');
    fsrs: typeof import('../src/lib/fsrs');
    vocabStorage: typeof import('../src/lib/vocab-storage');
};

let modules: ModuleSet;

function restoreTimezone(): void {
    if (ORIGINAL_TIMEZONE === undefined) {
        delete process.env.TZ;
    } else {
        process.env.TZ = ORIGINAL_TIMEZONE;
    }
}

function deleteDatabase(name: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error ?? new Error(`Could not delete ${name}`));
        request.onblocked = () => reject(new Error(`Delete of ${name} was blocked`));
    });
}

async function deleteTestDatabases(): Promise<void> {
    await deleteDatabase(DB_NAME);
    await deleteDatabase(LEGACY_HISTORY_DB_NAME);
}

beforeEach(async () => {
    vi.useRealTimers();
    process.env.TZ = TEST_TIMEZONE;
    window.localStorage.clear();
    await deleteTestDatabases();
    vi.resetModules();

    modules = {
        settingsRepository: await import('../src/lib/settings-repository'),
        settings: await import('../src/lib/settings'),
        stats: await import('../src/lib/stats'),
        localDatabase: await import('../src/lib/local-database'),
        reviewHistory: await import('../src/lib/review-history'),
        fsrs: await import('../src/lib/fsrs'),
        vocabStorage: await import('../src/lib/vocab-storage'),
    };
});

afterEach(async () => {
    vi.useRealTimers();
    if (modules) modules.localDatabase.getLocalDatabase().close();
    await deleteTestDatabases();
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    restoreTimezone();
});

afterAll(() => {
    restoreTimezone();
});

function localIso(
    year: number,
    monthIndex: number,
    day: number,
    hour = 0,
    minute = 0,
    second = 0,
): string {
    return new Date(year, monthIndex, day, hour, minute, second).toISOString();
}

function freezeClock(date: Date): void {
    vi.useFakeTimers({toFake: ['Date']});
    vi.setSystemTime(date);
}

function makeWord(id: string, overrides: Partial<Word> = {}): Word {
    return {
        id,
        term: id,
        translation: `${id} translation`,
        partOfSpeech: 'noun',
        example: '',
        status: 'new',
        strength: 0,
        dueInDays: 0,
        lapses: 0,
        source: 'Test',
        tags: [],
        ...overrides,
    };
}

function makeCard(
    due: string,
    overrides: Partial<SerializedFSRSCard> = {},
): SerializedFSRSCard {
    return {
        due,
        stability: 10,
        difficulty: 5,
        scheduled_days: 1,
        learning_steps: 0,
        reps: 1,
        lapses: 0,
        state: 2,
        last_review: '2024-03-01T12:00:00.000Z',
        ...overrides,
    };
}

function makeLog(
    id: string,
    reviewedAt: string,
    overrides: Partial<FSRSReviewLogEntry> = {},
): FSRSReviewLogEntry {
    return {
        id,
        wordId: 'word-1',
        term: 'word',
        rating: 'good',
        state: 2,
        due: '2024-03-11T12:00:00.000Z',
        stability: 10,
        difficulty: 5,
        scheduledDays: 1,
        reviewedAt,
        ...overrides,
    };
}

function makeAttempt(
    id: string,
    overrides: Partial<ExerciseAttemptEntry> = {},
): ExerciseAttemptEntry {
    return {
        id,
        type: 'cloze',
        correct: true,
        attemptedAt: '2024-03-10T12:00:00.000Z',
        ...overrides,
    };
}

function makeDaily(
    day: string,
    values: Partial<DailyReviewStats> = {},
): DailyReviewStats {
    return {
        day,
        reviews: 0,
        again: 0,
        hard: 0,
        good: 0,
        easy: 0,
        ...values,
    };
}

function makeStorageArea(data: Record<string, unknown>) {
    return {
        get: async (keys: string | string[]) => {
            const requested = Array.isArray(keys) ? keys : [keys];
            const result: Record<string, unknown> = {};
            for (const key of requested) {
                if (Object.prototype.hasOwnProperty.call(data, key)) result[key] = data[key];
            }
            return result;
        },
        set: async (items: Record<string, unknown>) => {
            Object.assign(data, items);
        },
        remove: async (keys: string | string[]) => {
            for (const key of Array.isArray(keys) ? keys : [keys]) delete data[key];
        },
    };
}

function stubChromeStorage(
    localData: Record<string, unknown>,
    syncData: Record<string, unknown> = {},
): void {
    vi.stubGlobal('chrome', {
        storage: {
            local: makeStorageArea(localData),
            sync: makeStorageArea(syncData),
        },
    });
}

describe('settings validation, migration, and persistence', () => {
    it('falls back to safe defaults for malformed stored values', () => {
        const result = modules.settingsRepository.normalizeUnifiedSettings({
            learningLanguage: '   ',
            translationLanguage: 'not-a-language',
            level: 42,
            enabled: 'yes',
            apiBaseUrl: 'not a url',
            excludedDomains: 'example.com',
            autoCapture: 1,
            sendContext: null,
            localOnly: 'false',
            analytics: 0,
            aiProvider: 'unknown-provider',
            aiModel: ' ',
            groqApiKey: 123,
            googleApiKey: null,
            providerApiKey: false,
            theme: 'blue',
            dailyGoal: Number.NaN,
            pronunciationAutoPlay: 'yes',
            pronunciationRate: Number.POSITIVE_INFINITY,
            fsrsDesiredRetention: '0.9',
            fsrsMaximumInterval: 'not-a-number',
            fsrsEnableFuzz: 'no',
        });

        expect(result).toMatchObject({
            learningLanguage: 'nl',
            translationLanguage: 'en',
            level: 'B2',
            enabled: true,
            apiBaseUrl: 'http://localhost:8000',
            excludedDomains: [],
            autoCapture: true,
            sendContext: false,
            localOnly: true,
            analytics: false,
            aiProvider: 'unknown-provider',
            aiModel: 'openai/gpt-oss-120b',
            groqApiKey: '',
            googleApiKey: '',
            providerApiKey: '',
            theme: 'system',
            dailyGoal: 30,
            pronunciationAutoPlay: false,
            pronunciationRate: 1,
            fsrsDesiredRetention: 0.9,
            fsrsMaximumInterval: 36500,
            fsrsEnableFuzz: true,
        });
        expect(modules.settingsRepository.normalizeUnifiedSettings(null)).toMatchObject({
            translationLanguage: 'en',
            dailyGoal: 30,
        });
    });

    it('rejects unsupported backend URL schemes instead of treating them as hostnames', () => {
        expect(
            modules.settingsRepository.normalizeUnifiedSettings({
                apiBaseUrl: 'ftp://example.com',
            }).apiBaseUrl,
        ).toBe('http://localhost:8000');
    });

    it('normalizes valid values and clamps numeric settings to their supported ranges', () => {
        const result = modules.settingsRepository.normalizeUnifiedSettings({
            learningLanguage: '  FR ',
            translationLanguage: 'de',
            level: '  C1  ',
            apiBaseUrl: ' https://example.com/api/?x=1#top ',
            enabled: false,
            excludedDomains: [
                ' HTTPS://Example.com/path ',
                'example.com',
                ' sub.example.org/ ',
                '',
                42,
            ],
            autoCapture: false,
            sendContext: true,
            localOnly: false,
            analytics: true,
            aiProvider: 'openai',
            aiModel: '  model/name  ',
            groqApiKey: '  groq-key  ',
            googleApiKey: 9,
            providerApiKey: '  provider-key  ',
            localApiKey: '  local-key  ',
            theme: 'dark',
            dailyGoal: 201.6,
            pronunciationAutoPlay: true,
            pronunciationRate: 0.1,
            fsrsDesiredRetention: 0.99,
            fsrsMaximumInterval: 12.4,
            fsrsEnableFuzz: false,
        });

        expect(result).toMatchObject({
            learningLanguage: 'fr',
            translationLanguage: 'de',
            level: 'C1',
            apiBaseUrl: 'https://example.com/api',
            enabled: false,
            excludedDomains: ['example.com', 'sub.example.org'],
            autoCapture: false,
            sendContext: true,
            localOnly: false,
            analytics: true,
            aiProvider: 'openai',
            aiModel: 'model/name',
            groqApiKey: 'groq-key',
            googleApiKey: '',
            providerApiKey: 'provider-key',
            localApiKey: 'local-key',
            theme: 'dark',
            dailyGoal: 200,
            pronunciationAutoPlay: true,
            pronunciationRate: 0.5,
            fsrsDesiredRetention: 0.97,
            fsrsMaximumInterval: 30,
            fsrsEnableFuzz: false,
        });
        expect(
            modules.settingsRepository.normalizeUnifiedSettings({
                dailyGoal: 1,
                pronunciationRate: 3,
                fsrsDesiredRetention: 0.1,
                fsrsMaximumInterval: 40000,
            }),
        ).toMatchObject({
            dailyGoal: 5,
            pronunciationRate: 2,
            fsrsDesiredRetention: 0.7,
            fsrsMaximumInterval: 36500,
        });
    });

    it('normalizes exclusion domains and does not exclude lookalike hostnames', () => {
        const domains = modules.settingsRepository.normalizeExcludedDomains([
            ' HTTPS://Example.com/path ',
            'example.com',
            'sub.example.org/',
            ' ',
        ]);

        expect(domains).toEqual(['example.com', 'sub.example.org']);
        expect(modules.settingsRepository.isHostExcluded(' EXAMPLE.COM ', domains)).toBe(true);
        expect(modules.settingsRepository.isHostExcluded('deep.sub.example.com', domains)).toBe(true);
        expect(modules.settingsRepository.isHostExcluded('notexample.com', domains)).toBe(false);
        expect(modules.settingsRepository.isHostExcluded('example.com.evil', domains)).toBe(false);
        expect(modules.settingsRepository.isHostExcluded('', domains)).toBe(false);
    });

    it('migrates legacy chrome settings once and persists the normalized unified value', async () => {
        const localData: Record<string, unknown> = {
            groqApiKey: '  legacy-groq  ',
            googleApiKey: '  legacy-google  ',
            'vocabuild:apiKey': 'fallback-key',
            'vocabuild:theme': 'dark',
            'vocabuild:preferences': {
                target: ' FR ',
                native: 'de',
                level: ' C1 ',
                goal: 250,
                provider: 'openai',
                model: ' model/name ',
                localOnly: false,
                sendContext: true,
                autoCapture: false,
                analytics: true,
            },
        };
        const syncData: Record<string, unknown> = {
            targetLang: 'fr',
            apiBaseUrl: 'localhost:9000/api/?x=1',
            enabled: false,
        };
        stubChromeStorage(localData, syncData);

        const migrated = await modules.settingsRepository.loadUnifiedSettings();

        expect(migrated).toMatchObject({
            learningLanguage: 'fr',
            translationLanguage: 'fr',
            level: 'C1',
            enabled: false,
            apiBaseUrl: 'http://localhost:9000/api',
            localOnly: false,
            sendContext: true,
            autoCapture: false,
            analytics: true,
            aiProvider: 'openai',
            aiModel: 'model/name',
            groqApiKey: 'legacy-groq',
            googleApiKey: 'legacy-google',
            theme: 'dark',
            dailyGoal: 200,
        });
        expect(localData['vocabuild:settings']).toEqual(migrated);

        localData.groqApiKey = 'changed-after-migration';
        const reloaded = await modules.settingsRepository.loadUnifiedSettings();
        expect(reloaded.groqApiKey).toBe('legacy-groq');
        expect(reloaded).toEqual(migrated);
    });

    it('persists partial and popup settings without losing unrelated unified preferences', async () => {
        const saved = await modules.settingsRepository.saveUnifiedSettings({
            dailyGoal: 12,
            theme: 'dark',
        });
        expect(saved).toMatchObject({dailyGoal: 12, theme: 'dark'});
        expect(
            JSON.parse(window.localStorage.getItem('vocabuild:settings') ?? 'null'),
        ).toMatchObject({dailyGoal: 12, theme: 'dark'});

        await modules.settings.saveSettings({
            targetLang: 'de',
            apiBaseUrl: '',
            enabled: false,
        });

        const unified = await modules.settingsRepository.loadUnifiedSettings();
        expect(unified).toMatchObject({
            translationLanguage: 'de',
            apiBaseUrl: 'http://localhost:8000',
            enabled: false,
            dailyGoal: 12,
            theme: 'dark',
        });
        await expect(modules.settings.loadSettings()).resolves.toEqual({
            targetLang: 'de',
            apiBaseUrl: 'http://localhost:8000',
            enabled: false,
        });
    });
});

describe('learning statistics and date boundaries', () => {
    it('counts vocabulary, due cards, local-day reviews, mastery, and popup totals', () => {
        const now = new Date(2024, 2, 10, 12);
        const words = [
            makeWord('mastered', {
                status: 'mastered',
                fsrs: makeCard(localIso(2024, 2, 12, 12)),
            }),
            makeWord('due', {
                status: 'learning',
                fsrs: makeCard(localIso(2024, 2, 9, 12)),
            }),
            makeWord('new'),
            makeWord('future', {
                status: 'learning',
                fsrs: makeCard(localIso(2024, 2, 12, 12)),
            }),
        ];
        const logs = [
            makeLog('start', localIso(2024, 2, 10, 0, 0)),
            makeLog('end', localIso(2024, 2, 10, 23, 59, 59), {rating: 'easy'}),
            makeLog('yesterday', localIso(2024, 2, 9, 23, 59, 59), {rating: 'again'}),
            makeLog('tomorrow', localIso(2024, 2, 11, 0, 0)),
            makeLog('invalid', 'not-a-date'),
        ];

        const result = modules.stats.computeLearningStats(words, logs, 4, now);

        expect(result).toMatchObject({
            totalVocabulary: 4,
            masteredCount: 1,
            learningCount: 2,
            newCount: 1,
            masteredPercent: 25,
            dueCount: 2,
            reviewedToday: 2,
            dailyGoal: 4,
            goalProgress: 50,
            reviewMinutes: 1,
            streakDays: 2,
            mastery: {mastered: 25, learning: 50, new: 25},
        });
        expect(result.growth).toHaveLength(7);
        expect(modules.stats.toPopupStats(result)).toEqual({
            goalDone: 2,
            goalTarget: 4,
            vocabularyCount: 4,
            dueCount: 2,
            reviewMinutes: 1,
        });
    });

    it('uses non-empty daily aggregates for today and streaks instead of the capped log list', () => {
        const now = new Date(2024, 2, 10, 12);
        const dailyStats = [
            makeDaily('2024-03-08', {reviews: 1, good: 1}),
            makeDaily('2024-03-09', {reviews: 2, good: 2}),
            makeDaily('2024-03-10', {reviews: 5, good: 5}),
        ];
        const logs = [makeLog('log-only-today', localIso(2024, 2, 10, 12))];

        const result = modules.stats.computeLearningStats([], logs, 2, now, dailyStats);

        expect(result.reviewedToday).toBe(5);
        expect(result.goalProgress).toBe(100);
        expect(result.streakDays).toBe(3);

        const withGap = modules.stats.computeLearningStats([], logs, 30, now, [
            makeDaily('2024-03-08', {reviews: 1, good: 1}),
            makeDaily('2024-03-09', {reviews: 0}),
            makeDaily('2024-03-10', {reviews: 1, good: 1}),
        ]);
        expect(withGap.streakDays).toBe(1);
    });

    it('keeps streaks calendar-based across the spring DST transition', () => {
        const now = new Date(2024, 2, 10, 12);
        const logs = [
            makeLog('mar-8', localIso(2024, 2, 8, 12)),
            makeLog('mar-9', localIso(2024, 2, 9, 12)),
            makeLog('mar-10', localIso(2024, 2, 10, 12)),
        ];

        const result = modules.stats.computeLearningStats([], logs, 30, now);

        expect(result.streakDays).toBe(3);
        expect(
            modules.stats.computeLearningStats([], logs.slice(0, 2), 30, now).streakDays,
        ).toBe(2);
        expect(
            modules.stats.computeLearningStats(
                [],
                [makeLog('old', localIso(2024, 2, 8, 12))],
                30,
                now,
            ).streakDays,
        ).toBe(0);
    });

    it('builds cumulative seven-day growth from local creation boundaries', () => {
        const now = new Date(2024, 2, 10, 12);
        const words = [
            makeWord('legacy-without-date'),
            makeWord('w_1710000000000', {createdAt: new Date(2024, 2, 1, 12).getTime()}),
            makeWord('window-start', {createdAt: new Date(2024, 2, 4, 0, 0).getTime()}),
            makeWord('middle', {createdAt: new Date(2024, 2, 9, 23, 30).getTime()}),
            makeWord('today', {createdAt: new Date(2024, 2, 10, 0, 30).getTime()}),
        ];

        const result = modules.stats.computeLearningStats(words, [], 30, now);

        expect(result.addedThisWeek).toBe(3);
        expect(result.growth.map((point) => point.day)).toEqual([
            'Mon',
            'Tue',
            'Wed',
            'Thu',
            'Fri',
            'Sat',
            'Sun',
        ]);
        expect(result.growth.map((point) => point.value)).toEqual([3, 3, 3, 3, 3, 4, 5]);

        const legacyId = modules.stats.computeLearningStats(
            [makeWord('w_1710000000000')],
            [],
            30,
            now,
        );
        expect(legacyId.addedThisWeek).toBe(1);
        expect(legacyId.growth.at(-1)?.value).toBe(1);
    });

    it('falls back to the default goal for invalid goals and caps progress at 100', () => {
        const now = new Date(2024, 2, 10, 12);
        const logs = Array.from({length: 4}, (_, index) =>
            makeLog(`review-${index}`, localIso(2024, 2, 10, 12, index)),
        );

        const invalidGoal = modules.stats.computeLearningStats([], logs, 0, now);
        expect(invalidGoal.dailyGoal).toBe(30);
        expect(invalidGoal.goalProgress).toBe(13);

        const capped = modules.stats.computeLearningStats([], logs, 2, now);
        expect(capped.goalProgress).toBe(100);
        expect(
            modules.stats.computeLearningStats([], [], Number.NaN, now).dailyGoal,
        ).toBe(30);
    });
});

describe('analytics calculations', () => {
    it('forecasts due cards by local calendar day and includes boundary timestamps correctly', () => {
        const now = new Date(2024, 2, 10, 12);
        const dueWord = (id: string, due: string) =>
            makeWord(id, {
                status: 'learning',
                fsrs: makeCard(due),
            });
        const words = [
            dueWord('overdue', localIso(2024, 2, 9, 23, 59)),
            dueWord('today-start', localIso(2024, 2, 10, 0, 0)),
            dueWord('today-end', localIso(2024, 2, 10, 23, 59)),
            dueWord('tomorrow-start', localIso(2024, 2, 11, 0, 0)),
            dueWord('tomorrow-end', localIso(2024, 2, 11, 23, 59)),
            dueWord('day-two', localIso(2024, 2, 12, 0, 0)),
            dueWord('day-six', localIso(2024, 2, 16, 0, 0)),
            dueWord('day-seven', localIso(2024, 2, 17, 0, 0)),
            makeWord('invalid-date', {
                status: 'learning',
                fsrs: makeCard('not-a-date', {reps: 0}),
            }),
            makeWord('legacy-due', {status: 'learning', dueInDays: 0}),
            makeWord('legacy-tomorrow', {status: 'learning', dueInDays: 1}),
            makeWord('legacy-day-seven', {status: 'learning', dueInDays: 7}),
        ];

        const result = modules.stats.computeAnalytics(words, [], [], 30, now);

        expect(result.dueForecast.map((point) => point.value)).toEqual([4, 3, 1, 0, 0, 0, 1]);
        expect(result.peakDueCount).toBe(4);
        expect(result.peakDay).toBe('Sun');
    });

    it('uses a 30-calendar-day retention window with local start and end boundaries', () => {
        const now = new Date(2024, 2, 10, 12);
        const logs = [
            makeLog('window-start', localIso(2024, 1, 10, 0, 0), {rating: 'good'}),
            makeLog('before-window', localIso(2024, 1, 9, 23, 59, 59), {rating: 'again'}),
            makeLog('middle', localIso(2024, 2, 1, 12), {rating: 'again'}),
            makeLog('today-end', localIso(2024, 2, 10, 23, 59, 59), {rating: 'good'}),
            makeLog('tomorrow', localIso(2024, 2, 11, 0, 0), {rating: 'good'}),
            makeLog('invalid', 'not-a-date', {rating: 'good'}),
        ];

        const result = modules.stats.computeAnalytics([], logs, [], 30, now);

        expect(result.retention30d).toBe(67);
        expect(
            modules.stats.computeAnalytics(
                [],
                [makeLog('old', localIso(2024, 1, 9, 12), {rating: 'good'})],
                [],
                30,
                now,
            ).retention30d,
        ).toBeNull();
    });

    it('groups retention by scheduled interval and omits empty buckets', () => {
        const now = new Date(2024, 2, 10, 12);
        const logs = [
            makeLog('zero-pass', localIso(2024, 2, 10, 8), {scheduledDays: 0}),
            makeLog('zero-fail', localIso(2024, 2, 10, 9), {scheduledDays: 0, rating: 'again'}),
            makeLog('one-pass', localIso(2024, 2, 10, 10), {scheduledDays: 1}),
            makeLog('three-fail', localIso(2024, 2, 10, 11), {scheduledDays: 3, rating: 'again'}),
            makeLog('four-pass', localIso(2024, 2, 10, 12), {scheduledDays: 4}),
            makeLog('seven-pass', localIso(2024, 2, 10, 13), {scheduledDays: 7}),
            makeLog('eight-fail', localIso(2024, 2, 10, 14), {scheduledDays: 8, rating: 'again'}),
            makeLog('thirty-pass', localIso(2024, 2, 10, 15), {scheduledDays: 30}),
            makeLog('thirty-one-pass', localIso(2024, 2, 10, 16), {scheduledDays: 31}),
        ];

        const result = modules.stats.computeAnalytics([], logs, [], 30, now);

        expect(result.retentionByInterval).toEqual([
            {day: '0d', value: 50},
            {day: '1-3d', value: 50},
            {day: '4-7d', value: 100},
            {day: '8-30d', value: 50},
            {day: '30d+', value: 100},
        ]);
        expect(
            modules.stats.computeAnalytics(
                [],
                [makeLog('only-two', localIso(2024, 2, 10, 12), {scheduledDays: 2})],
                [],
                30,
                now,
            ).retentionByInterval,
        ).toEqual([{day: '1-3d', value: 100}]);
    });

    it('calculates exercise accuracy and combines exercise misses with word lapses', () => {
        const now = new Date(2024, 2, 10, 12);
        const words = [
            makeWord('word-a', {
                term: '  Hello  ',
                lapses: 1,
                fsrs: makeCard(localIso(2024, 2, 9, 12), {reps: 2}),
            }),
            makeWord('word-b', {term: 'world'}),
            makeWord('word-c', {term: 'clean'}),
        ];
        const attempts = [
            makeAttempt('cloze-pass', {term: 'hello', durationMs: 30_000}),
            makeAttempt('cloze-fail', {term: ' HELLO ', correct: false, durationMs: 30_000}),
            makeAttempt('grammar-pass', {type: 'grammar', durationMs: 30_000}),
            makeAttempt('writing-fail', {
                type: 'free-writing',
                term: 'world',
                correct: false,
                durationMs: 30_000,
            }),
        ];

        const result = modules.stats.computeAnalytics(words, [], attempts, 30, now);

        expect(result.exerciseAccuracyOverall).toBe(50);
        expect(result.exerciseAccuracyByType).toEqual([
            {label: 'Fill the gap (Cloze)', value: 50, count: 2},
            {label: 'Reading comprehension', value: 0, count: 0},
            {label: 'Grammar & usage', value: 100, count: 1},
            {label: 'Free writing', value: 0, count: 1},
        ]);
        expect(result.weakVocabulary.map((entry) => [entry.word.id, entry.lapses])).toEqual([
            ['word-a', 2],
            ['word-b', 1],
        ]);
    });

    it('calculates efficiency from timed work while including untimed outcomes in pass rate', () => {
        const now = new Date(2024, 2, 10, 12);
        const logs = [
            makeLog('timed-pass', localIso(2024, 2, 10, 10), {durationMs: 60_000}),
            makeLog('timed-fail', localIso(2024, 2, 10, 11), {
                durationMs: 60_000,
                rating: 'again',
            }),
            makeLog('untimed-pass', localIso(2024, 2, 10, 12)),
        ];
        const attempts = [
            makeAttempt('timed-exercise-pass', {durationMs: 30_000}),
            makeAttempt('timed-exercise-fail', {correct: false, durationMs: 30_000}),
            makeAttempt('timed-exercise-pass-2', {durationMs: 30_000}),
            makeAttempt('timed-exercise-fail-2', {correct: false, durationMs: 30_000}),
        ];

        const result = modules.stats.computeAnalytics([], logs, attempts, 30, now);

        expect(result.efficiency).toEqual({
            totalDurationMinutes: 4,
            avgSecondsPerOutcome: 40,
            outcomesPerMinute: 1.5,
            positiveOutcomeRate: 57,
        });
        expect(
            modules.stats.computeAnalytics([], [], [], 30, now).efficiency,
        ).toEqual({
            totalDurationMinutes: 0,
            avgSecondsPerOutcome: null,
            outcomesPerMinute: null,
            positiveOutcomeRate: null,
        });
    });
});

describe('daily aggregation and review history', () => {
    it('updates rating counters, clamps undo counters, and rejects invalid ratings', () => {
        const stats = modules.localDatabase.emptyDailyStats('2024-03-10');
        modules.localDatabase.addDailyReview(stats, 'good');
        modules.localDatabase.addDailyReview(stats, 'again');
        expect(stats).toEqual({
            day: '2024-03-10',
            reviews: 2,
            again: 1,
            hard: 0,
            good: 1,
            easy: 0,
        });

        const removed = modules.localDatabase.removeDailyReview(stats, 'good');
        expect(removed).toEqual({
            day: '2024-03-10',
            reviews: 1,
            again: 1,
            hard: 0,
            good: 0,
            easy: 0,
        });
        expect(stats.reviews).toBe(2);
        expect(
            modules.localDatabase.removeDailyReview(
                modules.localDatabase.emptyDailyStats('2024-03-10'),
                'easy',
            ),
        ).toEqual(modules.localDatabase.emptyDailyStats('2024-03-10'));
        expect(() =>
            modules.localDatabase.addDailyReview(stats, 'invalid' as ReviewGrade),
        ).toThrow('Invalid review rating.');
        expect(stats.reviews).toBe(2);
    });

    it('backfills valid logs into daily rows once and applies the latest-day limit', async () => {
        freezeClock(new Date(2024, 2, 10, 12));
        const logs = [
            makeLog('today-good', localIso(2024, 2, 10, 0, 30), {rating: 'good'}),
            makeLog('today-again', localIso(2024, 2, 10, 1, 30), {rating: 'again'}),
            makeLog('yesterday-easy', localIso(2024, 2, 9, 23, 30), {rating: 'easy'}),
            makeLog('bad-rating', localIso(2024, 2, 10, 2), {rating: 'bad' as ReviewGrade}),
            makeLog('bad-date', 'not-a-date'),
            makeLog('bad-word-id', localIso(2024, 2, 10, 2, 30), {wordId: ''}),
            makeLog('bad-due', localIso(2024, 2, 10, 2, 45), {due: 'not-a-date'}),
            makeLog('bad-stability', localIso(2024, 2, 10, 3), {stability: Number.NaN}),
            makeLog('', localIso(2024, 2, 10, 3)),
        ];

        await expect(modules.reviewHistory.backfillReviewHistory(logs)).resolves.toBe(3);
        const rows = await modules.reviewHistory.getDailyReviewStats();
        expect(rows).toEqual([
            makeDaily('2024-03-09', {reviews: 1, easy: 1}),
            makeDaily('2024-03-10', {reviews: 2, again: 1, good: 1}),
        ]);
        await expect(modules.reviewHistory.getReviewHistoryTotals()).resolves.toEqual({
            reviews: 3,
            days: 2,
            byRating: {again: 1, hard: 0, good: 1, easy: 1},
        });
        await expect(modules.reviewHistory.getDailyReviewStats(1)).resolves.toEqual([
            makeDaily('2024-03-10', {reviews: 2, again: 1, good: 1}),
        ]);
        await expect(modules.reviewHistory.getDailyReviewStats(0)).resolves.toEqual([]);
        await expect(modules.reviewHistory.backfillReviewHistory(logs)).resolves.toBe(0);
        expect(await modules.reviewHistory.getDailyReviewStats()).toEqual(rows);
    });

    it('normalizes malformed daily rows when calculating lifetime totals', async () => {
        const db = modules.localDatabase.getLocalDatabase();
        await db.daily.bulkPut([
            {
                day: '2024-03-08',
                reviews: -2,
                again: 1.9,
                hard: 'bad',
                good: 2.8,
                easy: Number.NaN,
            } as unknown as DailyReviewStats,
            makeDaily('2024-03-09', {reviews: 2, hard: 1, good: 1}),
        ]);

        await expect(modules.reviewHistory.getReviewHistoryTotals()).resolves.toEqual({
            reviews: 2,
            days: 2,
            byRating: {again: 1, hard: 1, good: 3, easy: 0},
        });
    });

    it('merges legacy daily history once without double counting existing rows', async () => {
        const db = modules.localDatabase.getLocalDatabase();
        await db.daily.put(makeDaily('2024-03-10', {reviews: 1, good: 1}));

        const legacy = new Dexie(LEGACY_HISTORY_DB_NAME);
        legacy.version(1).stores({
            reviews: 'id, reviewedAtMs, day, wordId',
            daily: 'day',
            meta: 'key',
        });
        await legacy.open();
        await legacy.table('daily').bulkAdd([
            makeDaily('2024-03-09', {reviews: 1, easy: 1}),
            makeDaily('2024-03-10', {reviews: 2, again: 1}),
        ]);
        await legacy.table('reviews').add({
            id: 'legacy-review',
            wordId: 'word-1',
            reviewedAtMs: Date.parse(localIso(2024, 2, 9, 12)),
            day: '2024-03-09',
            rating: 'easy',
        });
        legacy.close();

        const expected = [
            makeDaily('2024-03-09', {reviews: 1, easy: 1}),
            makeDaily('2024-03-10', {reviews: 3, again: 1, good: 1}),
        ];
        await expect(modules.reviewHistory.getDailyReviewStats()).resolves.toEqual(expected);
        expect(await db.reviews.get('legacy-review')).toMatchObject({id: 'legacy-review'});
        await expect(modules.reviewHistory.getDailyReviewStats()).resolves.toEqual(expected);
    });

    it('keeps apply retries idempotent and undo restores the card and daily aggregate', async () => {
        const now = new Date(2024, 2, 10, 12);
        freezeClock(now);
        const previous = await modules.vocabStorage.addWord(
            makeWord('word-1', {status: 'learning', strength: 50}),
        );
        const {updatedWord, reviewLog} = modules.fsrs.gradeWordWithFSRS(previous, 'good', now);
        const update = {word: updatedWord, previousWord: previous, log: reviewLog};
        await expect(modules.vocabStorage.applyReview(update)).resolves.toMatchObject({id: 'word-1'});
        await expect(modules.vocabStorage.applyReview(update)).resolves.toMatchObject({id: 'word-1'});

        const db = modules.localDatabase.getLocalDatabase();
        expect(await db.reviews.count()).toBe(1);
        expect(await db.daily.get('2024-03-10')).toMatchObject({reviews: 1, good: 1});

        const restored = await modules.vocabStorage.undoReview(reviewLog.id);
        expect(restored).toMatchObject({id: 'word-1', status: previous.status});
        expect(restored?.fsrs).toEqual(previous.fsrs);
        expect(await db.reviews.count()).toBe(0);
        expect(await db.daily.get('2024-03-10')).toBeUndefined();
    });
});
