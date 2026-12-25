import type {Table} from 'dexie';

/**
 * Reads a string-keyed table in bounded keyset chunks inside one readonly
 * transaction. The transaction keeps concurrent writes from changing the
 * meaning of an aggregate while the chunks are being collected.
 */
export async function streamStringKeyChunks<T>(
    table: Table<T, string>,
    keyPath: string,
    onChunk: (rows: T[]) => void | Promise<void>,
    chunkSize = 5000,
): Promise<void> {
    const size = Math.max(1, Math.floor(chunkSize));
    await table.db.transaction('r', table, async () => {
        let after: string | undefined;
        for (;;) {
            const rows = after === undefined
                ? await table.orderBy(keyPath).limit(size).toArray()
                : await table.where(keyPath).above(after).limit(size).toArray();
            if (rows.length === 0) return;

            await onChunk(rows);
            const last = rows.at(-1);
            const key = last
                ? (last as unknown as Record<string, unknown>)[keyPath]
                : undefined;
            if (typeof key !== 'string') {
                throw new Error(`Missing string key '${keyPath}' in streamed row.`);
            }
            after = key;
            if (rows.length < size) return;
        }
    });
}
