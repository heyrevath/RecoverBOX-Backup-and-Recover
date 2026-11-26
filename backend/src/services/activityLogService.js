import crypto from 'crypto'
import { metadataStore } from './metadataStore.js'

const MAX_ACTIVITY_LOGS = 500

function sanitizeLogText(value, maxLen = 300) {
  return String(value || '')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/([?&]token=)[^&\s]+/gi, '$1[REDACTED]')
    .slice(0, maxLen)
}

export const activityLogService = {
  async recordActivity({
    type = 'system',
    level = 'info',
    action = 'event',
    message,
    resource = '',
    user = 'system',
  }) {
    try {
      const entry = {
        id: `act-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        timestamp: new Date().toISOString(),
        type,
        level,
        action: sanitizeLogText(action, 60),
        message: sanitizeLogText(message, 300),
        resource: sanitizeLogText(resource, 180),
        user: sanitizeLogText(user, 80),
      }
      return await metadataStore.appendActivityLog(entry, MAX_ACTIVITY_LOGS)
    } catch (err) {
      console.warn('[ActivityLog] Failed to persist activity entry:', err.message)
      return null
    }
  },

  async listActivity({ type = 'all', level = 'all', search = '', limit = 0 } = {}) {
    const allLogs = await metadataStore.listActivityLogs()

    const counts = {
      total: allLogs.length,
      document: allLogs.filter((l) => l.type === 'document').length,
      backup: allLogs.filter((l) => l.type === 'backup').length,
      recovery: allLogs.filter((l) => l.type === 'recovery').length,
      system: allLogs.filter((l) => l.type === 'system').length,
    }

    const q = typeof search === 'string' ? search.trim().toLowerCase() : ''
    let filtered = allLogs.filter((log) => {
      if (type && type !== 'all' && log.type !== type) return false
      if (level && level !== 'all' && log.level !== level) return false
      if (q) {
        const hay = `${log.message} ${log.resource} ${log.user} ${log.action}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })

    const parsedLimit = Number(limit)
    if (Number.isFinite(parsedLimit) && parsedLimit > 0) {
      filtered = filtered.slice(0, parsedLimit)
    }

    return { logs: filtered, counts }
  },
}
