import { useState, useMemo, useEffect, useCallback } from 'react'
import {
  Search,
  Download,
  AlertCircle,
  CheckCircle2,
  Info,
  AlertTriangle,
  RotateCw,
  Loader,
  X,
} from 'lucide-react'
import { Card } from '../components/ui'
import { logsService } from '../services/api'
import type { LogType, Severity, ActivityLog } from '../types'

const levelBadge: Record<Severity, string> = {
  critical: 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-400 border-rose-200 dark:border-rose-800',
  high: 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-400 border-rose-200 dark:border-rose-800',
  medium: 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 border-amber-200 dark:border-amber-800',
  low: 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-400 border-blue-200 dark:border-blue-800',
  info: 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700',
}

const typeBadge: Record<string, string> = {
  document: 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-400 border-indigo-200 dark:border-indigo-800',
  backup: 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-400 border-blue-200 dark:border-blue-800',
  recovery: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800',
  system: 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700',
  application: 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-400 border-indigo-200 dark:border-indigo-800',
}

function LevelIcon({ level }: { level: Severity }) {
  if (level === 'critical' || level === 'high')
    return <AlertCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
  if (level === 'medium')
    return <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
  if (level === 'low')
    return <Info className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
  return <CheckCircle2 className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500" />
}

export default function ActivityLogsPage() {
  const [logs, setLogs] = useState<ActivityLog[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [typeFilter, setTypeFilter] = useState<LogType | 'all'>('all')
  const [levelFilter, setLevelFilter] = useState<Severity | 'all'>('all')

  const loadLogs = useCallback(async (manual = false) => {
    if (manual) setIsRefreshing(true)
    setErrorMsg(null)
    try {
      const res = await logsService.list()
      setLogs(Array.isArray(res.data?.logs) ? res.data.logs : [])
    } catch (err: any) {
      setErrorMsg(err?.response?.data?.message || 'Unable to load activity logs from backend.')
    } finally {
      setIsLoading(false)
      setIsRefreshing(false)
    }
  }, [])

  useEffect(() => {
    loadLogs(false)
  }, [loadLogs])

  const filtered = useMemo(() => {
    return logs.filter((log) => {
      const matchSearch =
        search.trim() === '' ||
        log.message.toLowerCase().includes(search.toLowerCase()) ||
        log.resource.toLowerCase().includes(search.toLowerCase()) ||
        log.user.toLowerCase().includes(search.toLowerCase())

      const matchType = typeFilter === 'all' || log.type === typeFilter
      const matchLevel = levelFilter === 'all' || log.level === levelFilter

      return matchSearch && matchType && matchLevel
    })
  }, [logs, search, typeFilter, levelFilter])

  const handleExportCSV = () => {
    const headers = ['Timestamp', 'Type', 'Level', 'Resource', 'User', 'Message']
    const rows = filtered.map((l) => [
      l.timestamp,
      l.type,
      l.level,
      l.resource,
      l.user,
      `"${l.message.replace(/"/g, '""')}"`,
    ])
    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n')
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.setAttribute('download', `recoverbox-audit-logs-${new Date().toISOString().slice(0, 10)}.csv`)
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
  }

  return (
    <div className="space-y-6">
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

      {/* Controls Bar */}
      <div className="flex items-center justify-end gap-2">
        <button
          onClick={() => loadLogs(true)}
          disabled={isRefreshing}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium text-xs rounded-lg shadow-xs transition-colors cursor-pointer"
        >
          <RotateCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-blue-600' : ''}`} />
          <span>Refresh</span>
        </button>
        <button
          onClick={handleExportCSV}
          disabled={filtered.length === 0}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 text-slate-700 dark:text-slate-200 font-medium text-xs rounded-lg shadow-xs transition-colors cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Export CSV</span>
        </button>
      </div>

      {/* Filter and Metric summary cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {(['document', 'backup', 'recovery', 'system'] as LogType[]).map((type) => {
          const count = logs.filter((l) => l.type === type).length
          const isSelected = typeFilter === type
          return (
            <button
              key={type}
              onClick={() => setTypeFilter(isSelected ? 'all' : type)}
              className={`p-4 rounded-xl border text-left transition-all cursor-pointer ${
                isSelected
                  ? 'border-blue-600 bg-blue-50/50 dark:bg-blue-950/40 ring-2 ring-blue-600/20'
                  : 'border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/60'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider capitalize">
                  {type} Events
                </span>
                <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase border ${typeBadge[type]}`}>
                  {type}
                </span>
              </div>
              <p className="text-2xl font-bold text-slate-900 dark:text-white mt-1">{count}</p>
            </button>
          )
        })}
      </div>

      {/* Filters Toolbar */}
      <Card noPadding>
        <div className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3 flex-1">
            <div className="relative flex-1 max-w-md">
              <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search logs by message, resource, user..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg pl-8 pr-3 py-1.5 text-xs text-slate-700 dark:text-slate-200 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
            </div>

            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as any)}
              className="bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 capitalize"
            >
              <option value="all">All Event Types</option>
              <option value="document">Document Events</option>
              <option value="backup">Backup Events</option>
              <option value="recovery">Recovery Events</option>
              <option value="system">System Events</option>
            </select>

            <select
              value={levelFilter}
              onChange={(e) => setLevelFilter(e.target.value as any)}
              className="bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 capitalize"
            >
              <option value="all">All Severities</option>
              <option value="critical">Critical</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="info">Info</option>
            </select>

            {(search || typeFilter !== 'all' || levelFilter !== 'all') && (
              <button
                onClick={() => {
                  setSearch('')
                  setTypeFilter('all')
                  setLevelFilter('all')
                }}
                className="text-xs text-blue-600 dark:text-blue-400 hover:text-blue-700 font-semibold flex items-center gap-1 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                <span>Reset</span>
              </button>
            )}
          </div>

          <div className="text-xs text-slate-400 dark:text-slate-500 shrink-0">
            Showing <span className="font-semibold text-slate-700 dark:text-slate-300">{filtered.length}</span> logs
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50/80 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 font-semibold border-b border-slate-100 dark:border-slate-800 uppercase tracking-wider text-[11px]">
              <tr>
                <th className="py-3 px-4 w-10">Severity</th>
                <th className="py-3 px-4">Timestamp</th>
                <th className="py-3 px-4">Event Type</th>
                <th className="py-3 px-4">Audit Message</th>
                <th className="py-3 px-4">Resource Target</th>
                <th className="py-3 px-5">Initiated By</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {isLoading ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-400">
                    <span className="inline-flex items-center gap-2">
                      <Loader className="w-4 h-4 animate-spin" /> Loading persisted activity logs...
                    </span>
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-400">
                    No activity events recorded yet. Upload documents, trigger backups, verify, or restore to generate audit events.
                  </td>
                </tr>
              ) : (
                filtered.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40 transition-colors">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-1.5">
                        <LevelIcon level={log.level} />
                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase border ${levelBadge[log.level] || levelBadge.info}`}>
                          {log.level}
                        </span>
                      </div>
                    </td>
                    <td className="py-3 px-4 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {new Date(log.timestamp).toLocaleString()}
                    </td>
                    <td className="py-3 px-4">
                      <span className={`px-2 py-0.5 rounded text-[10px] font-semibold uppercase border ${typeBadge[log.type] || typeBadge.system}`}>
                        {log.type}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-slate-800 dark:text-slate-200 font-medium">
                      {log.message}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-500 dark:text-slate-400">
                      {log.resource || '—'}
                    </td>
                    <td className="py-3 px-5 text-slate-600 dark:text-slate-300">
                      {log.user}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  )
}
