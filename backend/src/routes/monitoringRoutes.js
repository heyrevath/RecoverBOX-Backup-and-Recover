import { Router } from 'express'
import { authorize } from '../middleware/auth.js'
import { monitoringService } from '../services/monitoringService.js'

const router = Router()

// GET /api/monitoring/instances — live EC2 instance metadata
router.get('/instances', async (_req, res, next) => {
  try {
    const result = await monitoringService.getEC2Instances()
    res.json(result)
  } catch (err) {
    next(err)
  }
})

// GET /api/monitoring/metrics — live CloudWatch metrics & alarms
router.get('/metrics', async (req, res, next) => {
  try {
    const instanceId = typeof req.query.instanceId === 'string' ? req.query.instanceId.trim() : ''
    const hours = Number(req.query.hours) || 6
    const result = await monitoringService.getCloudWatchMetrics({ instanceId, hours })
    res.json(result)
  } catch (err) {
    next(err)
  }
})

// GET /api/monitoring/application — admin-only application logs, errors, and backup/recovery summaries
router.get('/application', authorize(['admin']), async (_req, res, next) => {
  try {
    const result = await monitoringService.getApplicationMonitoring()
    res.json(result)
  } catch (err) {
    next(err)
  }
})

// GET /api/monitoring/overview — combined telemetry payload for MonitoringPage
router.get('/overview', authorize(['admin']), async (req, res, next) => {
  try {
    const instanceId = typeof req.query.instanceId === 'string' ? req.query.instanceId.trim() : ''
    const hours = Number(req.query.hours) || 6

    const [ec2, metrics, application] = await Promise.all([
      monitoringService.getEC2Instances(),
      monitoringService.getCloudWatchMetrics({ instanceId, hours }),
      monitoringService.getApplicationMonitoring(),
    ])

    res.json({
      ec2,
      metrics,
      application,
      fetchedAt: new Date().toISOString(),
    })
  } catch (err) {
    next(err)
  }
})

export default router
