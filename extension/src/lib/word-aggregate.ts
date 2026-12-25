import {getWordRetrievability, isWordDue, type ExerciseAttemptEntry} from './fsrs';
import type {Word} from './vocab-data';

export interface GrowthPoint {
    day: string;
    value: number;
}

export interface SourceCount {
    source: string;
    count: number;
}

export interface WeakVocabularyEntry {
    word: Word;
    lapses: number;
    retrievabilityPercent: number;
}

export interface WordAggregate {
    totalVocabulary: number;
    masteredCount: number;
    learningCount: number;
    newCount: number;
    dueCount: number;
    addedThisWeek: number;
    growth: GrowthPoint[];
    atRisk: Word[];
    weakest: Word[];
    sources: SourceCount[];
    dueForecast: GrowthPoint[];
    weakVocabulary: WeakVocabularyEntry[];
}

export interface WordAggregateOptions {
    exerciseMisses?: ReadonlyMap<string, number>;
    includeWeak?: boolean;
    /** Match listWords() newest-first ordering when top-N keys are equal. */
    newestFirstTies?: boolean;
}

export interface WordAggregateBuilder {
    add(word: Word): void;
    finish(): WordAggregate;
}

export function collectExerciseMisses(
    attempts: readonly ExerciseAttemptEntry[],
): Map<string, number> {
    const misses = new Map<string, number>();
    for (const attempt of attempts) {
        if (!attempt.correct && attempt.term) {
            const key = attempt.term.trim().toLowerCase();
            misses.set(key, (misses.get(key) ?? 0) + 1);
        }
    }
    return misses;
}

export interface DueWordCursor {
    strength: number;
    createdAt: number;
    id: string;
}

interface DueWordLike {
    strength: number;
    id: string;
    createdAt?: number;
}

export function dueWordCursor(word: DueWordLike): DueWordCursor {
    return {
        strength: word.strength,
        createdAt: typeof word.createdAt === 'number' && Number.isFinite(word.createdAt)
            ? word.createdAt
            : 0,
        id: word.id,
    };
}

/** Matches the review queue's strength ordering and stable newest-first ties. */
export function compareDueWords(left: DueWordLike, right: DueWordLike): number {
    const strength = left.strength - right.strength;
    if (strength !== 0) return strength;
    const leftCreated = typeof left.createdAt === 'number' && Number.isFinite(left.createdAt)
        ? left.createdAt
        : 0;
    const rightCreated = typeof right.createdAt === 'number' && Number.isFinite(right.createdAt)
        ? right.createdAt
        : 0;
    const created = rightCreated - leftCreated;
    if (created !== 0) return created;
    return right.id.localeCompare(left.id);
}

function getWordCreatedAtMs(word: Word): number | null {
    if (typeof word.createdAt === 'number' && Number.isFinite(word.createdAt)) {
        return word.createdAt;
    }

    const match = word.id.match(/^w_?(\d{13})(?:_|$)/);
    if (!match?.[1]) return null;
    const timestamp = Number(match[1]);
    return Number.isFinite(timestamp) ? timestamp : null;
}

function insertBounded<T>(
    items: T[],
    value: T,
    limit: number,
    compare: (left: T, right: T) => number,
): void {
    const index = items.findIndex((item) => compare(value, item) < 0);
    if (index === -1) {
        if (items.length < limit) items.push(value);
        return;
    }
    items.splice(index, 0, value);
    if (items.length > limit) items.pop();
}

function compareRecency(left: Word, right: Word): number {
    const leftCreated = getWordCreatedAtMs(left) ?? 0;
    const rightCreated = getWordCreatedAtMs(right) ?? 0;
    return rightCreated - leftCreated || right.id.localeCompare(left.id);
}

function compareStrength(
    left: Word,
    right: Word,
    newestFirstTies: boolean,
): number {
    return left.strength - right.strength ||
        (newestFirstTies ? compareRecency(left, right) : 0);
}

function compareWeak(
    left: WeakVocabularyEntry,
    right: WeakVocabularyEntry,
    newestFirstTies: boolean,
): number {
    return right.lapses - left.lapses ||
        left.retrievabilityPercent - right.retrievabilityPercent ||
        (newestFirstTies ? compareRecency(left.word, right.word) : 0);
}

/**
 * Computes all word-derived dashboard metrics while retaining only small
 * top-N lists and seven-day counters. The input can be an array or a Dexie
 * cursor; no full vocabulary array is required.
 */
export function createWordAggregate(
    now: Date,
    {
        exerciseMisses = new Map<string, number>(),
        includeWeak = false,
        newestFirstTies = false,
    }: WordAggregateOptions = {},
): WordAggregateBuilder {
    const weekdayFormat = new Intl.DateTimeFormat('en-US', {weekday: 'short'});
    const startOfWeekWindow = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() - 6,
    ).getTime();
    const startOfTomorrow = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1,
    ).getTime();
    const growthEndTimes = Array.from({length: 7}, (_, offset) => {
        const dayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
        return new Date(dayDate.getFullYear(), dayDate.getMonth(), dayDate.getDate() + 1).getTime();
    });
    const forecastStarts = Array.from({length: 7}, (_, offset) => {
        const dayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
        return new Date(dayDate.getFullYear(), dayDate.getMonth(), dayDate.getDate()).getTime();
    });
    const forecastEnds = Array.from({length: 7}, (_, offset) => {
        const dayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
        return new Date(dayDate.getFullYear(), dayDate.getMonth(), dayDate.getDate() + 1).getTime();
    });

    let totalVocabulary = 0;
    let masteredCount = 0;
    let learningCount = 0;
    let newCount = 0;
    let dueCount = 0;
    let baselineCount = 0;
    let addedThisWeek = 0;
    const growthCounts = Array<number>(7).fill(0);
    const forecastCounts = Array<number>(7).fill(0);
    const atRisk: Word[] = [];
    const weakest: Word[] = [];
    const weakVocabulary: WeakVocabularyEntry[] = [];
    const sources = new Map<string, number>();
    const compareWords = (left: Word, right: Word) =>
        compareStrength(left, right, newestFirstTies);
    const compareWeakEntries = (left: WeakVocabularyEntry, right: WeakVocabularyEntry) =>
        compareWeak(left, right, newestFirstTies);

    return {
        add(word: Word): void {
            totalVocabulary += 1;
            if (word.status === 'mastered') masteredCount += 1;
            else if (word.status === 'learning') learningCount += 1;
            else newCount += 1;
            if (isWordDue(word, now)) dueCount += 1;

            const createdAt = getWordCreatedAtMs(word);
            if (createdAt === null) {
                baselineCount += 1;
            } else {
                for (let offset = 6; offset >= 0; offset -= 1) {
                    const end = growthEndTimes[offset];
                    if (end !== undefined && createdAt < end) {
                        growthCounts[offset] = (growthCounts[offset] ?? 0) + 1;
                    }
                }
                if (createdAt >= startOfWeekWindow && createdAt < startOfTomorrow) {
                    addedThisWeek += 1;
                }
            }

            if (word.lapses >= 2) insertBounded(atRisk, word, 4, compareWords);
            if (word.status !== 'mastered') insertBounded(weakest, word, 5, compareWords);
            sources.set(word.source, (sources.get(word.source) ?? 0) + 1);

            if (word.fsrs?.due) {
                const dueMs = Date.parse(word.fsrs.due);
                if (Number.isFinite(dueMs)) {
                    for (let offset = 0; offset < 7; offset += 1) {
                        const start = forecastStarts[offset];
                        const end = forecastEnds[offset];
                        if (start === undefined || end === undefined) continue;
                        if (offset === 0) {
                            if (dueMs < end) {
                                forecastCounts[offset] = (forecastCounts[offset] ?? 0) + 1;
                            }
                        } else if (dueMs >= start && dueMs < end) {
                            forecastCounts[offset] = (forecastCounts[offset] ?? 0) + 1;
                        }
                    }
                }
            } else if (word.dueInDays <= 0) {
                forecastCounts[0] = (forecastCounts[0] ?? 0) + 1;
            } else {
                for (let offset = 1; offset < 7; offset += 1) {
                    if (word.dueInDays === offset) {
                        forecastCounts[offset] = (forecastCounts[offset] ?? 0) + 1;
                    }
                }
            }

            if (includeWeak) {
                const misses = exerciseMisses.get(word.term.trim().toLowerCase()) ?? 0;
                if (word.lapses > 0 || misses > 0 || (word.fsrs && word.fsrs.reps > 0)) {
                    insertBounded(
                        weakVocabulary,
                        {
                            word,
                            lapses: word.lapses + misses,
                            retrievabilityPercent: Math.round(getWordRetrievability(word, now) * 100),
                        },
                        5,
                        compareWeakEntries,
                    );
                }
            }
        },
        finish(): WordAggregate {
            const growth: GrowthPoint[] = [];
            for (let offset = 6; offset >= 0; offset -= 1) {
                const dayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
                growth.push({
                    day: weekdayFormat.format(dayDate),
                    value: baselineCount + (growthCounts[offset] ?? 0),
                });
            }
            const dueForecast = forecastCounts.map((value, offset) => ({
                day: weekdayFormat.format(
                    new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset),
                ),
                value,
            }));
            return {
                totalVocabulary,
                masteredCount,
                learningCount,
                newCount,
                dueCount,
                addedThisWeek,
                growth,
                atRisk: [...atRisk],
                weakest: [...weakest],
                sources: [...sources]
                    .map(([source, count]) => ({source, count}))
                    .sort((left, right) => right.count - left.count),
                dueForecast,
                weakVocabulary: includeWeak ? [...weakVocabulary] : [],
            };
        },
    };
}
