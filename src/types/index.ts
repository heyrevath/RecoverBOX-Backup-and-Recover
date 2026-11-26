// ─── Types ───────────────────────────────────────────────────────────────────

export type BackupStatus  = 'completed' | 'running' | 'failed' | 'pending'
export type RecoveryStatus = 'completed' | 'in-progress' | 'partial' | 'failed' | 'interrupted' | 'pending'
export type RecoveryConflictPolicy = 'skip' | 'rename' | 'overwrite' | 'isolate'
export type RecoveryDestinationMode = 'staging' | 'primary'
export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info'
export type LogType = 'document' | 'backup' | 'recovery' | 'system' | 'application'
export type InstanceState = 'running' | 'stopped' | 'pending' | 'terminated'
export type AlarmState = 'OK' | 'ALARM' | 'INSUFFICIENT_DATA'

export interface EC2Instance {
  id: string
  name: string
  type: string
  state: InstanceState
  az: string
  privateIp: string
  publicIp?: string
  cpuUtil: number
  launchTime: string
}

export interface StorageVolume {
  id: string
  name: string
  type: 'gp3' | 'gp2' | 'io1' | 'st1' | 'sc1'
  size: number       // GiB
  used: number       // GiB
  state: 'in-use' | 'available' | 'error'
  attachedTo?: string
}

export interface S3Bucket {
  name: string
  region: string
  size: number       // GB
  objects: number
  versioning: boolean
  encryption: boolean
}

export interface BackupVerificationIssue {
  key: string
  fileId?: string | null
  originalName?: string | null
  reason: string
  expectedSize?: number
  actualSize?: number
  expectedSha256?: string
  actualSha256?: string
  expectedEncryption?: string
  actualEncryption?: string | null
  expectedCount?: number
  actualCount?: number
}

export interface BackupVerificationResult {
  backupId: string
  verified: boolean
  storageProvider: string
  checkedFiles: number
  missingKeys: BackupVerificationIssue[]
  mismatchedKeys: BackupVerificationIssue[]
  errors: string[]
  verifiedAt: string
}

export interface Backup {
  id: string
  name: string
  source: string
  type: 'snapshot' | 'full' | 'incremental'
  status: BackupStatus
  progress?: number
  error?: string | null
  size: number       // MB
  sizeBytes?: number
  fileCount?: number
  createdAt: string
  completedAt?: string
  retentionDays: number
  storageProvider?: string
  s3Bucket?: string
  s3Prefix?: string
  verificationStatus?: 'verified' | 'failed' | 'unverified'
  lastVerifiedAt?: string | null
  verificationSummary?: {
    checkedFiles: number
    missingCount: number
    mismatchedCount: number
    errorCount: number
  } | null
}

export interface RecoveryPreviewFile {
  id: string
  originalName: string
  size: number
  mimeType: string
  sha256: string | null
  conflict: boolean
  conflictingFileId: string | null
}

export interface RecoveryPreview {
  backupId: string
  manifestKey: string
  targetDir: string
  verificationStatus: 'verified' | 'failed' | 'unverified'
  lastVerifiedAt?: string | null
  manifestSummary: {
    name: string
    type: string
    createdAt: string | null
    completedAt: string | null
    fileCount: number
    totalBytes: number
    encryption: string | null
    checksumAlgorithm: string | null
  }
  files: RecoveryPreviewFile[]
  conflictCount: number
  totalBytes: number
  diskAvailableBytes: number
  sufficientDiskSpace: boolean
}

export interface RecoveryJob {
  id: string
  backupId: string
  backupName: string
  destinationMode?: RecoveryDestinationMode
  targetDir?: string
  targetResource?: string
  conflictPolicy?: RecoveryConflictPolicy
  status: RecoveryStatus
  progress: number
  startedAt: string
  completedAt?: string | null
  initiatedBy: string
  totalFiles?: number
  restoredFileCount?: number
  skippedFileCount?: number
  failedFileCount?: number
  restoredBytes?: number
  restoredFiles?: Array<{ id: string; originalName: string; storedFilename: string; restoredPath?: string; size: number; sha256: string; action: string }>
  skippedFiles?: Array<{ fileId: string | null; originalName: string; reason: string }>
  failedFiles?: Array<{ fileId: string | null; originalName: string; key: string; error: string }>
  postRestoreVerification?: {
    verified: boolean
    expectedFileCount: number
    verifiedFileCount: number
    missingFiles: Array<{ originalName: string; reason: string }>
    mismatchedFiles: Array<{ originalName: string; reason: string }>
    verifiedAt: string
  } | null
  errors?: string[]
}

export interface MetricPoint {
  time: string
  cpu: number
  memory: number
  disk: number
  network: number
}

export interface Alarm {
  id: string
  name: string
  metric: string
  state: AlarmState
  threshold: number
  current: number
  unit: string
  resource: string
}

export interface ActivityLog {
  id: string
  type: LogType
  level: Severity
  action?: string
  message: string
  resource: string
  user: string
  timestamp: string
}

export interface FileItem {
  id: string
  name: string
  size: number       // bytes
  type: string
  lastModified: string
  path: string
  isFolder: boolean
}

export interface MonitoringOverview {
  ec2: {
    available: boolean
    region: string
    errorCode?: string
    reason?: string
    instances: Array<{
      id: string
      name: string
      state: string
      type: string
      az: string
      privateIp: string | null
      publicIp: string | null
      launchTime: string | null
    }>
    fetchedAt: string
  }
  metrics: {
    available: boolean
    namespace?: string
    instanceId: string | null
    periodSeconds: number
    startTime: string
    endTime: string
    reason?: string
    cpu: { available: boolean; datapoints: Array<{ timestamp: string; value: number }>; latest: number | null; reason?: string | null }
    network: {
      available: boolean
      datapoints: Array<{ timestamp: string; inBytes: number; outBytes: number }>
      latestInBytes: number | null
      latestOutBytes: number | null
      reason?: string | null
    }
    memory: { available: boolean; datapoints: Array<{ timestamp: string; value: number }>; latest: number | null; reason?: string | null }
    disk: {
      available: boolean
      datapoints: Array<{ timestamp: string; root: number | null; appData: number | null }>
      latestUsedPercent: number | null
      mounts?: Array<{
        path: string
        device: string | null
        fstype: string | null
        available: boolean
        datapoints: Array<{ timestamp: string; value: number }>
        latestUsedPercent: number | null
        reason?: string | null
      }>
      root?: { available: boolean; latestUsedPercent: number | null; device: string | null; fstype: string | null } | null
      appData?: { available: boolean; latestUsedPercent: number | null; device: string | null; fstype: string | null } | null
      reason?: string | null
    }
    alarms: {
      available: boolean
      reason?: string | null
      alarms: Array<{
        id: string
        name: string
        metric: string
        state: AlarmState
        threshold: number | null
        unit: string
        resource: string
        updatedAt: string | null
      }>
    }
    fetchedAt: string
  }
  application: {
    logs: Array<{ id: string; level: string; category: string; message: string; statusCode?: number | null; timestamp: string }>
    errors: Array<{ id: string; level: string; category: string; message: string; statusCode?: number | null; timestamp: string }>
    backupsSummary: {
      total: number
      completed: number
      running: number
      failed: number
      recent: Array<{ id: string; name: string; status: string; storageProvider: string; createdAt: string; error?: string | null }>
    }
    recoverySummary: {
      total: number
      completed: number
      inProgress: number
      partial: number
      failed: number
      recent: Array<{ id: string; backupId: string; backupName: string; status: string; startedAt: string; errors?: string[] }>
    }
    fetchedAt: string
  }
  fetchedAt: string
}
