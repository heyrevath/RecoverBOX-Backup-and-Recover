import { Router } from 'express'
import { authorize } from '../middleware/auth.js'
import { activityLogService } from '../services/activityLogService.js'

const router = Router()

// GET /api/logs — admin-protected persistent activity audit log
router.get('/', authorize(['admin']), async (req, res, next) => {
  try {
    const type = typeof req.query.type === 'string' ? req.query.type.trim() : 'all'
    const level = typeof req.query.level === 'string' ? req.query.level.trim() : 'all'
    const search = typeof req.query.search === 'string' ? req.query.search : ''
    const limit = typeof req.query.limit === 'string' ? req.query.limit : '0'

    const result = await activityLogService.listActivity({ type, level, search, limit })
    res.json(result)
  } catch (err) {
    next(err)
  }
})

export default router
