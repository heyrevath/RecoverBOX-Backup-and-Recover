import path from 'path'
import { fileURLToPath } from 'url'
import dotenv from 'dotenv'

dotenv.config()

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const backendRoot = path.resolve(__dirname, '../..')

const VALID_STORAGE_MODES = new Set(['local', 's3', 'dual'])
const rawStorageMode = (process.env.STORAGE_MODE || 'local').trim().toLowerCase()
const storageMode = VALID_STORAGE_MODES.has(rawStorageMode) ? rawStorageMode : 'local'

function normalizePrefix(value, fallback) {
  const raw = (value || fallback).trim().replace(/^\/+/, '')
  return raw.endsWith('/') ? raw : `${raw}/`
}

export const config = {
  port: Number(process.env.PORT) || 4000,
  nodeEnv: process.env.NODE_ENV || 'development',
  corsOrigins: (
    process.env.CORS_ORIGIN ||
    'http://localhost:5173,http://localhost:5174,http://localhost:8080,http://127.0.0.1:5173,http://127.0.0.1:8080'
  )
    .split(',')
    .map((o) => o.trim())
    .filter((o) => Boolean(o) && o !== '*'),

  storageMode,
  uploadDir: path.resolve(backendRoot, process.env.UPLOAD_DIR || './storage/uploads'),
  recoveryDir: path.resolve(
    backendRoot,
    process.env.RECOVERY_DIR || process.env.UPLOAD_DIR || './storage/uploads'
  ),
  recoveryStagingDir: path.resolve(
    backendRoot,
    process.env.RECOVERY_STAGING_DIR || './storage/restored'
  ),
  backupDir: path.resolve(backendRoot, process.env.BACKUP_DIR || './storage/backups'),
  dataDir: path.resolve(backendRoot, process.env.DATA_DIR || './data'),

  maxFileSizeBytes: (Number(process.env.MAX_FILE_SIZE_MB) || 50) * 1024 * 1024,
  allowedExtensions: new Set([
    '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.csv', '.txt', '.md',
    '.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp',
    '.zip', '.tar', '.gz', '.json', '.xml', '.log'
  ]),

  aws: {
    region: process.env.AWS_REGION || 'ap-south-1',
    s3Bucket: process.env.AWS_S3_BUCKET || '',
    s3UploadPrefix: normalizePrefix(process.env.AWS_S3_UPLOAD_PREFIX, 'uploads/'),
    s3BackupPrefix: normalizePrefix(process.env.AWS_S3_BACKUP_PREFIX, 'backups/'),
    cwNamespace: (process.env.AWS_CW_NAMESPACE || 'RecoverBox').trim() || 'RecoverBox',
    backupEnabled: process.env.AWS_BACKUP_ENABLED === 'true',
    backupCancellationEnabled: process.env.BACKUP_CANCELLATION_ENABLED === 'true',
  },

  auth: {
    enabled: process.env.AUTH_ENABLED !== 'false',
    apiToken: process.env.API_AUTH_TOKEN || '',
  },

  rateLimit: {
    windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000,
    max: Number(process.env.RATE_LIMIT_MAX) || 200,
    mutationMax: Number(process.env.RATE_LIMIT_MUTATION_MAX) || 30,
  },
}
