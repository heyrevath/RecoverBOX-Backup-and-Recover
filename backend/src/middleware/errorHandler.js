import multer from 'multer'
import { recordAppLog } from '../services/monitoringService.js'

const MULTIPART_ERROR_PATTERNS = [
  'Unexpected end of form',
  'Multipart: Boundary not found',
  'Malformed part header',
  'Unexpected end of multipart data',
]

function isMultipartParseError(err) {
  if (!err || typeof err.message !== 'string') return false
  return MULTIPART_ERROR_PATTERNS.some((pattern) => err.message.includes(pattern))
}

export function notFoundHandler(req, res) {
  res.status(404).json({
    error: 'Not Found',
    message: `Route ${req.method} ${req.originalUrl} does not exist`,
  })
}

export function errorHandler(err, _req, res, _next) {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({
        error: 'File Too Large',
        message: 'Uploaded file exceeds the maximum allowed size limit.',
      })
    }
    return res.status(400).json({
      error: 'Upload Error',
      message: err.message,
    })
  }

  if (isMultipartParseError(err)) {
    return res.status(400).json({
      error: 'Bad Request',
      message: 'Malformed or empty multipart/form-data upload payload.',
    })
  }

  const statusCode = err.statusCode || 500
  const message =
    statusCode >= 500 && process.env.NODE_ENV === 'production'
      ? 'Internal Server Error'
      : err.message || 'Internal Server Error'

  if (statusCode >= 500) {
    console.error('[Server Error]', err)
  }

  recordAppLog({
    level: statusCode >= 500 ? 'error' : 'warn',
    category: 'api',
    message,
    statusCode,
  })

  const errorLabelMap = {
    400: 'Bad Request',
    401: 'Unauthorized',
    403: 'Forbidden',
    404: 'Not Found',
    502: 'Bad Gateway',
    503: 'Service Unavailable',
  }

  res.status(statusCode).json({
    error: err.code || errorLabelMap[statusCode] || 'Internal Server Error',
    message,
  })
}
