import fs from 'fs/promises'
import path from 'path'
import crypto from 'crypto'
import { config } from '../config/env.js'

const FILES_DB = path.join(config.dataDir, 'files.json')
const BACKUPS_DB = path.join(config.dataDir, 'backups.json')
const RECOVERY_DB = path.join(config.dataDir, 'recovery.json')
const ACTIVITY_LOGS_DB = path.join(config.dataDir, 'activity-logs.json')

// Per-file async mutex queue to prevent concurrent read-modify-write races
const fileQueues = new Map()

function withLock(filePath, task) {
  const previous = fileQueues.get(filePath) || Promise.resolve()
  const next = previous.then(task, task)
  fileQueues.set(
    filePath,
    next.catch(() => {})
  )
  return next
}

async function ensureDbFile(filePath, defaultData = []) {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  try {
    await fs.access(filePath)
  } catch {
    await fs.writeFile(filePath, JSON.stringify(defaultData, null, 2), 'utf8')
  }
}

async function readJson(filePath) {
  await ensureDbFile(filePath, [])
  const raw = await fs.readFile(filePath, 'utf8')
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

async function writeJson(filePath, data) {
  await ensureDbFile(filePath, [])
  const uniqueSuffix = `${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`
  const tmpPath = `${filePath}.${uniqueSuffix}.tmp`
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8')
  await fs.rename(tmpPath, filePath)
}

export const metadataStore = {
  // Files metadata
  async listFiles() {
    return withLock(FILES_DB, () => readJson(FILES_DB))
  },
  async getFileById(id) {
    return withLock(FILES_DB, async () => {
      const files = await readJson(FILES_DB)
      return files.find((f) => f.id === id) || null
    })
  },
  async addFile(record) {
    return withLock(FILES_DB, async () => {
      const files = await readJson(FILES_DB)
      const updated = [record, ...files]
      await writeJson(FILES_DB, updated)
      return record
    })
  },
  async updateFile(id, patch) {
    return withLock(FILES_DB, async () => {
      const files = await readJson(FILES_DB)
      let updatedRecord = null
      const next = files.map((f) => {
        if (f.id === id) {
          updatedRecord = { ...f, ...patch }
          return updatedRecord
        }
        return f
      })
      if (updatedRecord) {
        await writeJson(FILES_DB, next)
      }
      return updatedRecord
    })
  },
  async removeFile(id) {
    return withLock(FILES_DB, async () => {
      const files = await readJson(FILES_DB)
      const target = files.find((f) => f.id === id)
      if (!target) return null
      const updated = files.filter((f) => f.id !== id)
      await writeJson(FILES_DB, updated)
      return target
    })
  },

  // Backups metadata
  async listBackups() {
    return withLock(BACKUPS_DB, async () => {
      const backups = await readJson(BACKUPS_DB)
      const seen = new Set()
      return backups.filter((b) => {
        if (!b?.id || seen.has(b.id)) return false
        seen.add(b.id)
        return true
      })
    })
  },
  async getBackupById(id) {
    return withLock(BACKUPS_DB, async () => {
      const backups = await readJson(BACKUPS_DB)
      return backups.find((b) => b.id === id) || null
    })
  },
  async addBackup(record) {
    return withLock(BACKUPS_DB, async () => {
      const backups = await readJson(BACKUPS_DB)
      const filtered = backups.filter((b) => b.id !== record.id)
      const updated = [record, ...filtered]
      await writeJson(BACKUPS_DB, updated)
      return record
    })
  },
  async updateBackup(id, patch) {
    return withLock(BACKUPS_DB, async () => {
      const backups = await readJson(BACKUPS_DB)
      let updatedRecord = null
      const next = backups.map((b) => {
        if (b.id === id) {
          updatedRecord = { ...b, ...patch }
          return updatedRecord
        }
        return b
      })
      if (updatedRecord) {
        await writeJson(BACKUPS_DB, next)
      }
      return updatedRecord
    })
  },
  async removeBackup(id) {
    return withLock(BACKUPS_DB, async () => {
      const backups = await readJson(BACKUPS_DB)
      const target = backups.find((b) => b.id === id)
      if (!target) return null
      const updated = backups.filter((b) => b.id !== id)
      await writeJson(BACKUPS_DB, updated)
      return target
    })
  },

  // Concurrency-safe S3 backup slot acquisition
  async acquireS3BackupSlot(
    record,
    {
      scheduled = false,
      scheduleDate = null,
      staleAfterMs = 30 * 60 * 1000,
      isActivelyRunning = () => false,
      nowMs = Date.now(),
    } = {}
  ) {
    return withLock(BACKUPS_DB, async () => {
      const backups = await readJson(BACKUPS_DB)
      const nowIso = new Date(nowMs).toISOString()
      let modified = false

      const normalized = backups.map((b) => {
        if (b?.storageProvider === 'aws-s3' && b.status === 'running') {
          if (isActivelyRunning(b.id)) {
            return b
          }
          const refTime = Date.parse(b.lastProgressAt || b.createdAt || '')
          const ageMs = Number.isFinite(refTime) ? nowMs - refTime : Infinity
          if (ageMs >= staleAfterMs) {
            modified = true
            return {
              ...b,
              status: 'interrupted',
              completedAt: nowIso,
              error: b.error || 'Backup marked interrupted after stale running state.',
            }
          }
        }
        return b
      })

      const activeRunning = normalized.find(
        (b) => b?.storageProvider === 'aws-s3' && b.status === 'running'
      )
      if (activeRunning) {
        if (modified) {
          await writeJson(BACKUPS_DB, normalized)
        }
        return {
          acquired: false,
          reason: 'BACKUP_IN_PROGRESS',
          conflictingBackup: activeRunning,
        }
      }

      if (scheduled && scheduleDate) {
        const existingScheduled = normalized.find(
          (b) =>
            b?.storageProvider === 'aws-s3' &&
            b.status === 'completed' &&
            (b.scheduleDate === scheduleDate ||
              (b.triggerSource === 'scheduled' && String(b.createdAt || '').startsWith(scheduleDate)))
        )
        if (existingScheduled) {
          if (modified) {
            await writeJson(BACKUPS_DB, normalized)
          }
          return {
            acquired: false,
            reason: 'DUPLICATE_SCHEDULED_BACKUP',
            conflictingBackup: existingScheduled,
          }
        }
      }

      const filtered = normalized.filter((b) => b.id !== record.id)
      const updated = [record, ...filtered]
      await writeJson(BACKUPS_DB, updated)
      return {
        acquired: true,
        backup: record,
      }
    })
  },

  // Recovery jobs metadata
  async listRecoveryJobs() {
    return withLock(RECOVERY_DB, () => readJson(RECOVERY_DB))
  },
  async getRecoveryJobById(id) {
    return withLock(RECOVERY_DB, async () => {
      const jobs = await readJson(RECOVERY_DB)
      return jobs.find((j) => j.id === id) || null
    })
  },
  async addRecoveryJob(record) {
    return withLock(RECOVERY_DB, async () => {
      const jobs = await readJson(RECOVERY_DB)
      const updated = [record, ...jobs]
      await writeJson(RECOVERY_DB, updated)
      return record
    })
  },
  async updateRecoveryJob(id, patch) {
    return withLock(RECOVERY_DB, async () => {
      const jobs = await readJson(RECOVERY_DB)
      let updatedRecord = null
      const next = jobs.map((j) => {
        if (j.id === id) {
          updatedRecord = { ...j, ...patch }
          return updatedRecord
        }
        return j
      })
      if (updatedRecord) {
        await writeJson(RECOVERY_DB, next)
      }
      return updatedRecord
    })
  },
  async markInterruptedRecoveryJobs() {
    return withLock(RECOVERY_DB, async () => {
      const jobs = await readJson(RECOVERY_DB)
      let count = 0
      const now = new Date().toISOString()
      const next = jobs.map((j) => {
        if (j.status === 'in-progress') {
          count += 1
          return {
            ...j,
            status: 'interrupted',
            completedAt: now,
            errors: [
              ...(Array.isArray(j.errors) ? j.errors : []),
              'Recovery job interrupted by backend restart.',
            ],
          }
        }
        return j
      })
      if (count > 0) {
        await writeJson(RECOVERY_DB, next)
      }
      return count
    })
  },

  // Activity logs metadata (bounded persistent audit log)
  async listActivityLogs() {
    return withLock(ACTIVITY_LOGS_DB, () => readJson(ACTIVITY_LOGS_DB))
  },
  async appendActivityLog(entry, maxEntries = 500) {
    return withLock(ACTIVITY_LOGS_DB, async () => {
      const logs = await readJson(ACTIVITY_LOGS_DB)
      const updated = [entry, ...logs].slice(0, maxEntries)
      await writeJson(ACTIVITY_LOGS_DB, updated)
      return entry
    })
  },

  // Consistent point-in-time snapshot of all metadata files (canonical lock order).
  // excludeBackupId: omit this backup record from the backups.json snapshot so a
  // backup never includes its own "running" record.
  async snapshotMetadataFiles({ excludeBackupId } = {}) {
    const snapshotTimestamp = new Date().toISOString()
    const targets = [
      { filename: 'files.json', filePath: FILES_DB },
      { filename: 'backups.json', filePath: BACKUPS_DB },
      { filename: 'recovery.json', filePath: RECOVERY_DB },
      { filename: 'activity-logs.json', filePath: ACTIVITY_LOGS_DB },
    ]

    return withLock(FILES_DB, () =>
      withLock(BACKUPS_DB, () =>
        withLock(RECOVERY_DB, () =>
          withLock(ACTIVITY_LOGS_DB, async () => {
            const files = []
            for (const target of targets) {
              await ensureDbFile(target.filePath, [])
              let content = await fs.readFile(target.filePath)

              // For backups.json, filter out the in-flight backup record
              if (target.filename === 'backups.json' && excludeBackupId) {
                const parsed = JSON.parse(content.toString('utf8'))
                const filtered = Array.isArray(parsed)
                  ? parsed.filter((b) => b?.id !== excludeBackupId)
                  : parsed
                content = Buffer.from(JSON.stringify(filtered, null, 2), 'utf8')
              }

              const sha256 = crypto.createHash('sha256').update(content).digest('hex')
              files.push({
                filename: target.filename,
                content,
                size: content.length,
                sha256,
                snapshotTimestamp,
              })
            }
            return { snapshotTimestamp, files }
          })
        )
      )
    )
  },

  // Restore metadata snapshots ONLY on a genuinely fresh instance.
  //
  // Fresh-instance criteria (ALL must hold):
  //   1. files.json has no entries that existed BEFORE this recovery
  //      (preRestoreFileCount tells us how many files existed before the
  //      current recovery added restored document records)
  //   2. backups.json is empty (no backup history)
  //   3. activity-logs.json is empty (no prior activity)
  //   4. recovery.json contains ONLY the current recovery job (no prior jobs)
  //
  // The currentRecoveryId parameter identifies the in-flight recovery job that
  // is performing this restore; it is excluded from the "prior jobs" check so
  // the first recovery on a fresh instance can succeed.
  //
  // preRestoreFileCount: the number of file records that existed in files.json
  // before the current recovery operation started adding restored documents.
  // This is 0 on a fresh instance even though files.json may now have entries
  // from the just-completed file restore.
  //
  // Rollback: if any step (parse or write) fails after original contents are
  // captured, all four files are restored to their pre-restore state using
  // atomic write-then-rename. If rollback itself fails, the error is reported
  // but the filesystem state cannot be guaranteed — this is best-effort, NOT
  // transactional.
  async restoreMetadataSnapshotIfFresh(
    snapshotByFilename,
    { currentRecoveryId, preRestoreFileCount = null, allowedDiskFilenames = [] } = {}
  ) {
    return withLock(FILES_DB, () =>
      withLock(BACKUPS_DB, () =>
        withLock(RECOVERY_DB, () =>
          withLock(ACTIVITY_LOGS_DB, async () => {
            // ── Fresh-instance detection ──────────────────────────────
            // 1. No pre-existing user document records
            const existingFiles = await readJson(FILES_DB)
            const effectivePreCount = typeof preRestoreFileCount === 'number'
              ? preRestoreFileCount
              : existingFiles.length
            if (effectivePreCount > 0) {
              return { restored: false, reason: 'not_fresh_instance: files.json is not empty', restoredFiles: [] }
            }

            // 2. No pre-existing actual files on disk in UPLOAD_DIR
            const uploadDir = config.uploadDir || config.recoveryDir
            if (uploadDir) {
              try {
                const diskFiles = await fs.readdir(uploadDir)
                const allowedSet = new Set(allowedDiskFilenames)
                const realFiles = diskFiles.filter(
                  (f) => !f.startsWith('.') && !f.startsWith('.restore-') && !allowedSet.has(f)
                )
                if (realFiles.length > 0) {
                  return { restored: false, reason: 'not_fresh_instance: upload directory contains existing files', restoredFiles: [] }
                }
              } catch {
                // Directory doesn't exist — fine for a fresh instance
              }
            }

            // 3. No backup history
            const existingBackups = await readJson(BACKUPS_DB)
            if (existingBackups.length > 0) {
              return { restored: false, reason: 'not_fresh_instance: backups.json is not empty', restoredFiles: [] }
            }

            // 4. No prior activity log history (entries for the current recovery job are allowed)
            const existingLogs = await readJson(ACTIVITY_LOGS_DB)
            const priorLogs = existingLogs.filter((l) => !currentRecoveryId || l?.resource !== currentRecoveryId)
            if (priorLogs.length > 0) {
              return { restored: false, reason: 'not_fresh_instance: activity-logs.json is not empty', restoredFiles: [] }
            }

            // 5. No prior recovery jobs (the current in-flight job is allowed)
            const existingRecovery = await readJson(RECOVERY_DB)
            const priorJobs = existingRecovery.filter((j) => j?.id && j.id !== currentRecoveryId)
            if (priorJobs.length > 0) {
              return { restored: false, reason: 'not_fresh_instance: prior recovery jobs exist', restoredFiles: [] }
            }

            // ── Save originals for rollback (before any parse or write) ─
            const originalContents = {
              [FILES_DB]: await fs.readFile(FILES_DB),
              [BACKUPS_DB]: await fs.readFile(BACKUPS_DB),
              [RECOVERY_DB]: await fs.readFile(RECOVERY_DB),
              [ACTIVITY_LOGS_DB]: await fs.readFile(ACTIVITY_LOGS_DB),
            }

            const restoredFiles = []
            try {
              // ── Parse and validate all snapshots before any writes ───
              const ALLOWED_METADATA_FILENAMES = new Set([
                'files.json',
                'backups.json',
                'recovery.json',
                'activity-logs.json',
              ])
              const parseArray = (filename) => {
                if (!ALLOWED_METADATA_FILENAMES.has(filename)) return null
                if (!snapshotByFilename || !Object.hasOwn(snapshotByFilename, filename)) return null
                const raw = snapshotByFilename[filename]
                if (raw === undefined || raw === null) return null
                const parsed = JSON.parse(Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw))
                if (!Array.isArray(parsed)) {
                  throw new Error(`Invalid metadata snapshot format for ${filename}: expected JSON array.`)
                }
                return parsed
              }

              const filesData = parseArray('files.json')
              const backupsDataRaw = parseArray('backups.json')
              const recoveryDataRaw = parseArray('recovery.json')
              const logsDataRaw = parseArray('activity-logs.json')

              // Normalise any "running" backup records to "interrupted"
              const backupsData = backupsDataRaw
                ? backupsDataRaw.map((b) =>
                    b?.status === 'running' ? { ...b, status: 'interrupted' } : b
                  )
                : null

              // Write files.json only if no restored files were already written by this job
              if (filesData && existingFiles.length === 0) {
                await writeJson(FILES_DB, filesData)
                restoredFiles.push('files.json')
              }

              // Write backups.json (merge with any current records)
              if (backupsData) {
                const currentBackups = await readJson(BACKUPS_DB)
                const mergedIds = new Set(backupsData.map((b) => b?.id).filter(Boolean))
                const extraCurrent = currentBackups.filter((b) => b?.id && !mergedIds.has(b.id))
                await writeJson(BACKUPS_DB, [...extraCurrent, ...backupsData])
                restoredFiles.push('backups.json')
              }

              // Write recovery.json (preserve current job, normalize historical in-progress jobs)
              if (recoveryDataRaw) {
                const currentJob = existingRecovery.find((j) => j?.id === currentRecoveryId)
                const historical = recoveryDataRaw
                  .filter((j) => j?.id && j.id !== currentRecoveryId)
                  .map((j) => (j?.status === 'in-progress' ? { ...j, status: 'interrupted' } : j))
                const mergedRecovery = currentJob ? [currentJob, ...historical] : historical
                await writeJson(RECOVERY_DB, mergedRecovery)
                restoredFiles.push('recovery.json')
              }

              // Write activity-logs.json (merge, dedup, cap at 500)
              if (logsDataRaw) {
                const currentLogs = await readJson(ACTIVITY_LOGS_DB)
                const seenIds = new Set(currentLogs.map((l) => l?.id).filter(Boolean))
                const mergedLogs = [
                  ...currentLogs,
                  ...logsDataRaw.filter((l) => l?.id && !seenIds.has(l.id)),
                ].slice(0, 500)
                await writeJson(ACTIVITY_LOGS_DB, mergedLogs)
                restoredFiles.push('activity-logs.json')
              }

              return { restored: true, reason: null, restoredFiles }
            } catch (err) {
              // ── Rollback: restore all four files to pre-restore state ─
              // Uses atomic write-then-rename for each file.
              // If rollback itself fails, we report both errors but cannot
              // guarantee the filesystem state — this is best-effort.
              try {
                for (const [filePath, content] of Object.entries(originalContents)) {
                  const suffix = `${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`
                  const tmpPath = `${filePath}.${suffix}.tmp`
                  await fs.writeFile(tmpPath, content)
                  await fs.rename(tmpPath, filePath)
                }
              } catch (rollbackErr) {
                return {
                  restored: false,
                  reason: `Write failed: ${err.message}; rollback also failed: ${rollbackErr.message}`,
                  restoredFiles: [],
                  rollbackFailed: true,
                }
              }
              return { restored: false, reason: err.message, restoredFiles: [] }
            }
          })
        )
      )
    )
  },
}
