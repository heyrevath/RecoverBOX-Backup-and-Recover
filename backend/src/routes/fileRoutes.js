import { Router } from 'express'
import path from 'path'
import fs from 'fs/promises'
import { v4 as uuidv4 } from 'uuid'
import { config } from '../config/env.js'
import { uploadMiddleware } from '../middleware/upload.js'
import { authorize } from '../middleware/auth.js'
import { mutationLimiter } from '../middleware/rateLimiter.js'
import { metadataStore } from '../services/metadataStore.js'
import { storageService } from '../services/storageService.js'
import { activityLogService } from '../services/activityLogService.js'

const router = Router()

function sanitizeHeaderFilename(name) {
  return (name || 'file').replace(/["\r\n]/g, '')
}

function pipeStorageStream(opened, res, next) {
  const { stream } = opened

  const onClose = () => {
    if (!stream.destroyed) {
      stream.destroy()
    }
  }

  res.on('close', onClose)

  stream.on('error', (err) => {
    res.off('close', onClose)
    if (!res.headersSent) {
      return next(err)
    }
    res.destroy(err)
  })

  stream.on('end', () => {
    res.off('close', onClose)
  })

  stream.pipe(res)
}

async function cleanupTempFiles(files) {
  for (const file of files) {
    if (!file?.path) continue
    try {
      await fs.unlink(file.path)
    } catch (err) {
      if (err.code !== 'ENOENT') {
        console.warn(`[Upload Cleanup] Failed to remove temp file ${file.path}:`, err.message)
      }
    }
  }
}

// GET /api/files — list persistent file metadata
router.get('/', async (req, res, next) => {
  try {
    const files = await metadataStore.listFiles()
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : ''

    const filtered = search
      ? files.filter((f) => f.name.toLowerCase().includes(search))
      : files

    res.json({ files: filtered })
  } catch (err) {
    next(err)
  }
})

// POST /api/files/upload — upload one or more files via storageService & persist metadata
router.post('/upload', mutationLimiter, authorize(['admin']), uploadMiddleware.any(), async (req, res, next) => {
  const uploaded = req.files || []
  try {
    if (!uploaded.length) {
      return res.status(400).json({
        error: 'Bad Request',
        message: 'No files provided in multipart form-data.',
      })
    }

    const createdRecords = []
    for (let i = 0; i < uploaded.length; i += 1) {
      const file = uploaded[i]
      try {
        const fileId = uuidv4()
        const ext = path.extname(file.originalname).replace('.', '').toLowerCase() || 'unknown'
        const storageMeta = await storageService.saveUploadedFile(file, fileId)

        const record = {
          id: fileId,
          name: file.originalname,
          originalName: file.originalname,
          storedFilename: storageMeta.storedFilename || null,
          s3Bucket: storageMeta.s3Bucket || null,
          s3Key: storageMeta.s3Key || null,
          size: file.size,
          type: ext,
          mimeType: file.mimetype,
          path:
            storageMeta.storageProvider === 'aws-s3'
              ? `s3://${storageMeta.s3Bucket}/${storageMeta.s3Key}`
              : '/srv/app-data',
          storageProvider: storageMeta.storageProvider,
          uploadedAt: new Date().toISOString(),
        }
        await metadataStore.addFile(record)
        createdRecords.push(record)
        await activityLogService.recordActivity({
          type: 'document',
          level: 'info',
          action: 'upload',
          message: `Uploaded document "${record.name}" (${record.size} bytes) to ${record.storageProvider}.`,
          resource: record.id,
          user: req.user?.id || 'admin',
        })
      } catch (err) {
        // Clean up any remaining staged temp files if a file upload fails
        await cleanupTempFiles(uploaded.slice(i))
        throw err
      }
    }

    res.status(201).json({
      message: `Uploaded ${createdRecords.length} file(s) successfully.`,
      files: createdRecords,
    })
  } catch (err) {
    next(err)
  }
})

// GET /api/files/:id/view — serve file inline for in-browser preview (local or S3)
router.get('/:id/view', async (req, res, next) => {
  try {
    const record = await metadataStore.getFileById(req.params.id)
    if (!record) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'File metadata not found.',
      })
    }

    const opened = await storageService.openReadStream(record)
    const safeName = sanitizeHeaderFilename(record.originalName || record.name)

    const frameAncestors = ["'self'", ...config.corsOrigins].join(' ')
    res.removeHeader('X-Frame-Options')
    res.setHeader('Content-Security-Policy', `frame-ancestors ${frameAncestors}`)
    res.setHeader('Content-Disposition', `inline; filename="${safeName}"`)
    res.type(record.mimeType || opened.contentType || 'application/octet-stream')
    if (opened.contentLength != null) {
      res.setHeader('Content-Length', String(opened.contentLength))
    }

    await activityLogService.recordActivity({
      type: 'document',
      level: 'info',
      action: 'view',
      message: `Viewed document "${record.name}".`,
      resource: record.id,
      user: req.user?.id || 'admin',
    })

    pipeStorageStream(opened, res, next)
  } catch (err) {
    next(err)
  }
})

// GET /api/files/:id/download — stream file download (local or S3)
router.get('/:id/download', async (req, res, next) => {
  try {
    const record = await metadataStore.getFileById(req.params.id)
    if (!record) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'File metadata not found.',
      })
    }

    const opened = await storageService.openReadStream(record)
    const safeName = sanitizeHeaderFilename(record.originalName || record.name)

    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`)
    res.type(record.mimeType || opened.contentType || 'application/octet-stream')
    if (opened.contentLength != null) {
      res.setHeader('Content-Length', String(opened.contentLength))
    }

    await activityLogService.recordActivity({
      type: 'document',
      level: 'info',
      action: 'download',
      message: `Downloaded document "${record.name}".`,
      resource: record.id,
      user: req.user?.id || 'admin',
    })

    pipeStorageStream(opened, res, next)
  } catch (err) {
    next(err)
  }
})

// DELETE /api/files/:id — delete file from active storage provider & metadata store
router.delete('/:id', authorize(['admin']), async (req, res, next) => {
  try {
    const record = await metadataStore.getFileById(req.params.id)
    if (!record) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'File not found.',
      })
    }

    await storageService.deleteStoredFile(record)
    await metadataStore.removeFile(record.id)

    await activityLogService.recordActivity({
      type: 'document',
      level: 'medium',
      action: 'delete',
      message: `Deleted document "${record.name}".`,
      resource: record.id,
      user: req.user?.id || 'admin',
    })

    res.json({
      message: `Deleted ${record.name}`,
      id: record.id,
    })
  } catch (err) {
    next(err)
  }
})

export default router
