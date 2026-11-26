import { useState, useEffect, useCallback } from 'react'
import {
  RotateCcw,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  ShieldCheck,
  ShieldAlert,
  Loader,
  Play,
  HardDrive,
  FileText,
  X,
} from 'lucide-react'
import { backupService, recoveryService } from '../services/api'
import { useTheme } from '../context/ThemeContext'
import type {
  Backup,
  RecoveryPreview,
  RecoveryJob,
  RecoveryConflictPolicy,
  RecoveryDestinationMode,
} from '../types'

function formatBytes(bytes?: number | null): string {
  const val = Number(bytes) || 0
  if (val >= 1024 * 1024 * 1024) return `${(val / (1024 * 1024 * 1024)).toFixed(2)} GB`
  if (val >= 1024 * 1024) return `${(val / (1024 * 1024)).toFixed(2)} MB`
  if (val >= 1024) return `${(val / 1024).toFixed(1)} KB`
  return `${val} B`
}

export default function RecoveryPage() {
  const { isDark } = useTheme()

  const [backups, setBackups] = useState<Backup[]>([])
  const [isLoadingBackups, setIsLoadingBackups] = useState(true)
  const [selectedBackupId, setSelectedBackupId] = useState<string>('')

  const [preview, setPreview] = useState<RecoveryPreview | null>(null)
  const [isLoadingPreview, setIsLoadingPreview] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)

  const [jobs, setJobs] = useState<RecoveryJob[]>([])
  const [isLoadingHistory, setIsLoadingHistory] = useState(true)
  const [activeJobId, setActiveJobId] = useState<string | null>(null)

  const [verifyingId, setVerifyingId] = useState<string | null>(null)
  const [showConfirmModal, setShowConfirmModal] = useState(false)
  const [destinationMode, setDestinationMode] = useState<RecoveryDestinationMode>('staging')
  const [conflictPolicy, setConflictPolicy] = useState<RecoveryConflictPolicy>('skip')
  const [confirmOverwrite, setConfirmOverwrite] = useState(false)
  const [allowUnverified, setAllowUnverified] = useState(false)
  const [isInitiating, setIsInitiating] = useState(false)

  const [notification, setNotification] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [inspectedJob, setInspectedJob] = useState<RecoveryJob | null>(null)

  const selectedBackup = backups.find((b) => b.id === selectedBackupId) || null
  const activeJob = jobs.find((j) => j.id === activeJobId) || jobs.find((j) => j.status === 'in-progress') || null

  const loadDiscoveryAndHistory = useCallback(async () => {
    setIsLoadingBackups(true)
    setIsLoadingHistory(true)
    setErrorMsg(null)
    try {
      const [bkpRes, histRes] = await Promise.all([
        recoveryService.listBackups(),
        recoveryService.history(),
      ])
      const discovered: Backup[] = Array.isArray(bkpRes.data?.backups) ? bkpRes.data.backups : []
      const historyJobs: RecoveryJob[] = Array.isArray(histRes.data?.jobs) ? histRes.data.jobs : []
      setBackups(discovered)
      setJobs(historyJobs)
      setSelectedBackupId((prev) => {
        if (prev && discovered.some((b) => b.id === prev)) return prev
        return discovered[0]?.id || ''
      })
    } catch (err: any) {
      setErrorMsg(err?.response?.data?.message || 'Unable to load recovery backups or history from backend.')
    } finally {
      setIsLoadingBackups(false)
      setIsLoadingHistory(false)
    }
  }, [])

  useEffect(() => {
    loadDiscoveryAndHistory()
  }, [loadDiscoveryAndHistory])

  const loadPreview = useCallback(async (backupId: string, mode: RecoveryDestinationMode = destinationMode) => {
    if (!backupId) {
      setPreview(null)
      return
    }
    setIsLoadingPreview(true)
    setPreviewError(null)
    try {
      const res = await recoveryService.preview(backupId, mode)
      setPreview(res.data || null)
    } catch (err: any) {
      setPreview(null)
      setPreviewError(err?.response?.data?.message || 'Failed to load recovery preview for selected backup.')
    } finally {
      setIsLoadingPreview(false)
    }
  }, [destinationMode])

  useEffect(() => {
    loadPreview(selectedBackupId, destinationMode)
  }, [selectedBackupId, destinationMode, loadPreview])

  // Poll active in-progress recovery job
  useEffect(() => {
    const runningJob = jobs.find((j) => j.status === 'in-progress')
    if (!runningJob) return

    const timer = setInterval(async () => {
      try {
        const res = await recoveryService.jobStatus(runningJob.id)
        const updated: RecoveryJob | undefined = res.data?.job
        if (!updated) return

        setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)))

        if (updated.status !== 'in-progress') {
          if (updated.status === 'completed') {
            setNotification(
              `Recovery ${updated.id} completed: ${updated.restoredFileCount ?? 0} restored, ${updated.skippedFileCount ?? 0} skipped.`
            )
          } else if (updated.status === 'partial') {
            setErrorMsg(
              `Recovery ${updated.id} completed partially: ${updated.restoredFileCount ?? 0} restored, ${updated.failedFileCount ?? 0} failed.`
            )
          } else {
            setErrorMsg(`Recovery ${updated.id} ended with status "${updated.status}".`)
          }
          if (selectedBackupId) {
            loadPreview(selectedBackupId)
          }
        }
      } catch {
        // Keep polling on transient error
      }
    }, 1500)

    return () => clearInterval(timer)
  }, [jobs, selectedBackupId, loadPreview])

  const handleVerifyBackup = async (backupId: string) => {
    setVerifyingId(backupId)
    setErrorMsg(null)
    try {
      const res = await backupService.verify(backupId)
      const updated: Backup | undefined = res.data?.backup
      const verified = Boolean(res.data?.verification?.verified)
      if (updated) {
        setBackups((prev) => prev.map((b) => (b.id === backupId ? { ...b, ...updated } : b)))
      }
      if (verified) {
        setNotification(`Backup ${backupId} verified successfully.`)
      } else {
        setErrorMsg(`Backup ${backupId} failed integrity verification.`)
      }
      if (backupId === selectedBackupId) {
        await loadPreview(backupId)
      }
    } catch (err: any) {
      setErrorMsg(err?.response?.data?.message || `Failed to verify backup ${backupId}.`)
    } finally {
      setVerifyingId(null)
    }
  }

  const openRestoreModal = () => {
    setConflictPolicy('skip')
    setConfirmOverwrite(false)
    setAllowUnverified(false)
    setShowConfirmModal(true)
  }

  const handleStartRecovery = async () => {
    if (!selectedBackup) return
    setIsInitiating(true)
    setErrorMsg(null)
    try {
      const res = await recoveryService.restore(selectedBackup.id, {
        destinationMode,
        conflictPolicy: destinationMode === 'staging' ? 'skip' : conflictPolicy,
        confirmOverwrite: destinationMode === 'primary' && conflictPolicy === 'overwrite' ? confirmOverwrite : false,
        allowUnverified,
      })
      const job: RecoveryJob | undefined = res.data?.job
      if (job) {
        setJobs((prev) => [job, ...prev])
        setActiveJobId(job.id)
      }
      setShowConfirmModal(false)
      setNotification(`Restoration initiated for ${selectedBackup.name}`)
    } catch (err: any) {
      setErrorMsg(err?.response?.data?.message || 'Failed to initiate restoration.')
    } finally {
      setIsInitiating(false)
    }
  }

  const isSelectedVerified = (preview?.verificationStatus || selectedBackup?.verificationStatus) === 'verified'
  const canConfirmRestore =
    !isInitiating &&
    Boolean(preview) &&
    preview?.sufficientDiskSpace !== false &&
    (destinationMode === 'staging' || conflictPolicy !== 'overwrite' || confirmOverwrite) &&
    (isSelectedVerified || allowUnverified)

  return (
    <div className="space-y-6">
      {/* Notifications */}
      {notification && (
        <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 rounded-xl flex items-center justify-between text-xs font-medium">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <span>{notification}</span>
          </div>
          <button onClick={() => setNotification(null)} className="hover:opacity-80">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="p-3 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300 rounded-xl flex items-center justify-between text-xs font-medium">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400" />
            <span>{errorMsg}</span>
          </div>
          <button onClick={() => setErrorMsg(null)} className="hover:opacity-80">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Active Recovery Progress Banner */}
      {activeJob && (
        <div className={`rounded-2xl border p-5 space-y-3 ${
          isDark ? 'bg-slate-900/90 border-blue-900/60 text-slate-100' : 'bg-blue-50/50 border-blue-200 text-slate-800'
        }`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold">
              {activeJob.status === 'in-progress' ? (
                <Loader className="w-4 h-4 animate-spin text-blue-600 dark:text-blue-400" />
              ) : activeJob.status === 'completed' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              )}
              <span>
                Recovery Job <span className="font-mono">{activeJob.id}</span> ({activeJob.backupName})
              </span>
            </div>
            <span className="text-xs font-semibold capitalize px-2.5 py-0.5 rounded-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
              {activeJob.status} · {activeJob.progress ?? 0}%
            </span>
          </div>

          <div className="w-full h-2 bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${
                activeJob.status === 'failed'
                  ? 'bg-rose-500'
                  : activeJob.status === 'partial' || activeJob.status === 'interrupted'
                    ? 'bg-amber-500'
                    : 'bg-blue-600'
              }`}
              style={{ width: `${activeJob.progress ?? 0}%` }}
            />
          </div>

          <div className="flex flex-wrap gap-4 text-xs text-slate-600 dark:text-slate-300">
            <span>Restored: <strong>{activeJob.restoredFileCount ?? 0}</strong></span>
            <span>Skipped: <strong>{activeJob.skippedFileCount ?? 0}</strong></span>
            <span>Failed: <strong>{activeJob.failedFileCount ?? 0}</strong></span>
            <span>Total Bytes: <strong>{formatBytes(activeJob.restoredBytes)}</strong></span>
            {activeJob.targetDir && (
              <span className="font-mono">Destination: <strong>{activeJob.targetDir}</strong></span>
            )}
            {activeJob.postRestoreVerification && (
              <span>
                Integrity:{' '}
                <strong className={activeJob.postRestoreVerification.verified ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                  {activeJob.postRestoreVerification.verified
                    ? `Verified (${activeJob.postRestoreVerification.verifiedFileCount}/${activeJob.postRestoreVerification.expectedFileCount})`
                    : 'Verification Failed'}
                </strong>
              </span>
            )}
          </div>
        </div>
      )}

      {/* Main Recovery Card */}
      <div className={`rounded-2xl shadow-sm border p-6 md:p-8 space-y-6 transition-colors duration-200 ${
        isDark ? 'bg-[#0f172a] border-slate-800 text-slate-100' : 'bg-white border-slate-200/60 text-slate-800'
      }`}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
          <div>
            <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100">Restore from S3 Backup</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Discover verified S3 snapshots, preview contents, and restore onto primary application storage
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadDiscoveryAndHistory}
              disabled={isLoadingBackups}
              className="border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 px-3 py-2 rounded-lg text-sm font-medium transition-colors inline-flex items-center gap-1.5"
            >
              <RefreshCw className={`w-4 h-4 ${isLoadingBackups ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
            <button
              onClick={openRestoreModal}
              disabled={!selectedBackup || isLoadingPreview || !preview}
              className="bg-[#1d6ee5] hover:bg-blue-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-medium transition-colors inline-flex items-center gap-2 shadow-xs"
            >
              <Play className="w-4 h-4" />
              <span>Start Restoration</span>
            </button>
          </div>
        </div>

        {/* Backup Discovery Grid */}
        <div className="space-y-3">
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
            Discovered S3 Recovery Snapshots
          </label>

          {isLoadingBackups ? (
            <div className="py-10 text-center text-sm text-slate-400 dark:text-slate-500 flex items-center justify-center gap-2">
              <Loader className="w-4 h-4 animate-spin" />
              <span>Discovering S3 backups...</span>
            </div>
          ) : backups.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-400 dark:text-slate-500 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
              No completed S3 backups discovered yet.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {backups.map((b) => {
                const isSelected = selectedBackupId === b.id
                const vStatus = b.verificationStatus || 'unverified'
                return (
                  <div
                    key={b.id}
                    onClick={() => setSelectedBackupId(b.id)}
                    className={`p-4 rounded-xl border cursor-pointer transition-all space-y-2 ${
                      isSelected
                        ? 'border-blue-500 bg-blue-50/50 dark:bg-blue-950/40 ring-2 ring-blue-500/20'
                        : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-sm text-slate-800 dark:text-slate-100 truncate">{b.name}</span>
                      <input
                        type="radio"
                        name="snapshot"
                        checked={isSelected}
                        onChange={() => setSelectedBackupId(b.id)}
                        className="text-blue-600 focus:ring-blue-500"
                      />
                    </div>

                    <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                      {b.id} · {b.fileCount ?? 0} file(s) · {formatBytes(b.sizeBytes ?? b.size * 1024 * 1024)}
                    </p>

                    <div className="flex items-center justify-between gap-2 pt-1">
                      <span className="text-[11px] text-slate-400 dark:text-slate-500">
                        {new Date(b.createdAt).toLocaleString()}
                      </span>

                      {vStatus === 'verified' ? (
                        <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-2 py-0.5 rounded-full inline-flex items-center gap-1">
                          <ShieldCheck className="w-3 h-3" /> Verified
                        </span>
                      ) : vStatus === 'failed' ? (
                        <span className="text-[11px] font-medium text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-2 py-0.5 rounded-full inline-flex items-center gap-1">
                          <ShieldAlert className="w-3 h-3" /> Failed
                        </span>
                      ) : (
                        <span className="text-[11px] font-medium text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 px-2 py-0.5 rounded-full inline-flex items-center gap-1">
                          <AlertTriangle className="w-3 h-3" /> Unverified
                        </span>
                      )}
                    </div>

                    {vStatus !== 'verified' && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          handleVerifyBackup(b.id)
                        }}
                        disabled={verifyingId === b.id}
                        className="w-full mt-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-emerald-300 dark:border-emerald-700/60 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 inline-flex items-center justify-center gap-1.5"
                      >
                        {verifyingId === b.id ? (
                          <>
                            <Loader className="w-3 h-3 animate-spin" />
                            <span>Verifying S3 Integrity...</span>
                          </>
                        ) : (
                          <>
                            <ShieldCheck className="w-3 h-3" />
                            <span>Verify Backup Now</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Recovery Preview Panel */}
        {selectedBackupId && (
          <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-200">Recovery Preview</h3>
              {preview && (
                <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1 font-mono">
                    <HardDrive className="w-3.5 h-3.5" />
                    Target: {preview.targetDir}
                  </span>
                  <span>
                    Available Disk: <strong>{formatBytes(preview.diskAvailableBytes)}</strong>
                  </span>
                </div>
              )}
            </div>

            {isLoadingPreview ? (
              <div className="py-8 text-center text-xs text-slate-400 flex items-center justify-center gap-2">
                <Loader className="w-4 h-4 animate-spin" />
                <span>Validating S3 manifest and checking conflicts...</span>
              </div>
            ) : previewError ? (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
                {previewError}
              </div>
            ) : preview ? (
              <div className="space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                    <div className="text-slate-500 dark:text-slate-400">Documents</div>
                    <div className="text-base font-bold mt-0.5">{preview.manifestSummary.fileCount}</div>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                    <div className="text-slate-500 dark:text-slate-400">Recovery Size</div>
                    <div className="text-base font-bold mt-0.5">{formatBytes(preview.totalBytes)}</div>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                    <div className="text-slate-500 dark:text-slate-400">Filename Conflicts</div>
                    <div className={`text-base font-bold mt-0.5 ${preview.conflictCount > 0 ? 'text-amber-600 dark:text-amber-400' : ''}`}>
                      {preview.conflictCount}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                    <div className="text-slate-500 dark:text-slate-400">Disk Capacity</div>
                    <div className={`text-base font-bold mt-0.5 ${preview.sufficientDiskSpace ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                      {preview.sufficientDiskSpace ? 'Sufficient' : 'Insufficient'}
                    </div>
                  </div>
                </div>

                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-slate-600 dark:text-slate-300">
                        <th className="py-2.5 px-3 font-semibold">Document</th>
                        <th className="py-2.5 px-3 font-semibold">Type</th>
                        <th className="py-2.5 px-3 font-semibold">Size</th>
                        <th className="py-2.5 px-3 font-semibold">Conflict Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {preview.files.map((f) => (
                        <tr key={f.id}>
                          <td className="py-2 px-3 font-medium text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5">
                            <FileText className="w-3.5 h-3.5 text-slate-400" />
                            <span>{f.originalName}</span>
                          </td>
                          <td className="py-2 px-3 text-slate-500 dark:text-slate-400 font-mono">{f.mimeType}</td>
                          <td className="py-2 px-3 text-slate-600 dark:text-slate-300">{formatBytes(f.size)}</td>
                          <td className="py-2 px-3">
                            {f.conflict ? (
                              <span className="text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 px-2 py-0.5 rounded-full">
                                Existing file conflict
                              </span>
                            ) : (
                              <span className="text-emerald-700 dark:text-emerald-400">Ready</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}
          </div>
        )}

        {/* Recovery History Table */}
        <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
          <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-200">Restoration History</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200/90 dark:border-slate-800 text-sm text-slate-800 dark:text-slate-200 font-semibold">
                  <th className="pb-3.5 font-semibold">Job ID</th>
                  <th className="pb-3.5 font-semibold">Backup</th>
                  <th className="pb-3.5 font-semibold">Policy</th>
                  <th className="pb-3.5 font-semibold">Status</th>
                  <th className="pb-3.5 font-semibold">Files (R/S/F)</th>
                  <th className="pb-3.5 font-semibold">Started At</th>
                  <th className="pb-3.5 font-semibold">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {isLoadingHistory ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-sm text-slate-400">Loading recovery history...</td>
                  </tr>
                ) : jobs.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-sm text-slate-400">No recovery operations recorded yet.</td>
                  </tr>
                ) : jobs.map((j) => (
                  <tr key={j.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40 transition-colors">
                    <td className="py-3.5 text-sm font-mono text-slate-600 dark:text-slate-400">{j.id}</td>
                    <td className="py-3.5 text-sm text-slate-800 dark:text-slate-100 font-medium">{j.backupName}</td>
                    <td className="py-3.5 text-sm capitalize text-slate-600 dark:text-slate-400">{j.conflictPolicy || 'skip'}</td>
                    <td className="py-3.5 text-sm">
                      {j.status === 'completed' && (
                        <span className="text-emerald-700 dark:text-emerald-400 font-medium text-xs bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-2.5 py-0.5 rounded-full inline-flex items-center gap-1">
                          <CheckCircle2 className="w-3 h-3" /> Completed
                        </span>
                      )}
                      {j.status === 'in-progress' && (
                        <span className="text-blue-700 dark:text-blue-400 font-medium text-xs bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 px-2.5 py-0.5 rounded-full inline-flex items-center gap-1">
                          <Loader className="w-3 h-3 animate-spin" /> In Progress ({j.progress}%)
                        </span>
                      )}
                      {(j.status === 'partial' || j.status === 'interrupted') && (
                        <span className="text-amber-700 dark:text-amber-400 font-medium text-xs bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 px-2.5 py-0.5 rounded-full inline-flex items-center gap-1 capitalize">
                          <AlertTriangle className="w-3 h-3" /> {j.status}
                        </span>
                      )}
                      {j.status === 'failed' && (
                        <span className="text-rose-700 dark:text-rose-400 font-medium text-xs bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-2.5 py-0.5 rounded-full inline-flex items-center gap-1">
                          <AlertCircle className="w-3 h-3" /> Failed
                        </span>
                      )}
                    </td>
                    <td className="py-3.5 text-xs font-mono text-slate-600 dark:text-slate-300">
                      {j.restoredFileCount ?? 0} / {j.skippedFileCount ?? 0} / {j.failedFileCount ?? 0}
                    </td>
                    <td className="py-3.5 text-sm text-slate-600 dark:text-slate-400">
                      {new Date(j.startedAt).toLocaleString()}
                    </td>
                    <td className="py-3.5 text-xs">
                      {(j.errors?.length || j.failedFiles?.length) ? (
                        <button
                          type="button"
                          onClick={() => setInspectedJob(j)}
                          className="text-rose-600 dark:text-rose-400 hover:underline font-medium"
                        >
                          View Errors ({j.errors?.length || j.failedFiles?.length})
                        </button>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Restore Confirmation Modal */}
      {showConfirmModal && selectedBackup && preview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl border border-slate-200 dark:border-slate-800 max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Confirm S3 Restoration</h3>
              <button onClick={() => setShowConfirmModal(false)} className="text-slate-400 hover:text-slate-600 p-1">
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Restore <strong>{preview.manifestSummary.fileCount}</strong> file(s) ({formatBytes(preview.totalBytes)}) from{' '}
              <span className="font-semibold text-slate-800 dark:text-slate-100">{selectedBackup.name}</span> into{' '}
              <span className="font-mono">{preview.targetDir}</span>.
            </p>

            <div className="space-y-2 text-xs">
              <label className="block font-semibold text-slate-700 dark:text-slate-300">Restoration Destination</label>
              <select
                value={destinationMode}
                onChange={(e) => {
                  setDestinationMode(e.target.value as RecoveryDestinationMode)
                  setConfirmOverwrite(false)
                }}
                className="w-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 rounded-lg px-3 py-2 text-slate-800 dark:text-slate-100"
              >
                <option value="staging">Isolated Staging Directory (Preserves active uploads &amp; data)</option>
                <option value="primary">Primary Application Storage</option>
              </select>
            </div>

            {destinationMode === 'primary' && (
              <div className="space-y-2 text-xs">
                <label className="block font-semibold text-slate-700 dark:text-slate-300">Conflict Policy</label>
                <select
                  value={conflictPolicy}
                  onChange={(e) => {
                    setConflictPolicy(e.target.value as RecoveryConflictPolicy)
                    setConfirmOverwrite(false)
                  }}
                  className="w-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 rounded-lg px-3 py-2 text-slate-800 dark:text-slate-100"
                >
                  <option value="skip">Skip existing files (Recommended)</option>
                  <option value="rename">Rename restored duplicates</option>
                  <option value="overwrite">Overwrite existing files</option>
                </select>
              </div>
            )}

            {destinationMode === 'primary' && conflictPolicy === 'overwrite' && (
              <label className="flex items-start gap-2 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmOverwrite}
                  onChange={(e) => setConfirmOverwrite(e.target.checked)}
                  className="mt-0.5"
                />
                <span>I confirm overwriting existing files on primary storage after S3 checksum verification succeeds.</span>
              </label>
            )}

            {!isSelectedVerified && (
              <div className="space-y-2 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-300">
                <p className="font-semibold">
                  Warning: Backup status is "{preview.verificationStatus}".
                </p>
                <p>
                  Unverified or failed backups may contain missing or corrupted objects. We strongly recommend running{' '}
                  <strong>Verify Backup Now</strong> before restoring.
                </p>
                <label className="flex items-start gap-2 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={allowUnverified}
                    onChange={(e) => setAllowUnverified(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>Administrator override: proceed with unverified backup restoration.</span>
                </label>
              </div>
            )}

            <div className="flex items-center gap-2 pt-2">
              <button
                onClick={handleStartRecovery}
                disabled={!canConfirmRestore}
                className="flex-1 px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-medium text-xs rounded-lg transition-colors"
              >
                {isInitiating ? 'Starting...' : 'Confirm Restore'}
              </button>
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                className="px-4 py-2 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium text-xs rounded-lg transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Job Error Details Modal */}
      {inspectedJob && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl border border-slate-200 dark:border-slate-800 max-w-lg w-full p-6 space-y-4">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
              <h3 className="text-base font-bold text-rose-600 dark:text-rose-400">
                Recovery Errors ({inspectedJob.id})
              </h3>
              <button onClick={() => setInspectedJob(null)} className="text-slate-400 hover:text-slate-600 p-1">
                <X className="w-4 h-4" />
              </button>
            </div>
            <ul className="space-y-1.5 text-xs max-h-72 overflow-y-auto">
              {(inspectedJob.errors || []).map((err, i) => (
                <li key={i} className="p-2 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 font-mono break-all">
                  {err}
                </li>
              ))}
            </ul>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setInspectedJob(null)}
                className="px-4 py-2 bg-slate-100 dark:bg-slate-800 rounded-lg text-xs font-medium"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
