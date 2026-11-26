import fs from 'fs/promises'
import path from 'path'
import crypto from 'crypto'
import { config } from '../config/env.js'

const FILES_DB = path.join(config.dataDir, 'files.json')
const BACKUPS_DB = path.join(config.dataDir, 'backups.json')
const RECOVERY_DB = path.join(config.dataDir, 'recovery.json')
const ACTIVITY_LOGS_DB = path.join(config.dataDir, 'activity-logs.json')

// Per-file async mutex queue to prevent concurrent read-modify-write races
const fileQueues = new Map()

function withLock(filePath, task) {
  const previous = fileQueues.get(filePath) || Promise.resolve()
  const next = previous.then(task, task)
  fileQueues.set(
    filePath,
    next.catch(() => {})
  )
  return next
}

async function ensureDbFile(filePath, defaultData = []) {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  try {
    await fs.access(filePath)
  } catch {
    await fs.writeFile(filePath, JSON.stringify(defaultData, null, 2), 'utf8')
  }
}

async function readJson(filePath) {
  await ensureDbFile(filePath, [])
  const raw = await fs.readFile(filePath, 'utf8')
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

async function writeJson(filePath, data) {
  await ensureDbFile(filePath, [])
  const uniqueSuffix = `${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`
  const tmpPath = `${filePath}.${uniqueSuffix}.tmp`
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8')
  await fs.rename(tmpPath, filePath)
}

export const metadataStore = {
  // Files metadata
  async listFiles() {
    return withLock(FILES_DB, () => readJson(FILES_DB))
  },
  async getFileById(id) {
    return withLock(FILES_DB, async () => {
      const files = await readJson(FILES_DB)
      return files.find((f) => f.id === id) || null
    })
  },
  async addFile(record) {
    return withLock(FILES_DB, async () => {
      const files = await readJson(FILES_DB)
      const updated = [record, ...files]
      await writeJson(FILES_DB, updated)
      return record
    })
  },
  async updateFile(id, patch) {
    return withLock(FILES_DB, async () => {
      const files = await readJson(FILES_DB)
      let updatedRecord = null
      const next = files.map((f) => {
        if (f.id === id) {
          updatedRecord = { ...f, ...patch }
          return updatedRecord
        }
        return f
      })
      if (updatedRecord) {
        await writeJson(FILES_DB, next)
      }
      return updatedRecord
    })
  },
  async removeFile(id) {
    return withLock(FILES_DB, async () => {
      const files = await readJson(FILES_DB)
      const target = files.find((f) => f.id === id)
      if (!target) return null
      const updated = files.filter((f) => f.id !== id)
      await writeJson(FILES_DB, updated)
      return target
    })
  },

  // Backups metadata
  async listBackups() {
    return withLock(BACKUPS_DB, async () => {
      const backups = await readJson(BACKUPS_DB)
      const seen = new Set()
      return backups.filter((b) => {
        if (!b?.id || seen.has(b.id)) return false
        seen.add(b.id)
        return true
      })
    })
  },
  async getBackupById(id) {
    return withLock(BACKUPS_DB, async () => {
      const backups = await readJson(BACKUPS_DB)
      return backups.find((b) => b.id === id) || null
    })
  },
  async addBackup(record) {
    return withLock(BACKUPS_DB, async () => {
      const backups = await readJson(BACKUPS_DB)
      const filtered = backups.filter((b) => b.id !== record.id)
      const updated = [record, ...filtered]
      await writeJson(BACKUPS_DB, updated)
      return record
    })
  },
  async updateBackup(id, patch) {
    return withLock(BACKUPS_DB, async () => {
      const backups = await readJson(BACKUPS_DB)
      let updatedRecord = null
      const next = backups.map((b) => {
        if (b.id === id) {
          updatedRecord = { ...b, ...patch }
          return updatedRecord
        }
        return b
      })
      if (updatedRecord) {
        await writeJson(BACKUPS_DB, next)
      }
      return updatedRecord
    })
  },
  async removeBackup(id) {
    return withLock(BACKUPS_DB, async () => {
      const backups = await readJson(BACKUPS_DB)
      const target = backups.find((b) => b.id === id)
      if (!target) return null
      const updated = backups.filter((b) => b.id !== id)
      await writeJson(BACKUPS_DB, updated)
      return target
    })
  },

  // Recovery jobs metadata
  async listRecoveryJobs() {
    return withLock(RECOVERY_DB, () => readJson(RECOVERY_DB))
  },
  async getRecoveryJobById(id) {
    return withLock(RECOVERY_DB, async () => {
      const jobs = await readJson(RECOVERY_DB)
      return jobs.find((j) => j.id === id) || null
    })
  },
  async addRecoveryJob(record) {
    return withLock(RECOVERY_DB, async () => {
      const jobs = await readJson(RECOVERY_DB)
      const updated = [record, ...jobs]
      await writeJson(RECOVERY_DB, updated)
      return record
    })
  },
  async updateRecoveryJob(id, patch) {
    return withLock(RECOVERY_DB, async () => {
      const jobs = await readJson(RECOVERY_DB)
      let updatedRecord = null
      const next = jobs.map((j) => {
        if (j.id === id) {
          updatedRecord = { ...j, ...patch }
          return updatedRecord
        }
        return j
      })
      if (updatedRecord) {
        await writeJson(RECOVERY_DB, next)
      }
      return updatedRecord
    })
  },
  async markInterruptedRecoveryJobs() {
    return withLock(RECOVERY_DB, async () => {
      const jobs = await readJson(RECOVERY_DB)
      let count = 0
      const now = new Date().toISOString()
      const next = jobs.map((j) => {
        if (j.status === 'in-progress') {
          count += 1
          return {
            ...j,
            status: 'interrupted',
            completedAt: now,
            errors: [
              ...(Array.isArray(j.errors) ? j.errors : []),
              'Recovery job interrupted by backend restart.',
            ],
          }
        }
        return j
      })
      if (count > 0) {
        await writeJson(RECOVERY_DB, next)
      }
      return count
    })
  },

  // Activity logs metadata (bounded persistent audit log)
  async listActivityLogs() {
    return withLock(ACTIVITY_LOGS_DB, () => readJson(ACTIVITY_LOGS_DB))
  },
  async appendActivityLog(entry, maxEntries = 500) {
    return withLock(ACTIVITY_LOGS_DB, async () => {
      const logs = await readJson(ACTIVITY_LOGS_DB)
      const updated = [entry, ...logs].slice(0, maxEntries)
      await writeJson(ACTIVITY_LOGS_DB, updated)
      return entry
    })
  },
}
