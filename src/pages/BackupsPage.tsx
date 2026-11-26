import { useState, useMemo, useEffect } from 'react'
import {
  RotateCcw,
  Plus,
  Search,
  CheckCircle2,
  AlertCircle,
  Loader,
  ShieldCheck,
  ShieldAlert,
  X
} from 'lucide-react'
import { backupService } from '../services/api'
import { useTheme } from '../context/ThemeContext'
import type { Backup, BackupStatus, BackupVerificationResult } from '../types'

export function dedupeBackupsById(items: Backup[]): Backup[] {
  const seen = new Set<string>()
  return items.filter((b) => {
    if (!b?.id || seen.has(b.id)) return false
    seen.add(b.id)
    return true
  })
}

export function upsertBackupById(prev: Backup[], created: Backup): Backup[] {
  return [created, ...prev.filter((b) => b.id !== created.id)]
}

export default function BackupsPage() {
  const { isDark } = useTheme()
  const [backups, setBackups] = useState<Backup[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [filter, setFilter] = useState<BackupStatus | 'all'>('all')
  const [search, setSearch] = useState('')
  const [showModal, setShowModal] = useState(false)
  const [isTriggering, setIsTriggering] = useState(false)
  const [newBackupName, setNewBackupName] = useState('')
  const [selectedSource, setSelectedSource] = useState('local-app-data')
  const [backupType, setBackupType] = useState<'snapshot' | 'full' | 'incremental'>('snapshot')
  const [backupTarget, setBackupTarget] = useState<'local' | 's3'>('local')
  const [verifyingIds, setVerifyingIds] = useState<Record<string, boolean>>({})
  const [verificationDetails, setVerificationDetails] = useState<Record<string, BackupVerificationResult>>({})
  const [activeVerificationModal, setActiveVerificationModal] = useState<BackupVerificationResult | null>(null)

  useEffect(() => {
    let active = true
    const loadBackups = async () => {
      try {
        const res = await backupService.list()
        if (!active) return
        setBackups(Array.isArray(res.data?.backups) ? dedupeBackupsById(res.data.backups) : [])
      } catch (err: any) {
        if (!active) return
        setErrorMsg(err?.response?.data?.message || 'Unable to load backup history from backend.')
      } finally {
        if (active) setIsLoading(false)
      }
    }
    loadBackups()
    return () => { active = false }
  }, [])

  // Poll running asynchronous backups (e.g., S3 backups) until completed or failed
  useEffect(() => {
    const hasRunning = backups.some((b) => b.status === 'running')
    if (!hasRunning) return

    const timer = setInterval(async () => {
      try {
        const res = await backupService.list()
        if (Array.isArray(res.data?.backups)) {
          setBackups(dedupeBackupsById(res.data.backups))
        }
      } catch {
        // Keep polling on transient error
      }
    }, 2000)

    return () => clearInterval(timer)
  }, [backups])

  const filtered = useMemo(() => {
    return backups.filter((b) => {
      const matchStatus = filter === 'all' || b.status === filter
      const matchSearch =
        search.trim() === '' ||
        b.name.toLowerCase().includes(search.toLowerCase()) ||
        b.source.toLowerCase().includes(search.toLowerCase())
      return matchStatus && matchSearch
    })
  }, [backups, filter, search])

  const handleCreateBackup = async (e: React.FormEvent) => {
    e.preventDefault()
    setIsTriggering(true)
    setErrorMsg(null)

    try {
      const res = await backupService.trigger({
        name: newBackupName.trim() || undefined,
        source: selectedSource,
        type: backupType,
        target: backupTarget,
      })
      if (res.data?.backup) {
        setBackups((prev) => upsertBackupById(prev, res.data.backup))
      }
      setShowModal(false)
      setNewBackupName('')
    } catch (err: any) {
      setErrorMsg(err?.response?.data?.message || 'Failed to trigger backup.')
    } finally {
      setIsTriggering(false)
    }
  }

  const handleDelete = async (id: string, name: string) => {
    if (!confirm(`Delete backup ${name}?`)) return
    try {
      await backupService.delete(id)
      setBackups((prev) => prev.filter((b) => b.id !== id))
    } catch (err: any) {
      setErrorMsg(err?.response?.data?.message || `Failed to delete backup ${name}.`)
    }
  }

  const handleVerify = async (backup: Backup) => {
    setVerifyingIds((prev) => ({ ...prev, [backup.id]: true }))
    setErrorMsg(null)
    try {
      const res = await backupService.verify(backup.id)
      const verification: BackupVerificationResult | undefined = res.data?.verification
      const updatedBackup: Backup | undefined = res.data?.backup

      if (updatedBackup) {
        setBackups((prev) => prev.map((b) => (b.id === backup.id ? { ...b, ...updatedBackup } : b)))
      }
      if (verification) {
        setVerificationDetails((prev) => ({ ...prev, [backup.id]: verification }))
        if (!verification.verified) {
          setActiveVerificationModal(verification)
        }
      }
    } catch (err: any) {
      setErrorMsg(err?.response?.data?.message || `Failed to verify backup ${backup.name}.`)
    } finally {
      setVerifyingIds((prev) => ({ ...prev, [backup.id]: false }))
    }
  }

  return (
    <div className="space-y-6">
      {/* Main Card */}
      <div className={`rounded-2xl shadow-sm border p-6 md:p-8 space-y-6 transition-colors duration-200 ${
        isDark ? 'bg-[#0f172a] border-slate-800 text-slate-100' : 'bg-white border-slate-200/60 text-slate-800'
      }`}>
        {/* Error Banner */}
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

        {/* Top Controls Row */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowModal(true)}
              className="bg-[#1d6ee5] hover:bg-blue-700 text-white px-4 py-2 rounded-lg text-sm font-medium transition-colors inline-flex items-center gap-2 shadow-xs"
            >
              <Plus className="w-4 h-4" />
              <span>Create Backup</span>
            </button>
            <div className="flex items-center border border-slate-200 dark:border-slate-700 rounded-lg p-0.5 bg-slate-50 dark:bg-slate-900 text-xs">
              {(['all', 'completed', 'running', 'failed'] as const).map((s) => (
                <button
                  key={s}
                  onClick={() => setFilter(s)}
                  className={`px-3 py-1.5 rounded-md capitalize font-medium transition-colors ${
                    filter === s
                      ? 'bg-white dark:bg-slate-800 shadow-xs text-blue-600 dark:text-blue-400 font-semibold'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>

          {/* Search Box */}
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search backups..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-56 sm:w-64 border border-slate-200 dark:border-slate-700 rounded-lg pl-9 pr-3 py-2 text-sm text-slate-700 dark:text-slate-200 placeholder:text-slate-400 dark:placeholder:text-slate-500 bg-white dark:bg-slate-900 focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
          </div>
        </div>

        {/* Backups Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200/90 dark:border-slate-800 text-sm text-slate-800 dark:text-slate-200 font-semibold">
                <th className="pb-3.5 font-semibold">Backup Name</th>
                <th className="pb-3.5 font-semibold">Source Resource</th>
                <th className="pb-3.5 font-semibold">Type</th>
                <th className="pb-3.5 font-semibold">Status</th>
                <th className="pb-3.5 font-semibold">Size</th>
                <th className="pb-3.5 font-semibold">Date</th>
                <th className="pb-3.5 font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {isLoading ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-400 dark:text-slate-500 text-sm">
                    Loading backups from backend...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-400 dark:text-slate-500 text-sm">
                    No backups recorded yet. Click "Create Backup" to take a local snapshot.
                  </td>
                </tr>
              ) : filtered.map((b) => (
                <tr key={b.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40 transition-colors">
                  <td className="py-3.5 text-sm text-slate-800 dark:text-slate-100 font-medium">
                    <div className="flex items-center gap-2">
                      <span>{b.name}</span>
                      <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                        b.storageProvider === 'aws-s3'
                          ? 'bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                      }`}>
                        {b.storageProvider === 'aws-s3' ? 'AWS S3' : 'Local'}
                      </span>
                    </div>
                    {typeof b.fileCount === 'number' && (
                      <div className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">
                        {b.fileCount} file(s)
                      </div>
                    )}
                  </td>
                  <td className="py-3.5 text-sm text-slate-600 dark:text-slate-400 font-mono">
                    {b.source}
                  </td>
                  <td className="py-3.5 text-sm text-slate-700 dark:text-slate-300 capitalize">
                    {b.type}
                  </td>
                  <td className="py-3.5 text-sm">
                    <div className="flex flex-col gap-1 items-start">
                      {b.status === 'completed' && (
                        <span className="text-emerald-700 dark:text-emerald-400 font-medium text-xs inline-flex items-center gap-1 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-2.5 py-0.5 rounded-full">
                          <CheckCircle2 className="w-3 h-3" /> Completed
                        </span>
                      )}
                      {b.status === 'running' && (
                        <span className="text-blue-700 dark:text-blue-400 font-medium text-xs inline-flex items-center gap-1 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 px-2.5 py-0.5 rounded-full">
                          <Loader className="w-3 h-3 animate-spin" /> In Progress{typeof b.progress === 'number' ? ` (${b.progress}%)` : ''}
                        </span>
                      )}
                      {b.status === 'failed' && (
                        <div className="flex flex-col gap-0.5 items-start">
                          <span className="text-rose-700 dark:text-rose-400 font-medium text-xs inline-flex items-center gap-1 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-2.5 py-0.5 rounded-full">
                            <AlertCircle className="w-3 h-3" /> Failed
                          </span>
                          {b.error && (
                            <span className="text-[11px] text-rose-600 dark:text-rose-400 max-w-xs truncate" title={b.error}>
                              {b.error}
                            </span>
                          )}
                        </div>
                      )}
                      {verifyingIds[b.id] ? (
                        <span className="text-blue-600 dark:text-blue-400 text-[11px] inline-flex items-center gap-1">
                          <Loader className="w-3 h-3 animate-spin" /> Verifying integrity...
                        </span>
                      ) : b.verificationStatus === 'verified' ? (
                        <span className="text-emerald-600 dark:text-emerald-400 text-[11px] inline-flex items-center gap-1">
                          <ShieldCheck className="w-3 h-3" /> Verified
                          {b.lastVerifiedAt ? ` · ${new Date(b.lastVerifiedAt).toLocaleString()}` : ''}
                        </span>
                      ) : b.verificationStatus === 'failed' ? (
                        <button
                          type="button"
                          onClick={() => verificationDetails[b.id] && setActiveVerificationModal(verificationDetails[b.id])}
                          className="text-rose-600 dark:text-rose-400 text-[11px] inline-flex items-center gap-1 hover:underline"
                        >
                          <ShieldAlert className="w-3 h-3" /> Verification Failed
                          {b.lastVerifiedAt ? ` · ${new Date(b.lastVerifiedAt).toLocaleString()}` : ''}
                        </button>
                      ) : null}
                    </div>
                  </td>
                  <td className="py-3.5 text-sm text-slate-700 dark:text-slate-300">
                    {b.size >= 1024
                      ? `${(b.size / 1024).toFixed(1)} GB`
                      : b.size > 0
                      ? `${b.size.toFixed(2)} MB`
                      : (b as any).sizeBytes > 0
                      ? `${Math.max(1, Math.round((b as any).sizeBytes / 1024))} KB`
                      : '0 KB'}
                  </td>
                  <td className="py-3.5 text-sm text-slate-600 dark:text-slate-400">
                    {new Date(b.createdAt).toLocaleDateString()}
                  </td>
                  <td className="py-3.5">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleVerify(b)}
                        disabled={b.status === 'running' || Boolean(verifyingIds[b.id])}
                        className="border border-emerald-300 dark:border-emerald-600/50 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 disabled:opacity-50 px-3 py-1 rounded-md text-sm font-normal bg-white dark:bg-slate-900/50 transition-colors inline-flex items-center gap-1"
                      >
                        {verifyingIds[b.id] ? (
                          <>
                            <Loader className="w-3.5 h-3.5 animate-spin" />
                            <span>Verifying</span>
                          </>
                        ) : (
                          <>
                            <ShieldCheck className="w-3.5 h-3.5" />
                            <span>Verify</span>
                          </>
                        )}
                      </button>
                      <a
                        href="#/restore"
                        className="border border-[#38bdf8] dark:border-sky-500/50 text-[#0284c7] dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/40 px-3.5 py-1 rounded-md text-sm font-normal bg-white dark:bg-slate-900/50 transition-colors"
                      >
                        Restore
                      </a>
                      <button
                        onClick={() => handleDelete(b.id, b.name)}
                        className="border border-[#fca5a5] dark:border-rose-500/40 text-[#ef4444] dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 px-3.5 py-1 rounded-md text-sm font-normal bg-white dark:bg-slate-900/50 transition-colors"
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Backup Trigger Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl border border-slate-200 dark:border-slate-800 max-w-md w-full p-6 space-y-4 animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Trigger Manual Backup</h3>
              <button onClick={() => setShowModal(false)} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateBackup} className="space-y-4 text-xs">
              <div>
                <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1">Backup Name</label>
                <input
                  type="text"
                  placeholder="e.g. backup-prod-db-snapshot"
                  value={newBackupName}
                  onChange={(e) => setNewBackupName(e.target.value)}
                  className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1">Resource</label>
                <select
                  value={selectedSource}
                  onChange={(e) => setSelectedSource(e.target.value)}
                  className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500"
                >
                  <option value="local-app-data">local-app-data (Local Persistent Storage)</option>
                  <option value="vol-0abc003">vol-0abc003 (prod-db-01-data)</option>
                  <option value="vol-0abc001">vol-0abc001 (prod-web-01-root)</option>
                  <option value="vol-0abc002">vol-0abc002 (prod-app-01-data)</option>
                  <option value="s3://recoverbox-prod-backups">s3://recoverbox-prod-backups</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1">Backup Destination</label>
                <select
                  value={backupTarget}
                  onChange={(e) => setBackupTarget(e.target.value as 'local' | 's3')}
                  className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500"
                >
                  <option value="local">Local Snapshot (EBS / Local Disk)</option>
                  <option value="s3">AWS S3 (Independent Cloud Backup)</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1">Type</label>
                <select
                  value={backupType}
                  onChange={(e) => setBackupType(e.target.value as any)}
                  className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500"
                >
                  <option value="snapshot">EBS Snapshot</option>
                  <option value="incremental">Incremental</option>
                  <option value="full">Full Image</option>
                </select>
              </div>

              <div className="flex items-center gap-2 pt-2">
                <button
                  type="submit"
                  disabled={isTriggering}
                  className="flex-1 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-medium text-xs rounded-lg transition-colors"
                >
                  {isTriggering ? 'Starting...' : 'Start Backup'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium text-xs rounded-lg transition-colors"
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Verification Failure Details Modal */}
      {activeVerificationModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl border border-slate-200 dark:border-slate-800 max-w-lg w-full p-6 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2 text-rose-600 dark:text-rose-400">
                <ShieldAlert className="w-4 h-4" />
                <h3 className="text-base font-bold">Verification Issues ({activeVerificationModal.backupId})</h3>
              </div>
              <button
                onClick={() => setActiveVerificationModal(null)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs max-h-80 overflow-y-auto">
              {activeVerificationModal.errors.length > 0 && (
                <div className="space-y-1">
                  <p className="font-semibold text-slate-700 dark:text-slate-200">Errors</p>
                  <ul className="list-disc pl-4 text-rose-600 dark:text-rose-400 space-y-1">
                    {activeVerificationModal.errors.map((err, idx) => (
                      <li key={idx}>{err}</li>
                    ))}
                  </ul>
                </div>
              )}

              {activeVerificationModal.missingKeys.length > 0 && (
                <div className="space-y-1">
                  <p className="font-semibold text-slate-700 dark:text-slate-200">
                    Missing Objects ({activeVerificationModal.missingKeys.length})
                  </p>
                  <ul className="space-y-1">
                    {activeVerificationModal.missingKeys.map((item, idx) => (
                      <li key={idx} className="font-mono bg-slate-50 dark:bg-slate-800 p-2 rounded-md text-rose-600 dark:text-rose-400 break-all">
                        {item.originalName || item.key} — {item.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {activeVerificationModal.mismatchedKeys.length > 0 && (
                <div className="space-y-1">
                  <p className="font-semibold text-slate-700 dark:text-slate-200">
                    Mismatched / Corrupted Objects ({activeVerificationModal.mismatchedKeys.length})
                  </p>
                  <ul className="space-y-1">
                    {activeVerificationModal.mismatchedKeys.map((item, idx) => (
                      <li key={idx} className="font-mono bg-slate-50 dark:bg-slate-800 p-2 rounded-md text-amber-700 dark:text-amber-400 break-all">
                        {item.originalName || item.key} — {item.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setActiveVerificationModal(null)}
                className="px-4 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-medium text-xs rounded-lg transition-colors"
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
