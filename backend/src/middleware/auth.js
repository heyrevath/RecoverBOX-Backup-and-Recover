import crypto from 'crypto'
import { config } from '../config/env.js'

function safeTokenMatch(provided, expected) {
  if (!provided || !expected) return false
  const a = Buffer.from(String(provided), 'utf8')
  const b = Buffer.from(String(expected), 'utf8')
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

function extractToken(req) {
  const authHeader = req.headers.authorization || ''
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim()
  }
  const apiKey = req.headers['x-api-key']
  if (typeof apiKey === 'string' && apiKey.trim()) {
    return apiKey.trim()
  }
  if (typeof req.query.token === 'string' && req.query.token.trim()) {
    return req.query.token.trim()
  }
  return ''
}

export function authenticate(req, res, next) {
  if (!config.auth.enabled) {
    req.user = { id: 'local-admin', role: 'admin' }
    return next()
  }

  if (!config.auth.apiToken) {
    return res.status(500).json({
      error: 'Server Configuration Error',
      message: 'Authentication is enabled but API_AUTH_TOKEN is not configured.',
    })
  }

  const token = extractToken(req)
  if (!token) {
    return res.status(401).json({
      error: 'Unauthorized',
      message: 'Authentication token is required.',
    })
  }

  if (!safeTokenMatch(token, config.auth.apiToken)) {
    return res.status(401).json({
      error: 'Unauthorized',
      message: 'Invalid authentication token.',
    })
  }

  req.user = { id: 'api-client', role: 'admin' }
  return next()
}

export function authorize(allowedRoles = []) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'Authentication required.',
      })
    }
    if (allowedRoles.length > 0 && !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        error: 'Forbidden',
        message: 'Insufficient permissions for this operation.',
      })
    }
    return next()
  }
}
