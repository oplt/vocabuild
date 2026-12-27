import { useRef, useState, type ChangeEvent } from 'react'

import { downloadLocalBackup } from '../lib/backup'
import { createLocalBackup, mergeLocalBackups } from '../lib/vocab-storage'
import { Button } from './ui/button'

type BackupState = 'idle' | 'working' | 'done' | 'error'

export function BackupControls() {
  const [downloadState, setDownloadState] = useState<BackupState>('idle')
  const [uploadState, setUploadState] = useState<BackupState>('idle')
  const [uploadMessage, setUploadMessage] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)
  const busy = downloadState === 'working' || uploadState === 'working'

  const handleDownload = async () => {
    setDownloadState('working')
    try {
      const backup = await createLocalBackup()
      downloadLocalBackup(backup)
      setDownloadState('done')
    } catch {
      setDownloadState('error')
    }
  }

  const handleUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (files.length === 0) return

    setUploadState('working')
    setUploadMessage('')
    try {
      const backups = await Promise.all(files.map(async (file) => {
        let text: string
        try {
          text = await file.text()
        } catch {
          throw new Error(`Could not read ${file.name}.`)
        }
        try {
          return JSON.parse(text) as unknown
        } catch {
          throw new Error(`Could not read ${file.name} as JSON.`)
        }
      }))
      await mergeLocalBackups(backups)
      setUploadState('done')
      setUploadMessage(`Merged ${files.length} backup file${files.length === 1 ? '' : 's'}.`)
    } catch (error) {
      setUploadState('error')
      setUploadMessage(
        error instanceof Error && error.message
          ? error.message
          : 'Could not upload backup. Try again.',
      )
    }
  }

  return (
    <section aria-label="Backup and restore" className="mt-4 border-t pt-4">
      <div>
        <h3 className="text-sm font-medium">Backup and restore</h3>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          Download your vocabulary and progression, or merge one or more backup files.
        </p>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void handleDownload()}
        >
          {downloadState === 'working' ? 'Creating backup…' : 'Download backup'}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => fileInputRef.current?.click()}
        >
          {uploadState === 'working' ? 'Uploading…' : 'Upload backup'}
        </Button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          multiple
          aria-label="Backup files"
          disabled={busy}
          onChange={(event) => void handleUpload(event)}
          style={{ display: 'none' }}
        />
      </div>
      <div aria-live="polite" className="mt-2 space-y-1 text-sm">
        {downloadState === 'done' && (
          <p role="status" className="text-mastered">Backup download started.</p>
        )}
        {downloadState === 'error' && (
          <p role="alert" className="text-destructive">Could not create backup. Try again.</p>
        )}
        {uploadState === 'done' && (
          <p role="status" className="text-mastered">{uploadMessage}</p>
        )}
        {uploadState === 'error' && (
          <p role="alert" className="text-destructive">
            {uploadMessage || 'Could not upload backup. Try again.'}
          </p>
        )}
      </div>
    </section>
  )
}
