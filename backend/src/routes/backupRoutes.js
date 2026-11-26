import { Router } from 'express'
import { v4 as uuidv4 } from 'uuid'
import { authorize } from '../middleware/auth.js'
import { mutationLimiter } from '../middleware/rateLimiter.js'
import { config } from '../config/env.js'
import { metadataStore } from '../services/metadataStore.js'
import { localStorageService } from '../services/localStorageService.js'
import { s3BackupService } from '../services/aws/s3BackupService.js'
import { activityLogService } from '../services/activityLogService.js'

const router = Router()

const VALID_TYPES = new Set(['snapshot', 'full', 'incremental'])

// GET /api/backups — list persistent backup history (or live S3 backups with ?source=s3)
router.get('/', async (req, res, next) => {
  try {
    if (req.query.source === 's3') {
      const backups = await s3BackupService.listS3Backups()
      return res.json({ backups, source: 's3' })
    }

    const backups = await metadataStore.listBackups()
    res.json({ backups })
  } catch (err) {
    next(err)
  }
})

// GET /api/backups/:id — get single backup details (optionally fetch live S3 manifest)
router.get('/:id', async (req, res, next) => {
  try {
    if (req.query.source === 's3') {
      const s3Meta = await s3BackupService.getS3BackupMetadata(req.params.id)
      return res.json({ backup: s3Meta.manifest || s3Meta, s3Metadata: s3Meta })
    }

    const backup = await metadataStore.getBackupById(req.params.id)
    if (!backup) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'Backup record not found.',
      })
    }

    if (req.query.includeManifest === 'true' && backup.storageProvider === 'aws-s3') {
      const s3Meta = await s3BackupService.getS3BackupMetadata(backup.id)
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

    const backupId = `bkp-${uuidv4().slice(0, 8)}`
    const backupName =
      typeof name === 'string' && name.trim()
        ? name.trim().slice(0, 120)
        : `backup-${source}-${new Date().toISOString().slice(0, 10)}`

    const files = await metadataStore.listFiles()

    if (target === 's3') {
      // Fail fast with real AWS error if not configured, credentials missing, or bucket inaccessible
      await s3BackupService.verifyBucketAccess()

      const createdAt = new Date().toISOString()
      const initialRecord = await metadataStore.addBackup({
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
        createdAt,
        retentionDays: parsedRetention,
      })

      await activityLogService.recordActivity({
        type: 'backup',
        level: 'info',
        action: 'backup_initiated',
        message: `Initiated S3 backup "${backupName}" (${files.length} file(s)).`,
        resource: backupId,
        user: req.user?.id || 'admin',
      })

      // Run multipart S3 upload asynchronously while updating persistent status/progress
      setImmediate(async () => {
        try {
          const s3Result = await s3BackupService.uploadFilesToS3(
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
              await metadataStore.updateBackup(backupId, { progress })
            }
          )

          await metadataStore.updateBackup(backupId, {
            status: 'completed',
            progress: 100,
            size: Number((s3Result.totalBytes / (1024 * 1024)).toFixed(2)),
            sizeBytes: s3Result.totalBytes,
            fileCount: s3Result.fileCount,
            s3Bucket: s3Result.bucket,
            s3Prefix: s3Result.prefix,
            manifestKey: s3Result.manifestKey,
            completedAt: new Date().toISOString(),
          })

          await activityLogService.recordActivity({
            type: 'backup',
            level: 'info',
            action: 'backup_completed',
            message: `Completed S3 backup "${backupName}" (${s3Result.fileCount} file(s), ${s3Result.totalBytes} bytes).`,
            resource: backupId,
            user: req.user?.id || 'admin',
          })
        } catch (awsErr) {
          await metadataStore.updateBackup(backupId, {
            status: 'failed',
            error: awsErr.message,
          })

          await activityLogService.recordActivity({
            type: 'backup',
            level: 'high',
            action: 'backup_failed',
            message: `S3 backup "${backupName}" failed: ${awsErr.message}`,
            resource: backupId,
            user: req.user?.id || 'admin',
          })
        }
      })

      return res.status(202).json({
        message: 'S3 backup initiated asynchronously.',
        backup: initialRecord,
      })
    }

    // Default local snapshot
    const snapshot = await localStorageService.createLocalSnapshot(backupId, files)
    const sizeMB = Number((snapshot.totalBytes / (1024 * 1024)).toFixed(2))

    const record = await metadataStore.addBackup({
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

    await activityLogService.recordActivity({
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
    const existing = await metadataStore.getBackupById(req.params.id)

    if (!existing) {
      if (!s3BackupService.isConfigured()) {
        return res.status(404).json({
          error: 'Not Found',
          message: 'Backup record not found.',
        })
      }

      // Support verifying backups discovered directly from S3 (e.g. replacement EC2 with empty backups.json)
      const s3Meta = await s3BackupService.getS3BackupMetadata(req.params.id)
      const verification = await s3BackupService.verifyS3Backup(req.params.id)
      const manifest = s3Meta.manifest

      const persisted = await metadataStore.addBackup({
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

      await activityLogService.recordActivity({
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
        ? await s3BackupService.verifyS3Backup(existing.id)
        : await localStorageService.verifyLocalSnapshot(existing.id)

    const updatedBackup = await metadataStore.updateBackup(existing.id, {
      verificationStatus: verification.verified ? 'verified' : 'failed',
      lastVerifiedAt: verification.verifiedAt,
      verificationSummary: {
        checkedFiles: verification.checkedFiles,
        missingCount: verification.missingKeys.length,
        mismatchedCount: verification.mismatchedKeys.length,
        errorCount: verification.errors.length,
      },
    })

    await activityLogService.recordActivity({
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

// DELETE /api/backups/:id — delete backup record & local/S3 backup artifacts
router.delete('/:id', authorize(['admin']), async (req, res, next) => {
  try {
    const existing = await metadataStore.getBackupById(req.params.id)
    if (!existing) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'Backup record not found.',
      })
    }

    if (existing.storageProvider === 'aws-s3') {
      await s3BackupService.deleteBackupFromS3(existing.id)
    } else {
      await localStorageService.deleteLocalSnapshot(existing.id)
    }

    await metadataStore.removeBackup(existing.id)

    await activityLogService.recordActivity({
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

export default router
