import type {
  EC2Instance, StorageVolume, S3Bucket, Backup,
  RecoveryJob, MetricPoint, Alarm, ActivityLog, FileItem
} from '../types'

// ── Files matching exact screenshot ────────────────────────────────────
export const mockFiles: FileItem[] = [
  { id: 'f-001', name: 'Q4_Financial_Report.pdf', size: 1258291, type: 'application/pdf', lastModified: '2025-10-28T10:00:00Z', path: '/', isFolder: false },
  { id: 'f-002', name: 'Project_Proposal_Alpha.docx', size: 870400, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', lastModified: '2025-11-02T14:30:00Z', path: '/', isFolder: false },
  { id: 'f-003', name: 'Employee_Handbook_v3.pdf', size: 3250585, type: 'application/pdf', lastModified: '2025-11-10T09:15:00Z', path: '/', isFolder: false },
  { id: 'f-004', name: 'Marketing_Assets_Q4.zip', size: 15728640, type: 'application/zip', lastModified: '2025-11-15T16:45:00Z', path: '/', isFolder: false },
  { id: 'f-005', name: 'System_Architecture_Diagram.png', size: 281600, type: 'image/png', lastModified: '2025-11-18T11:20:00Z', path: '/', isFolder: false },
]

// ── EC2 Instances ──────────────────────────────────────────────────────
export const mockEC2Instances: EC2Instance[] = [
  { id: 'i-0abc1234', name: 'prod-web-01',   type: 't3.large',  state: 'running', az: 'ap-south-1a', privateIp: '10.0.1.10', publicIp: '13.234.100.5', cpuUtil: 42, launchTime: '2025-10-01T08:00:00Z' },
  { id: 'i-0abc1235', name: 'prod-app-01',   type: 'c5.xlarge', state: 'running', az: 'ap-south-1b', privateIp: '10.0.2.11', publicIp: '13.234.100.6', cpuUtil: 68, launchTime: '2025-10-01T08:00:00Z' },
  { id: 'i-0abc1236', name: 'prod-db-01',    type: 'r5.large',  state: 'running', az: 'ap-south-1a', privateIp: '10.0.3.12', cpuUtil: 31, launchTime: '2025-10-01T08:00:00Z' },
  { id: 'i-0abc1237', name: 'staging-web-01',type: 't3.medium', state: 'stopped', az: 'ap-south-1b', privateIp: '10.0.4.13', cpuUtil: 0, launchTime: '2025-11-01T10:00:00Z' },
]

// ── EBS Volumes ────────────────────────────────────────────────────────
export const mockEBSVolumes: StorageVolume[] = [
  { id: 'vol-0abc001', name: 'prod-web-01-root', type: 'gp3', size: 100,  used: 65,  state: 'in-use', attachedTo: 'i-0abc1234' },
  { id: 'vol-0abc002', name: 'prod-app-01-data', type: 'gp3', size: 500,  used: 320, state: 'in-use', attachedTo: 'i-0abc1235' },
  { id: 'vol-0abc003', name: 'prod-db-01-data',  type: 'io1', size: 1000, used: 740, state: 'in-use', attachedTo: 'i-0abc1236' },
]

// ── S3 Buckets ─────────────────────────────────────────────────────────
export const mockS3Buckets: S3Bucket[] = [
  { name: 'recoverbox-prod-backups', region: 'ap-south-1', size: 1240, objects: 8420, versioning: true, encryption: true },
  { name: 'recoverbox-dr-secondary', region: 'ap-southeast-1', size: 2100, objects: 9800, versioning: true, encryption: true },
]

// ── Backups ────────────────────────────────────────────────────────────
export const mockBackups: Backup[] = [
  { id: 'bkp-001', name: 'prod-db-01-daily', source: 'vol-0abc003', type: 'snapshot', status: 'completed', size: 24576, createdAt: '2025-11-20T02:00:00Z', completedAt: '2025-11-20T02:18:00Z', retentionDays: 30 },
  { id: 'bkp-002', name: 'prod-web-01-snap', source: 'i-0abc1234', type: 'snapshot', status: 'completed', size: 12800, createdAt: '2025-11-20T02:00:00Z', completedAt: '2025-11-20T02:10:00Z', retentionDays: 7 },
  { id: 'bkp-003', name: 's3-prod-backups-inc', source: 's3://recoverbox-prod-backups', type: 'incremental', status: 'completed', size: 4096, createdAt: '2025-11-19T22:00:00Z', completedAt: '2025-11-19T22:05:00Z', retentionDays: 14 },
  { id: 'bkp-004', name: 'prod-app-01-full', source: 'vol-0abc002', type: 'full', status: 'running', size: 0, createdAt: '2025-11-20T14:00:00Z', retentionDays: 30 },
  { id: 'bkp-005', name: 'staging-weekly', source: 'i-0abc1237', type: 'full', status: 'failed', size: 0, createdAt: '2025-11-18T00:00:00Z', retentionDays: 7 },
]

// ── Recovery Jobs ──────────────────────────────────────────────────────
export const mockRecoveryJobs: RecoveryJob[] = [
  { id: 'rcv-001', backupId: 'bkp-001', backupName: 'prod-db-01-daily', targetResource: 'vol-0abc099', status: 'completed', progress: 100, startedAt: '2025-11-18T10:00:00Z', completedAt: '2025-11-18T10:35:00Z', initiatedBy: 'admin@recoverbox.io' },
  { id: 'rcv-002', backupId: 'bkp-002', backupName: 'prod-web-01-snap', targetResource: 'vol-0abc100', status: 'in-progress', progress: 65, startedAt: '2025-11-20T14:30:00Z', initiatedBy: 'admin@recoverbox.io' },
]

// ── Metrics ────────────────────────────────────────────────────────────
const hours = Array.from({ length: 24 }, (_, i) => `${i.toString().padStart(2, '0')}:00`)
export const mockMetrics: MetricPoint[] = hours.map((time, i) => ({
  time,
  cpu: Math.floor(25 + 30 * Math.sin(i / 4) + 5),
  memory: Math.floor(55 + 15 * Math.cos(i / 6) + 4),
  disk: Math.floor(70 + 5 * Math.sin(i / 8) + 2),
  network: Math.floor(10 + 20 * Math.abs(Math.sin(i / 3)) + 3),
}))

// ── Alarms ─────────────────────────────────────────────────────────────
export const mockAlarms: Alarm[] = [
  { id: 'alm-001', name: 'High CPU - prod-app-01', metric: 'CPUUtilization', state: 'ALARM', threshold: 80, current: 92, unit: '%', resource: 'i-0abc1235' },
  { id: 'alm-002', name: 'Low Disk - prod-db-01', metric: 'DiskFreePercent', state: 'OK', threshold: 10, current: 28, unit: '%', resource: 'vol-0abc003' },
  { id: 'alm-003', name: 'Network In - prod-web-01', metric: 'NetworkIn', state: 'OK', threshold: 1000, current: 420, unit: 'MB/s', resource: 'i-0abc1234' },
]

// ── Activity Logs ─────────────────────────────────────────────────────
export const mockLogs: ActivityLog[] = [
  { id: 'log-001', type: 'backup', level: 'info', message: 'EBS snapshot completed: vol-0abc003', resource: 'vol-0abc003', user: 'scheduler', timestamp: '2025-11-20T02:18:00Z' },
  { id: 'log-002', type: 'recovery', level: 'info', message: 'Volume restored: vol-0abc099', resource: 'vol-0abc099', user: 'admin@recoverbox.io', timestamp: '2025-11-18T10:35:00Z' },
  { id: 'log-003', type: 'system', level: 'high', message: 'High CPU utilization detected on prod-app-01', resource: 'i-0abc1235', user: 'cloudwatch', timestamp: '2025-11-20T14:15:00Z' },
]
