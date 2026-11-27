import { Router } from 'express'
import { v4 as uuidv4 } from 'uuid'
import { authorize } from '../middleware/auth.js'
import { mutationLimiter } from '../middleware/rateLimiter.js'
import { config } from '../config/env.js'
import { metadataStore } from '../services/metadataStore.js'
import { localStorageService } from '../services/localStorageService.js'
import { s3BackupService } from '../services/aws/s3BackupService.js'
import { activityLogService } from '../services/activityLogService.js'

const DEFAULT_STALE_BACKUP_MS = Number(process.env.BACKUP_STALE_TIMEOUT_MS) || 30 * 60 * 1000
const defaultActiveBackupIds = new Set()
const defaultActiveBackupControllers = new Map()

export function createBackupRouter({
  metadataStore: store = metadataStore,
  localStorageService: localStore = localStorageService,
  s3BackupService: s3Service = s3BackupService,
  activityLogService: logService = activityLogService,
  activeBackupIds = defaultActiveBackupIds,
  activeBackupControllers = defaultActiveBackupControllers,
  cancellationEnabled = () => config.aws.backupCancellationEnabled,
  staleAfterMs = DEFAULT_STALE_BACKUP_MS,
} = {}) {
  const router = Router()
  const isCancellationEnabled = () =>
    typeof cancellationEnabled === 'function' ? Boolean(cancellationEnabled()) : Boolean(cancellationEnabled)

  const VALID_TYPES = new Set(['snapshot', 'full', 'incremental'])

// GET /api/backups — list persistent backup history (or live S3 backups with ?source=s3)
router.get('/', async (req, res, next) => {
  try {
    if (req.query.source === 's3') {
      const backups = await s3Service.listS3Backups()
      return res.json({ backups, source: 's3' })
    }

    const backups = await store.listBackups()
    res.json({ backups })
  } catch (err) {
    next(err)
  }
})

// GET /api/backups/:id — get single backup details (optionally fetch live S3 manifest)
router.get('/:id', async (req, res, next) => {
  try {
    if (req.query.source === 's3') {
      const s3Meta = await s3Service.getS3BackupMetadata(req.params.id)
      return res.json({ backup: s3Meta.manifest || s3Meta, s3Metadata: s3Meta })
    }

    const backup = await store.getBackupById(req.params.id)
    if (!backup) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'Backup record not found.',
      })
    }

    if (req.query.includeManifest === 'true' && backup.storageProvider === 'aws-s3') {
      const s3Meta = await s3Service.getS3BackupMetadata(backup.id)
      return res.json({ backup, s3Metadata: s3Meta })
    }

    res.json({ backup })
  } catch (err) {
    next(err)
  }
})

// POST /api/backups/trigger — initiate local snapshot or asynchronous S3 backup
router.post('/trigger', mutationLimiter, authorize(['admin']), async (req, res, next) => {
  try {
    const {
      name,
      source = 'local-app-data',
      type = 'snapshot',
      retentionDays = 30,
      target = 'local',
      scheduled = false,
      scheduleDate: rawScheduleDate,
    } = req.body || {}

    if (!VALID_TYPES.has(type)) {
      return res.status(400).json({
        error: 'Bad Request',
        message: `Invalid backup type "${type}". Allowed: snapshot, full, incremental.`,
      })
    }

    const parsedRetention = Number(retentionDays)
    if (!Number.isFinite(parsedRetention) || parsedRetention < 1 || parsedRetention > 3650) {
      return res.status(400).json({
        error: 'Bad Request',
        message: 'retentionDays must be between 1 and 3650.',
      })
    }

    const isScheduled = scheduled === true
    const todayDate = new Date().toISOString().slice(0, 10)
    const scheduleDate =
      isScheduled && typeof rawScheduleDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawScheduleDate.trim())
        ? rawScheduleDate.trim()
        : isScheduled
          ? todayDate
          : null

    const backupId = `bkp-${uuidv4().slice(0, 8)}`
    const defaultName = isScheduled ? `daily-s3-${scheduleDate}` : `backup-${source}-${todayDate}`
    const backupName =
      typeof name === 'string' && name.trim()
        ? name.trim().slice(0, 120)
        : defaultName

    const files = await store.listFiles()

    if (target === 's3') {
      // Fail fast with real AWS error if not configured, credentials missing, or bucket inaccessible
      await s3Service.verifyBucketAccess()

      const createdAt = new Date().toISOString()
      const candidateRecord = {
        id: backupId,
        name: backupName,
        source,
        type,
        status: 'running',
        progress: 0,
        size: 0,
        sizeBytes: 0,
        fileCount: files.length,
        storageProvider: 'aws-s3',
        s3Bucket: config.aws.s3Bucket,
        triggerSource: isScheduled ? 'scheduled' : 'manual',
        ...(scheduleDate ? { scheduleDate } : {}),
        createdAt,
        lastProgressAt: createdAt,
        retentionDays: parsedRetention,
      }

      const slot = await store.acquireS3BackupSlot(candidateRecord, {
        scheduled: isScheduled,
        scheduleDate,
        staleAfterMs,
        isActivelyRunning: (id) => activeBackupIds.has(id),
      })

      if (!slot.acquired) {
        const isDupSchedule = slot.reason === 'DUPLICATE_SCHEDULED_BACKUP'
        return res.status(409).json({
          error: slot.reason,
          message: isDupSchedule
            ? `A scheduled S3 backup for ${scheduleDate} has already completed (${slot.conflictingBackup?.id}).`
            : `An S3 backup is already running (${slot.conflictingBackup?.id}). Wait for it to finish before starting another.`,
          conflictingBackupId: slot.conflictingBackup?.id || null,
        })
      }

      const initialRecord = slot.backup
      const controller = new AbortController()
      const operationEntry = {
        controller,
        cancelled: false,
        finalizing: false,
        promise: null,
      }
      activeBackupIds.add(backupId)
      activeBackupControllers.set(backupId, operationEntry)

      await logService.recordActivity({
        type: 'backup',
        level: 'info',
        action: 'backup_initiated',
        message: `Initiated ${isScheduled ? 'scheduled ' : ''}S3 backup "${backupName}" (${files.length} file(s)).`,
        resource: backupId,
        user: req.user?.id || 'admin',
      })

      // Run multipart S3 upload asynchronously while updating persistent status/progress
      operationEntry.promise = new Promise((resolve) => {
        setImmediate(async () => {
          try {
            const s3Result = await s3Service.uploadFilesToS3(
              backupId,
              files,
              {
                name: backupName,
                source,
                type,
                retentionDays: parsedRetention,
                createdAt,
              },
              async ({ progress }) => {
                if (operationEntry.cancelled || controller.signal.aborted) return
                await store.updateBackup(backupId, {
                  progress,
                  lastProgressAt: new Date().toISOString(),
                })
              },
              { abortSignal: controller.signal }
            )

            if (operationEntry.cancelled || controller.signal.aborted) {
              const cancelErr = new Error('Backup cancelled by administrator.')
              cancelErr.name = 'AbortError'
              cancelErr.code = 'BACKUP_CANCELLED'
              throw cancelErr
            }

            operationEntry.finalizing = true
            await store.updateBackup(backupId, {
              status: 'completed',
              progress: 100,
              size: Number((s3Result.totalBytes / (1024 * 1024)).toFixed(2)),
              sizeBytes: s3Result.totalBytes,
              fileCount: s3Result.fileCount,
              s3Bucket: s3Result.bucket,
              s3Prefix: s3Result.prefix,
              manifestKey: s3Result.manifestKey,
              completedAt: new Date().toISOString(),
              lastProgressAt: new Date().toISOString(),
            })

            await logService.recordActivity({
              type: 'backup',
              level: 'info',
              action: 'backup_completed',
              message: `Completed ${isScheduled ? 'scheduled ' : ''}S3 backup "${backupName}" (${s3Result.fileCount} file(s), ${s3Result.totalBytes} bytes).`,
              resource: backupId,
              user: req.user?.id || 'admin',
            })
          } catch (awsErr) {
            const wasCancelled =
              operationEntry.cancelled ||
              controller.signal.aborted ||
              awsErr?.code === 'BACKUP_CANCELLED' ||
              awsErr?.name === 'AbortError'

            if (wasCancelled) {
              await store.updateBackup(backupId, {
                status: 'interrupted',
                error: 'Backup cancelled by administrator.',
                completedAt: new Date().toISOString(),
                lastProgressAt: new Date().toISOString(),
              })

              await logService.recordActivity({
                type: 'backup',
                level: 'warn',
                action: 'backup_interrupted',
                message: `Cancelled S3 backup "${backupName}" before completion.`,
                resource: backupId,
                user: req.user?.id || 'admin',
              })
            } else {
              await store.updateBackup(backupId, {
                status: 'failed',
                error: awsErr.message,
                completedAt: new Date().toISOString(),
                lastProgressAt: new Date().toISOString(),
              })

              await logService.recordActivity({
                type: 'backup',
                level: 'high',
                action: 'backup_failed',
                message: `S3 backup "${backupName}" failed: ${awsErr.message}`,
                resource: backupId,
                user: req.user?.id || 'admin',
              })
            }
          } finally {
            activeBackupIds.delete(backupId)
            activeBackupControllers.delete(backupId)
            resolve()
          }
        })
      })

      return res.status(202).json({
        message: 'S3 backup initiated asynchronously.',
        backup: initialRecord,
      })
    }

    // Default local snapshot
    const snapshot = await localStore.createLocalSnapshot(backupId, files)
    const sizeMB = Number((snapshot.totalBytes / (1024 * 1024)).toFixed(2))

    const record = await store.addBackup({
      id: backupId,
      name: backupName,
      source,
      type,
      status: 'completed',
      progress: 100,
      size: sizeMB,
      sizeBytes: snapshot.totalBytes,
      fileCount: snapshot.fileCount,
      storageProvider: 'local',
      createdAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      retentionDays: parsedRetention,
    })

    await logService.recordActivity({
      type: 'backup',
      level: 'info',
      action: 'backup_completed',
      message: `Completed local snapshot "${backupName}" (${snapshot.fileCount} file(s), ${snapshot.totalBytes} bytes).`,
      resource: backupId,
      user: req.user?.id || 'admin',
    })

    res.status(201).json({ backup: record })
  } catch (err) {
    next(err)
  }
})

// POST /api/backups/:id/verify — verify integrity of a local or S3 backup
router.post('/:id/verify', mutationLimiter, authorize(['admin']), async (req, res, next) => {
  try {
    const existing = await store.getBackupById(req.params.id)

    if (!existing) {
      if (!s3Service.isConfigured()) {
        return res.status(404).json({
          error: 'Not Found',
          message: 'Backup record not found.',
        })
      }

      // Support verifying backups discovered directly from S3 (e.g. replacement EC2 with empty backups.json)
      const s3Meta = await s3Service.getS3BackupMetadata(req.params.id)
      const verification = await s3Service.verifyS3Backup(req.params.id)
      const manifest = s3Meta.manifest

      const persisted = await store.addBackup({
        id: manifest?.backupId || req.params.id,
        name: manifest?.name || req.params.id,
        source: manifest?.source || 's3',
        type: manifest?.type || 'snapshot',
        status: 'completed',
        progress: 100,
        size: Number(((manifest?.totalBytes || 0) / (1024 * 1024)).toFixed(2)),
        sizeBytes: manifest?.totalBytes || 0,
        fileCount: manifest?.fileCount || 0,
        storageProvider: 'aws-s3',
        s3Bucket: s3Meta.bucket,
        s3Prefix: s3Meta.prefix,
        manifestKey: `${s3Meta.prefix}manifest.json`,
        createdAt: manifest?.createdAt || new Date().toISOString(),
        completedAt: manifest?.completedAt || null,
        retentionDays: manifest?.retentionDays || 30,
        verificationStatus: verification.verified ? 'verified' : 'failed',
        lastVerifiedAt: verification.verifiedAt,
        verificationSummary: {
          checkedFiles: verification.checkedFiles,
          missingCount: verification.missingKeys.length,
          mismatchedCount: verification.mismatchedKeys.length,
          errorCount: verification.errors.length,
        },
      })

      await logService.recordActivity({
        type: 'backup',
        level: verification.verified ? 'info' : 'high',
        action: 'backup_verified',
        message: `Verified S3 backup "${persisted.name}": ${verification.verified ? 'PASSED' : 'FAILED'} (${verification.checkedFiles} file(s) checked).`,
        resource: persisted.id,
        user: req.user?.id || 'admin',
      })

      return res.json({
        verification,
        backup: persisted,
      })
    }

    if (existing.status === 'running') {
      return res.status(409).json({
        error: 'Conflict',
        message: 'Cannot verify a backup that is still running.',
      })
    }

    const verification =
      existing.storageProvider === 'aws-s3'
        ? await s3Service.verifyS3Backup(existing.id)
        : await localStore.verifyLocalSnapshot(existing.id)

    const updatedBackup = await store.updateBackup(existing.id, {
      verificationStatus: verification.verified ? 'verified' : 'failed',
      lastVerifiedAt: verification.verifiedAt,
      verificationSummary: {
        checkedFiles: verification.checkedFiles,
        missingCount: verification.missingKeys.length,
        mismatchedCount: verification.mismatchedKeys.length,
        errorCount: verification.errors.length,
      },
    })

    await logService.recordActivity({
      type: 'backup',
      level: verification.verified ? 'info' : 'high',
      action: 'backup_verified',
      message: `Verified backup "${existing.name}": ${verification.verified ? 'PASSED' : 'FAILED'} (${verification.checkedFiles} file(s) checked).`,
      resource: existing.id,
      user: req.user?.id || 'admin',
    })

    res.json({
      verification,
      backup: updatedBackup || existing,
    })
  } catch (err) {
    next(err)
  }
})

// POST /api/backups/:id/cancel — cancel an actively running S3 backup (feature-flagged)
router.post('/:id/cancel', mutationLimiter, authorize(['admin']), async (req, res, next) => {
  try {
    if (!isCancellationEnabled()) {
      return res.status(403).json({
        error: 'BACKUP_CANCELLATION_DISABLED',
        message: 'Backup cancellation is disabled by configuration.',
      })
    }

    const backupId = req.params.id
    const entry = activeBackupControllers.get(backupId)

    if (entry) {
      if (entry.finalizing) {
        const current = await store.getBackupById(backupId)
        return res.status(409).json({
          error: 'BACKUP_ALREADY_COMPLETING',
          message: 'Backup is already finalizing completion and cannot be cancelled.',
          backup: current,
        })
      }

      if (!entry.cancelled) {
        entry.cancelled = true
        entry.controller.abort()
      }

      if (entry.promise) {
        await entry.promise
      }

      const finalRecord = await store.getBackupById(backupId)
      return res.status(200).json({
        message: 'Backup cancelled.',
        backup: finalRecord,
      })
    }

    const existing = await store.getBackupById(backupId)
    if (!existing) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'Backup record not found.',
      })
    }

    if (existing.status === 'completed') {
      return res.status(409).json({
        error: 'BACKUP_ALREADY_COMPLETED',
        message: 'Completed backups cannot be cancelled.',
        backup: existing,
      })
    }

    return res.status(409).json({
      error: 'BACKUP_NOT_ACTIVE',
      message: `Backup is not actively running (current status: ${existing.status}).`,
      backup: existing,
    })
  } catch (err) {
    next(err)
  }
})

// DELETE /api/backups/:id — delete backup record & local/S3 backup artifacts
router.delete('/:id', authorize(['admin']), async (req, res, next) => {
  try {
    const existing = await store.getBackupById(req.params.id)
    if (!existing) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'Backup record not found.',
      })
    }

    if (existing.storageProvider === 'aws-s3') {
      await s3Service.deleteBackupFromS3(existing.id)
    } else {
      await localStore.deleteLocalSnapshot(existing.id)
    }

    await store.removeBackup(existing.id)

    await logService.recordActivity({
      type: 'backup',
      level: 'medium',
      action: 'backup_deleted',
      message: `Deleted backup "${existing.name}".`,
      resource: existing.id,
      user: req.user?.id || 'admin',
    })

    res.json({
      message: `Deleted backup ${existing.name}`,
      id: existing.id,
    })
  } catch (err) {
    next(err)
  }
})

  return router
}

export default createBackupRouter()
