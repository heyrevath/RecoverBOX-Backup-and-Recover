import { Router } from 'express'
import fs from 'fs/promises'
import { config } from '../config/env.js'
import { metadataStore } from '../services/metadataStore.js'
import { s3BackupService } from '../services/aws/s3BackupService.js'

const router = Router()

router.get('/', async (_req, res, next) => {
  try {
    let storageWritable = false
    try {
      await fs.access(config.uploadDir, fs.constants.W_OK)
      storageWritable = true
    } catch {
      storageWritable = false
    }

    const [files, backups] = await Promise.all([
      metadataStore.listFiles(),
      metadataStore.listBackups(),
    ])

    res.json({
      status: storageWritable ? 'ok' : 'degraded',
      service: 'recoverbox-backend',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      storage: {
        mode: config.storageMode,
        uploadDir: config.uploadDir,
        writable: storageWritable,
      },
      aws: {
        region: config.aws.region,
        s3Configured: s3BackupService.isConfigured(),
        s3Bucket: config.aws.s3Bucket || null,
      },
      stats: {
        fileCount: files.length,
        backupCount: backups.length,
      },
    })
  } catch (err) {
    next(err)
  }
})

export default router
