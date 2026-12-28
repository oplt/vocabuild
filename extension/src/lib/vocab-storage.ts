import type {Table} from 'dexie';

import {extensionStorage} from './extension-storage';
import {
    LOCAL_BACKUP_FORMAT,
    LOCAL_BACKUP_VERSION,
    mergeBackupData,
    type LocalBackup,
} from './backup-merge';
import {
    buildWordIdentityKey,
    EXERCISE_ATTEMPTS_STORAGE_KEY,
    isWordDue,
    normalizeWord,
    REVIEW_LOGS_STORAGE_KEY,
    type FSRSReviewLogEntry,
} from './fsrs';
import {
    addDailyReview,
    emptyDailyStats,
    getLocalDatabase,
    removeDailyReview,
    toReviewRow,
    type DailyReviewStats,
    type HistoryRow,
    type MetaEntry,
    type ReviewRow,
    type SenseRow,
    type WordRow,
} from './local-database';
import {HISTORY_REVISION_KEY} from './history';
import {READ_DRAFT_KEY, SAVED_READS_KEY} from './saved-reads';
import {PRACTICE_STATS_KEY} from './practice-pilot';
import {BACKFILL_MARKER, ensureReviewHistoryReady} from './review-history';
import { canonicalCardIdentity } from './word-identity';
import {
    type SerializedFSRSCard,
    type Word,
    type WordStatus,
} from './vocab-data';
import { VOCAB_REVISION_KEY } from './revision';
import {TARGET_LANGS} from './types';
import {streamStringKeyChunks} from './streaming';
import {
    compareDueWords,
    createWordAggregate,
    dueWordCursor,
    type DueWordCursor,
    type WordAggregate,
    type WordAggregateOptions,
} from './word-aggregate';

const LEGACY_WORDS_KEY = 'words';
const LEGACY_MIGRATION_MARKER = 'legacy-words-migrated';
const MAX_TAGS = 50;
const QUERY_BATCH_SIZE = 10_000;

const PART_OF_SPEECH: ReadonlySet<string> = new Set([
    'noun',
    'verb',
    'adjective',
    'adverb',
    'phrase',
    'unknown',
]);
const WORD_STATUSES: ReadonlySet<string> = new Set(['new', 'learning', 'mastered']);

export type StoredWord = WordRow;

export {LOCAL_BACKUP_FORMAT, LOCAL_BACKUP_VERSION};
export type {LocalBackup};

let migrationPromise: Promise<void> | null = null;

function getDatabase() {
    return getLocalDatabase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readFiniteNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

function readRequiredString(value: unknown, maxLength: number): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed ? trimmed.slice(0, maxLength) : null;
}

/**
 * Returns `undefined` when the field is absent/empty, `null` when the input is
 * malformed, and the trimmed string otherwise.
 */
function readOptionalString(value: unknown, maxLength: number): string | null | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed ? trimmed.slice(0, maxLength) : undefined;
}

function parsePartOfSpeech(value: unknown): Word['partOfSpeech'] | null {
    if (typeof value !== 'string' || !PART_OF_SPEECH.has(value)) return null;
    return value as Word['partOfSpeech'];
}

function parseWordStatus(value: unknown): WordStatus | null {
    if (typeof value !== 'string' || !WORD_STATUSES.has(value)) return null;
    return value as WordStatus;
}

function parseTags(value: unknown, strict: boolean): string[] | null {
    if (value === undefined) return [];
    if (!Array.isArray(value)) return strict ? null : [];

    const tags: string[] = [];
    for (const item of value) {
        if (typeof item !== 'string') {
            if (strict) return null;
            continue;
        }
        const tag = item.trim().slice(0, 100);
        if (tag && !tags.includes(tag)) tags.push(tag);
        if (tags.length >= MAX_TAGS) break;
    }
    return tags;
}

function parseExample(value: unknown): string | null {
    if (value === undefined) return '';
    if (typeof value !== 'string') return null;
    return value.trim().slice(0, 5000);
}

function parseSerializedCard(value: unknown): SerializedFSRSCard | null | undefined {
    if (value === undefined || value === null) return undefined;
    if (!isRecord(value)) return null;

    const dueRaw = value.due;
    if (typeof dueRaw !== 'string' || !Number.isFinite(Date.parse(dueRaw))) return null;

    const stability = readFiniteNumber(value.stability);
    const difficulty = readFiniteNumber(value.difficulty);
    const scheduledDays = readFiniteNumber(value.scheduled_days);
    const learningSteps = readFiniteNumber(value.learning_steps);
    const reps = readFiniteNumber(value.reps);
    const lapses = readFiniteNumber(value.lapses);
    const state = readFiniteNumber(value.state);
    if (
        stability === null ||
        difficulty === null ||
        scheduledDays === null ||
        learningSteps === null ||
        reps === null ||
        lapses === null ||
        state === null ||
        stability < 0 ||
        difficulty < 0 ||
        scheduledDays < 0 ||
        learningSteps < 0 ||
        reps < 0 ||
        lapses < 0 ||
        !Number.isInteger(state) ||
        state < 0 ||
        state > 3
    ) {
        return null;
    }

    let lastReview: string | undefined;
    if (value.last_review !== undefined && value.last_review !== null) {
        if (
            typeof value.last_review !== 'string' ||
            !Number.isFinite(Date.parse(value.last_review))
        ) {
            return null;
        }
        lastReview = new Date(value.last_review).toISOString();
    }

    return {
        due: new Date(dueRaw).toISOString(),
        stability,
        difficulty,
        scheduled_days: scheduledDays,
        learning_steps: learningSteps,
        reps,
        lapses,
        state,
        ...(lastReview ? {last_review: lastReview} : {}),
    };
}

/**
 * Strict parser for payloads received from content scripts or other external
 * boundaries. Returns `null` when any required field is missing or malformed.
 */
function sanitizeWordPayload(value: unknown): Word | null {
    if (!isRecord(value)) return null;

    const id = readRequiredString(value.id, 200);
    const term = readRequiredString(value.term, 200);
    const translation = readRequiredString(value.translation, 1000);
    const partOfSpeech = parsePartOfSpeech(value.partOfSpeech);
    const example = parseExample(value.example);
    const status = parseWordStatus(value.status);
    const strengthRaw = readFiniteNumber(value.strength);
    const dueInDaysRaw = readFiniteNumber(value.dueInDays);
    const lapsesRaw = readFiniteNumber(value.lapses);
    const sourceRaw = typeof value.source === 'string' ? value.source.trim().slice(0, 300) : null;
    const tags = parseTags(value.tags, true);

    if (
        !id ||
        !term ||
        !translation ||
        !partOfSpeech ||
        example === null ||
        !status ||
        strengthRaw === null ||
        dueInDaysRaw === null ||
        lapsesRaw === null ||
        sourceRaw === null ||
        tags === null
    ) {
        return null;
    }

    const lemma = readOptionalString(value.lemma, 200);
    const senseId = readOptionalString(value.senseId, 200);
    const sourceSentence = readOptionalString(value.sourceSentence, 3000);
    const sourceUrl = readOptionalString(value.sourceUrl, 2000);
    const sourceTitle = readOptionalString(value.sourceTitle, 500);
    const evidence = value.senseEvidence;
    const senseEvidence = isRecord(evidence) &&
        typeof evidence.candidateId === 'string' && typeof evidence.sourceLanguage === 'string' &&
        typeof evidence.unit === 'string' && typeof evidence.partOfSpeech === 'string' &&
        typeof evidence.definition === 'string' && typeof evidence.definitionLanguage === 'string' &&
        typeof evidence.version === 'string'
        ? { candidateId: evidence.candidateId, sourceLanguage: evidence.sourceLanguage,
            unit: evidence.unit, partOfSpeech: evidence.partOfSpeech,
            definition: evidence.definition, definitionLanguage: evidence.definitionLanguage,
            version: evidence.version }
        : undefined;
    const senseAliases = value.senseAliases === undefined ? undefined :
        Array.isArray(value.senseAliases) && value.senseAliases.length <= 32 &&
        value.senseAliases.every((item) => typeof item === 'string' && item.length <= 200)
            ? value.senseAliases as string[] : null;

    const definition = readOptionalString(value.definition, 2000);
    const sense = readOptionalString(value.sense, 2000);
    const exampleTranslation = readOptionalString(value.exampleTranslation, 5000);
    const language = readOptionalString(value.language, 64);
    const targetLanguage = readOptionalString(value.targetLanguage, 64);
    const identityKey = readOptionalString(value.identityKey, 1000);
    const fsrs = parseSerializedCard(value.fsrs);

    if (
        lemma === null ||
        senseId === null ||
        sourceSentence === null || sourceUrl === null || sourceTitle === null ||
        (value.senseEvidence !== undefined && !senseEvidence) ||
        senseAliases === null ||
        definition === null ||
        sense === null ||
        exampleTranslation === null ||
        language === null ||
        targetLanguage === null ||
        identityKey === null ||
        fsrs === null
    ) {
        return null;
    }

    return {
        id,
        term,
        translation,
        ...(lemma !== undefined ? {lemma} : {}),
        ...(senseId !== undefined ? {senseId} : {}),
        ...(senseEvidence ? {senseEvidence} : {}),
        ...(senseAliases ? {senseAliases} : {}),
        ...(sourceSentence !== undefined ? {sourceSentence} : {}),
        ...(sourceUrl !== undefined ? {sourceUrl} : {}),
        ...(sourceTitle !== undefined ? {sourceTitle} : {}),
        ...(definition !== undefined ? {definition} : {}),
        ...(sense !== undefined ? {sense} : {}),
        partOfSpeech,
        example,
        ...(exampleTranslation !== undefined ? {exampleTranslation} : {}),
        ...(language !== undefined ? {language} : {}),
        ...(targetLanguage !== undefined ? {targetLanguage} : {}),
        ...(identityKey !== undefined ? {identityKey} : {}),
        status,
        strength: clamp(strengthRaw, 0, 100),
        dueInDays: Math.max(0, Math.round(dueInDaysRaw)),
        lapses: Math.max(0, Math.floor(lapsesRaw)),
        source: sourceRaw || 'Manual',
        tags,
        ...(fsrs !== undefined ? {fsrs} : {}),
    };
}

/** Accepts older, less strictly shaped records already stored by Vocabuild. */
function parseLegacyWord(value: unknown, index: number, now: number): Word | null {
    if (!isRecord(value)) return null;

    const term = typeof value.term === 'string' ? value.term.trim().slice(0, 200) : '';
    if (!term) return null;

    const rawId = typeof value.id === 'string' ? value.id.trim().slice(0, 200) : '';
    const id = rawId || `legacy_${now}_${index}`;
    const translation =
        typeof value.translation === 'string' && value.translation.trim()
            ? value.translation.trim().slice(0, 1000)
            : '—';
    const partOfSpeech = parsePartOfSpeech(value.partOfSpeech) ?? 'unknown';
    const status = parseWordStatus(value.status) ?? 'new';
    const example = typeof value.example === 'string' ? value.example.trim().slice(0, 5000) : '';
    const strength = clamp(readFiniteNumber(value.strength) ?? 0, 0, 100);
    const dueInDays = Math.max(0, Math.round(readFiniteNumber(value.dueInDays) ?? 0));
    const lapses = Math.max(0, Math.floor(readFiniteNumber(value.lapses) ?? 0));
    const source =
        typeof value.source === 'string' && value.source.trim()
            ? value.source.trim().slice(0, 300)
            : 'Manual';
    const tags = parseTags(value.tags, false) ?? [];

    const optional = (raw: unknown, maxLength: number): string | undefined =>
        typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, maxLength) : undefined;

    const definition = optional(value.definition, 2000);
    const sense = optional(value.sense, 2000);
    const lemma = optional(value.lemma, 200);
    const senseId = optional(value.senseId, 200);
    const sourceSentence = optional(value.sourceSentence, 3000);
    const sourceUrl = optional(value.sourceUrl, 2000);
    const sourceTitle = optional(value.sourceTitle, 500);
    const rawEvidence = value.senseEvidence;
    const senseEvidence = isRecord(rawEvidence) &&
        typeof rawEvidence.candidateId === 'string' &&
        typeof rawEvidence.sourceLanguage === 'string' &&
        typeof rawEvidence.unit === 'string' &&
        typeof rawEvidence.partOfSpeech === 'string' &&
        typeof rawEvidence.definition === 'string' &&
        typeof rawEvidence.definitionLanguage === 'string' &&
        typeof rawEvidence.version === 'string'
            ? {candidateId: rawEvidence.candidateId, sourceLanguage: rawEvidence.sourceLanguage,
                unit: rawEvidence.unit, partOfSpeech: rawEvidence.partOfSpeech,
                definition: rawEvidence.definition, definitionLanguage: rawEvidence.definitionLanguage,
                version: rawEvidence.version}
            : undefined;
    const senseAliases = Array.isArray(value.senseAliases) &&
        value.senseAliases.length <= 32 &&
        value.senseAliases.every((item) => typeof item === 'string' && item.length <= 200)
            ? value.senseAliases as string[] : undefined;
    const exampleTranslation = optional(value.exampleTranslation, 5000);
    const language = optional(value.language, 64);
    const targetLanguage = optional(value.targetLanguage, 64);
    const identityKey = optional(value.identityKey, 1000);
    const fsrs = parseSerializedCard(value.fsrs) ?? undefined;

    let recoveredCreatedAt: number | undefined;
    if (typeof value.createdAt === 'number' && Number.isFinite(value.createdAt)) {
        recoveredCreatedAt = value.createdAt;
    } else {
        const match = id.match(/^w_?(\d{13})(?:_|$)/);
        if (match?.[1]) {
            const ts = Number(match[1]);
            if (Number.isFinite(ts)) recoveredCreatedAt = ts;
        }
    }

    return {
        id,
        term,
        translation,
        ...(lemma !== undefined ? {lemma} : {}),
        ...(senseId !== undefined ? {senseId} : {}),
        ...(senseEvidence ? {senseEvidence} : {}),
        ...(senseAliases ? {senseAliases} : {}),
        ...(sourceSentence !== undefined ? {sourceSentence} : {}),
        ...(sourceUrl !== undefined ? {sourceUrl} : {}),
        ...(sourceTitle !== undefined ? {sourceTitle} : {}),
        ...(definition !== undefined ? {definition} : {}),
        ...(sense !== undefined ? {sense} : {}),
        partOfSpeech,
        example,
        ...(exampleTranslation !== undefined ? {exampleTranslation} : {}),
        ...(language !== undefined ? {language} : {}),
        ...(targetLanguage !== undefined ? {targetLanguage} : {}),
        ...(identityKey !== undefined ? {identityKey} : {}),
        status,
        strength,
        dueInDays,
        lapses,
        source,
        tags,
        ...(fsrs ? {fsrs} : {}),
        ...(recoveredCreatedAt !== undefined ? {createdAt: recoveredCreatedAt} : {}),
    };
}

export function parseWordPayload(value: unknown): Word | null {
    return sanitizeWordPayload(value);
}

/**
 * Canonical identity for a record whose editable semantic fields may have
 * changed (for example, a term edited in the vocabulary table).
 */
function deriveIdentityKey(word: Word): string {
    if (word.senseId) {
        return canonicalCardIdentity({
            sourceLanguage: word.language ?? '',
            targetLanguage: word.targetLanguage ?? '',
            lemma: word.lemma?.trim() || word.term,
            partOfSpeech: word.partOfSpeech,
            senseId: word.senseId,
        });
    }
    return buildWordIdentityKey({
        sourceLanguage: word.language,
        targetLanguage: word.targetLanguage,
        lemma: word.lemma?.trim() || word.term,
        sense: word.sense ?? word.definition ?? word.translation,
    });
}

function toStoredWord(
    word: Word,
    identityKey: string,
    createdAt: number,
    updatedAt: number,
    now: Date,
): StoredWord {
    const normalized = normalizeWord({ ...word, identityKey }, now);
    const dueMs = normalized.fsrs ? Date.parse(normalized.fsrs.due) : now.getTime();
    const dueAtMs = Number.isFinite(dueMs) ? dueMs : now.getTime();
    return {
        ...normalized,
        identityKey,
        createdAt,
        updatedAt,
        dueAtMs,
        dueFlag: dueAtMs <= now.getTime() ? 1 : 0,
    };
}

function toPublicWord(record: StoredWord): Word {
    return {...record};
}

async function nextCreatedAt(words: Table<StoredWord, string>, now: number): Promise<number> {
    const newest = await words.orderBy('createdAt').last();
    return Math.max(now, newest ? newest.createdAt + 1 : now);
}

async function ensureUniqueId(words: Table<StoredWord, string>, baseId: string): Promise<string> {
    if (!(await words.get(baseId))) return baseId;
    let suffix = 1;
    let candidate = `${baseId}_${suffix}`;
    while (await words.get(candidate)) {
        suffix += 1;
        candidate = `${baseId}_${suffix}`;
    }
    return candidate;
}

// Revisions published by this context. The revision listener uses them to skip
// a revalidation for a write that already updated the cache in place.
const LOCAL_REVISION_LIMIT = 16;
let localRevisions: string[] = [];

/** True when the revision was published by this extension context. */
export function isLocalVocabularyRevision(value: unknown): boolean {
    return typeof value === 'string' && localRevisions.includes(value);
}

async function notifyVocabularyChange(): Promise<void> {
    const revision = `${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
    // Recorded before the write because the fallback listener fires on set().
    localRevisions = [...localRevisions, revision].slice(-LOCAL_REVISION_LIMIT);
    try {
        await extensionStorage.set(VOCAB_REVISION_KEY, revision);
    } catch (error) {
        console.warn('[Vocabuild] Could not publish vocabulary revision.', error);
    }
}

async function notifyHistoryChange(): Promise<void> {
    try {
        await extensionStorage.set(
            HISTORY_REVISION_KEY,
            `${Date.now()}:${Math.random().toString(36).slice(2, 10)}`,
        );
    } catch (error) {
        console.warn('[Vocabuild] Could not publish history revision.', error);
    }
}

async function migrateLegacyWords(): Promise<void> {
    const db = getDatabase();
    const legacyRaw = await extensionStorage.get<unknown>(LEGACY_WORDS_KEY, null);
    let migrated = 0;

    await db.transaction('rw', db.meta, db.words, async () => {
        if (await db.meta.get(LEGACY_MIGRATION_MARKER)) return;

        const now = Date.now();
        const records: StoredWord[] = [];
        if (Array.isArray(legacyRaw)) {
            const seenIds = new Set<string>();
            legacyRaw.forEach((entry, index) => {
                const parsed = parseLegacyWord(entry, index, now);
                if (!parsed || seenIds.has(parsed.id)) return;
                seenIds.add(parsed.id);
                const senseId = parsed.senseId || `legacy:${parsed.id}`;
                const identityKey = canonicalCardIdentity({
                    sourceLanguage: parsed.language ?? '',
                    targetLanguage: parsed.targetLanguage ?? '',
                    lemma: parsed.lemma?.trim() || parsed.term,
                    partOfSpeech: parsed.partOfSpeech,
                    senseId,
                });
                const createdAt =
                    typeof parsed.createdAt === 'number' && Number.isFinite(parsed.createdAt)
                        ? parsed.createdAt
                        : now - records.length;
                records.push(
                    toStoredWord({...parsed, senseId}, identityKey, createdAt, now, new Date(now)),
                );
            });
        }

        if (records.length > 0) {
            const existingRows = await db.words.bulkGet(
                records.map((record) => record.id),
            );
            const existingIds = new Set(
                existingRows.flatMap((row) => (row ? [row.id] : [])),
            );
            const recordsToAdd = records.filter(
                (record) => !existingIds.has(record.id),
            );

            if (recordsToAdd.length > 0) {
                await db.words.bulkAdd(recordsToAdd);
                migrated = recordsToAdd.length;
            }
        }
        await db.meta.put({key: LEGACY_MIGRATION_MARKER, value: now});
    });

    if (legacyRaw !== null) {
        try {
            await extensionStorage.remove(LEGACY_WORDS_KEY);
        } catch (error) {
            console.warn('[Vocabuild] Could not remove legacy vocabulary storage.', error);
        }
    }

    if (migrated > 0) await notifyVocabularyChange();
}

function ensureMigrated(): Promise<void> {
    if (!migrationPromise) {
        migrationPromise = migrateLegacyWords().catch((error: unknown) => {
            migrationPromise = null;
            throw error;
        });
    }
    return migrationPromise;
}

export async function createLocalBackup(): Promise<LocalBackup> {
    await ensureMigrated();
    await ensureReviewHistoryReady();

    const db = getDatabase();
    const data: LocalBackup['data'] = await db.transaction(
        'r',
        [db.words, db.reviews, db.daily, db.history, db.senses, db.meta],
        async () => {
            const [words, reviews, daily, history, senses, meta] = await Promise.all([
                db.words.toArray(),
                db.reviews.toArray(),
                db.daily.toArray(),
                db.history.toArray(),
                db.senses.toArray(),
                db.meta.toArray(),
            ]);
            return {words, reviews, daily, history, senses, meta};
        },
    );

    return {
        format: LOCAL_BACKUP_FORMAT,
        version: LOCAL_BACKUP_VERSION,
        createdAt: new Date().toISOString(),
        data,
    };
}

const BACKUP_RATING_FIELDS = ['again', 'hard', 'good', 'easy'] as const;
const BACKUP_DAILY_FIELDS = ['reviews', ...BACKUP_RATING_FIELDS] as const;

function invalidBackup(): never {
    throw new Error('Invalid backup file.');
}

function assertUniqueBackupValues(values: readonly string[], label: string): void {
    if (new Set(values).size !== values.length) {
        throw new Error(`Invalid backup file: duplicate ${label}.`);
    }
}

function backupArray(data: Record<string, unknown>, key: string): unknown[] {
    const value = data[key];
    return Array.isArray(value) ? value : invalidBackup();
}

function parseBackupWord(value: unknown): WordRow {
    if (!isRecord(value)) return invalidBackup();
    const publicWord = parseWordPayload(value);
    const identityKey = readRequiredString(value.identityKey, 500);
    const createdAt = readFiniteNumber(value.createdAt);
    const updatedAt = readFiniteNumber(value.updatedAt);
    const dueAtMs = readFiniteNumber(value.dueAtMs);
    const dueFlag = value.dueFlag;
    if (
        !publicWord ||
        !identityKey ||
        createdAt === null ||
        updatedAt === null ||
        dueAtMs === null ||
        (dueFlag !== 0 && dueFlag !== 1)
    ) {
        return invalidBackup();
    }
    return {
        ...value,
        ...publicWord,
        identityKey,
        createdAt,
        updatedAt,
        dueAtMs,
        dueFlag,
    } as unknown as WordRow;
}

function parseBackupReview(value: unknown): ReviewRow {
    if (!isRecord(value)) return invalidBackup();
    const parsed = toReviewRow(value as unknown as FSRSReviewLogEntry);
    const reviewedAtMs = readFiniteNumber(value.reviewedAtMs);
    const day = readRequiredString(value.day, 10);
    if (
        !parsed ||
        reviewedAtMs === null ||
        parsed.reviewedAtMs !== reviewedAtMs ||
        !day ||
        !/^\d{4}-\d{2}-\d{2}$/.test(day)
    ) {
        return invalidBackup();
    }
    let previousWord: Word | undefined;
    if (value.previousWord !== undefined) {
        previousWord = parseWordPayload(value.previousWord) ?? invalidBackup();
    }
    return {...parsed, day, ...(previousWord ? {previousWord} : {})} as ReviewRow;
}

function parseBackupDaily(value: unknown): DailyReviewStats {
    if (!isRecord(value) || typeof value.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.day)) {
        return invalidBackup();
    }
    const stats = emptyDailyStats(value.day);
    for (const field of BACKUP_DAILY_FIELDS) {
        const count = readFiniteNumber(value[field]);
        if (count === null || count < 0 || !Number.isInteger(count)) return invalidBackup();
        stats[field] = count;
    }
    const ratingTotal = BACKUP_RATING_FIELDS.reduce((total, field) => total + stats[field], 0);
    return stats.reviews >= ratingTotal ? stats : invalidBackup();
}

function parseBackupHistory(value: unknown): HistoryRow {
    if (!isRecord(value)) return invalidBackup();
    const identityKey = readRequiredString(value.identityKey, 500);
    const word = readRequiredString(value.word, 5000);
    const targetLang = readRequiredString(value.targetLang, 20);
    const lookedUpAt = readFiniteNumber(value.lookedUpAt);
    const updatedAt = readFiniteNumber(value.updatedAt);
    if (
        !identityKey ||
        !word ||
        !targetLang ||
        !(TARGET_LANGS as readonly string[]).includes(targetLang) ||
        lookedUpAt === null ||
        updatedAt === null
    ) {
        return invalidBackup();
    }
    return {
        ...value,
        identityKey,
        word,
        targetLang: targetLang as HistoryRow['targetLang'],
        lookedUpAt,
        updatedAt,
    } as HistoryRow;
}

function parseBackupSense(value: unknown): SenseRow {
    if (!isRecord(value)) return invalidBackup();
    const id = readRequiredString(value.id, 500);
    const scope = readRequiredString(value.scope, 5000);
    const provenance = value.provenance;
    const equivalents = value.equivalents;
    const aliases = value.aliases;
    if (
        !id ||
        !scope ||
        (provenance !== 'dictionary-grounded' && provenance !== 'ai-generated') ||
        !Array.isArray(equivalents) ||
        !equivalents.every((item) => typeof item === 'string') ||
        !Array.isArray(aliases) ||
        !aliases.every((item) => typeof item === 'string') ||
        (value.evidence !== undefined && !isRecord(value.evidence))
    ) {
        return invalidBackup();
    }
    return {
        ...value,
        id,
        scope,
        provenance,
        equivalents: [...equivalents] as string[],
        aliases: [...aliases] as string[],
    } as SenseRow;
}

function parseBackupMeta(value: unknown): MetaEntry {
    if (!isRecord(value) || typeof value.key !== 'string' || !value.key.trim()) {
        return invalidBackup();
    }
    return {key: value.key.trim(), value: value.value};
}

function parseLocalBackup(value: unknown): LocalBackup {
    if (
        !isRecord(value) ||
        value.format !== LOCAL_BACKUP_FORMAT ||
        value.version !== LOCAL_BACKUP_VERSION ||
        typeof value.createdAt !== 'string' ||
        !Number.isFinite(Date.parse(value.createdAt)) ||
        !isRecord(value.data)
    ) {
        return invalidBackup();
    }
    const data = value.data;
    const words = backupArray(data, 'words').map(parseBackupWord);
    const reviews = backupArray(data, 'reviews').map(parseBackupReview);
    const daily = backupArray(data, 'daily').map(parseBackupDaily);
    const history = backupArray(data, 'history').map(parseBackupHistory);
    const senses = backupArray(data, 'senses').map(parseBackupSense);
    const meta = backupArray(data, 'meta').map(parseBackupMeta);
    assertUniqueBackupValues(words.map((row) => row.id), 'word ID');
    assertUniqueBackupValues(reviews.map((row) => row.id), 'review ID');
    assertUniqueBackupValues(daily.map((row) => row.day), 'day');
    assertUniqueBackupValues(history.map((row) => row.identityKey), 'history identity');
    assertUniqueBackupValues(senses.map((row) => row.id), 'sense ID');
    assertUniqueBackupValues(meta.map((row) => row.key), 'metadata key');
    return {
        format: LOCAL_BACKUP_FORMAT,
        version: LOCAL_BACKUP_VERSION,
        createdAt: value.createdAt,
        data: {words, reviews, daily, history, senses, meta},
    };
}

/** Validate and merge one or more local backup files into IndexedDB. */
export async function mergeLocalBackups(inputs: readonly unknown[]): Promise<void> {
    if (inputs.length === 0) return;
    // Parse the complete batch before running migrations or opening a write
    // transaction, so one malformed file cannot partially restore a backup.
    const backups = inputs.map(parseLocalBackup);
    await ensureMigrated();
    await ensureReviewHistoryReady();

    const db = getDatabase();
    await db.transaction(
        'rw',
        [db.words, db.reviews, db.daily, db.history, db.senses, db.meta],
        async () => {
            const [words, reviews, daily, history, senses, meta] = await Promise.all([
                db.words.toArray(),
                db.reviews.toArray(),
                db.daily.toArray(),
                db.history.toArray(),
                db.senses.toArray(),
                db.meta.toArray(),
            ]);
            const merged = mergeBackupData({words, reviews, daily, history, senses, meta}, backups);
            if (merged.obsoleteWordIds.length > 0) {
                await db.words.bulkDelete(merged.obsoleteWordIds);
            }
            if (merged.data.words.length > 0) await db.words.bulkPut(merged.data.words);
            if (merged.data.reviews.length > 0) await db.reviews.bulkPut(merged.data.reviews);
            if (merged.data.daily.length > 0) await db.daily.bulkPut(merged.data.daily);
            if (merged.data.history.length > 0) await db.history.bulkPut(merged.data.history);
            if (merged.data.senses.length > 0) await db.senses.bulkPut(merged.data.senses);
            if (merged.data.meta.length > 0) await db.meta.bulkPut(merged.data.meta);
        },
    );
    await Promise.all([notifyVocabularyChange(), notifyHistoryChange()]);
}

export async function listWords(): Promise<Word[]> {
    await ensureMigrated();
    const db = getDatabase();
    const rows = await db.words.orderBy('[createdAt+id]').reverse().toArray();
    return rows.map((row) => normalizeWord(toPublicWord(row)));
}

export interface WordPageCursor {
    createdAt: number;
    id: string;
}

export async function listWordsPage(
    page = 0,
    pageSize = 100,
    cursor?: WordPageCursor,
): Promise<Word[]> {
    await ensureMigrated();

    const db = getDatabase();

    const limit = Math.min(
        200,
        Math.max(1, Math.floor(pageSize)),
    );

    const offset =
        Math.max(0, Math.floor(page)) * limit;

    if (
        cursor &&
        (!Number.isFinite(cursor.createdAt) || typeof cursor.id !== 'string')
    ) {
        throw new Error('Invalid vocabulary cursor.');
    }

    const rows = cursor
        ? await db.words
              .where('[createdAt+id]')
              .below([cursor.createdAt, cursor.id])
              .reverse()
              .limit(limit)
              .toArray()
        : await db.words
              .orderBy('[createdAt+id]')
              .reverse()
              .offset(offset)
              .limit(limit)
              .toArray();

    return rows.map((row) =>
        normalizeWord(toPublicWord(row)),
    );
}

export async function countWords(): Promise<number> {
    await ensureMigrated();
    return getDatabase().words.count();
}

export interface VocabularyAggregateOptions extends WordAggregateOptions {
    now?: Date;
}

/** Streams vocabulary rows into bounded dashboard aggregates. */
export async function getVocabularyAggregate(
    options: VocabularyAggregateOptions = {},
): Promise<WordAggregate> {
    await ensureMigrated();
    const {now = new Date(), ...aggregateOptions} = options;
    const aggregate = createWordAggregate(now, {
        newestFirstTies: true,
        ...aggregateOptions,
    });
    await streamStringKeyChunks(getDatabase().words, 'id', (rows) => {
        for (const row of rows) {
            aggregate.add(normalizeWord(toPublicWord(row), now));
        }
    });
    return aggregate.finish();
}

export interface DueWordsPage {
    words: Word[];
    total: number;
    nextCursor?: DueWordCursor;
}

/** Keep only the best rows needed for one page while scanning an index. */
function insertSortedBounded<T>(
    rows: T[],
    row: T,
    maxRows: number,
    compare: (left: T, right: T) => number,
): void {
    if (maxRows <= 0) return;
    if (rows.length >= maxRows && compare(row, rows[rows.length - 1]!) >= 0) {
        return;
    }
    let low = 0;
    let high = rows.length;
    while (low < high) {
        const middle = (low + high) >>> 1;
        if (compare(row, rows[middle]!) < 0) high = middle;
        else low = middle + 1;
    }
    if (low >= maxRows) return;
    rows.splice(low, 0, row);
    if (rows.length > maxRows) rows.pop();
}

/** Returns one strength-ordered due page without materializing all due words. */
export async function listDueWordsPage(
    pageSize = 100,
    cursor?: DueWordCursor,
    now = new Date(),
): Promise<DueWordsPage> {
    await ensureMigrated();
    const normalizedSize = Number.isFinite(pageSize) ? Math.floor(pageSize) : 100;
    const limit = Math.min(200, Math.max(1, normalizedSize));
    const dueAtMs = now.getTime();

    // Scan the dueAtMs+id index, retaining only this strength-ordered page.
    // dueFlag may go stale as time passes, so it cannot drive this query.
    const db = getDatabase();
    return db.transaction('r', db.words, async () => {
        let total = 0;
        const candidates: WordRow[] = [];
        let lastKey: [number, string] | undefined;
        while (true) {
            const lower: [number, string] = lastKey
                ? lastKey
                : [-Infinity, ''];
            const batch = await db.words
                .where('[dueAtMs+id]')
                .between(lower, [dueAtMs, [] as unknown as string], !lastKey, true)
                .limit(QUERY_BATCH_SIZE)
                .toArray();
            for (const row of batch) {
                total += 1;
                if (!cursor || compareDueWords(row, cursor) > 0) {
                    insertSortedBounded(candidates, row, limit + 1, compareDueWords);
                }
            }
            if (batch.length < QUERY_BATCH_SIZE) break;
            const last = batch.at(-1)!;
            lastKey = [last.dueAtMs, last.id];
        }
        const pageRows = candidates.slice(0, limit);

        const last = pageRows.at(-1);
        const hasMore = candidates.length > limit;
        return {
            words: pageRows.map((row) => normalizeWord(toPublicWord(row), now)),
            total,
            ...(hasMore && last ? {nextCursor: dueWordCursor(last)} : {}),
        };
    });
}

export interface ListBoundedWordsOptions {
    language?: string;
    limit?: number;
    excludeStatuses?: WordStatus[];
}

/**
 * Returns a bounded set of source-language candidate words for tutor/story
 * selection without loading the entire vocabulary. Results are ordered by
 * weakness (lowest strength first) and capped by `limit`.
 */
export async function listBoundedWords(
    options: ListBoundedWordsOptions = {},
): Promise<Word[]> {
    await ensureMigrated();
    const {
        language,
        limit = 30,
        excludeStatuses = ['mastered'],
    } = options;
    const db = getDatabase();
    const normalizedLimit = Math.min(100, Math.max(1, Math.floor(limit)));

    let collection = db.words.toCollection();
    if (language) {
        collection = collection.filter((row) =>
            (row.language ?? '').toLowerCase() === language.toLowerCase(),
        );
    }
    if (excludeStatuses.length > 0) {
        collection = collection.filter((row) => !excludeStatuses.includes(row.status));
    }

    const rows = await collection.toArray();
    rows.sort((a, b) => a.strength - b.strength || b.createdAt - a.createdAt);
    const bounded = rows.slice(0, normalizedLimit);
    const now = new Date();
    return bounded.map((row) => normalizeWord(toPublicWord(row), now));
}

export interface SearchWordsOptions {
    query?: string;
    status?: WordStatus;
    tag?: string;
    due?: boolean;
    page?: number;
    pageSize?: number;
    cursor?: WordPageCursor;
}

function compareNewest(left: WordRow, right: WordRow): number {
    return right.createdAt - left.createdAt || right.id.localeCompare(left.id);
}

function matchesRowDue(row: WordRow, nowMs: number, now: Date): boolean {
    return Number.isFinite(row.dueAtMs) ? row.dueAtMs <= nowMs : isWordDue(row, now);
}

export async function searchWords(
    options: SearchWordsOptions = {},
): Promise<{ words: Word[]; total: number }> {
    await ensureMigrated();

    const {
        query = '',
        status,
        tag,
        due = false,
        page = 0,
        pageSize = 100,
        cursor,
    } = options;

    if (
        cursor &&
        (!Number.isFinite(cursor.createdAt) || typeof cursor.id !== 'string')
    ) {
        throw new Error('Invalid vocabulary cursor.');
    }

    const db = getDatabase();
    const limit = Math.min(200, Math.max(1, Math.floor(pageSize)));
    const offset = Math.max(0, Math.floor(page)) * limit;

    const lowerQuery = query.trim().toLowerCase();
    const hasPostFilter = Boolean(lowerQuery || tag || due);
    const now = new Date();
    const nowMs = now.getTime();

    return db.transaction('r', db.words, async () => {
        // Fast path: status-only pagination reads only the requested page via
        // the [status+createdAt+id] index and counts matching keys directly.
        if (status && !hasPostFilter) {
            const total = await db.words.where('status').equals(status).count();
            const upper: [WordStatus, number, unknown] = cursor
                ? [status, cursor.createdAt, cursor.id]
                : [status, Infinity, []];
            const collection = db.words
                .where('[status+createdAt+id]')
                .between([status, -Infinity, ''], upper, true, !cursor)
                .reverse();
            const rows = await (cursor
                ? collection.limit(limit).toArray()
                : collection.offset(offset).limit(limit).toArray());
            return {
                words: rows.map((row) => normalizeWord(toPublicWord(row))),
                total,
            };
        }

        // Fast path: status + additional predicates scans only the status
        // partition in newest-first order (no sorting or localeCompare needed).
        if (status) {
            const pageRows: WordRow[] = [];
            let total = 0;
            let lastKey: [WordStatus, number, string] | undefined;

            while (true) {
                const upper: [WordStatus, number, unknown] = lastKey
                    ? lastKey
                    : [status, Infinity, []];
                const batch = await db.words
                    .where('[status+createdAt+id]')
                    .between([status, -Infinity, ''], upper, true, !lastKey)
                    .reverse()
                    .limit(QUERY_BATCH_SIZE)
                    .toArray();
                for (const row of batch) {
                    if (due && !matchesRowDue(row, nowMs, now)) continue;
                    if (tag && !row.tags.includes(tag)) continue;
                    if (
                        lowerQuery &&
                        !row.term.toLowerCase().includes(lowerQuery) &&
                        !row.translation.toLowerCase().includes(lowerQuery)
                    ) {
                        continue;
                    }
                    total += 1;
                    if (total > offset && pageRows.length < limit) {
                        pageRows.push(row);
                    }
                }
                if (batch.length < QUERY_BATCH_SIZE) break;
                const last = batch.at(-1)!;
                lastKey = [status, last.createdAt, last.id];
            }

            return {
                words: pageRows.map((row) => normalizeWord(toPublicWord(row))),
                total,
            };
        }

        // Due-filtered path without status: restrict the scan to the [dueAtMs+id]
        // index upper bound and keep only the newest-first page via bounded insert.
        if (due) {
            const pageRows: WordRow[] = [];
            let total = 0;
            let lastKey: [number, string] | undefined;

            while (true) {
                const lower: [number, string] = lastKey
                    ? lastKey
                    : [-Infinity, ''];
                const batch = await db.words
                    .where('[dueAtMs+id]')
                    .between(lower, [nowMs, [] as unknown as string], !lastKey, true)
                    .limit(QUERY_BATCH_SIZE)
                    .toArray();
                for (const row of batch) {
                    if (tag && !row.tags.includes(tag)) continue;
                    if (
                        lowerQuery &&
                        !row.term.toLowerCase().includes(lowerQuery) &&
                        !row.translation.toLowerCase().includes(lowerQuery)
                    ) {
                        continue;
                    }
                    total += 1;
                    insertSortedBounded(pageRows, row, offset + limit, compareNewest);
                }
                if (batch.length < QUERY_BATCH_SIZE) break;
                const last = batch.at(-1)!;
                lastKey = [last.dueAtMs, last.id];
            }

            return {
                words: pageRows.slice(offset).map((row) =>
                    normalizeWord(toPublicWord(row)),
                ),
                total,
            };
        }

        // General substring/tag fallback: scan the primary-key index in forward
        // bounded batches (allows IndexedDB getAll) and keep only the requested
        // newest-first page.
        const pageRows: WordRow[] = [];
        let total = 0;

        await streamStringKeyChunks(
            db.words,
            'id',
            (batch) => {
                for (const row of batch) {
                    if (tag && !row.tags.includes(tag)) continue;
                    if (
                        lowerQuery &&
                        !row.term.toLowerCase().includes(lowerQuery) &&
                        !row.translation.toLowerCase().includes(lowerQuery)
                    ) {
                        continue;
                    }
                    total += 1;
                    insertSortedBounded(pageRows, row, offset + limit, compareNewest);
                }
            },
            QUERY_BATCH_SIZE,
        );

        return {
            words: pageRows.slice(offset).map((row) =>
                normalizeWord(toPublicWord(row)),
            ),
            total,
        };
    });
}

export interface VocabularyMetadata {
    tags: string[];
    identityKeys: string[];
}

/** Collects only the fields needed for tag filters and import de-duplication. */
export async function getVocabularyMetadata(): Promise<VocabularyMetadata> {
    await ensureMigrated();
    const tags = new Set<string>();
    const identityKeys = new Set<string>();

    await getDatabase().words.toCollection().each((row) => {
        for (const tag of row.tags) tags.add(tag);
        if (row.identityKey) identityKeys.add(row.identityKey);
    });

    return {
        tags: [...tags].sort(),
        identityKeys: [...identityKeys],
    };
}

export async function addWord(input: Word): Promise<Word> {
    const parsed = sanitizeWordPayload(input);
    if (!parsed) throw new Error('Invalid vocabulary word.');

    await ensureMigrated();
    const db = getDatabase();
    const saved = await db.transaction('rw', db.words, async () => {
        const now = Date.now();
        const identityKey = deriveIdentityKey(parsed);
        const existing = await db.words
            .where('identityKey')
            .equals(identityKey)
            .first();

        if (existing) {
            return existing;
        }
        const createdAt = await nextCreatedAt(db.words, now);
        const id = await ensureUniqueId(db.words, parsed.id);
        const record = toStoredWord(
            {...parsed, id},
            identityKey,
            createdAt,
            now,
            new Date(now),
        );
        await db.words.add(record);
        return record;
    });

    await notifyVocabularyChange();
    return toPublicWord(saved);
}

/**
 * Adds several words in one transaction and publishes one revision. Words that
 * already exist by identity are returned unchanged.
 */
export async function addWords(
    inputs: readonly Word[],
): Promise<Word[]> {
    const parsedWords = inputs.map((input) => {
        const parsed = sanitizeWordPayload(input);

        if (!parsed) {
            throw new Error('Invalid vocabulary word.');
        }

        return parsed;
    });

    if (parsedWords.length === 0) return [];

    await ensureMigrated();

    const db = getDatabase();

    const saved = await db.transaction(
        'rw',
        db.words,
        async () => {
            const results: Word[] = [];

            for (const word of parsedWords) {
                const identityKey = deriveIdentityKey(word);

                const existing = await db.words
                    .where('identityKey')
                    .equals(identityKey)
                    .first();

                if (existing) {
                    results.push(toPublicWord(existing));
                    continue;
                }

                const now = Date.now();
                const record = toStoredWord(
                    {
                        ...word,
                        id: await ensureUniqueId(
                            db.words,
                            word.id,
                        ),
                    },
                    identityKey,
                    await nextCreatedAt(db.words, now),
                    now,
                    new Date(now),
                );

                await db.words.add(record);

                results.push(toPublicWord(record));
            }

            return results;
        },
    );

    await notifyVocabularyChange();
    return saved;
}

export async function updateWord(
    input: Word,
): Promise<Word | null> {
    const parsed = sanitizeWordPayload(input);

    if (!parsed) {
        throw new Error('Invalid vocabulary word.');
    }

    await ensureMigrated();

    const db = getDatabase();

    const saved = await db.transaction(
        'rw',
        db.words,
        async () => {
            const existing = await db.words.get(parsed.id);

            if (!existing) return null;

            const now = Date.now();
            const identityKey = deriveIdentityKey(parsed);

            const duplicate = await db.words
                .where('identityKey')
                .equals(identityKey)
                .filter((row) => row.id !== parsed.id)
                .first();

            if (duplicate) {
                throw new Error(
                    'A vocabulary word with this identity already exists.',
                );
            }

            const record = toStoredWord(
                parsed,
                identityKey,
                existing.createdAt,
                now,
                new Date(now),
            );

            await db.words.put(record);

            return record;
        },
    );

    if (!saved) return null;

    await notifyVocabularyChange();

    return toPublicWord(saved);
}

export async function removeWord(id: string): Promise<void> {
    const trimmedId = id.trim();
    if (!trimmedId) return;

    await ensureMigrated();
    const db = getDatabase();
    const removed = await db.transaction('rw', db.words, async () => {
        const existing = await db.words.get(trimmedId);
        if (!existing) return false;
        await db.words.delete(trimmedId);
        return true;
    });

    if (removed) await notifyVocabularyChange();
}

export async function isWordSaved(identityKey: string): Promise<boolean> {
    const key = identityKey.trim();
    if (!key) return false;

    await ensureMigrated();
    const db = getDatabase();
    return (await db.words.where('identityKey').equals(key).count()) > 0;
}

export interface ToggleWordResult {
    saved: boolean;
    word?: Word;
}

export async function toggleWordSaved(
    input: Word,
    identityKey?: string,
): Promise<ToggleWordResult> {
    const parsed = sanitizeWordPayload(input);
    if (!parsed) throw new Error('Invalid vocabulary word.');

    const key = (identityKey !== undefined ? identityKey : deriveIdentityKey(parsed)).trim();
    if (!key) throw new Error('Missing word identity key.');

    await ensureMigrated();
    const db = getDatabase();
    const result = await db.transaction('rw', db.words, async (): Promise<ToggleWordResult> => {
        const matches = await db.words.where('identityKey').equals(key).toArray();
        if (matches.length > 0) {
            await db.words.bulkDelete(matches.map((match) => match.id));
            return {saved: false};
        }

        const now = Date.now();
        const createdAt = await nextCreatedAt(db.words, now);
        const id = await ensureUniqueId(db.words, parsed.id);
        const record = toStoredWord(
            {...parsed, id},
            key,
            createdAt,
            now,
            new Date(now),
        );
        await db.words.add(record);
        return {saved: true, word: toPublicWord(record)};
    });

    await notifyVocabularyChange();
    return result;
}

export async function clearVocabulary(): Promise<void> {
    await ensureMigrated();
    const db = getDatabase();
    await db.transaction('rw', db.words, async () => {
        await db.words.clear();
    });
    await notifyVocabularyChange();
}

/**
 * Removes the vocabulary and every learning record derived from it: review
 * events, daily aggregates, the capped chrome.storage log cache and the
 * exercise attempts. Settings expose this apart from `clearVocabulary`, which
 * only empties the deck.
 */
export async function resetAllLearningData(): Promise<void> {
    await ensureMigrated();
    await ensureReviewHistoryReady();

    const db = getDatabase();
    const reviewLogs = await extensionStorage.get<unknown>(
        REVIEW_LOGS_STORAGE_KEY,
        undefined,
    );
    const exerciseAttempts = await extensionStorage.get<unknown>(
        EXERCISE_ATTEMPTS_STORAGE_KEY,
        undefined,
    );
    const savedReads = await extensionStorage.get<unknown>(SAVED_READS_KEY, undefined);
    const readDraft = await extensionStorage.get<unknown>(READ_DRAFT_KEY, undefined);
    const practiceStats = await extensionStorage.get<unknown>(PRACTICE_STATS_KEY, undefined);
    const snapshots = [
        [REVIEW_LOGS_STORAGE_KEY, reviewLogs],
        [EXERCISE_ATTEMPTS_STORAGE_KEY, exerciseAttempts],
        [SAVED_READS_KEY, savedReads],
        [READ_DRAFT_KEY, readDraft],
        [PRACTICE_STATS_KEY, practiceStats],
    ] as const;

    try {
        await extensionStorage.remove(REVIEW_LOGS_STORAGE_KEY);
        await extensionStorage.remove(EXERCISE_ATTEMPTS_STORAGE_KEY);
        await extensionStorage.remove(SAVED_READS_KEY);
        await extensionStorage.remove(READ_DRAFT_KEY);
        await extensionStorage.remove(PRACTICE_STATS_KEY);

        await db.transaction(
            'rw',
            db.words,
            db.reviews,
            db.daily,
            db.meta,
            async () => {
                await db.words.clear();
                await db.reviews.clear();
                await db.daily.clear();

                // Prevent obsolete cached logs from being reimported.
                await db.meta.put({
                    key: BACKFILL_MARKER,
                    value: true,
                });
            },
        );
    } catch (error) {
        for (const [key, value] of snapshots) {
            try {
                if (value === undefined) await extensionStorage.remove(key);
                else await extensionStorage.set(key, value);
            } catch (rollbackError) {
                console.warn(
                    `[Vocabuild] Could not restore ${key} after reset failure.`,
                    rollbackError,
                );
            }
        }
        throw error;
    }

    await notifyVocabularyChange();
}

export async function replaceAllWords(inputs: readonly Word[]): Promise<void> {
    const parsedWords: Word[] = [];
    for (const input of inputs) {
        const parsed = sanitizeWordPayload(input);
        if (!parsed) throw new Error('Invalid vocabulary word.');
        parsedWords.push(parsed);
    }

    const ids = new Set<string>();
    const identities = new Set<string>();

    for (const word of parsedWords) {
        const identity = deriveIdentityKey(word);

        if (ids.has(word.id)) {
            throw new Error(
                `Duplicate vocabulary ID: ${word.id}`,
            );
        }

        if (identities.has(identity)) {
            throw new Error(
                `Duplicate vocabulary identity: ${word.term}`,
            );
        }

        ids.add(word.id);
        identities.add(identity);
    }

    if (
        typeof window !== 'undefined' &&
        !window.confirm(
            'Importing vocabulary will replace all existing saved words. Continue?',
        )
    ) {
        return;
    }

    await ensureMigrated();
    const db = getDatabase();
    const now = Date.now();
    const records = parsedWords.map((word, index) =>
        toStoredWord(
            word,
            deriveIdentityKey(word),
            now - index,
            now,
            new Date(now),
        ),
    );

    await db.transaction('rw', db.words, async () => {
        await db.words.clear();
        if (records.length > 0) await db.words.bulkPut(records);
    });
    await notifyVocabularyChange();
}

export interface ReviewUpdate {
    /** Word as it should look after the grade was applied. */
    word: Word;
    /** Word snapshot taken before the grade, kept so the review can be undone. */
    previousWord: Word;
    /** Review event produced together with the updated word. */
    log: FSRSReviewLogEntry;
}

function stableStringify(value: unknown): string {
    if (value === undefined) return 'undefined';
    if (value === null || typeof value !== 'object') {
        return JSON.stringify(value) ?? 'null';
    }
    if (Array.isArray(value)) {
        return `[${value.map((item) => stableStringify(item)).join(',')}]`;
    }
    const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`);
    return `{${entries.join(',')}}`;
}

function isSameReviewEvent(existing: ReviewRow, incoming: ReviewRow): boolean {
    return (
        existing.id === incoming.id &&
        existing.wordId === incoming.wordId &&
        existing.term === incoming.term &&
        existing.rating === incoming.rating &&
        existing.state === incoming.state &&
        existing.due === incoming.due &&
        existing.stability === incoming.stability &&
        existing.difficulty === incoming.difficulty &&
        existing.scheduledDays === incoming.scheduledDays &&
        existing.reviewedAt === incoming.reviewedAt &&
        existing.reviewedAtMs === incoming.reviewedAtMs &&
        existing.day === incoming.day &&
        existing.durationMs === incoming.durationMs &&
        stableStringify(existing.previousWord ?? null) ===
            stableStringify(incoming.previousWord ?? null)
    );
}

/**
 * Applies one review atomically: the updated card, the review event and its
 * daily aggregate are written in a single IndexedDB transaction, so storage
 * failures can never leave the vocabulary and the history out of sync.
 * Returns null when the word disappeared or the payload was malformed.
 */
export async function applyReview(
    update: ReviewUpdate,
): Promise<Word | null> {
    const word = sanitizeWordPayload(update.word);
    const previousWord = sanitizeWordPayload(
        update.previousWord,
    );

    if (!word || !previousWord) {
        throw new Error('Invalid review payload.');
    }

    if (
        word.id !== previousWord.id ||
        update.log.wordId !== word.id
    ) {
        throw new Error('Review word identity mismatch.');
    }

    const row = toReviewRow(update.log, previousWord);

    if (
        !row ||
        !row.id ||
        !['again', 'hard', 'good', 'easy'].includes(
            row.rating,
        )
    ) {
        throw new Error('Invalid review event.');
    }

    await ensureMigrated();
    await ensureReviewHistoryReady();

    const db = getDatabase();

    const saved = await db.transaction(
        'rw',
        db.words,
        db.reviews,
        db.daily,
        async () => {
            const existing = await db.words.get(word.id);

            if (!existing) return null;

            // Handle retries before checking stale state.
            const existingReview = await db.reviews.get(row.id);

            if (existingReview) {
                if (!isSameReviewEvent(existingReview, row)) {
                    throw new Error('Review ID collision.');
                }

                return existing;
            }

            if (
                stableStringify(existing.fsrs ?? null) !==
                stableStringify(previousWord.fsrs ?? null)
            ) {
                throw new Error(
                    'This card has changed. Refresh and retry.',
                );
            }

            const now = Date.now();

            const record = toStoredWord(
                {
                    ...toPublicWord(existing),
                    fsrs: word.fsrs,
                    status: word.status,
                    strength: word.strength,
                    dueInDays: word.dueInDays,
                    lapses: word.lapses,
                },
                existing.identityKey,
                existing.createdAt,
                now,
                new Date(now),
            );

            await db.words.put(record);
            await db.reviews.add(row);

            const dayStats =
                (await db.daily.get(row.day)) ??
                emptyDailyStats(row.day);

            addDailyReview(dayStats, row.rating);
            await db.daily.put(dayStats);

            return record;
        },
    );

    if (!saved) return null;

    await notifyVocabularyChange();

    return toPublicWord(saved);
}

/**
 * Reverses the review event identified by `reviewId`: restores the card
 * snapshot stored with the event, deletes the event and decrements the daily
 * aggregate, again inside one transaction. Returns null when the event is
 * missing or carries no undo snapshot.
 */
export async function undoReview(reviewId: string): Promise<Word | null> {
    const id = reviewId.trim();
    if (!id) return null;

    await ensureMigrated();
    await ensureReviewHistoryReady();
    const db = getDatabase();
    const restored = await db.transaction('rw', db.words, db.reviews, db.daily, async () => {
        const row = await db.reviews.get(id);
        if (!row?.previousWord) return null;
        const newerReview = await db.reviews
            .where('wordId')
            .equals(row.wordId)
            .filter(
                (review) =>
                    review.id !== row.id &&
                    review.reviewedAtMs >= row.reviewedAtMs,
            )
            .first();

        if (newerReview) {
            throw new Error(
                'Only the most recent review can be undone.',
            );
        }

        const previous = sanitizeWordPayload(row.previousWord);
        const existing = previous ? await db.words.get(previous.id) : null;
        if (!previous || !existing) return null;

        const now = Date.now();
        const record = toStoredWord(
            {
                ...toPublicWord(existing),
                fsrs: previous.fsrs,
                status: previous.status,
                strength: previous.strength,
                dueInDays: previous.dueInDays,
                lapses: previous.lapses,
            },
            existing.identityKey,
            existing.createdAt,
            now,
            new Date(now),
        );
        await db.words.put(record);

        await db.reviews.delete(id);
        const dayStats = await db.daily.get(row.day);
        if (dayStats) {
            const next = removeDailyReview(dayStats, row.rating);
            if (next.reviews <= 0) await db.daily.delete(row.day);
            else await db.daily.put(next);
        }
        return record;
    });

    if (!restored) return null;
    await notifyVocabularyChange();
    return toPublicWord(restored);
}

