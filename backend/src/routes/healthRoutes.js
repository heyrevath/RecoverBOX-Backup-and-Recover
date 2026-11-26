import { Router } from 'express'
import fs from 'fs/promises'
import path from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { config } from '../config/env.js'
import { metadataStore } from '../services/metadataStore.js'
import { s3BackupService } from '../services/aws/s3BackupService.js'

const execFileAsync = promisify(execFile)
const router = Router()

const S3_HEALTH_CACHE_MS = 30 * 1000
let s3HealthCache = { data: null, expiresAt: 0 }

async function checkS3Connectivity() {
  if (!s3BackupService.isConfigured()) {
    return { configured: false, accessible: false, error: null }
  }
  const now = Date.now()
  if (s3HealthCache.data && now < s3HealthCache.expiresAt) {
    return s3HealthCache.data
  }

  let result
  try {
    await s3BackupService.verifyBucketAccess()
    result = { configured: true, accessible: true, error: null }
  } catch (err) {
    result = { configured: true, accessible: false, error: err?.message || 'S3 bucket unreachable.' }
  }
  s3HealthCache = { data: result, expiresAt: now + S3_HEALTH_CACHE_MS }
  return result
}

function isSubPath(targetPath, parentPath) {
  const rel = path.relative(path.resolve(parentPath), path.resolve(targetPath))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

const DOCKER_DESKTOP_FSTYPES = new Set([
  'fakeowner',
  'virtiofs',
  'fuse.grpcfuse',
  'fuse.osxfs',
  'osxfs',
  '9p',
  'drvfs',
])
const BLOCK_EBS_FSTYPES = new Set(['ext4', 'ext3', 'xfs', 'btrfs'])

function parseMountEntries(mountsText) {
  return mountsText
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(/\s+/)
      return {
        source: parts[0] || '',
        mountPoint: parts[1] || '',
        fsType: parts[2] || '',
        options: parts[3] || '',
      }
    })
}

export function parseDfPosixOutput(stdout) {
  const lines = String(stdout || '')
    .trim()
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  if (lines.length < 2) return null

  const lastLine = lines[lines.length - 1]
  const cols = lastLine.split(/\s+/)
  if (cols.length < 5) return null

  const totalKb = Number(cols[cols.length - 5])
  const usedKb = Number(cols[cols.length - 4])
  const availKb = Number(cols[cols.length - 3])
  if (!Number.isFinite(totalKb) || !Number.isFinite(usedKb) || !Number.isFinite(availKb) || totalKb <= 0) {
    return null
  }

  const totalBytes = totalKb * 1024
  const usedBytes = usedKb * 1024
  const availableBytes = availKb * 1024
  const usedPercent = Number(((usedBytes / totalBytes) * 100).toFixed(1))

  return {
    totalBytes,
    availableBytes,
    usedBytes,
    usedPercent,
  }
}

export function calculateStatfsCapacity(stats) {
  if (!stats) return null
  const fragmentSize = Number(stats.frsize) > 0 ? Number(stats.frsize) : Number(stats.bsize)
  if (!Number.isFinite(fragmentSize) || fragmentSize <= 0) return null

  const totalBytes = Number(stats.blocks) * fragmentSize
  const availableBytes = Number(stats.bavail) * fragmentSize
  const usedBytes = Math.max(0, totalBytes - availableBytes)
  const usedPercent = totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(1)) : null

  return {
    totalBytes,
    availableBytes,
    usedBytes,
    usedPercent,
  }
}

async function getFilesystemCapacity(targetPath) {
  try {
    const { stdout } = await execFileAsync('df', ['-k', '-P', targetPath], { timeout: 3000 })
    const parsed = parseDfPosixOutput(stdout)
    if (parsed) return parsed
  } catch {
    // Fall back to fs.statfs if df is unavailable
  }

  try {
    const stats = await fs.statfs(targetPath)
    return calculateStatfsCapacity(stats)
  } catch {
    return null
  }
}

export async function detectStorageEnvironment({
  platform = process.platform,
  ebsMountPath = process.env.EBS_MOUNT_PATH || '/srv/app-data',
  uploadDir = config.uploadDir,
  backupDir = config.backupDir,
  dataDir = config.dataDir,
  readMounts = () => fs.readFile('/proc/mounts', 'utf8'),
} = {}) {
  if (platform === 'darwin') {
    return {
      platform,
      environment: 'local-development',
      label: 'Local Development Storage',
      isEbs: false,
      capacitySource: 'Host filesystem statistics (macOS)',
      ebs: {
        mountPath: ebsMountPath,
        mounted: false,
        directoriesMapped: false,
        warning: null,
      },
    }
  }

  if (platform === 'linux') {
    let mountsText = ''
    try {
      mountsText = await readMounts()
    } catch {
      mountsText = ''
    }

    const entries = parseMountEntries(mountsText)
    const isDockerDesktop = entries.some(
      (e) =>
        DOCKER_DESKTOP_FSTYPES.has(e.fsType) ||
        e.source.startsWith('/run/host_mark/') ||
        e.options.includes('desktop-containerd')
    )

    if (isDockerDesktop) {
      return {
        platform,
        environment: 'docker-local',
        label: 'Local Docker Development Storage',
        isEbs: false,
        capacitySource: 'Host bind-mount filesystem statistics (Docker Desktop)',
        ebs: {
          mountPath: ebsMountPath,
          mounted: false,
          directoriesMapped: false,
          warning: null,
        },
      }
    }

    const ebsEntry = entries.find((e) => e.mountPoint === ebsMountPath)
    const ebsMounted = Boolean(ebsEntry && BLOCK_EBS_FSTYPES.has(ebsEntry.fsType))
    const dirsMapped =
      isSubPath(uploadDir, ebsMountPath) &&
      isSubPath(backupDir, ebsMountPath) &&
      isSubPath(dataDir, ebsMountPath)

    if (ebsMounted && dirsMapped) {
      return {
        platform,
        environment: 'ec2-ebs',
        label: 'Primary EBS Storage',
        isEbs: true,
        capacitySource: `EBS filesystem statistics (${ebsEntry.fsType})`,
        ebs: {
          mountPath: ebsMountPath,
          mounted: true,
          directoriesMapped: true,
          warning: null,
        },
      }
    }

    const warning = !ebsMounted
      ? `EBS mount "${ebsMountPath}" is not mounted. Storage is reported conservatively as non-EBS.`
      : `Application directories (UPLOAD_DIR, BACKUP_DIR, DATA_DIR) are not mapped under "${ebsMountPath}".`

    return {
      platform,
      environment: 'linux-host',
      label: 'Local Linux / Container Storage',
      isEbs: false,
      capacitySource: 'Host filesystem statistics (Linux)',
      ebs: {
        mountPath: ebsMountPath,
        mounted: ebsMounted,
        directoriesMapped: dirsMapped,
        warning,
      },
    }
  }

  return {
    platform,
    environment: 'local-host',
    label: 'Local Host Storage',
    isEbs: false,
    capacitySource: `Host filesystem statistics (${platform})`,
    ebs: {
      mountPath: ebsMountPath,
      mounted: false,
      directoriesMapped: false,
      warning: null,
    },
  }
}

router.get('/', async (_req, res, next) => {
  try {
    let storageWritable = false
    try {
      await fs.access(config.uploadDir, fs.constants.W_OK)
      storageWritable = true
    } catch {
      storageWritable = false
    }

    const capacity = await getFilesystemCapacity(config.uploadDir)

    const [files, backups, storageEnv, s3Status] = await Promise.all([
      metadataStore.listFiles(),
      metadataStore.listBackups(),
      detectStorageEnvironment(),
      checkS3Connectivity(),
    ])

    res.json({
      status: storageWritable ? 'ok' : 'degraded',
      service: 'recoverbox-backend',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      storage: {
        mode: config.storageMode,
        platform: storageEnv.platform,
        environment: storageEnv.environment,
        label: storageEnv.label,
        isEbs: storageEnv.isEbs,
        capacitySource: storageEnv.capacitySource,
        ebs: storageEnv.ebs,
        uploadDir: config.uploadDir,
        backupDir: config.backupDir,
        dataDir: config.dataDir,
        writable: storageWritable,
        capacity,
      },
      aws: {
        region: config.aws.region,
        s3Configured: s3Status.configured,
        s3Accessible: s3Status.accessible,
        s3Error: s3Status.error,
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
