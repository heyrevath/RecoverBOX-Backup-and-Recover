import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import {
  PutObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  GetObjectCommand,
  DeleteObjectsCommand,
} from '@aws-sdk/client-s3'
import { Upload } from '@aws-sdk/lib-storage'
import { getS3Client } from './awsClient.js'
import { s3StorageService } from './s3StorageService.js'
import { config } from '../../config/env.js'
import { localStorageService } from '../localStorageService.js'
import { metadataStore } from '../metadataStore.js'

function createBackupAbortedError(message = 'Backup operation was cancelled.') {
  const err = new Error(message)
  err.name = 'AbortError'
  err.code = 'BACKUP_CANCELLED'
  err.statusCode = 499
  return err
}

function isAbortError(err) {
  return Boolean(
    err &&
      (err.name === 'AbortError' ||
        err.code === 'BACKUP_CANCELLED' ||
        err.code === 'ABORT_ERR')
  )
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    throw createBackupAbortedError()
  }
}

function mapAwsError(err, fallbackMessage = 'AWS S3 operation failed.') {
  const name = err?.name || ''
  const code = err?.Code || err?.code || ''
  const httpStatus = err?.$metadata?.httpStatusCode

  const mapped = new Error()

  if (
    name === 'CredentialsProviderError' ||
    name === 'InvalidAccessKeyId' ||
    name === 'SignatureDoesNotMatch' ||
    name === 'ExpiredToken' ||
    httpStatus === 401
  ) {
    mapped.message = 'AWS credentials are missing, invalid, or expired.'
    mapped.statusCode = 503
    mapped.code = name || 'AWS_CREDENTIALS_ERROR'
    return mapped
  }

  if (name === 'AccessDenied' || code === 'AccessDenied' || name === 'Forbidden' || httpStatus === 403) {
    mapped.message = `Access denied for S3 bucket "${config.aws.s3Bucket}". Check IAM permissions.`
    mapped.statusCode = 403
    mapped.code = 'AWS_ACCESS_DENIED'
    return mapped
  }

  if (name === 'NoSuchBucket' || code === 'NoSuchBucket' || name === 'NotFound' || httpStatus === 404) {
    mapped.message = `S3 bucket or object not found in region "${config.aws.region}".`
    mapped.statusCode = 404
    mapped.code = name || 'AWS_NOT_FOUND'
    return mapped
  }

  mapped.message = err?.message || fallbackMessage
  mapped.statusCode = httpStatus && httpStatus >= 400 ? httpStatus : 502
  mapped.code = name || code || 'AWS_S3_ERROR'
  return mapped
}

async function streamToString(body) {
  if (!body) return ''
  if (typeof body.transformToString === 'function') {
    return body.transformToString('utf-8')
  }
  const chunks = []
  for await (const chunk of body) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return Buffer.concat(chunks).toString('utf-8')
}

function sanitizeBackupId(backupId) {
  const safeId = path.basename(String(backupId || '').trim())
  if (!safeId || safeId === '.' || safeId === '..' || safeId.includes('/') || safeId.includes('\\')) {
    const err = new Error('Invalid backupId for S3 backup operation.')
    err.statusCode = 400
    err.code = 'INVALID_BACKUP_ID'
    throw err
  }
  return safeId
}

function getBackupPrefix(backupId) {
  return `${config.aws.s3BackupPrefix}${sanitizeBackupId(backupId)}/`
}

async function computeFileSha256(filePath) {
  const hash = crypto.createHash('sha256')
  const stream = fs.createReadStream(filePath)
  for await (const chunk of stream) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

async function computeStreamSha256(bodyStream) {
  const hash = crypto.createHash('sha256')
  for await (const chunk of bodyStream) {
    hash.update(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return hash.digest('hex')
}

function isValidBackupObjectKey(key, expectedPrefix) {
  if (typeof key !== 'string' || !key.startsWith(expectedPrefix)) return false
  if (key.length <= expectedPrefix.length) return false
  if (key.includes('..') || key.includes('\\') || key.includes('\0')) return false
  return true
}

async function cleanupUploadedKeys(s3, bucket, prefix, keys) {
  const scopedKeys = keys.filter((k) => typeof k === 'string' && k.startsWith(prefix))
  if (scopedKeys.length === 0) return 0

  let deletedCount = 0
  for (let i = 0; i < scopedKeys.length; i += 1000) {
    const batch = scopedKeys.slice(i, i + 1000).map((Key) => ({ Key }))
    try {
      await s3.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: { Objects: batch, Quiet: true },
        })
      )
      deletedCount += batch.length
    } catch (cleanupErr) {
      console.warn(`[S3 Backup Cleanup] Failed to delete partial batch under ${prefix}:`, cleanupErr.message)
    }
  }
  return deletedCount
}

export function buildUniqueObjectKey(backupId, file) {
  const safeOriginal = path
    .basename(file.originalName || file.name || 'file')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
  const safeFileId = String(file.id || Date.now()).replace(/[^a-zA-Z0-9_-]/g, '')
  return `${getBackupPrefix(backupId)}${safeFileId}-${safeOriginal}`
}

/**
 * Modular AWS S3 backup integration.
 * Uses @aws-sdk/lib-storage multipart uploads, server-side AES256 encryption,
 * and unique object keys. Never simulates successful AWS operations.
 */
export const s3BackupService = {
  isConfigured() {
    return Boolean(config.aws.backupEnabled && config.aws.s3Bucket)
  },

  ensureConfigured() {
    if (!this.isConfigured()) {
      const err = new Error(
        'AWS S3 backup is not configured. Set AWS_BACKUP_ENABLED=true and AWS_S3_BUCKET in backend .env.'
      )
      err.statusCode = 503
      err.code = 'AWS_NOT_CONFIGURED'
      throw err
    }
  },

  async verifyBucketAccess() {
    this.ensureConfigured()
    try {
      const s3 = getS3Client()
      await s3.send(new HeadBucketCommand({ Bucket: config.aws.s3Bucket }))
      return { bucket: config.aws.s3Bucket, region: config.aws.region, accessible: true }
    } catch (err) {
      throw mapAwsError(err, 'Unable to access configured S3 bucket.')
    }
  },

  async uploadFilesToS3(backupId, fileRecords, metadata = {}, onProgress = null, options = {}) {
    this.ensureConfigured()

    const abortSignal = options?.abortSignal || metadata?.abortSignal || null
    throwIfAborted(abortSignal)

    const safeBackupId = sanitizeBackupId(backupId)
    const s3 = getS3Client()
    const prefix = getBackupPrefix(safeBackupId)
    const uploadedEntries = []
    const uploadedKeys = []
    let totalBytes = 0

    // Collect both local-disk documents and S3-stored documents
    const backupTargets = []
    for (const file of fileRecords) {
      const localPath = file.storedFilename
        ? localStorageService.resolveUploadPath(file.storedFilename)
        : null

      if (localPath && fs.existsSync(localPath)) {
        backupTargets.push({ kind: 'local', file, localPath })
        continue
      }

      if (file.s3Key) {
        throwIfAborted(abortSignal)
        const sourceBucket = file.s3Bucket || config.aws.s3Bucket
        try {
          const head = await s3.send(
            new HeadObjectCommand({ Bucket: sourceBucket, Key: file.s3Key }),
            abortSignal ? { abortSignal } : undefined
          )
          backupTargets.push({
            kind: 's3',
            file,
            sourceBucket,
            sourceKey: file.s3Key,
            sourceSize: Number(file.size) || head.ContentLength || 0,
            sourceContentType: file.mimeType || head.ContentType || 'application/octet-stream',
            sourceSha256: head.Metadata?.sha256 || null,
          })
        } catch (headErr) {
          const name = headErr?.name || headErr?.Code || ''
          const httpStatus = headErr?.$metadata?.httpStatusCode
          if (name === 'NoSuchKey' || (name === 'NotFound' && httpStatus === 404)) {
            continue
          }
          throw mapAwsError(headErr, 'Failed to inspect S3 source document for backup.')
        }
      }
    }

    try {
      for (let i = 0; i < backupTargets.length; i += 1) {
        throwIfAborted(abortSignal)
        const target = backupTargets[i]
        const { file } = target
        const key = buildUniqueObjectKey(safeBackupId, file)
        let entrySize = 0
        let entrySha256 = null

        if (target.kind === 'local') {
          const sha256 = await computeFileSha256(target.localPath)
          throwIfAborted(abortSignal)
          const upload = new Upload({
            client: s3,
            params: {
              Bucket: config.aws.s3Bucket,
              Key: key,
              Body: fs.createReadStream(target.localPath),
              ContentType: file.mimeType || 'application/octet-stream',
              ServerSideEncryption: 'AES256',
              Metadata: {
                'backup-id': String(safeBackupId),
                'file-id': String(file.id),
                sha256,
                'checksum-algorithm': 'SHA-256',
              },
            },
            queueSize: 4,
            partSize: 5 * 1024 * 1024,
            leavePartsOnError: false,
          })

          const onAbort = () => {
            upload.abort().catch(() => {})
          }
          abortSignal?.addEventListener('abort', onAbort, { once: true })
          try {
            throwIfAborted(abortSignal)
            await upload.done()
          } finally {
            abortSignal?.removeEventListener('abort', onAbort)
          }
          throwIfAborted(abortSignal)
          uploadedKeys.push(key)
          entrySize = Number(file.size) || fs.statSync(target.localPath).size || 0
          entrySha256 = sha256
        } else {
          let sourceSha256 = target.sourceSha256
          if (!sourceSha256) {
            const srcObj = await s3.send(
              new GetObjectCommand({ Bucket: target.sourceBucket, Key: target.sourceKey }),
              abortSignal ? { abortSignal } : undefined
            )
            sourceSha256 = await computeStreamSha256(srcObj.Body)
          }

          throwIfAborted(abortSignal)
          const copyMetadata = {
            'backup-id': String(safeBackupId),
            'file-id': String(file.id),
            sha256: sourceSha256,
            'checksum-algorithm': 'SHA-256',
          }

          await s3StorageService.copyObject({
            sourceBucket: target.sourceBucket,
            sourceKey: target.sourceKey,
            destinationKey: key,
            metadata: copyMetadata,
            abortSignal,
          })
          throwIfAborted(abortSignal)
          uploadedKeys.push(key)
          entrySize = target.sourceSize
          entrySha256 = sourceSha256
        }

        totalBytes += entrySize
        uploadedEntries.push({
          id: file.id,
          originalName: file.originalName || file.name,
          key,
          size: entrySize,
          mimeType: file.mimeType || target.sourceContentType || 'application/octet-stream',
          sha256: entrySha256,
          checksumAlgorithm: entrySha256 ? 'SHA-256' : null,
          sourceStorageProvider: file.storageProvider || (target.kind === 's3' ? 'aws-s3' : 'local'),
          uploadedAt: file.uploadedAt || null,
        })

        if (typeof onProgress === 'function') {
          const pct = backupTargets.length > 0 ? Math.round(((i + 1) / backupTargets.length) * 90) : 90
          await onProgress({
            progress: pct,
            uploadedCount: uploadedEntries.length,
            totalCount: backupTargets.length,
          })
        }
      }

      const metadataSnapshot =
        metadata.metadataSnapshot || (await metadataStore.snapshotMetadataFiles({ excludeBackupId: safeBackupId }))
      const metadataPrefix = `${prefix}metadata/`
      const uploadedMetadataEntries = []
      let metadataTotalBytes = 0

      for (const metaFile of metadataSnapshot.files || []) {
        throwIfAborted(abortSignal)
        const safeFilename = path.basename(metaFile.filename)
        const metaKey = `${metadataPrefix}${safeFilename}`
        const bodyBuf = Buffer.isBuffer(metaFile.content)
          ? metaFile.content
          : Buffer.from(String(metaFile.content || ''), 'utf8')
        const metaSha256 =
          metaFile.sha256 || crypto.createHash('sha256').update(bodyBuf).digest('hex')

        await s3.send(
          new PutObjectCommand({
            Bucket: config.aws.s3Bucket,
            Key: metaKey,
            Body: bodyBuf,
            ContentType: 'application/json',
            ServerSideEncryption: 'AES256',
            Metadata: {
              'backup-id': String(safeBackupId),
              'metadata-file': safeFilename,
              sha256: metaSha256,
              'checksum-algorithm': 'SHA-256',
              'snapshot-timestamp': String(metaFile.snapshotTimestamp || metadataSnapshot.snapshotTimestamp),
            },
          }),
          abortSignal ? { abortSignal } : undefined
        )
        uploadedKeys.push(metaKey)
        metadataTotalBytes += bodyBuf.length
        uploadedMetadataEntries.push({
          filename: safeFilename,
          key: metaKey,
          size: bodyBuf.length,
          sha256: metaSha256,
          checksumAlgorithm: 'SHA-256',
          snapshotTimestamp: metaFile.snapshotTimestamp || metadataSnapshot.snapshotTimestamp,
        })
      }

      const manifestKey = `${prefix}manifest.json`
      const manifest = {
        backupId: safeBackupId,
        name: metadata.name || safeBackupId,
        source: metadata.source || 'local-app-data',
        type: metadata.type || 'snapshot',
        retentionDays: metadata.retentionDays || 30,
        bucket: config.aws.s3Bucket,
        region: config.aws.region,
        storageProvider: 'aws-s3',
        encryption: 'AES256',
        checksumAlgorithm: 'SHA-256',
        createdAt: metadata.createdAt || new Date().toISOString(),
        completedAt: new Date().toISOString(),
        fileCount: uploadedEntries.length,
        totalBytes,
        files: uploadedEntries,
        metadata: {
          prefix: metadataPrefix,
          snapshotTimestamp: metadataSnapshot.snapshotTimestamp,
          fileCount: uploadedMetadataEntries.length,
          totalBytes: metadataTotalBytes,
          files: uploadedMetadataEntries,
        },
      }

      const manifestBody = JSON.stringify(manifest, null, 2)
      const manifestSha256 = crypto.createHash('sha256').update(manifestBody, 'utf8').digest('hex')

      throwIfAborted(abortSignal)
      await s3.send(
        new PutObjectCommand({
          Bucket: config.aws.s3Bucket,
          Key: manifestKey,
          Body: manifestBody,
          ContentType: 'application/json',
          ServerSideEncryption: 'AES256',
          Metadata: {
            'backup-id': String(safeBackupId),
            sha256: manifestSha256,
            'checksum-algorithm': 'SHA-256',
          },
        }),
        abortSignal ? { abortSignal } : undefined
      )
      uploadedKeys.push(manifestKey)
      throwIfAborted(abortSignal)

      if (typeof onProgress === 'function') {
        await onProgress({ progress: 100, uploadedCount: uploadedEntries.length, totalCount: backupTargets.length })
      }

      return {
        bucket: config.aws.s3Bucket,
        prefix,
        manifestKey,
        manifestSha256,
        fileCount: uploadedEntries.length,
        totalBytes,
        manifest,
      }
    } catch (err) {
      await cleanupUploadedKeys(s3, config.aws.s3Bucket, prefix, uploadedKeys)
      if (abortSignal?.aborted || isAbortError(err)) {
        throw createBackupAbortedError()
      }
      throw mapAwsError(err, 'Failed to upload backup files to Amazon S3.')
    }
  },

  async getS3BackupMetadata(backupId) {
    this.ensureConfigured()
    const safeBackupId = sanitizeBackupId(backupId)
    const s3 = getS3Client()
    const prefix = getBackupPrefix(safeBackupId)
    const manifestKey = `${prefix}manifest.json`

    try {
      let manifest = null
      try {
        const res = await s3.send(
          new GetObjectCommand({
            Bucket: config.aws.s3Bucket,
            Key: manifestKey,
          })
        )
        const raw = await streamToString(res.Body)
        manifest = JSON.parse(raw)
      } catch (manifestErr) {
        const code = manifestErr?.name || manifestErr?.Code || ''
        if (code !== 'NoSuchKey' && manifestErr?.$metadata?.httpStatusCode !== 404) {
          throw manifestErr
        }
      }

      const listed = await s3.send(
        new ListObjectsV2Command({
          Bucket: config.aws.s3Bucket,
          Prefix: prefix,
        })
      )

      const objects = (listed.Contents || []).map((obj) => ({
        key: obj.Key,
        size: obj.Size || 0,
        lastModified: obj.LastModified ? obj.LastModified.toISOString() : null,
      }))

      if (!manifest && objects.length === 0) {
        const notFound = new Error(`S3 backup "${safeBackupId}" was not found.`)
        notFound.statusCode = 404
        notFound.code = 'AWS_NOT_FOUND'
        throw notFound
      }

      return {
        backupId: safeBackupId,
        bucket: config.aws.s3Bucket,
        region: config.aws.region,
        prefix,
        manifest,
        objects,
      }
    } catch (err) {
      if (err.statusCode === 404) throw err
      throw mapAwsError(err, 'Failed to retrieve S3 backup metadata.')
    }
  },

  async listS3Backups() {
    this.ensureConfigured()
    const s3 = getS3Client()
    const basePrefix = config.aws.s3BackupPrefix

    try {
      const prefixes = []
      let continuationToken = undefined

      do {
        const listed = await s3.send(
          new ListObjectsV2Command({
            Bucket: config.aws.s3Bucket,
            Prefix: basePrefix,
            Delimiter: '/',
            ContinuationToken: continuationToken,
          })
        )

        for (const p of listed.CommonPrefixes || []) {
          if (p.Prefix) prefixes.push(p.Prefix)
        }

        continuationToken = listed.IsTruncated ? listed.NextContinuationToken : undefined
      } while (continuationToken)

      const backups = []
      for (const prefix of prefixes) {
        const backupId = prefix.slice(basePrefix.length).replace(/\/$/, '')
        if (!backupId) continue
        try {
          const meta = await this.getS3BackupMetadata(backupId)
          // Only expose completed backups with a valid manifest as recovery points
          if (meta.manifest && meta.manifest.completedAt) {
            backups.push({
              id: meta.manifest.backupId || backupId,
              name: meta.manifest.name || backupId,
              source: meta.manifest.source || 's3',
              type: meta.manifest.type || 'snapshot',
              status: 'completed',
              size: Number(((meta.manifest.totalBytes || 0) / (1024 * 1024)).toFixed(2)),
              sizeBytes: meta.manifest.totalBytes || 0,
              fileCount: meta.manifest.fileCount || 0,
              storageProvider: 'aws-s3',
              s3Bucket: config.aws.s3Bucket,
              s3Prefix: prefix,
              createdAt: meta.manifest.createdAt,
              completedAt: meta.manifest.completedAt,
              retentionDays: meta.manifest.retentionDays || 30,
            })
          }
        } catch {
          // Skip unreadable or incomplete prefix entries
        }
      }

      return backups
    } catch (err) {
      throw mapAwsError(err, 'Failed to list S3 backups.')
    }
  },

  async deleteBackupFromS3(backupId) {
    this.ensureConfigured()
    const s3 = getS3Client()
    const prefix = getBackupPrefix(backupId)

    try {
      let continuationToken = undefined
      let deletedCount = 0

      do {
        const listed = await s3.send(
          new ListObjectsV2Command({
            Bucket: config.aws.s3Bucket,
            Prefix: prefix,
            ContinuationToken: continuationToken,
          })
        )

        const keys = (listed.Contents || [])
          .map((obj) => obj.Key)
          .filter((key) => typeof key === 'string' && key.startsWith(prefix))
          .map((Key) => ({ Key }))

        if (keys.length > 0) {
          await s3.send(
            new DeleteObjectsCommand({
              Bucket: config.aws.s3Bucket,
              Delete: { Objects: keys, Quiet: true },
            })
          )
          deletedCount += keys.length
        }

        continuationToken = listed.IsTruncated ? listed.NextContinuationToken : undefined
      } while (continuationToken)

      return { bucket: config.aws.s3Bucket, prefix, deletedCount }
    } catch (err) {
      throw mapAwsError(err, 'Failed to delete backup objects from Amazon S3.')
    }
  },

  async verifyS3Backup(backupId) {
    this.ensureConfigured()
    const safeBackupId = sanitizeBackupId(backupId)
    const s3 = getS3Client()
    const prefix = getBackupPrefix(safeBackupId)
    const manifestKey = `${prefix}manifest.json`
    const verifiedAt = new Date().toISOString()

    const missingKeys = []
    const mismatchedKeys = []
    const errors = []
    let checkedFiles = 0
    let manifestSha256Match = false
    let manifestEncryption = null

    let manifest = null
    try {
      const manifestRes = await s3.send(
        new GetObjectCommand({
          Bucket: config.aws.s3Bucket,
          Key: manifestKey,
        })
      )
      manifestEncryption = manifestRes.ServerSideEncryption || null
      if (manifestEncryption !== 'AES256') {
        errors.push(`Manifest "${manifestKey}" is not encrypted with AES256 (found: ${manifestEncryption || 'none'}).`)
      }

      const manifestRaw = await streamToString(manifestRes.Body)
      const actualManifestSha256 = crypto.createHash('sha256').update(manifestRaw, 'utf8').digest('hex')
      const expectedManifestSha256 = manifestRes.Metadata?.sha256 || null

      if (!expectedManifestSha256 || expectedManifestSha256 !== actualManifestSha256) {
        errors.push(
          `Manifest SHA-256 mismatch (expected metadata: ${expectedManifestSha256 || 'missing'}, actual: ${actualManifestSha256}).`
        )
      } else {
        manifestSha256Match = true
      }

      try {
        manifest = JSON.parse(manifestRaw)
      } catch {
        errors.push(`Manifest "${manifestKey}" contains invalid JSON.`)
      }
    } catch (manifestErr) {
      const code = manifestErr?.name || manifestErr?.Code || ''
      const httpStatus = manifestErr?.$metadata?.httpStatusCode
      if (code === 'NoSuchKey' || code === 'NotFound' || httpStatus === 404) {
        missingKeys.push({ key: manifestKey, reason: 'Manifest object missing from S3' })
        errors.push(`Manifest "${manifestKey}" was not found in S3.`)
      } else {
        throw mapAwsError(manifestErr, 'Failed to retrieve S3 backup manifest for verification.')
      }
    }

    if (manifest && !Array.isArray(manifest.files)) {
      errors.push('Manifest "files" field is missing or not an array.')
    }

    const entries = Array.isArray(manifest?.files) ? manifest.files : []
    for (const entry of entries) {
      const key = entry?.key
      if (!isValidBackupObjectKey(key, prefix)) {
        errors.push(`Rejected invalid or out-of-scope manifest key "${String(key || '')}".`)
        mismatchedKeys.push({
          key: String(key || ''),
          fileId: entry?.id || null,
          originalName: entry?.originalName || null,
          reason: 'invalid_key_prefix',
        })
        continue
      }

      checkedFiles += 1

      try {
        const objRes = await s3.send(
          new GetObjectCommand({
            Bucket: config.aws.s3Bucket,
            Key: key,
          })
        )

        const actualSize = objRes.ContentLength ?? null
        const expectedSize = typeof entry.size === 'number' ? entry.size : Number(entry.size)
        if (Number.isFinite(expectedSize) && actualSize !== expectedSize) {
          mismatchedKeys.push({
            key,
            fileId: entry.id || null,
            originalName: entry.originalName || null,
            reason: 'size_mismatch',
            expectedSize,
            actualSize,
          })
        }

        const encryption = objRes.ServerSideEncryption || null
        if (encryption !== 'AES256') {
          mismatchedKeys.push({
            key,
            fileId: entry.id || null,
            originalName: entry.originalName || null,
            reason: 'encryption_mismatch',
            expectedEncryption: 'AES256',
            actualEncryption: encryption,
          })
        }

        const actualSha256 = await computeStreamSha256(objRes.Body)
        const expectedSha256 = entry.sha256 || null
        if (!expectedSha256) {
          mismatchedKeys.push({
            key,
            fileId: entry.id || null,
            originalName: entry.originalName || null,
            reason: 'missing_manifest_sha256',
            actualSha256,
          })
        } else if (actualSha256 !== expectedSha256) {
          mismatchedKeys.push({
            key,
            fileId: entry.id || null,
            originalName: entry.originalName || null,
            reason: 'sha256_mismatch',
            expectedSha256,
            actualSha256,
          })
        }
      } catch (objErr) {
        const code = objErr?.name || objErr?.Code || ''
        const httpStatus = objErr?.$metadata?.httpStatusCode
        if (code === 'NoSuchKey' || code === 'NotFound' || httpStatus === 404) {
          missingKeys.push({
            key,
            fileId: entry.id || null,
            originalName: entry.originalName || null,
            reason: 'Object missing from S3',
          })
        } else {
          throw mapAwsError(objErr, `Failed to verify S3 object "${key}".`)
        }
      }
    }

    const metadataPrefix = `${prefix}metadata/`
    const metadataEntries = Array.isArray(manifest?.metadata?.files) ? manifest.metadata.files : null
    const metadataVerification = {
      present: Boolean(metadataEntries),
      checkedFiles: 0,
      missingKeys: [],
      mismatchedKeys: [],
      verified: true,
    }

    if (metadataEntries) {
      for (const metaEntry of metadataEntries) {
        const metaKey = metaEntry?.key
        if (!isValidBackupObjectKey(metaKey, metadataPrefix)) {
          errors.push(`Rejected invalid or out-of-scope metadata key "${String(metaKey || '')}".`)
          metadataVerification.mismatchedKeys.push({
            key: String(metaKey || ''),
            filename: metaEntry?.filename || null,
            reason: 'invalid_key_prefix',
          })
          continue
        }

        metadataVerification.checkedFiles += 1

        try {
          const metaObjRes = await s3.send(
            new GetObjectCommand({
              Bucket: config.aws.s3Bucket,
              Key: metaKey,
            })
          )

          const actualSize = metaObjRes.ContentLength ?? null
          const expectedSize = typeof metaEntry.size === 'number' ? metaEntry.size : Number(metaEntry.size)
          if (Number.isFinite(expectedSize) && actualSize !== expectedSize) {
            metadataVerification.mismatchedKeys.push({
              key: metaKey,
              filename: metaEntry.filename || null,
              reason: 'size_mismatch',
              expectedSize,
              actualSize,
            })
          }

          const encryption = metaObjRes.ServerSideEncryption || null
          if (encryption !== 'AES256') {
            metadataVerification.mismatchedKeys.push({
              key: metaKey,
              filename: metaEntry.filename || null,
              reason: 'encryption_mismatch',
              expectedEncryption: 'AES256',
              actualEncryption: encryption,
            })
          }

          const actualSha256 = await computeStreamSha256(metaObjRes.Body)
          const expectedSha256 = metaEntry.sha256 || null
          if (!expectedSha256) {
            metadataVerification.mismatchedKeys.push({
              key: metaKey,
              filename: metaEntry.filename || null,
              reason: 'missing_manifest_sha256',
              actualSha256,
            })
          } else if (actualSha256 !== expectedSha256) {
            metadataVerification.mismatchedKeys.push({
              key: metaKey,
              filename: metaEntry.filename || null,
              reason: 'sha256_mismatch',
              expectedSha256,
              actualSha256,
            })
          }
        } catch (metaErr) {
          const code = metaErr?.name || metaErr?.Code || ''
          const httpStatus = metaErr?.$metadata?.httpStatusCode
          if (code === 'NoSuchKey' || code === 'NotFound' || httpStatus === 404) {
            metadataVerification.missingKeys.push({
              key: metaKey,
              filename: metaEntry.filename || null,
              reason: 'Metadata object missing from S3',
            })
          } else {
            throw mapAwsError(metaErr, `Failed to verify S3 metadata object "${metaKey}".`)
          }
        }
      }

      metadataVerification.verified =
        metadataVerification.missingKeys.length === 0 &&
        metadataVerification.mismatchedKeys.length === 0
    }

    const verified =
      missingKeys.length === 0 &&
      mismatchedKeys.length === 0 &&
      errors.length === 0 &&
      manifestSha256Match &&
      metadataVerification.verified

    return {
      backupId: safeBackupId,
      verified,
      storageProvider: 'aws-s3',
      checkedFiles,
      missingKeys,
      mismatchedKeys,
      metadataVerification,
      errors,
      manifest: {
        key: manifestKey,
        sha256Match: manifestSha256Match,
        encryption: manifestEncryption,
      },
      verifiedAt,
    }
  },

  /**
   * Validates and loads a backup manifest from S3 for recovery preview/execution.
   * Verifies AES256 encryption, manifest SHA-256 metadata, JSON structure, and every object key prefix.
   */
  async validateManifestForRecovery(backupId) {
    this.ensureConfigured()
    const safeBackupId = sanitizeBackupId(backupId)
    const s3 = getS3Client()
    const prefix = getBackupPrefix(safeBackupId)
    const manifestKey = `${prefix}manifest.json`

    let manifestRes
    try {
      manifestRes = await s3.send(
        new GetObjectCommand({
          Bucket: config.aws.s3Bucket,
          Key: manifestKey,
        })
      )
    } catch (err) {
      throw mapAwsError(err, `Failed to retrieve manifest for backup "${safeBackupId}".`)
    }

    if (manifestRes.ServerSideEncryption !== 'AES256') {
      const err = new Error(
        `Manifest "${manifestKey}" is not encrypted with AES256 (found: ${manifestRes.ServerSideEncryption || 'none'}).`
      )
      err.statusCode = 422
      err.code = 'MANIFEST_ENCRYPTION_INVALID'
      throw err
    }

    const manifestRaw = await streamToString(manifestRes.Body)
    const actualManifestSha256 = crypto.createHash('sha256').update(manifestRaw, 'utf8').digest('hex')
    const expectedManifestSha256 = manifestRes.Metadata?.sha256 || null

    if (!expectedManifestSha256 || expectedManifestSha256 !== actualManifestSha256) {
      const err = new Error('Backup manifest SHA-256 integrity check failed.')
      err.statusCode = 422
      err.code = 'MANIFEST_INTEGRITY_FAILED'
      throw err
    }

    let manifest
    try {
      manifest = JSON.parse(manifestRaw)
    } catch {
      const err = new Error('Backup manifest contains invalid JSON.')
      err.statusCode = 422
      err.code = 'MANIFEST_INVALID_JSON'
      throw err
    }

    if (!manifest || !Array.isArray(manifest.files)) {
      const err = new Error('Backup manifest is missing a valid files array.')
      err.statusCode = 422
      err.code = 'MANIFEST_INVALID_STRUCTURE'
      throw err
    }

    for (const entry of manifest.files) {
      if (!isValidBackupObjectKey(entry?.key, prefix)) {
        const err = new Error(
          `Backup manifest contains invalid or out-of-scope object key "${String(entry?.key || '')}".`
        )
        err.statusCode = 422
        err.code = 'MANIFEST_PATH_VIOLATION'
        throw err
      }
    }

    if (Array.isArray(manifest?.metadata?.files)) {
      const metadataPrefix = `${prefix}metadata/`
      for (const metaEntry of manifest.metadata.files) {
        if (!isValidBackupObjectKey(metaEntry?.key, metadataPrefix)) {
          const err = new Error(
            `Backup manifest contains invalid or out-of-scope metadata key "${String(metaEntry?.key || '')}".`
          )
          err.statusCode = 422
          err.code = 'MANIFEST_PATH_VIOLATION'
          throw err
        }
      }
    }

    return {
      backupId: safeBackupId,
      prefix,
      manifestKey,
      manifest,
    }
  },
}
