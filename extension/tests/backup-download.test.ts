import {afterEach, describe, expect, it, vi} from 'vitest';

import {downloadLocalBackup} from '../src/lib/backup';
import type {LocalBackup} from '../src/lib/vocab-storage';

const backup: LocalBackup = {
    format: 'vocabuild-backup',
    version: 1,
    createdAt: '2026-01-02T03:04:05.000Z',
    data: {words: [], reviews: [], daily: [], history: [], senses: [], meta: []},
};

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('downloadLocalBackup', () => {
    it('downloads the backup as a JSON file and releases the object URL', async () => {
        const createObjectURL = vi.fn(() => 'blob:backup');
        const revokeObjectURL = vi.fn();
        vi.stubGlobal('URL', {createObjectURL, revokeObjectURL});
        let filename = '';
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
            filename = this.download;
        });

        downloadLocalBackup(backup);

        expect(createObjectURL).toHaveBeenCalledOnce();
        const blob = createObjectURL.mock.calls[0]?.[0] as Blob;
        expect(blob.type).toBe('application/json');
        expect(await blob.text()).toBe(JSON.stringify(backup, null, 2));
        expect(filename).toBe('vocabuild-backup-2026-01-02T03-04-05-000Z.json');
        await vi.waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith('blob:backup'));
    });
});
