import fs from 'fs/promises'
import fsSync from 'fs'
import path from 'path'
import { config } from '../config/env.js'

/**
 * Local filesystem storage service.
 * Designed to map cleanly to an AWS EBS mount (e.g., /srv/app-data) in EC2 production.
 */
export const localStorageService = {
  async ensureDirectories() {
    await fs.mkdir(config.uploadDir, { recursive: true })
    await fs.mkdir(config.backupDir, { recursive: true })
    await fs.mkdir(config.dataDir, { recursive: true })
  },

  resolveUploadPath(storedFilename) {
    const safeName = path.basename(storedFilename)
    return path.join(config.uploadDir, safeName)
  },

  async fileExists(storedFilename) {
    try {
      await fs.access(this.resolveUploadPath(storedFilename))
      return true
    } catch {
      return false
    }
  },

  async deleteFile(storedFilename) {
    const target = this.resolveUploadPath(storedFilename)
    try {
      await fs.unlink(target)
      return true
    } catch (err) {
      if (err.code === 'ENOENT') return false
      throw err
    }
  },

  /**
   * Creates a real local snapshot of all currently uploaded files inside backupDir/<backupId>.
   * Returns total bytes and file count backed up locally.
   */
  async createLocalSnapshot(backupId, fileRecords) {
    const targetDir = path.join(config.backupDir, path.basename(backupId))
    await fs.mkdir(targetDir, { recursive: true })

    let totalBytes = 0
    let copiedCount = 0

    for (const file of fileRecords) {
      const srcPath = this.resolveUploadPath(file.storedFilename)
      const destPath = path.join(targetDir, path.basename(file.storedFilename))
      try {
        const stat = await fs.stat(srcPath)
        await fs.copyFile(srcPath, destPath)
        totalBytes += stat.size
        copiedCount += 1
      } catch (err) {
        if (err.code !== 'ENOENT') throw err
      }
    }

    const manifest = {
      backupId,
      createdAt: new Date().toISOString(),
      fileCount: copiedCount,
      totalBytes,
      storageProvider: 'local-fs',
    }
    await fs.writeFile(path.join(targetDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')

    return { totalBytes, fileCount: copiedCount, snapshotPath: targetDir }
  },

  async deleteLocalSnapshot(backupId) {
    const targetDir = path.join(config.backupDir, path.basename(backupId))
    if (fsSync.existsSync(targetDir)) {
      await fs.rm(targetDir, { recursive: true, force: true })
      return true
    }
    return false
  },

  async verifyLocalSnapshot(backupId) {
    const safeId = path.basename(String(backupId || ''))
    const targetDir = path.join(config.backupDir, safeId)
    const manifestPath = path.join(targetDir, 'manifest.json')
    const verifiedAt = new Date().toISOString()

    const missingKeys = []
    const mismatchedKeys = []
    const errors = []
    let checkedFiles = 0

    if (!fsSync.existsSync(targetDir)) {
      missingKeys.push({ key: targetDir, reason: 'Local snapshot directory missing' })
      errors.push(`Local snapshot directory for "${safeId}" was not found.`)
      return {
        backupId: safeId,
        verified: false,
        storageProvider: 'local',
        checkedFiles: 0,
        missingKeys,
        mismatchedKeys,
        errors,
        verifiedAt,
      }
    }

    let manifest = null
    try {
      const raw = await fs.readFile(manifestPath, 'utf8')
      manifest = JSON.parse(raw)
    } catch (err) {
      if (err.code === 'ENOENT') {
        missingKeys.push({ key: 'manifest.json', reason: 'Local manifest.json missing' })
        errors.push('Local snapshot manifest.json was not found.')
      } else {
        errors.push('Local snapshot manifest.json is unreadable or invalid JSON.')
      }
    }

    const entries = await fs.readdir(targetDir, { withFileTypes: true })
    let actualTotalBytes = 0
    for (const entry of entries) {
      if (!entry.isFile() || entry.name === 'manifest.json') continue
      const stat = await fs.stat(path.join(targetDir, entry.name))
      checkedFiles += 1
      actualTotalBytes += stat.size
    }

    if (manifest) {
      if (typeof manifest.fileCount === 'number' && checkedFiles !== manifest.fileCount) {
        mismatchedKeys.push({
          key: 'manifest.json',
          reason: 'file_count_mismatch',
          expectedCount: manifest.fileCount,
          actualCount: checkedFiles,
        })
      }
      if (typeof manifest.totalBytes === 'number' && actualTotalBytes !== manifest.totalBytes) {
        mismatchedKeys.push({
          key: 'manifest.json',
          reason: 'total_bytes_mismatch',
          expectedSize: manifest.totalBytes,
          actualSize: actualTotalBytes,
        })
      }
    }

    return {
      backupId: safeId,
      verified: missingKeys.length === 0 && mismatchedKeys.length === 0 && errors.length === 0,
      storageProvider: 'local',
      checkedFiles,
      missingKeys,
      mismatchedKeys,
      errors,
      verifiedAt,
    }
  },
}
