import type {LocalBackup} from './vocab-storage';

/** Download a local backup without requiring an additional extension permission. */
export function downloadLocalBackup(backup: LocalBackup): void {
    const blob = new Blob([JSON.stringify(backup, null, 2)], {type: 'application/json'});
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `vocabuild-backup-${backup.createdAt.replace(/[:.]/g, '-')}.json`;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);

    try {
        anchor.click();
    } finally {
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 0);
    }
}
