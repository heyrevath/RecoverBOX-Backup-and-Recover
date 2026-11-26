import express from 'express'
import cors from 'cors'
import { config } from './config/env.js'
import healthRoutes from './routes/healthRoutes.js'
import fileRoutes from './routes/fileRoutes.js'
import backupRoutes from './routes/backupRoutes.js'
import recoveryRoutes from './routes/recoveryRoutes.js'
import monitoringRoutes from './routes/monitoringRoutes.js'
import logRoutes from './routes/logRoutes.js'
import { apiLimiter } from './middleware/rateLimiter.js'
import { authenticate } from './middleware/auth.js'
import { notFoundHandler, errorHandler } from './middleware/errorHandler.js'

const app = express()

// Basic security headers without extra dependencies
app.disable('x-powered-by')
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  next()
})

const corsOptions = {
  origin: (origin, callback) => {
    // Allow requests with no origin (curl, health checks) or whitelisted origins
    if (!origin || config.corsOrigins.includes(origin)) {
      return callback(null, true)
    }
    const err = new Error(`CORS origin "${origin}" is not allowed.`)
    err.statusCode = 403
    return callback(err)
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type', 'x-api-key'],
  credentials: true,
  optionsSuccessStatus: 204,
}

app.use(cors(corsOptions))
app.options('*', cors(corsOptions))

app.use(express.json({ limit: '1mb' }))
app.use('/api', apiLimiter)

// Public health check
app.use('/api/health', healthRoutes)

// Protected API Routes
app.use('/api/files', authenticate, fileRoutes)
app.use('/api/backups', authenticate, backupRoutes)
app.use('/api/recovery', authenticate, recoveryRoutes)
app.use('/api/monitoring', authenticate, monitoringRoutes)
app.use('/api/logs', authenticate, logRoutes)

app.use(notFoundHandler)
app.use(errorHandler)

export default app
