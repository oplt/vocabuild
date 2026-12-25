import type {FSRSReviewLogEntry} from './fsrs';
import type {DailyReviewStats} from './local-database';
import {getLocalDateKey} from './story-generator';

export function collectActiveDays(
    logs: FSRSReviewLogEntry[],
    dailyStats?: DailyReviewStats[],
): Set<string> {
    const activeDays = new Set<string>();
    if (dailyStats && dailyStats.length > 0) {
        for (const day of dailyStats) {
            if (day.reviews > 0) activeDays.add(day.day);
        }
        return activeDays;
    }
    for (const log of logs) {
        if (!log.reviewedAt) continue;
        const timestamp = Date.parse(log.reviewedAt);
        if (!Number.isFinite(timestamp)) continue;
        activeDays.add(getLocalDateKey(new Date(timestamp)));
    }
    return activeDays;
}

export function computeReviewStreak(
    activeDays: ReadonlySet<string>,
    now: Date,
): number {
    if (activeDays.size === 0) return 0;
    const todayKey = getLocalDateKey(now);
    const startOffset = activeDays.has(todayKey) ? 0 : 1;
    if (startOffset === 1) {
        const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
        if (!activeDays.has(getLocalDateKey(yesterday))) return 0;
    }

    let streak = 0;
    for (let offset = startOffset; ; offset += 1) {
        const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
        if (!activeDays.has(getLocalDateKey(day))) break;
        streak += 1;
    }
    return streak;
}

export function computeStudyStreak(
    logs: FSRSReviewLogEntry[],
    now: Date,
    dailyStats?: DailyReviewStats[],
): number {
    return computeReviewStreak(collectActiveDays(logs, dailyStats), now);
}
