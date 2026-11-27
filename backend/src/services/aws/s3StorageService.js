import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import {
  HeadObjectCommand,
  GetObjectCommand,
  CopyObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3'
import { Upload } from '@aws-sdk/lib-storage'
import { getS3Client } from './awsClient.js'
import { config } from '../../config/env.js'

function mapAwsError(err, fallbackMessage = 'AWS S3 document operation failed.') {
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

  if (
    name === 'NoSuchBucket' ||
    code === 'NoSuchBucket' ||
    name === 'NoSuchKey' ||
    code === 'NoSuchKey' ||
    name === 'NotFound' ||
    httpStatus === 404
  ) {
    mapped.message = `S3 bucket or document object not found in region "${config.aws.region}".`
    mapped.statusCode = 404
    mapped.code = name || 'AWS_NOT_FOUND'
    return mapped
  }

  mapped.message = err?.message || fallbackMessage
  mapped.statusCode = httpStatus && httpStatus >= 400 ? httpStatus : 502
  mapped.code = name || code || 'AWS_S3_ERROR'
  return mapped
}

/**
 * Builds a collision-safe S3 object key for an uploaded document.
 */
export function buildDocumentKey(fileId, originalName) {
  const safeOriginal = path
    .basename(originalName || 'file')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 120)
  const safeFileId = String(fileId || Date.now()).replace(/[^a-zA-Z0-9_-]/g, '')
  return `${config.aws.s3UploadPrefix}${safeFileId}-${safeOriginal}`
}

async function computeFileSha256(filePath) {
  const hash = crypto.createHash('sha256')
  const stream = fs.createReadStream(filePath)
  for await (const chunk of stream) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

/**
 * S3 document storage service for individual file uploads, streaming reads, copies, and deletes.
 */
export const s3StorageService = {
  isConfigured() {
    return Boolean(config.aws.s3Bucket)
  },

  ensureConfigured() {
    if (!this.isConfigured()) {
      const err = new Error(
        'AWS S3 document storage is not configured. Set AWS_S3_BUCKET in backend .env.'
      )
      err.statusCode = 503
      err.code = 'AWS_NOT_CONFIGURED'
      throw err
    }
  },

  async uploadFileFromPath({ key, filePath, contentType, metadata = {} }) {
    this.ensureConfigured()
    const s3 = getS3Client()

    try {
      const sha256 = await computeFileSha256(filePath)
      const upload = new Upload({
        client: s3,
        params: {
          Bucket: config.aws.s3Bucket,
          Key: key,
          Body: fs.createReadStream(filePath),
          ContentType: contentType || 'application/octet-stream',
          ServerSideEncryption: 'AES256',
          Metadata: {
            ...metadata,
            sha256,
            'checksum-algorithm': 'SHA-256',
          },
        },
        queueSize: 4,
        partSize: 5 * 1024 * 1024,
        leavePartsOnError: false,
      })

      const result = await upload.done()
      return {
        bucket: config.aws.s3Bucket,
        key,
        sha256,
        eTag: result?.ETag || null,
      }
    } catch (err) {
      throw mapAwsError(err, 'Failed to upload document to Amazon S3.')
    }
  },

  async getObjectStream(key) {
    this.ensureConfigured()
    const s3 = getS3Client()

    try {
      const res = await s3.send(
        new GetObjectCommand({
          Bucket: config.aws.s3Bucket,
          Key: key,
        })
      )
      return {
        stream: res.Body,
        contentType: res.ContentType || 'application/octet-stream',
        contentLength: res.ContentLength ?? null,
        eTag: res.ETag || null,
      }
    } catch (err) {
      throw mapAwsError(err, 'Failed to retrieve document from Amazon S3.')
    }
  },

  async copyObject({ sourceBucket, sourceKey, destinationKey, metadata, abortSignal }) {
    this.ensureConfigured()
    const s3 = getS3Client()
    const resolvedSourceBucket = sourceBucket || config.aws.s3Bucket

    try {
      const encodedSource = `${resolvedSourceBucket}/${sourceKey
        .split('/')
        .map((segment) => encodeURIComponent(segment))
        .join('/')}`

      await s3.send(
        new CopyObjectCommand({
          Bucket: config.aws.s3Bucket,
          CopySource: encodedSource,
          Key: destinationKey,
          ServerSideEncryption: 'AES256',
          ...(metadata ? { Metadata: metadata, MetadataDirective: 'REPLACE' } : {}),
        }),
        abortSignal ? { abortSignal } : undefined
      )
      return { bucket: config.aws.s3Bucket, key: destinationKey }
    } catch (err) {
      if (abortSignal?.aborted || err?.name === 'AbortError' || err?.code === 'ABORT_ERR') {
        throw err
      }
      throw mapAwsError(err, 'Failed to copy document within Amazon S3.')
    }
  },

  async objectExists(key) {
    this.ensureConfigured()
    const s3 = getS3Client()

    try {
      await s3.send(
        new HeadObjectCommand({
          Bucket: config.aws.s3Bucket,
          Key: key,
        })
      )
      return true
    } catch (err) {
      const name = err?.name || err?.Code || ''
      const httpStatus = err?.$metadata?.httpStatusCode
      if (name === 'NotFound' || name === 'NoSuchKey' || httpStatus === 404) {
        return false
      }
      throw mapAwsError(err, 'Failed to check document existence in Amazon S3.')
    }
  },

  async deleteObject(key) {
    this.ensureConfigured()
    const s3 = getS3Client()

    try {
      await s3.send(
        new DeleteObjectCommand({
          Bucket: config.aws.s3Bucket,
          Key: key,
        })
      )
      return true
    } catch (err) {
      throw mapAwsError(err, 'Failed to delete document from Amazon S3.')
    }
  },
}
