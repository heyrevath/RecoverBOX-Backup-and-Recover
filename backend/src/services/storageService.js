import fsSync from 'fs'
import fs from 'fs/promises'
import { config } from '../config/env.js'
import { localStorageService } from './localStorageService.js'
import { s3StorageService, buildDocumentKey } from './aws/s3StorageService.js'

async function safeUnlink(filePath) {
  if (!filePath) return
  try {
    await fs.unlink(filePath)
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
}

/**
 * Unified document storage facade supporting 'local', 's3', and 'dual' modes.
 * Preserves localStorageService behavior while routing S3 and dual-stored documents.
 */
export const storageService = {
  getStorageMode() {
    return config.storageMode
  },

  /**
   * Persists a Multer-staged file according to the active STORAGE_MODE.
   * Returns storage metadata fields to merge into the file record.
   */
  async saveUploadedFile(file, fileId) {
    const mode = this.getStorageMode()

    if (mode === 'local') {
      return {
        storageProvider: 'local',
        storedFilename: file.filename,
      }
    }

    const s3Key = buildDocumentKey(fileId, file.originalname)

    if (mode === 's3') {
      try {
        await s3StorageService.uploadFileFromPath({
          key: s3Key,
          filePath: file.path,
          contentType: file.mimetype,
          metadata: {
            'file-id': String(fileId),
          },
        })
        return {
          storageProvider: 'aws-s3',
          s3Bucket: config.aws.s3Bucket,
          s3Key,
        }
      } finally {
        await safeUnlink(file.path)
      }
    }

    // 'dual' mode: keep local file and replicate to S3
    try {
      await s3StorageService.uploadFileFromPath({
        key: s3Key,
        filePath: file.path,
        contentType: file.mimetype,
        metadata: {
          'file-id': String(fileId),
        },
      })
      return {
        storageProvider: 'dual',
        storedFilename: file.filename,
        s3Bucket: config.aws.s3Bucket,
        s3Key,
      }
    } catch (err) {
      await safeUnlink(file.path)
      throw err
    }
  },

  /**
   * Opens a readable stream for an existing file record based on its storageProvider.
   */
  async openReadStream(record) {
    const provider = record?.storageProvider || 'local'

    if (provider === 'local') {
      const filePath = localStorageService.resolveUploadPath(record.storedFilename)
      if (!fsSync.existsSync(filePath)) {
        const err = new Error('File binary is missing from local storage.')
        err.statusCode = 404
        err.code = 'LOCAL_NOT_FOUND'
        throw err
      }
      return {
        provider: 'local',
        stream: fsSync.createReadStream(filePath),
        filePath,
        contentType: record.mimeType || 'application/octet-stream',
      }
    }

    if (provider === 'dual' && record.storedFilename) {
      const filePath = localStorageService.resolveUploadPath(record.storedFilename)
      if (fsSync.existsSync(filePath)) {
        return {
          provider: 'local',
          stream: fsSync.createReadStream(filePath),
          filePath,
          contentType: record.mimeType || 'application/octet-stream',
        }
      }
    }

    if (!record.s3Key) {
      const err = new Error('S3 object key is missing from file metadata.')
      err.statusCode = 404
      err.code = 'AWS_NOT_FOUND'
      throw err
    }

    const s3Stream = await s3StorageService.getObjectStream(record.s3Key)
    return {
      provider: 'aws-s3',
      ...s3Stream,
    }
  },

  /**
   * Checks whether the underlying binary exists for a file record.
   */
  async fileExists(record) {
    const provider = record?.storageProvider || 'local'
    if (provider === 'local') {
      return Boolean(record.storedFilename && (await localStorageService.fileExists(record.storedFilename)))
    }
    if (provider === 'aws-s3') {
      return Boolean(record.s3Key && (await s3StorageService.objectExists(record.s3Key)))
    }
    if (provider === 'dual') {
      const localOk = record.storedFilename
        ? await localStorageService.fileExists(record.storedFilename)
        : false
      if (localOk) return true
      return Boolean(record.s3Key && (await s3StorageService.objectExists(record.s3Key)))
    }
    return false
  },

  /**
   * Deletes the stored binary from local disk and/or S3 according to the file record.
   */
  async deleteStoredFile(record) {
    const provider = record?.storageProvider || 'local'

    if ((provider === 'local' || provider === 'dual') && record.storedFilename) {
      await localStorageService.deleteFile(record.storedFilename)
    }

    if ((provider === 'aws-s3' || provider === 'dual') && record.s3Key) {
      await s3StorageService.deleteObject(record.s3Key)
    }
  },
}
