import { useState, useEffect, useCallback, useMemo } from 'react'
import { Link } from 'react-router-dom'
import {
  HardDrive,
  Database,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  ShieldCheck,
  ShieldAlert,
  RotateCw,
  ArrowRight,
  FileText,
  Archive,
  Activity,
  Server,
  Loader,
} from 'lucide-react'
import { Card } from '../components/ui'
import { useTheme } from '../context/ThemeContext'
import {
  fileService,
  backupService,
  recoveryService,
  healthService,
  logsService,
  monitoringService,
} from '../services/api'
import type { Backup, RecoveryJob, ActivityLog, MonitoringOverview } from '../types'

interface HealthResponse {
  status: string
  storage?: {
    mode?: string
    platform?: string
    environment?: string
    label?: string
    isEbs?: boolean
    capacitySource?: string
    ebs?: {
      mountPath: string
      mounted: boolean
      directoriesMapped: boolean
      warning: string | null
    }
    uploadDir?: string
    writable?: boolean
    capacity?: {
      totalBytes: number
      availableBytes: number
      usedBytes: number
      usedPercent: number | null
    } | null
  }
  aws?: {
    region?: string
    s3Configured?: boolean
    s3Accessible?: boolean
    s3Error?: string | null
    s3Bucket?: string | null
  }
}

function formatBytes(bytes?: number | null): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return 'Unavailable'
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${bytes} B`
}

export function selectLatestVerifiedBackup(backups: Backup[]): Backup | null {
  const verifiedOrFailed = backups.filter(
    (b) => Boolean(b.lastVerifiedAt) && (b.verificationStatus === 'verified' || b.verificationStatus === 'failed')
  )
  if (verifiedOrFailed.length === 0) return null
  return [...verifiedOrFailed].sort(
    (a, b) => new Date(b.lastVerifiedAt || 0).getTime() - new Date(a.lastVerifiedAt || 0).getTime()
  )[0]
}

export function getBackupHealthDisplay({
  apiAvailable,
  mergedBackups,
  latestBackup,
  latestVerifiedBackup,
}: {
  apiAvailable: boolean
  mergedBackups: Backup[]
  latestBackup: Backup | null
  latestVerifiedBackup: Backup | null
}) {
  if (!apiAvailable) {
    return {
      latestStatus: 'Unavailable',
      verificationState: 'unavailable' as const,
      verificationLabel: 'Unavailable',
      sha256Label: 'Unavailable',
    }
  }
  if (mergedBackups.length === 0 || !latestBackup) {
    return {
      latestStatus: 'No Backups',
      verificationState: 'none' as const,
      verificationLabel: 'No Backups',
      sha256Label: 'No Backups',
    }
  }
  if (!latestVerifiedBackup) {
    return {
      latestStatus: latestBackup.status,
      verificationState: 'unverified' as const,
      verificationLabel: 'Unverified',
      sha256Label: 'Not Yet Verified',
    }
  }
  if (latestVerifiedBackup.verificationStatus === 'verified') {
    return {
      latestStatus: latestBackup.status,
      verificationState: 'verified' as const,
      verificationLabel: 'Verified',
      sha256Label: 'Passed',
    }
  }
  return {
    latestStatus: latestBackup.status,
    verificationState: 'failed' as const,
    verificationLabel: 'Failed',
    sha256Label: 'Failed',
  }
}

export default function DashboardPage() {
  const { isDark } = useTheme()
  const [isLoading, setIsLoading] = useState(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const [documentCount, setDocumentCount] = useState<number | null>(null)
  const [documentBytes, setDocumentBytes] = useState<number | null>(null)
  const [backups, setBackups] = useState<Backup[]>([])
  const [recoveryPoints, setRecoveryPoints] = useState<Backup[]>([])
  const [backupsApiAvailable, setBackupsApiAvailable] = useState(true)
  const [recoveryJobs, setRecoveryJobs] = useState<RecoveryJob[]>([])
  const [health, setHealth] = useState<HealthResponse | null>(null)
  const [recentLogs, setRecentLogs] = useState<ActivityLog[]>([])
  const [monitoring, setMonitoring] = useState<MonitoringOverview | null>(null)

  const loadDashboard = useCallback(async (manual = false) => {
    if (manual) setIsRefreshing(true)
    setErrorMsg(null)

    const results = await Promise.allSettled([
      fileService.list(),
      backupService.list(),
      recoveryService.listBackups(),
      recoveryService.history(),
      healthService.check(),
      logsService.list({ limit: '6' }),
      monitoringService.overview(1),
    ])

    const [filesRes, backupsRes, recPointsRes, recHistRes, healthRes, logsRes, monRes] = results

    if (filesRes.status === 'fulfilled') {
      const files = Array.isArray(filesRes.value.data?.files) ? filesRes.value.data.files : []
      setDocumentCount(files.length)
      setDocumentBytes(files.reduce((sum: number, f: any) => sum + (Number(f.size) || 0), 0))
    } else {
      setDocumentCount(null)
      setDocumentBytes(null)
    }

    if (backupsRes.status === 'fulfilled') {
      setBackups(Array.isArray(backupsRes.value.data?.backups) ? backupsRes.value.data.backups : [])
    }

    if (recPointsRes.status === 'fulfilled') {
      setRecoveryPoints(Array.isArray(recPointsRes.value.data?.backups) ? recPointsRes.value.data.backups : [])
    }

    setBackupsApiAvailable(backupsRes.status === 'fulfilled' || recPointsRes.status === 'fulfilled')

    if (recHistRes.status === 'fulfilled') {
      setRecoveryJobs(Array.isArray(recHistRes.value.data?.jobs) ? recHistRes.value.data.jobs : [])
    }

    if (healthRes.status === 'fulfilled') {
      setHealth(healthRes.value.data || null)
    }

    if (logsRes.status === 'fulfilled') {
      setRecentLogs(Array.isArray(logsRes.value.data?.logs) ? logsRes.value.data.logs : [])
    }

    if (monRes.status === 'fulfilled') {
      setMonitoring(monRes.value.data || null)
    }

    const allFailed = results.every((r) => r.status === 'rejected')
    if (allFailed) {
      setErrorMsg('Unable to reach RecoverBOX backend APIs.')
    }

    setIsLoading(false)
    setIsRefreshing(false)
  }, [])

  useEffect(() => {
    loadDashboard(false)
  }, [loadDashboard])

  // Deduplicate backups by ID (merging local metadata with S3-discovered backups without double counting)
  const mergedBackups = useMemo(() => {
    const map = new Map<string, Backup>()
    for (const b of backups) {
      map.set(b.id, b)
    }
    for (const rp of recoveryPoints) {
      if (!map.has(rp.id)) {
        map.set(rp.id, rp)
      }
    }
    return Array.from(map.values()).sort(
      (a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
    )
  }, [backups, recoveryPoints])

  const successfulBackups = mergedBackups.filter((b) => b.status === 'completed')
  const failedBackups = mergedBackups.filter((b) => b.status === 'failed')
  const latestBackup = mergedBackups[0] || null
  const lastSuccessfulBackup = successfulBackups[0] || null
  const latestVerifiedBackup = useMemo(() => selectLatestVerifiedBackup(mergedBackups), [mergedBackups])
  const backupHealth = useMemo(
    () =>
      getBackupHealthDisplay({
        apiAvailable: backupsApiAvailable,
        mergedBackups,
        latestBackup,
        latestVerifiedBackup,
      }),
    [backupsApiAvailable, mergedBackups, latestBackup, latestVerifiedBackup]
  )

  const successfulRecoveries = recoveryJobs.filter((j) => j.status === 'completed')
  const failedRecoveries = recoveryJobs.filter(
    (j) => j.status === 'failed' || j.status === 'partial' || j.status === 'interrupted'
  )

  const s3Backups = mergedBackups.filter((b) => b.storageProvider === 'aws-s3' && b.status === 'completed')
  const totalS3BackupBytes = s3Backups.reduce((sum, b) => sum + (Number(b.sizeBytes) || 0), 0)

  const uploadDir = health?.storage?.uploadDir || null
  const storageLabel = health?.storage?.label || 'Local Storage'
  const capacitySource = health?.storage?.capacitySource || 'Host filesystem statistics'
  const ebsWarning = health?.storage?.ebs?.warning || null
  const capacity = health?.storage?.capacity || null

  if (isLoading) {
    return (
      <div className="py-20 flex flex-col items-center justify-center text-slate-400 dark:text-slate-500 text-sm gap-2">
        <Loader className="w-5 h-5 animate-spin text-blue-600" />
        <span>Loading RecoverBOX backup and recovery status...</span>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {errorMsg && (
        <div className="p-3.5 rounded-xl border bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300 text-xs font-medium flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Header Banner */}
      <div className={`rounded-2xl border p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4 ${
        isDark ? 'bg-[#0f172a] border-slate-800 text-slate-100' : 'bg-white border-slate-200/90 text-slate-900 shadow-xs'
      }`}>
        <div>
          <span className={`text-xs font-bold uppercase tracking-wider ${
            health?.status === 'ok' ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'
          }`}>
            {health?.status === 'ok' ? 'Backup & Recovery Ready' : 'Storage Check Required'}
          </span>
          <h2 className="text-xl sm:text-2xl font-extrabold tracking-tight mt-1">
            RecoverBOX Protection Overview
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Document protection, SHA-256 backup verification, and S3 disaster recovery status
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            onClick={() => loadDashboard(true)}
            disabled={isRefreshing}
            className="px-3 py-2 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-blue-600' : ''}`} />
            <span>Refresh</span>
          </button>
          <Link
            to="/backups"
            className="px-4 py-2 bg-[#1d6ee5] hover:bg-blue-700 text-white text-xs font-bold rounded-lg inline-flex items-center gap-1.5"
          >
            <Archive className="w-3.5 h-3.5" />
            <span>Manage Backups</span>
          </Link>
          <Link
            to="/restore"
            className="px-4 py-2 border border-sky-500/60 text-sky-700 dark:text-sky-400 bg-sky-50/60 dark:bg-slate-900/60 hover:bg-sky-100 dark:hover:bg-sky-950/40 rounded-lg text-xs font-bold inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Restore Data</span>
          </Link>
        </div>
      </div>

      {/* 1. Backup Overview */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        <Card>
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-semibold">
            <span>Protected Documents</span>
            <FileText className="w-4 h-4 text-blue-600" />
          </div>
          <p className="text-2xl font-black mt-2">{documentCount === null ? 'Unavailable' : documentCount}</p>
          <p className="text-[11px] text-slate-400 mt-1">{formatBytes(documentBytes)} total</p>
        </Card>

        <Card>
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-semibold">
            <span>Total Backups</span>
            <Archive className="w-4 h-4 text-indigo-600" />
          </div>
          <p className="text-2xl font-black mt-2">{mergedBackups.length}</p>
          <p className="text-[11px] text-slate-400 mt-1">Local &amp; S3 combined</p>
        </Card>

        <Card>
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-semibold">
            <span>Successful Backups</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="text-2xl font-black mt-2 text-emerald-600 dark:text-emerald-400">{successfulBackups.length}</p>
          <p className="text-[11px] text-slate-400 mt-1">Completed snapshots</p>
        </Card>

        <Card>
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-semibold">
            <span>Failed Backups</span>
            <AlertCircle className="w-4 h-4 text-rose-600" />
          </div>
          <p className={`text-2xl font-black mt-2 ${failedBackups.length > 0 ? 'text-rose-600 dark:text-rose-400' : ''}`}>
            {failedBackups.length}
          </p>
          <p className="text-[11px] text-slate-400 mt-1">Require attention</p>
        </Card>

        <Card className="col-span-2 sm:col-span-1">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-semibold">
            <span>Last Successful Backup</span>
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="text-sm font-bold mt-2 truncate">
            {lastSuccessfulBackup ? new Date(lastSuccessfulBackup.completedAt || lastSuccessfulBackup.createdAt).toLocaleString() : 'None'}
          </p>
          <p className="text-[11px] text-slate-400 mt-1 truncate">
            {lastSuccessfulBackup ? lastSuccessfulBackup.name : 'No backups completed yet'}
          </p>
        </Card>
      </div>

      {/* 2. Backup Health & 4. Recovery Overview */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
            <h3 className="text-sm font-bold">Backup Health &amp; Integrity</h3>
            <Link to="/backups" className="text-xs text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-1">
              <span>Verify Backups</span>
              <ArrowRight className="w-3 h-3" />
            </Link>
          </div>
          <div className="grid grid-cols-2 gap-3 pt-4 text-xs">
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <div className="text-slate-500 dark:text-slate-400">Latest Backup Status</div>
              <div className="font-bold capitalize mt-1">{backupHealth.latestStatus}</div>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <div className="text-slate-500 dark:text-slate-400">Latest Verification</div>
              <div className="font-bold capitalize mt-1 flex items-center gap-1">
                {backupHealth.verificationState === 'verified' ? (
                  <span className="text-emerald-600 dark:text-emerald-400 inline-flex items-center gap-1">
                    <ShieldCheck className="w-3.5 h-3.5" /> {backupHealth.verificationLabel}
                  </span>
                ) : backupHealth.verificationState === 'failed' ? (
                  <span className="text-rose-600 dark:text-rose-400 inline-flex items-center gap-1">
                    <ShieldAlert className="w-3.5 h-3.5" /> {backupHealth.verificationLabel}
                  </span>
                ) : backupHealth.verificationState === 'unverified' ? (
                  <span className="text-amber-600 dark:text-amber-400">{backupHealth.verificationLabel}</span>
                ) : (
                  <span className="text-slate-500 dark:text-slate-400">{backupHealth.verificationLabel}</span>
                )}
              </div>
              {latestVerifiedBackup?.lastVerifiedAt && (
                <div className="text-[10px] text-slate-400 mt-0.5 truncate">
                  {latestVerifiedBackup.id} · {new Date(latestVerifiedBackup.lastVerifiedAt).toLocaleString()}
                </div>
              )}
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <div className="text-slate-500 dark:text-slate-400">SHA-256 Integrity</div>
              <div className="font-bold mt-1">{backupHealth.sha256Label}</div>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <div className="text-slate-500 dark:text-slate-400">S3 Destination &amp; Encryption</div>
              <div className="font-bold mt-1 truncate">
                {health?.aws?.s3Accessible
                  ? `${health.aws.s3Bucket} (Connected · AES256)`
                  : health?.aws?.s3Configured
                    ? `${health.aws.s3Bucket} (Unreachable)`
                    : 'Unavailable'}
              </div>
            </div>
          </div>
        </Card>

        <Card>
          <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
            <h3 className="text-sm font-bold">Recovery Overview</h3>
            <Link to="/restore" className="text-xs text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-1">
              <span>Restore Data</span>
              <ArrowRight className="w-3 h-3" />
            </Link>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-4 text-xs">
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <div className="text-slate-500 dark:text-slate-400">Total Recoveries</div>
              <div className="text-lg font-black mt-1">{recoveryJobs.length}</div>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <div className="text-slate-500 dark:text-slate-400">Successful</div>
              <div className="text-lg font-black text-emerald-600 dark:text-emerald-400 mt-1">{successfulRecoveries.length}</div>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <div className="text-slate-500 dark:text-slate-400">Failed / Partial</div>
              <div className={`text-lg font-black mt-1 ${failedRecoveries.length > 0 ? 'text-rose-600 dark:text-rose-400' : ''}`}>
                {failedRecoveries.length}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <div className="text-slate-500 dark:text-slate-400">S3 Recovery Points</div>
              <div className="text-lg font-black text-blue-600 dark:text-blue-400 mt-1">{recoveryPoints.length}</div>
            </div>
          </div>
          <div className="pt-4">
            <Link
              to="/restore"
              className="w-full py-2 bg-[#1d6ee5] hover:bg-blue-700 text-white rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Open Disaster Recovery &amp; Restore</span>
            </Link>
          </div>
        </Card>
      </div>

      {/* 3. Backup History */}
      <Card noPadding>
        <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold">Recent Backup History</h3>
            <p className="text-xs text-slate-400 mt-0.5">Actual local and AWS S3 backup snapshots</p>
          </div>
          <Link to="/backups" className="text-xs text-blue-600 dark:text-blue-400 hover:underline font-semibold">
            View All
          </Link>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50/80 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 uppercase text-[11px] border-b border-slate-100 dark:border-slate-800">
              <tr>
                <th className="py-3 px-4">Backup ID</th>
                <th className="py-3 px-4">Created</th>
                <th className="py-3 px-4">Files</th>
                <th className="py-3 px-4">Size</th>
                <th className="py-3 px-4">Destination</th>
                <th className="py-3 px-4">Verification</th>
                <th className="py-3 px-4">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {mergedBackups.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-400">No backups recorded yet.</td>
                </tr>
              ) : (
                mergedBackups.slice(0, 5).map((b) => (
                  <tr key={b.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                    <td className="py-3 px-4 font-mono font-semibold">{b.id}</td>
                    <td className="py-3 px-4 text-slate-500 dark:text-slate-400">{new Date(b.createdAt).toLocaleString()}</td>
                    <td className="py-3 px-4">{b.fileCount ?? '—'}</td>
                    <td className="py-3 px-4">{formatBytes(b.sizeBytes ?? b.size * 1024 * 1024)}</td>
                    <td className="py-3 px-4">
                      {b.storageProvider === 'aws-s3' ? 'AWS S3' : 'Local'}
                    </td>
                    <td className="py-3 px-4 capitalize">
                      {b.verificationStatus === 'verified' ? (
                        <span className="text-emerald-600 dark:text-emerald-400 font-semibold">Verified</span>
                      ) : b.verificationStatus === 'failed' ? (
                        <span className="text-rose-600 dark:text-rose-400 font-semibold">Failed</span>
                      ) : (
                        <span className="text-amber-600 dark:text-amber-400">Unverified</span>
                      )}
                    </td>
                    <td className="py-3 px-4 flex items-center gap-3">
                      <Link to="/backups" className="text-blue-600 dark:text-blue-400 hover:underline">View</Link>
                      <Link to="/restore" className="text-sky-600 dark:text-sky-400 hover:underline">Restore</Link>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* 5. Storage Overview & 7. Infrastructure Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
            <h3 className="text-sm font-bold">Storage Overview</h3>
            <HardDrive className="w-4 h-4 text-slate-400" />
          </div>
          <div className="space-y-3 pt-4 text-xs">
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1.5">
              <div className="flex items-center justify-between gap-2 font-semibold">
                <span>{storageLabel}</span>
                <span className="font-mono text-slate-500 truncate max-w-[60%]" title={uploadDir || ''}>
                  {uploadDir || 'Unavailable'}
                </span>
              </div>
              <div className="text-slate-500 dark:text-slate-400">
                {capacity
                  ? `${formatBytes(capacity.usedBytes)} used of ${formatBytes(capacity.totalBytes)} (${capacity.usedPercent ?? 0}% used · ${formatBytes(capacity.availableBytes)} free)`
                  : 'Capacity Unavailable'}
              </div>
              <div className="text-[11px] text-slate-400 dark:text-slate-500">
                {capacitySource}
              </div>
              {ebsWarning && (
                <div className="mt-1.5 p-2 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-[11px] flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>{ebsWarning}</span>
                </div>
              )}
            </div>

            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
              <div className="flex items-center justify-between font-semibold">
                <span className="inline-flex items-center gap-1.5">
                  <Database className="w-3.5 h-3.5 text-blue-600" /> S3 Backup Destination
                </span>
                <span className="font-mono text-slate-500">{health?.aws?.s3Bucket || 'Unavailable'}</span>
              </div>
              <div className="text-slate-500 dark:text-slate-400">
                {health?.aws?.s3Accessible
                  ? `${s3Backups.length} completed S3 backup(s) · ${formatBytes(totalS3BackupBytes)} stored`
                  : health?.aws?.s3Configured
                    ? `S3 bucket unreachable${health.aws.s3Error ? `: ${health.aws.s3Error}` : ''}`
                    : 'S3 backup destination unavailable'}
              </div>
            </div>
          </div>
        </Card>

        <Card>
          <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <Server className="w-4 h-4 text-blue-600" />
              <h3 className="text-sm font-bold">Infrastructure Summary</h3>
            </div>
            <Link to="/monitoring" className="text-xs text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-1">
              <span>Detailed Monitoring</span>
              <ArrowRight className="w-3 h-3" />
            </Link>
          </div>
          <div className="grid grid-cols-2 gap-3 pt-4 text-xs">
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <div className="text-slate-500 dark:text-slate-400">EC2 Instances</div>
              <div className="font-bold mt-1">
                {monitoring?.ec2?.available ? `${monitoring.ec2.instances.length} discovered` : 'Unavailable'}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <div className="text-slate-500 dark:text-slate-400">CPU Utilization</div>
              <div className="font-bold mt-1">
                {monitoring?.metrics?.cpu?.available && monitoring.metrics.cpu.latest !== null
                  ? `${monitoring.metrics.cpu.latest}%`
                  : 'Unavailable'}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <div className="text-slate-500 dark:text-slate-400">Memory Utilization</div>
              <div className="font-bold mt-1">
                {monitoring?.metrics?.memory?.available && monitoring.metrics.memory.latest !== null
                  ? `${monitoring.metrics.memory.latest}%`
                  : 'Unavailable'}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <div className="text-slate-500 dark:text-slate-400">Disk Utilization</div>
              <div className="font-bold mt-1">
                {monitoring?.metrics?.disk?.available && monitoring.metrics.disk.latestUsedPercent !== null
                  ? `${monitoring.metrics.disk.latestUsedPercent}%`
                  : 'Unavailable'}
              </div>
            </div>
          </div>
        </Card>
      </div>

      {/* 6. Recent Activity */}
      <Card noPadding>
        <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-blue-600" />
            <h3 className="text-sm font-bold">Recent Activity</h3>
          </div>
          <Link to="/logs" className="text-xs text-blue-600 dark:text-blue-400 hover:underline font-semibold">
            View All Logs
          </Link>
        </div>
        <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
          {recentLogs.length === 0 ? (
            <div className="p-6 text-center text-slate-400">No recent activity recorded yet.</div>
          ) : (
            recentLogs.map((log) => (
              <div key={log.id} className="p-3.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="px-2 py-0.5 rounded text-[10px] font-semibold uppercase bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                    {log.type}
                  </span>
                  <span className="font-medium text-slate-800 dark:text-slate-100 truncate">{log.message}</span>
                </div>
                <span className="text-[11px] text-slate-400 shrink-0">
                  {new Date(log.timestamp).toLocaleString()}
                </span>
              </div>
            ))
          )}
        </div>
      </Card>
    </div>
  )
}
