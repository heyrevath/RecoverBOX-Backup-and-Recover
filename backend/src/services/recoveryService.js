import fs from 'fs/promises'
import fsSync from 'fs'
import path from 'path'
import crypto from 'crypto'
import { performance } from 'perf_hooks'
import { Transform } from 'stream'
import { pipeline } from 'stream/promises'
import { v4 as uuidv4 } from 'uuid'
import { GetObjectCommand } from '@aws-sdk/client-s3'
import { config } from '../config/env.js'
import { metadataStore } from './metadataStore.js'
import { s3BackupService } from './aws/s3BackupService.js'
import { getS3Client } from './aws/awsClient.js'
import { activityLogService } from './activityLogService.js'

const VALID_CONFLICT_POLICIES = new Set(['skip', 'rename', 'overwrite'])
const VALID_DESTINATION_MODES = new Set(['staging', 'primary'])
const activeRecoveryOperations = new Map()

function createRestoreAbortError(message = 'Restore cancelled by administrator.') {
  const err = new Error(message)
  err.name = 'AbortError'
  err.code = 'RESTORE_CANCELLED'
  err.statusCode = 499
  return err
}

function isAbortError(err) {
  return err?.name === 'AbortError' || err?.code === 'ABORT_ERR' || err?.code === 'RESTORE_CANCELLED'
}

function throwIfAborted(abortSignal) {
  if (abortSignal?.aborted) {
    throw createRestoreAbortError()
  }
}

function roundMs(ms) {
  return Math.round(ms * 1000) / 1000
}

function logRecoveryPhase(recoveryId, phase, status, durationMs, extra = {}) {
  console.log(
    JSON.stringify({
      event: 'recovery_phase',
      recoveryId,
      phase,
      status,
      durationMs: roundMs(durationMs),
      timestamp: new Date().toISOString(),
      ...extra,
    })
  )
}

function makeSafeStagingFilename(originalName, usedNames) {
  const safeBase = path.basename(String(originalName || 'restored-file'))
  const ext = path.extname(safeBase).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 16)
  const stem =
    path
      .basename(safeBase, path.extname(safeBase))
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(0, 80) || 'file'
  let candidate = `${stem}${ext}`
  let counter = 1
  while (usedNames.has(candidate)) {
    candidate = `${stem}-${counter}${ext}`
    counter += 1
  }
  usedNames.add(candidate)
  return candidate
}

async function computeDiskFileSha256(filePath) {
  const hash = crypto.createHash('sha256')
  const stream = fsSync.createReadStream(filePath)
  for await (const chunk of stream) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

function makeSafeStoredFilename(originalName) {
  const safeBase = path.basename(String(originalName || 'restored-file'))
  const ext = path.extname(safeBase).toLowerCase().replace(/[^a-z0-9.]/g, '').slice(0, 16)
  const baseName = path
    .basename(safeBase, path.extname(safeBase))
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 80) || 'file'
  return `${uuidv4()}-${baseName}${ext}`
}

function assertInsideDir(dirPath, targetPath) {
  const resolvedDir = path.resolve(dirPath)
  const resolvedTarget = path.resolve(targetPath)
  if (!resolvedTarget.startsWith(`${resolvedDir}${path.sep}`)) {
    const err = new Error('Resolved recovery path escapes the configured recovery directory.')
    err.statusCode = 400
    err.code = 'INVALID_RECOVERY_PATH'
    throw err
  }
  return resolvedTarget
}

async function safeUnlink(filePath) {
  if (!filePath) return
  try {
    await fs.unlink(filePath)
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.warn(`[Recovery Cleanup] Failed to remove file ${filePath}:`, err.message)
    }
  }
}

async function getAvailableDiskBytes(dirPath) {
  await fs.mkdir(dirPath, { recursive: true })
  const stats = await fs.statfs(dirPath)
  return Number(stats.bavail) * Number(stats.bsize)
}

async function streamS3ObjectToTempFile(s3, bucket, key, tmpPath, { abortSignal } = {}) {
  throwIfAborted(abortSignal)
  const cmd = new GetObjectCommand({
    Bucket: bucket,
    Key: key,
  })
  const res = abortSignal ? await s3.send(cmd, { abortSignal }) : await s3.send(cmd)

  if (res.ServerSideEncryption !== 'AES256') {
    if (res.Body && typeof res.Body.destroy === 'function') {
      res.Body.destroy()
    }
    const err = new Error(
      `Backup object "${key}" is not encrypted with AES256 (found: ${res.ServerSideEncryption || 'none'}).`
    )
    err.statusCode = 422
    err.code = 'OBJECT_ENCRYPTION_INVALID'
    throw err
  }

  const hash = crypto.createHash('sha256')
  let byteCount = 0

  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      hash.update(buf)
      byteCount += buf.length
      callback(null, buf)
    },
  })

  if (abortSignal) {
    await pipeline(res.Body, meter, fsSync.createWriteStream(tmpPath), { signal: abortSignal })
  } else {
    await pipeline(res.Body, meter, fsSync.createWriteStream(tmpPath))
  }

  return {
    sha256: hash.digest('hex'),
    byteCount,
  }
}

function findConflict(entry, existingFiles) {
  return (
    existingFiles.find(
      (f) =>
        (entry.id && f.id === entry.id) ||
        (entry.originalName && (f.originalName === entry.originalName || f.name === entry.originalName))
    ) || null
  )
}

async function cleanOrphanedTempFiles(dirPath) {
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isFile() && entry.name.startsWith('.restore-') && entry.name.endsWith('.tmp')) {
        await safeUnlink(path.join(dirPath, entry.name))
      }
    }
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.warn(`[Recovery Startup] Failed to scan ${dirPath} for temp files:`, err.message)
    }
  }
}

export const recoveryService = {
  async reconcileInterruptedJobs() {
    const interruptedCount = await metadataStore.markInterruptedRecoveryJobs()
    if (interruptedCount > 0) {
      await activityLogService.recordActivity({
        type: 'recovery',
        level: 'medium',
        action: 'recovery_interrupted',
        message: `Marked ${interruptedCount} in-progress recovery job(s) as interrupted after backend restart.`,
        resource: 'recovery-service',
        user: 'system',
      })
    }
    await cleanOrphanedTempFiles(config.recoveryDir)
    await cleanOrphanedTempFiles(config.recoveryStagingDir)
    if (path.resolve(config.uploadDir) !== path.resolve(config.recoveryDir)) {
      await cleanOrphanedTempFiles(config.uploadDir)
    }
    return { interruptedCount }
  },

  async discoverBackups() {
    const localBackups = await metadataStore.listBackups()
    const localById = new Map(localBackups.map((b) => [b.id, b]))

    let s3Backups = []
    if (s3BackupService.isConfigured()) {
      s3Backups = await s3BackupService.listS3Backups()
    }

    const merged = []
    const seenIds = new Set()

    for (const s3Bkp of s3Backups) {
      const localMatch = localById.get(s3Bkp.id)
      seenIds.add(s3Bkp.id)
      merged.push({
        ...s3Bkp,
        verificationStatus: localMatch?.verificationStatus || 'unverified',
        lastVerifiedAt: localMatch?.lastVerifiedAt || null,
        verificationSummary: localMatch?.verificationSummary || null,
      })
    }

    for (const localBkp of localBackups) {
      if (seenIds.has(localBkp.id)) continue
      if (localBkp.storageProvider === 'aws-s3') {
        merged.push({
          ...localBkp,
          verificationStatus: localBkp.verificationStatus || 'unverified',
        })
      }
    }

    merged.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())
    return merged
  },

  async previewBackup(backupId, { destinationMode = 'staging' } = {}) {
    const mode = VALID_DESTINATION_MODES.has(destinationMode) ? destinationMode : 'staging'
    const { backupId: safeId, manifestKey, manifest } = await s3BackupService.validateManifestForRecovery(backupId)
    const previewTargetDir = mode === 'staging' ? config.recoveryStagingDir : config.recoveryDir
    const [existingFiles, localBackup, diskAvailableBytes] = await Promise.all([
      metadataStore.listFiles(),
      metadataStore.getBackupById(safeId),
      getAvailableDiskBytes(previewTargetDir),
    ])

    const files = manifest.files.map((entry) => {
      const conflict = mode === 'primary' ? findConflict(entry, existingFiles) : null
      return {
        id: entry.id,
        originalName: entry.originalName,
        size: Number(entry.size) || 0,
        mimeType: entry.mimeType || 'application/octet-stream',
        sha256: entry.sha256 || null,
        conflict: Boolean(conflict),
        conflictingFileId: conflict?.id || null,
      }
    })

    const conflictCount = files.filter((f) => f.conflict).length
    const totalBytes = Number(manifest.totalBytes) || files.reduce((s, f) => s + f.size, 0)

    return {
      backupId: safeId,
      manifestKey,
      destinationMode: mode,
      targetDir: mode === 'staging' ? `${config.recoveryStagingDir}/<recoveryId>` : config.recoveryDir,
      verificationStatus: localBackup?.verificationStatus || 'unverified',
      lastVerifiedAt: localBackup?.lastVerifiedAt || null,
      manifestSummary: {
        name: manifest.name || safeId,
        type: manifest.type || 'snapshot',
        createdAt: manifest.createdAt || null,
        completedAt: manifest.completedAt || null,
        fileCount: manifest.files.length,
        totalBytes,
        encryption: manifest.encryption || null,
        checksumAlgorithm: manifest.checksumAlgorithm || null,
      },
      files,
      conflictCount,
      totalBytes,
      diskAvailableBytes,
      sufficientDiskSpace: diskAvailableBytes >= totalBytes,
    }
  },

  async initiateRestore(backupId, options = {}) {
    const {
      conflictPolicy = 'skip',
      confirmOverwrite = false,
      allowUnverified = false,
      destinationMode = 'staging',
      initiatedBy = 'admin',
    } = options

    if (!VALID_DESTINATION_MODES.has(destinationMode)) {
      const err = new Error(`Invalid destinationMode "${destinationMode}". Allowed: staging, primary.`)
      err.statusCode = 400
      err.code = 'INVALID_DESTINATION_MODE'
      throw err
    }

    if (!VALID_CONFLICT_POLICIES.has(conflictPolicy)) {
      const err = new Error(`Invalid conflictPolicy "${conflictPolicy}". Allowed: skip, rename, overwrite.`)
      err.statusCode = 400
      err.code = 'INVALID_CONFLICT_POLICY'
      throw err
    }

    if (destinationMode === 'primary' && conflictPolicy === 'overwrite' && confirmOverwrite !== true) {
      const err = new Error('Overwrite policy requires explicit administrator confirmation (confirmOverwrite: true).')
      err.statusCode = 400
      err.code = 'OVERWRITE_CONFIRMATION_REQUIRED'
      throw err
    }

    const manifestStartedAt = new Date().toISOString()
    const manifestStartPerf = performance.now()
    const { backupId: safeId, manifest } = await s3BackupService.validateManifestForRecovery(backupId)
    const manifestDurationMs = roundMs(performance.now() - manifestStartPerf)
    const manifestCompletedAt = new Date().toISOString()
    const manifestTiming = {
      startedAt: manifestStartedAt,
      completedAt: manifestCompletedAt,
      durationMs: manifestDurationMs,
      status: 'completed',
    }
    const localBackup = await metadataStore.getBackupById(safeId)

    if (localBackup?.status === 'failed' || localBackup?.verificationStatus === 'failed') {
      if (!allowUnverified) {
        const err = new Error('Cannot restore from a failed backup unless allowUnverified is explicitly set to true.')
        err.statusCode = 409
        err.code = 'BACKUP_FAILED_VERIFICATION'
        throw err
      }
    } else if (localBackup?.verificationStatus !== 'verified' && !allowUnverified) {
      const err = new Error('Backup is unverified. Verify the backup first or pass allowUnverified: true.')
      err.statusCode = 409
      err.code = 'BACKUP_UNVERIFIED'
      throw err
    }

    const recoveryId = `rcv-${uuidv4().slice(0, 8)}`
    const targetDir =
      destinationMode === 'staging'
        ? path.join(config.recoveryStagingDir, recoveryId)
        : config.recoveryDir

    const totalBytes = Number(manifest.totalBytes) || manifest.files.reduce((s, f) => s + (Number(f.size) || 0), 0)
    const diskAvailableBytes = await getAvailableDiskBytes(
      destinationMode === 'staging' ? config.recoveryStagingDir : config.recoveryDir
    )

    if (diskAvailableBytes < totalBytes) {
      const err = new Error(
        `Insufficient disk space in recovery target (${diskAvailableBytes} bytes available, ${totalBytes} bytes required).`
      )
      err.statusCode = 507
      err.code = 'INSUFFICIENT_DISK_SPACE'
      throw err
    }

    const initialJob = await metadataStore.addRecoveryJob({
      id: recoveryId,
      backupId: safeId,
      backupName: manifest.name || localBackup?.name || safeId,
      destinationMode,
      targetDir,
      conflictPolicy: destinationMode === 'staging' ? 'isolate' : conflictPolicy,
      status: 'in-progress',
      progress: 0,
      startedAt: new Date().toISOString(),
      completedAt: null,
      initiatedBy,
      totalFiles: manifest.files.length,
      restoredFileCount: 0,
      skippedFileCount: 0,
      failedFileCount: 0,
      restoredBytes: 0,
      restoredFiles: [],
      skippedFiles: [],
      failedFiles: [],
      postRestoreVerification: null,
      timing: {
        manifestValidation: manifestTiming,
      },
      errors: [],
    })

    logRecoveryPhase(recoveryId, 'manifestValidation', 'completed', manifestDurationMs, {
      backupId: safeId,
      destinationMode,
    })

    await activityLogService.recordActivity({
      type: 'recovery',
      level: 'info',
      action: 'recovery_initiated',
      message: `Initiated S3 restoration from backup "${safeId}" (${destinationMode} -> ${targetDir}).`,
      resource: recoveryId,
      user: initiatedBy,
    })

    const controller = new AbortController()
    const operationEntry = {
      recoveryId,
      controller,
      finalizing: false,
      cancelled: false,
      completionPromise: null,
    }
    activeRecoveryOperations.set(recoveryId, operationEntry)

    let resolveCompletion
    operationEntry.completionPromise = new Promise((resolve) => {
      resolveCompletion = resolve
    })

    setImmediate(() => {
      this.executeRestore(recoveryId, manifest, {
        targetDir,
        destinationMode,
        conflictPolicy,
        allowUnverified,
        manifestTiming,
        abortSignal: controller.signal,
        operationEntry,
      })
        .catch((err) => {
          console.error(`[Recovery ${recoveryId}] Unhandled execution error:`, err)
        })
        .finally(() => {
          activeRecoveryOperations.delete(recoveryId)
          resolveCompletion()
        })
    })

    return initialJob
  },

  async cancelRestore(recoveryId, { initiatedBy = 'admin' } = {}) {
    const operationEntry = activeRecoveryOperations.get(recoveryId)
    if (!operationEntry) {
      const existing = await metadataStore.getRecoveryJobById(recoveryId)
      if (!existing) {
        const err = new Error(`Recovery job "${recoveryId}" not found.`)
        err.statusCode = 404
        err.code = 'RECOVERY_NOT_FOUND'
        throw err
      }
      if (existing.status === 'completed') {
        const err = new Error(`Recovery job "${recoveryId}" has already completed and cannot be cancelled.`)
        err.statusCode = 409
        err.code = 'RECOVERY_ALREADY_COMPLETED'
        throw err
      }
      const err = new Error(`Recovery job "${recoveryId}" is not active (status: ${existing.status}).`)
      err.statusCode = 409
      err.code = 'RECOVERY_NOT_ACTIVE'
      throw err
    }

    if (operationEntry.finalizing) {
      const err = new Error(`Recovery job "${recoveryId}" has already entered finalization and cannot be cancelled.`)
      err.statusCode = 409
      err.code = 'RECOVERY_FINALIZING'
      throw err
    }

    operationEntry.cancelled = true
    operationEntry.controller.abort(createRestoreAbortError())

    if (operationEntry.completionPromise) {
      await operationEntry.completionPromise
    }

    const updatedJob = await metadataStore.getRecoveryJobById(recoveryId)
    await activityLogService.recordActivity({
      type: 'recovery',
      level: 'medium',
      action: 'recovery_cancel_requested',
      message: `Administrator requested cancellation for recovery "${recoveryId}".`,
      resource: recoveryId,
      user: initiatedBy,
    })

    return updatedJob
  },

  getActiveRecoveryIds() {
    return Array.from(activeRecoveryOperations.keys())
  },

  async executeRestore(
    recoveryId,
    manifest,
    {
      targetDir,
      destinationMode = 'staging',
      conflictPolicy,
      allowUnverified,
      manifestTiming = null,
      abortSignal = null,
      operationEntry = null,
    }
  ) {
    const overallStartedAt = new Date().toISOString()
    const overallStartPerf = performance.now()
    const timing = {
      manifestValidation: manifestTiming || null,
      documentDownload: { startedAt: null, completedAt: null, durationMs: 0, status: 'skipped', fileCount: 0, totalBytes: 0 },
      documentWrite: { startedAt: null, completedAt: null, durationMs: 0, status: 'skipped', fileCount: 0 },
      postRestoreVerification: { startedAt: null, completedAt: null, durationMs: 0, status: 'skipped' },
      metadataDownload: { startedAt: null, completedAt: null, durationMs: 0, status: 'skipped', fileCount: 0 },
      metadataRestore: { startedAt: null, completedAt: null, durationMs: 0, status: 'skipped' },
      overall: { startedAt: overallStartedAt, completedAt: null, durationMs: 0, totalWithManifestValidationMs: null, status: 'in-progress', failedPhase: null },
    }
    let activePhase = 'documentDownload'
    let activePhaseStartPerf = overallStartPerf

    const s3 = getS3Client()
    const bucket = config.aws.s3Bucket
    const existingFiles = destinationMode === 'primary' ? await metadataStore.listFiles() : []
    const preRestoreFileCount = existingFiles.length
    const wasFreshPrimaryInstance = destinationMode === 'primary' && preRestoreFileCount === 0
    const usedStagingNames = new Set()

    const restoredFiles = []
    const skippedFiles = []
    const failedFiles = []
    const errors = []
    let restoredBytes = 0

    try {
      await fs.mkdir(targetDir, { recursive: true })
      const entries = manifest.files || []
      let downloadAccumMs = 0
      let writeAccumMs = 0
      let downloadFailedCount = 0
      let writeFailedCount = 0

      for (let i = 0; i < entries.length; i += 1) {
        throwIfAborted(abortSignal)
        const entry = entries[i]
        const conflict = destinationMode === 'primary' ? findConflict(entry, existingFiles) : null

        if (conflict && conflictPolicy === 'skip') {
          skippedFiles.push({
            fileId: entry.id || null,
            originalName: entry.originalName,
            reason: 'Skipped due to existing file conflict',
          })
          const pct = entries.length > 0 ? Math.round(((i + 1) / entries.length) * 100) : 100
          await metadataStore.updateRecoveryJob(recoveryId, {
            progress: pct,
            skippedFileCount: skippedFiles.length,
            skippedFiles,
          })
          continue
        }

        const safeStoredFilename =
          destinationMode === 'staging'
            ? makeSafeStagingFilename(entry.originalName, usedStagingNames)
            : makeSafeStoredFilename(entry.originalName)
        const finalPath = assertInsideDir(targetDir, path.join(targetDir, safeStoredFilename))
        const tmpPath = assertInsideDir(targetDir, path.join(targetDir, `.restore-${recoveryId}-${uuidv4()}.tmp`))

        let movedToFinal = false
        let inWritePhase = false
        activePhase = 'documentDownload'
        activePhaseStartPerf = performance.now()
        if (!timing.documentDownload.startedAt) {
          timing.documentDownload.startedAt = new Date().toISOString()
        }
        try {
          const dlStartPerf = activePhaseStartPerf
          const { sha256, byteCount } = await streamS3ObjectToTempFile(s3, bucket, entry.key, tmpPath, { abortSignal })
          throwIfAborted(abortSignal)
          downloadAccumMs += performance.now() - dlStartPerf
          timing.documentDownload.completedAt = new Date().toISOString()
          timing.documentDownload.durationMs = roundMs(downloadAccumMs)
          timing.documentDownload.fileCount += 1
          timing.documentDownload.totalBytes += byteCount

          const expectedSize = typeof entry.size === 'number' ? entry.size : Number(entry.size)
          if (Number.isFinite(expectedSize) && byteCount !== expectedSize) {
            throw new Error(`Size mismatch for "${entry.originalName}": expected ${expectedSize}, got ${byteCount}.`)
          }

          if (entry.sha256) {
            if (sha256 !== entry.sha256) {
              throw new Error(`SHA-256 mismatch for "${entry.originalName}": expected ${entry.sha256}, got ${sha256}.`)
            }
          } else if (!allowUnverified) {
            throw new Error(`Missing SHA-256 checksum in manifest for "${entry.originalName}".`)
          }

          inWritePhase = true
          activePhase = 'documentWrite'
          activePhaseStartPerf = performance.now()
          if (!timing.documentWrite.startedAt) {
            timing.documentWrite.startedAt = new Date().toISOString()
          }
          const wrStartPerf = activePhaseStartPerf
          throwIfAborted(abortSignal)
          await fs.rename(tmpPath, finalPath)
          movedToFinal = true

          if (destinationMode === 'staging') {
            restoredFiles.push({
              id: entry.id || uuidv4(),
              originalName: entry.originalName,
              storedFilename: safeStoredFilename,
              restoredPath: finalPath,
              size: byteCount,
              sha256,
              action: 'staged',
            })
          } else {
            const ext = path.extname(entry.originalName || '').replace('.', '').toLowerCase() || 'unknown'
            const now = new Date().toISOString()

            if (conflict && conflictPolicy === 'overwrite') {
              const oldStoredFilename = conflict.storedFilename
              try {
                const updated = await metadataStore.updateFile(conflict.id, {
                  name: entry.originalName,
                  originalName: entry.originalName,
                  storedFilename: safeStoredFilename,
                  s3Bucket: null,
                  s3Key: null,
                  size: byteCount,
                  type: ext,
                  mimeType: entry.mimeType || conflict.mimeType || 'application/octet-stream',
                  path: '/srv/app-data',
                  storageProvider: 'local',
                  restoredAt: now,
                  restoredFromBackupId: manifest.backupId,
                })
                if (!updated) {
                  throw new Error(`Failed to update metadata for overwritten file "${conflict.id}".`)
                }
                if (oldStoredFilename && oldStoredFilename !== safeStoredFilename) {
                  await safeUnlink(assertInsideDir(targetDir, path.join(targetDir, path.basename(oldStoredFilename))))
                }
                restoredFiles.push({
                  id: conflict.id,
                  originalName: entry.originalName,
                  storedFilename: safeStoredFilename,
                  restoredPath: finalPath,
                  size: byteCount,
                  sha256,
                  action: 'overwritten',
                })
              } catch (metaErr) {
                await safeUnlink(finalPath)
                throw metaErr
              }
            } else {
              const idCollision = entry.id && existingFiles.some((f) => f.id === entry.id)
              const newId = conflictPolicy === 'rename' || idCollision || !entry.id ? uuidv4() : entry.id
              const record = {
                id: newId,
                name: entry.originalName,
                originalName: entry.originalName,
                storedFilename: safeStoredFilename,
                s3Bucket: null,
                s3Key: null,
                size: byteCount,
                type: ext,
                mimeType: entry.mimeType || 'application/octet-stream',
                path: '/srv/app-data',
                storageProvider: 'local',
                uploadedAt: entry.uploadedAt || now,
                restoredAt: now,
                restoredFromBackupId: manifest.backupId,
              }
              try {
                await metadataStore.addFile(record)
                existingFiles.unshift(record)
                restoredFiles.push({
                  id: newId,
                  originalName: entry.originalName,
                  storedFilename: safeStoredFilename,
                  restoredPath: finalPath,
                  size: byteCount,
                  sha256,
                  action: conflict ? 'renamed' : 'restored',
                })
              } catch (metaErr) {
                await safeUnlink(finalPath)
                throw metaErr
              }
            }
          }

          writeAccumMs += performance.now() - activePhaseStartPerf
          timing.documentWrite.completedAt = new Date().toISOString()
          timing.documentWrite.durationMs = roundMs(writeAccumMs)
          timing.documentWrite.fileCount += 1

          restoredBytes += byteCount
        } catch (fileErr) {
          if (inWritePhase) {
            writeAccumMs += performance.now() - activePhaseStartPerf
            timing.documentWrite.completedAt = new Date().toISOString()
            timing.documentWrite.durationMs = roundMs(writeAccumMs)
            writeFailedCount += 1
            if (!timing.overall.failedPhase) timing.overall.failedPhase = 'documentWrite'
          } else {
            downloadAccumMs += performance.now() - activePhaseStartPerf
            timing.documentDownload.completedAt = new Date().toISOString()
            timing.documentDownload.durationMs = roundMs(downloadAccumMs)
            downloadFailedCount += 1
            if (!timing.overall.failedPhase) timing.overall.failedPhase = 'documentDownload'
          }
          if (!movedToFinal) {
            await safeUnlink(tmpPath)
          }
          if (isAbortError(fileErr) || abortSignal?.aborted || operationEntry?.cancelled) {
            throw isAbortError(fileErr) ? fileErr : createRestoreAbortError()
          }
          const msg = fileErr?.message || `Failed to restore "${entry.originalName}".`
          failedFiles.push({
            fileId: entry.id || null,
            originalName: entry.originalName,
            key: entry.key,
            error: msg,
          })
          errors.push(msg)
        } finally {
          await safeUnlink(tmpPath)
        }

        const pct = entries.length > 0 ? Math.round(((i + 1) / entries.length) * 100) : 100
        await metadataStore.updateRecoveryJob(recoveryId, {
          progress: pct,
          restoredFileCount: restoredFiles.length,
          skippedFileCount: skippedFiles.length,
          failedFileCount: failedFiles.length,
          restoredBytes,
          restoredFiles,
          skippedFiles,
          failedFiles,
          errors,
        })
      }

      if (timing.documentDownload.startedAt) {
        timing.documentDownload.status =
          downloadFailedCount === 0 ? 'completed' : timing.documentDownload.fileCount > 0 ? 'partial' : 'failed'
        logRecoveryPhase(recoveryId, 'documentDownload', timing.documentDownload.status, timing.documentDownload.durationMs, {
          fileCount: timing.documentDownload.fileCount,
          totalBytes: timing.documentDownload.totalBytes,
        })
      }
      if (timing.documentWrite.startedAt) {
        timing.documentWrite.status =
          writeFailedCount === 0 ? 'completed' : timing.documentWrite.fileCount > 0 ? 'partial' : 'failed'
        logRecoveryPhase(recoveryId, 'documentWrite', timing.documentWrite.status, timing.documentWrite.durationMs, {
          fileCount: timing.documentWrite.fileCount,
        })
      }

      throwIfAborted(abortSignal)

      // Post-restoration integrity verification on disk
      activePhase = 'postRestoreVerification'
      activePhaseStartPerf = performance.now()
      timing.postRestoreVerification.startedAt = new Date().toISOString()
      const missingFiles = []
      const mismatchedFiles = []
      let verifiedFileCount = 0

      for (const rf of restoredFiles) {
        const diskPath = assertInsideDir(targetDir, path.join(targetDir, rf.storedFilename))
        const manifestEntry = entries.find((e) => e.id === rf.id || e.originalName === rf.originalName)
        try {
          const stat = await fs.stat(diskPath)
          if (manifestEntry && Number.isFinite(Number(manifestEntry.size)) && stat.size !== Number(manifestEntry.size)) {
            mismatchedFiles.push({ originalName: rf.originalName, reason: 'size_mismatch' })
            continue
          }
          if (manifestEntry?.sha256) {
            const diskSha = await computeDiskFileSha256(diskPath)
            if (diskSha !== manifestEntry.sha256) {
              mismatchedFiles.push({ originalName: rf.originalName, reason: 'sha256_mismatch' })
              continue
            }
          }
          verifiedFileCount += 1
        } catch {
          missingFiles.push({ originalName: rf.originalName, reason: 'missing_on_disk' })
        }
      }

      const expectedPostVerifyCount = destinationMode === 'staging' ? entries.length : restoredFiles.length
      const postVerified =
        failedFiles.length === 0 &&
        missingFiles.length === 0 &&
        mismatchedFiles.length === 0 &&
        verifiedFileCount === expectedPostVerifyCount

      const postVerifyVerifiedAt = new Date().toISOString()
      timing.postRestoreVerification.completedAt = postVerifyVerifiedAt
      timing.postRestoreVerification.durationMs = roundMs(performance.now() - activePhaseStartPerf)
      timing.postRestoreVerification.status = postVerified ? 'completed' : 'failed'
      if (!postVerified && !timing.overall.failedPhase) {
        timing.overall.failedPhase = 'postRestoreVerification'
      }
      logRecoveryPhase(
        recoveryId,
        'postRestoreVerification',
        timing.postRestoreVerification.status,
        timing.postRestoreVerification.durationMs,
        { verifiedFileCount, expectedFileCount: expectedPostVerifyCount }
      )

      const postRestoreVerification = {
        verified: postVerified,
        expectedFileCount: expectedPostVerifyCount,
        verifiedFileCount,
        missingFiles,
        mismatchedFiles,
        verifiedAt: postVerifyVerifiedAt,
      }

      const finalStatus =
        postVerified && failedFiles.length === 0
          ? 'completed'
          : restoredFiles.length > 0 || skippedFiles.length > 0
            ? 'partial'
            : 'failed'

      let metadataRestored = { restored: false, reason: 'not_applicable', restoredFiles: [] }
      if (
        wasFreshPrimaryInstance &&
        finalStatus === 'completed' &&
        Array.isArray(manifest?.metadata?.files) &&
        manifest.metadata.files.length > 0
      ) {
        const ALLOWED_METADATA_FILENAMES = new Set([
          'files.json',
          'backups.json',
          'recovery.json',
          'activity-logs.json',
        ])
        activePhase = 'metadataDownload'
        activePhaseStartPerf = performance.now()
        timing.metadataDownload.startedAt = new Date().toISOString()
        let inMetaRestorePhase = false
        try {
          const snapshotByFilename = Object.create(null)
          for (const metaEntry of manifest.metadata.files) {
            const metaFilename = metaEntry?.filename
            if (typeof metaFilename !== 'string' || !ALLOWED_METADATA_FILENAMES.has(metaFilename)) {
              throw new Error(`Unexpected metadata filename "${String(metaFilename || '')}".`)
            }
            const metaCmd = new GetObjectCommand({
              Bucket: bucket,
              Key: metaEntry.key,
            })
            const objRes = abortSignal
              ? await s3.send(metaCmd, { abortSignal })
              : await s3.send(metaCmd)
            if (objRes.ServerSideEncryption !== 'AES256') {
              throw new Error(
                `Metadata object "${metaFilename}" is not encrypted with AES256 (found: ${objRes.ServerSideEncryption || 'none'}).`
              )
            }
            const chunks = []
            for await (const chunk of objRes.Body) {
              chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
            }
            const buf = Buffer.concat(chunks)
            if (Number.isFinite(Number(metaEntry.size)) && buf.length !== Number(metaEntry.size)) {
              throw new Error(`Metadata size mismatch for "${metaFilename}".`)
            }
            if (!metaEntry.sha256) {
              throw new Error(`Missing SHA-256 checksum in manifest for metadata "${metaFilename}".`)
            }
            const actualHash = crypto.createHash('sha256').update(buf).digest('hex')
            if (actualHash !== metaEntry.sha256) {
              throw new Error(`Metadata SHA-256 mismatch for "${metaFilename}".`)
            }
            snapshotByFilename[metaFilename] = buf
            timing.metadataDownload.fileCount += 1
          }
          timing.metadataDownload.completedAt = new Date().toISOString()
          timing.metadataDownload.durationMs = roundMs(performance.now() - activePhaseStartPerf)
          timing.metadataDownload.status = 'completed'
          logRecoveryPhase(recoveryId, 'metadataDownload', 'completed', timing.metadataDownload.durationMs, {
            fileCount: timing.metadataDownload.fileCount,
          })

          throwIfAborted(abortSignal)
          inMetaRestorePhase = true
          activePhase = 'metadataRestore'
          activePhaseStartPerf = performance.now()
          timing.metadataRestore.startedAt = new Date().toISOString()
          metadataRestored = await metadataStore.restoreMetadataSnapshotIfFresh(snapshotByFilename, {
            currentRecoveryId: recoveryId,
            preRestoreFileCount,
            allowedDiskFilenames: restoredFiles.map((rf) => rf.storedFilename).filter(Boolean),
          })
          timing.metadataRestore.completedAt = new Date().toISOString()
          timing.metadataRestore.durationMs = roundMs(performance.now() - activePhaseStartPerf)
          timing.metadataRestore.status = metadataRestored.restored ? 'completed' : 'skipped'
          if (!metadataRestored.restored && metadataRestored.reason) {
            errors.push(`Metadata restore skipped: ${metadataRestored.reason}`)
          }
          logRecoveryPhase(recoveryId, 'metadataRestore', timing.metadataRestore.status, timing.metadataRestore.durationMs, {
            restoredFiles: metadataRestored.restoredFiles,
          })
        } catch (metaRestoreErr) {
          const phaseDurationMs = roundMs(performance.now() - activePhaseStartPerf)
          const failedMetaPhase = inMetaRestorePhase ? 'metadataRestore' : 'metadataDownload'
          timing[failedMetaPhase].completedAt = new Date().toISOString()
          timing[failedMetaPhase].durationMs = phaseDurationMs
          timing[failedMetaPhase].status = 'failed'
          if (!timing.overall.failedPhase) timing.overall.failedPhase = failedMetaPhase
          logRecoveryPhase(recoveryId, failedMetaPhase, 'failed', phaseDurationMs, {
            error: metaRestoreErr.message,
          })
          errors.push(`Metadata restore skipped: ${metaRestoreErr.message}`)
          metadataRestored = { restored: false, reason: metaRestoreErr.message, restoredFiles: [] }
        }
      }

      if (abortSignal?.aborted || operationEntry?.cancelled) {
        throw createRestoreAbortError()
      }
      if (operationEntry) {
        operationEntry.finalizing = true
      }

      const overallCompletedAt = new Date().toISOString()
      const overallDurationMs = roundMs(performance.now() - overallStartPerf)
      timing.overall.completedAt = overallCompletedAt
      timing.overall.durationMs = overallDurationMs
      timing.overall.status = finalStatus
      timing.overall.totalWithManifestValidationMs =
        typeof timing.manifestValidation?.durationMs === 'number'
          ? roundMs(timing.manifestValidation.durationMs + overallDurationMs)
          : overallDurationMs
      logRecoveryPhase(recoveryId, 'overall', finalStatus, overallDurationMs, {
        failedPhase: timing.overall.failedPhase,
        restoredFileCount: restoredFiles.length,
        restoredBytes,
      })

      await metadataStore.updateRecoveryJob(recoveryId, {
        status: finalStatus,
        progress: 100,
        completedAt: overallCompletedAt,
        restoredFileCount: restoredFiles.length,
        skippedFileCount: skippedFiles.length,
        failedFileCount: failedFiles.length,
        restoredBytes,
        restoredFiles,
        skippedFiles,
        failedFiles,
        postRestoreVerification,
        metadataRestored,
        timing,
        errors,
      })

      await activityLogService.recordActivity({
        type: 'recovery',
        level: finalStatus === 'completed' ? 'info' : finalStatus === 'partial' ? 'medium' : 'high',
        action: `recovery_${finalStatus}`,
        message: `Recovery "${recoveryId}" finished (${finalStatus}, verified=${postVerified}): ${restoredFiles.length} restored, ${skippedFiles.length} skipped, ${failedFiles.length} failed.`,
        resource: recoveryId,
        user: 'system',
      })
    } catch (fatalErr) {
      const wasCancelled =
        isAbortError(fatalErr) || Boolean(abortSignal?.aborted) || Boolean(operationEntry?.cancelled)
      const fatalNow = new Date().toISOString()
      const activeDurationMs = roundMs(performance.now() - activePhaseStartPerf)
      if (timing[activePhase]) {
        timing[activePhase].completedAt = fatalNow
        timing[activePhase].durationMs = activeDurationMs
        timing[activePhase].status = wasCancelled ? 'interrupted' : 'failed'
      }
      const overallDurationMs = roundMs(performance.now() - overallStartPerf)
      const fatalStatus = wasCancelled ? 'interrupted' : restoredFiles.length > 0 ? 'partial' : 'failed'
      timing.overall.completedAt = fatalNow
      timing.overall.durationMs = overallDurationMs
      timing.overall.status = fatalStatus
      timing.overall.failedPhase = activePhase
      timing.overall.totalWithManifestValidationMs =
        typeof timing.manifestValidation?.durationMs === 'number'
          ? roundMs(timing.manifestValidation.durationMs + overallDurationMs)
          : overallDurationMs
      logRecoveryPhase(recoveryId, activePhase, timing[activePhase]?.status || 'failed', activeDurationMs, {
        fatal: !wasCancelled,
        cancelled: wasCancelled,
        error: fatalErr?.message || 'Fatal recovery execution error.',
      })
      logRecoveryPhase(recoveryId, 'overall', fatalStatus, overallDurationMs, {
        failedPhase: activePhase,
        fatal: !wasCancelled,
        cancelled: wasCancelled,
      })

      errors.push(wasCancelled ? 'Restore cancelled by administrator.' : fatalErr?.message || 'Fatal recovery execution error.')
      await metadataStore.updateRecoveryJob(recoveryId, {
        status: fatalStatus,
        completedAt: fatalNow,
        restoredFileCount: restoredFiles.length,
        skippedFileCount: skippedFiles.length,
        failedFileCount: failedFiles.length,
        restoredBytes,
        restoredFiles,
        skippedFiles,
        failedFiles,
        timing,
        errors,
      })

      if (wasCancelled) {
        await activityLogService.recordActivity({
          type: 'recovery',
          level: 'medium',
          action: 'recovery_interrupted',
          message: `Recovery "${recoveryId}" was cancelled (${restoredFiles.length} file(s) already staged/restored before interruption).`,
          resource: recoveryId,
          user: 'system',
        })
      }
    }
  },
}
