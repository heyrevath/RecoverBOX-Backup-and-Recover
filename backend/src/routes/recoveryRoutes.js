import { Router } from 'express'
import { authorize } from '../middleware/auth.js'
import { mutationLimiter } from '../middleware/rateLimiter.js'
import { metadataStore } from '../services/metadataStore.js'
import { recoveryService } from '../services/recoveryService.js'

const router = Router()

// GET /api/recovery/backups — discover restorable S3 backups (works even with empty local metadata)
router.get('/backups', async (_req, res, next) => {
  try {
    const backups = await recoveryService.discoverBackups()
    res.json({ backups })
  } catch (err) {
    next(err)
  }
})

// GET /api/recovery/history — list persisted recovery jobs
router.get('/history', async (_req, res, next) => {
  try {
    const jobs = await metadataStore.listRecoveryJobs()
    res.json({ jobs })
  } catch (err) {
    next(err)
  }
})

// GET /api/recovery/history/:recoveryId — get detailed status for a recovery job
router.get('/history/:recoveryId', async (req, res, next) => {
  try {
    const job = await metadataStore.getRecoveryJobById(req.params.recoveryId)
    if (!job) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'Recovery job not found.',
      })
    }
    res.json({ job })
  } catch (err) {
    next(err)
  }
})

// GET /api/recovery/:backupId/preview — validate manifest and preview files to restore
router.get('/:backupId/preview', async (req, res, next) => {
  try {
    const destinationMode = req.query.destinationMode === 'primary' ? 'primary' : 'staging'
    const preview = await recoveryService.previewBackup(req.params.backupId, { destinationMode })
    res.json(preview)
  } catch (err) {
    next(err)
  }
})

// POST /api/recovery/:backupId/restore — initiate asynchronous S3 restoration
router.post('/:backupId/restore', mutationLimiter, authorize(['admin']), async (req, res, next) => {
  try {
    const {
      conflictPolicy = 'skip',
      confirmOverwrite = false,
      allowUnverified = false,
      destinationMode = 'staging',
    } = req.body || {}

    const job = await recoveryService.initiateRestore(req.params.backupId, {
      conflictPolicy,
      confirmOverwrite,
      allowUnverified,
      destinationMode,
      initiatedBy: req.user?.id || 'admin',
    })

    res.status(202).json({
      message: 'S3 disaster recovery initiated asynchronously.',
      job,
    })
  } catch (err) {
    next(err)
  }
})

// POST /api/recovery/:recoveryId/cancel — cancel an active S3 restoration
router.post('/:recoveryId/cancel', mutationLimiter, authorize(['admin']), async (req, res, next) => {
  try {
    const job = await recoveryService.cancelRestore(req.params.recoveryId, {
      initiatedBy: req.user?.id || 'admin',
    })
    res.json({
      message: 'Restore cancelled.',
      job,
    })
  } catch (err) {
    next(err)
  }
})

export default router
