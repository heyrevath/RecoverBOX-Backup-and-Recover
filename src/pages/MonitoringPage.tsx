import { useState, useEffect, useCallback } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  AlertCircle,
  Cpu,
  HardDrive,
  Wifi,
  Server,
  Info,
  RotateCw,
  Loader,
  Activity,
} from 'lucide-react'
import {
  LineChart,
  Line,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
} from 'recharts'
import { Card, SectionHeader, StatCard } from '../components/ui'
import { useTheme } from '../context/ThemeContext'
import { monitoringService } from '../services/api'
import type { AlarmState, MonitoringOverview } from '../types'

const alarmBadge: Record<AlarmState, string> = {
  OK: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800',
  ALARM: 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-400 border-rose-200 dark:border-rose-800 animate-pulse',
  INSUFFICIENT_DATA: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700',
}

function AlarmIcon({ state }: { state: AlarmState }) {
  if (state === 'OK') return <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
  if (state === 'ALARM') return <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400" />
  return <Info className="w-4 h-4 text-slate-400 dark:text-slate-500" />
}

function formatTimeLabel(iso: string): string {
  const d = new Date(iso)
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function UnavailableBox({ message }: { message?: string | null }) {
  return (
    <div className="h-64 w-full flex flex-col items-center justify-center text-center px-4 rounded-xl border border-dashed border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/40">
      <Info className="w-5 h-5 text-slate-400 dark:text-slate-500 mb-2" />
      <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">Metric Unavailable</p>
      <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1 max-w-xs">
        {message || 'No CloudWatch datapoints available for this metric.'}
      </p>
    </div>
  )
}

export default function MonitoringPage() {
  const { isDark } = useTheme()
  const [overview, setOverview] = useState<MonitoringOverview | null>(null)
  const [hours, setHours] = useState<number>(6)
  const [selectedInstanceId, setSelectedInstanceId] = useState<string>('')
  const [isLoading, setIsLoading] = useState(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const loadMonitoring = useCallback(async (manual = false) => {
    if (manual) setIsRefreshing(true)
    setErrorMsg(null)
    try {
      const res = await monitoringService.overview(hours, selectedInstanceId || undefined)
      setOverview(res.data || null)
    } catch (err: any) {
      setErrorMsg(err?.response?.data?.message || 'Failed to load AWS CloudWatch and application monitoring data.')
    } finally {
      setIsLoading(false)
      setIsRefreshing(false)
    }
  }, [hours, selectedInstanceId])

  useEffect(() => {
    loadMonitoring(false)
    const timer = setInterval(() => loadMonitoring(false), 60000)
    return () => clearInterval(timer)
  }, [loadMonitoring])

  const ec2 = overview?.ec2
  const metrics = overview?.metrics
  const app = overview?.application

  const alarmList = metrics?.alarms?.alarms || []
  const alarmCount = alarmList.filter((a) => a.state === 'ALARM').length
  const okCount = alarmList.filter((a) => a.state === 'OK').length

  const cpuSeries = (metrics?.cpu?.datapoints || []).map((p) => ({
    time: formatTimeLabel(p.timestamp),
    value: p.value,
  }))
  const memSeries = (metrics?.memory?.datapoints || []).map((p) => ({
    time: formatTimeLabel(p.timestamp),
    value: p.value,
  }))
  const diskSeries = (metrics?.disk?.datapoints || []).map((p) => ({
    time: formatTimeLabel(p.timestamp),
    root: p.root,
    appData: p.appData,
  }))
  const activeNamespace = metrics?.namespace || 'RecoverBox'
  const netSeries = (metrics?.network?.datapoints || []).map((p) => ({
    time: formatTimeLabel(p.timestamp),
    inKB: Number((p.inBytes / 1024).toFixed(2)),
    outKB: Number((p.outBytes / 1024).toFixed(2)),
  }))

  if (isLoading) {
    return (
      <div className="py-20 flex flex-col items-center justify-center text-slate-400 dark:text-slate-500 text-sm gap-2">
        <Loader className="w-5 h-5 animate-spin text-blue-600" />
        <span>Loading AWS EC2, CloudWatch, and application telemetry...</span>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {errorMsg && (
        <div className="p-3 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300 rounded-xl flex items-center gap-2 text-xs font-medium">
          <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-slate-500 dark:text-slate-400">
          {overview?.fetchedAt
            ? `Last updated: ${new Date(overview.fetchedAt).toLocaleString()}`
            : 'Telemetry unavailable'}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {ec2?.available && ec2.instances.length > 0 && (
            <select
              value={selectedInstanceId || metrics?.instanceId || ''}
              onChange={(e) => setSelectedInstanceId(e.target.value)}
              className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-xs text-slate-700 dark:text-slate-200"
            >
              {ec2.instances.map((inst) => (
                <option key={inst.id} value={inst.id}>
                  {inst.name} ({inst.id})
                </option>
              ))}
            </select>
          )}

          <select
            value={hours}
            onChange={(e) => setHours(Number(e.target.value))}
            className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-xs text-slate-700 dark:text-slate-200"
          >
            <option value={1}>Last 1 Hour</option>
            <option value={6}>Last 6 Hours</option>
            <option value={12}>Last 12 Hours</option>
            <option value={24}>Last 24 Hours</option>
          </select>

          <button
            onClick={() => loadMonitoring(true)}
            disabled={isRefreshing}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium text-xs rounded-lg shadow-xs transition-colors cursor-pointer"
          >
            <RotateCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-blue-600' : ''}`} />
            <span>Poll Metrics</span>
          </button>
        </div>
      </div>

      {/* KPI Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="EC2 CPU Utilization"
          value={metrics?.cpu?.available && metrics.cpu.latest !== null ? `${metrics.cpu.latest}%` : 'Unavailable'}
          sub={metrics?.cpu?.available ? 'AWS/EC2 CPUUtilization' : metrics?.cpu?.reason || 'Not published'}
          icon={<Cpu className="w-5 h-5 text-blue-600 dark:text-blue-400" />}
          iconBg="bg-blue-50 dark:bg-blue-950/40"
        />
        <StatCard
          label="Memory Utilization"
          value={metrics?.memory?.available && metrics.memory.latest !== null ? `${metrics.memory.latest}%` : 'Unavailable'}
          sub={metrics?.memory?.available ? `${activeNamespace} · mem_used_percent` : metrics?.memory?.reason || `Namespace ${activeNamespace} required`}
          icon={<Server className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />}
          iconBg="bg-indigo-50 dark:bg-indigo-950/40"
        />
        <StatCard
          label="Disk Utilization"
          value={metrics?.disk?.available && metrics.disk.latestUsedPercent !== null ? `${metrics.disk.latestUsedPercent}%` : 'Unavailable'}
          sub={
            metrics?.disk?.available
              ? [
                  metrics.disk.root?.available ? `/: ${metrics.disk.root.latestUsedPercent}%` : null,
                  metrics.disk.appData?.available ? `/srv/app-data: ${metrics.disk.appData.latestUsedPercent}%` : null,
                ]
                  .filter(Boolean)
                  .join(' · ') || `${activeNamespace} · disk_used_percent`
              : metrics?.disk?.reason || `Namespace ${activeNamespace} required`
          }
          icon={<HardDrive className="w-5 h-5 text-amber-600 dark:text-amber-400" />}
          iconBg="bg-amber-50 dark:bg-amber-950/40"
        />
        <StatCard
          label="CloudWatch Alarms"
          value={metrics?.alarms?.available ? alarmCount : 'Unavailable'}
          sub={metrics?.alarms?.available ? `${okCount} OK · ${alarmList.length} total` : metrics?.alarms?.reason || 'Permission required'}
          icon={<AlertTriangle className={`w-5 h-5 ${alarmCount > 0 ? 'text-rose-600' : 'text-emerald-600'}`} />}
          iconBg={alarmCount > 0 ? 'bg-rose-50 dark:bg-rose-950/40' : 'bg-emerald-50 dark:bg-emerald-950/40'}
        />
      </div>

      {/* Metric Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <SectionHeader
            title={`CPU Utilization % (${hours}h)`}
            subtitle="CloudWatch Metric: AWS/EC2 CPUUtilization (5m period)"
          />
          {metrics?.cpu?.available ? (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={cpuSeries} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <defs>
                    <linearGradient id="cpuMonGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#2563eb" stopOpacity={0.3} />
                      <stop offset="95%" stopColor="#2563eb" stopOpacity={0.0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke={isDark ? '#1e293b' : '#f1f5f9'} vertical={false} />
                  <XAxis dataKey="time" tick={{ fontSize: 11, fill: isDark ? '#94a3b8' : '#64748b' }} stroke={isDark ? '#334155' : '#cbd5e1'} />
                  <YAxis tick={{ fontSize: 11, fill: isDark ? '#94a3b8' : '#64748b' }} stroke={isDark ? '#334155' : '#cbd5e1'} domain={[0, 100]} unit="%" />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: isDark ? '#0f172a' : '#ffffff',
                      border: isDark ? '1px solid #334155' : '1px solid #e2e8f0',
                      color: isDark ? '#f8fafc' : '#0f172a',
                      borderRadius: '8px',
                      fontSize: '12px',
                    }}
                    formatter={(v: number) => [`${v}%`, 'CPU']}
                  />
                  <ReferenceLine y={80} stroke="#ef4444" strokeDasharray="4 4" />
                  <Area type="monotone" dataKey="value" stroke="#2563eb" strokeWidth={2} fill="url(#cpuMonGrad)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <UnavailableBox message={metrics?.cpu?.reason} />
          )}
        </Card>

        <Card>
          <SectionHeader
            title={`Network In / Out (KB / 5m)`}
            subtitle="CloudWatch Metric: AWS/EC2 NetworkIn & NetworkOut"
          />
          {metrics?.network?.available ? (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={netSeries} margin={{ top: 10, right: 10, left: -10, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={isDark ? '#1e293b' : '#f1f5f9'} vertical={false} />
                  <XAxis dataKey="time" tick={{ fontSize: 11, fill: isDark ? '#94a3b8' : '#64748b' }} stroke={isDark ? '#334155' : '#cbd5e1'} />
                  <YAxis tick={{ fontSize: 11, fill: isDark ? '#94a3b8' : '#64748b' }} stroke={isDark ? '#334155' : '#cbd5e1'} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: isDark ? '#0f172a' : '#ffffff',
                      border: isDark ? '1px solid #334155' : '1px solid #e2e8f0',
                      color: isDark ? '#f8fafc' : '#0f172a',
                      borderRadius: '8px',
                      fontSize: '12px',
                    }}
                  />
                  <Area type="monotone" dataKey="inKB" name="Network In (KB)" stroke="#10b981" fill="#10b98122" strokeWidth={2} />
                  <Area type="monotone" dataKey="outKB" name="Network Out (KB)" stroke="#3b82f6" fill="#3b82f622" strokeWidth={2} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <UnavailableBox message={metrics?.network?.reason} />
          )}
        </Card>

        <Card>
          <SectionHeader
            title="Memory Consumption %"
            subtitle={`CloudWatch Namespace: ${activeNamespace} · mem_used_percent`}
          />
          {metrics?.memory?.available ? (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={memSeries} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={isDark ? '#1e293b' : '#f1f5f9'} vertical={false} />
                  <XAxis dataKey="time" tick={{ fontSize: 11, fill: isDark ? '#94a3b8' : '#64748b' }} stroke={isDark ? '#334155' : '#cbd5e1'} />
                  <YAxis tick={{ fontSize: 11, fill: isDark ? '#94a3b8' : '#64748b' }} stroke={isDark ? '#334155' : '#cbd5e1'} domain={[0, 100]} unit="%" />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: isDark ? '#0f172a' : '#ffffff',
                      border: isDark ? '1px solid #334155' : '1px solid #e2e8f0',
                      color: isDark ? '#f8fafc' : '#0f172a',
                      borderRadius: '8px',
                      fontSize: '12px',
                    }}
                    formatter={(v: number) => [`${v}%`, 'Memory']}
                  />
                  <Line type="monotone" dataKey="value" stroke="#6366f1" strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <UnavailableBox message={metrics?.memory?.reason} />
          )}
        </Card>

        <Card>
          <SectionHeader
            title="Disk Utilization %"
            subtitle={`CloudWatch Namespace: ${activeNamespace} · disk_used_percent (/ & /srv/app-data)`}
          />
          {metrics?.disk?.available ? (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-3 text-[11px] text-slate-600 dark:text-slate-300">
                {metrics.disk.root?.available && (
                  <span className="px-2 py-0.5 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800">
                    Root (/): <strong>{metrics.disk.root.latestUsedPercent}%</strong>
                  </span>
                )}
                {metrics.disk.appData?.available && (
                  <span className="px-2 py-0.5 rounded bg-cyan-50 dark:bg-cyan-950/40 border border-cyan-200 dark:border-cyan-800">
                    App Data (/srv/app-data): <strong>{metrics.disk.appData.latestUsedPercent}%</strong>
                  </span>
                )}
              </div>
              <div className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={diskSeries} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke={isDark ? '#1e293b' : '#f1f5f9'} vertical={false} />
                    <XAxis dataKey="time" tick={{ fontSize: 11, fill: isDark ? '#94a3b8' : '#64748b' }} stroke={isDark ? '#334155' : '#cbd5e1'} />
                    <YAxis tick={{ fontSize: 11, fill: isDark ? '#94a3b8' : '#64748b' }} stroke={isDark ? '#334155' : '#cbd5e1'} domain={[0, 100]} unit="%" />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: isDark ? '#0f172a' : '#ffffff',
                        border: isDark ? '1px solid #334155' : '1px solid #e2e8f0',
                        color: isDark ? '#f8fafc' : '#0f172a',
                        borderRadius: '8px',
                        fontSize: '12px',
                      }}
                    />
                    {metrics.disk.root?.available && (
                      <Line type="monotone" dataKey="root" name="Root (/)" stroke="#f59e0b" strokeWidth={2} dot={false} connectNulls />
                    )}
                    {metrics.disk.appData?.available && (
                      <Line type="monotone" dataKey="appData" name="App Data (/srv/app-data)" stroke="#06b6d4" strokeWidth={2} dot={false} connectNulls />
                    )}
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          ) : (
            <UnavailableBox message={metrics?.disk?.reason} />
          )}
        </Card>
      </div>

      {/* EC2 & CloudWatch Alarms */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card noPadding>
          <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
            <div>
              <h3 className="font-bold text-slate-900 dark:text-slate-100 text-sm">EC2 Infrastructure</h3>
              <p className="text-xs text-slate-400 dark:text-slate-500 mt-0.5">Region: {ec2?.region || 'ap-south-1'}</p>
            </div>
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              {ec2?.available ? `${ec2.instances.length} Instance(s)` : 'Unavailable'}
            </span>
          </div>

          {!ec2?.available ? (
            <div className="p-6 text-xs text-amber-700 dark:text-amber-400 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{ec2?.reason || 'EC2 instance metadata is unavailable.'}</span>
            </div>
          ) : ec2.instances.length === 0 ? (
            <div className="p-6 text-xs text-slate-400 text-center">No EC2 instances found in this region.</div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {ec2.instances.map((inst) => (
                <div key={inst.id} className="p-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className={`w-2 h-2 rounded-full ${inst.state === 'running' ? 'bg-emerald-500' : 'bg-slate-400'}`} />
                      <span className="font-bold text-slate-800 dark:text-slate-200 text-xs">{inst.name}</span>
                      <span className="text-[11px] text-slate-400 font-mono">({inst.id})</span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 font-mono">
                      {inst.type} · {inst.az} · Private: {inst.privateIp || 'N/A'} {inst.publicIp ? `· Public: ${inst.publicIp}` : ''}
                    </p>
                    {inst.launchTime && (
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Launched: {new Date(inst.launchTime).toLocaleString()}
                      </p>
                    )}
                  </div>
                  <span className="text-xs capitalize px-2.5 py-0.5 rounded-full border border-slate-200 dark:border-slate-700">
                    {inst.state}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card noPadding>
          <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
            <div>
              <h3 className="font-bold text-slate-900 dark:text-slate-100 text-sm">CloudWatch Alarm Monitors</h3>
              <p className="text-xs text-slate-400 dark:text-slate-500 mt-0.5">Live alarm states from AWS CloudWatch</p>
            </div>
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              {metrics?.alarms?.available ? `${alarmList.length} Alarms` : 'Unavailable'}
            </span>
          </div>

          {!metrics?.alarms?.available ? (
            <div className="p-6 text-xs text-amber-700 dark:text-amber-400 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{metrics?.alarms?.reason || 'CloudWatch alarms unavailable.'}</span>
            </div>
          ) : alarmList.length === 0 ? (
            <div className="p-6 text-xs text-slate-400 text-center">No CloudWatch alarms configured in this region.</div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 p-2">
              {alarmList.map((alarm) => (
                <div key={alarm.id} className="p-3 flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="mt-0.5"><AlarmIcon state={alarm.state} /></div>
                    <div>
                      <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100">{alarm.name}</h4>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">{alarm.metric} · {alarm.resource}</p>
                    </div>
                  </div>
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${alarmBadge[alarm.state]}`}>
                    {alarm.state}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* Application Monitoring: Backup/Recovery Summary & Backend Logs */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card noPadding>
          <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-blue-600" />
              <h3 className="font-bold text-slate-900 dark:text-slate-100 text-sm">Backup & Recovery Activity</h3>
            </div>
          </div>
          <div className="p-4 space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-slate-500 dark:text-slate-400">Backups</div>
                <div className="mt-1 font-semibold">
                  {app?.backupsSummary.completed ?? 0} completed · {app?.backupsSummary.running ?? 0} running · {app?.backupsSummary.failed ?? 0} failed
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-slate-500 dark:text-slate-400">Recovery Jobs</div>
                <div className="mt-1 font-semibold">
                  {app?.recoverySummary.completed ?? 0} completed · {app?.recoverySummary.partial ?? 0} partial · {app?.recoverySummary.failed ?? 0} failed
                </div>
              </div>
            </div>
          </div>
        </Card>

        <Card noPadding>
          <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
            <h3 className="font-bold text-slate-900 dark:text-slate-100 text-sm">Backend Application Logs & Errors</h3>
            <span className="text-xs text-slate-400">{app?.errors.length ?? 0} error(s)</span>
          </div>
          <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 text-xs">
            {!app?.logs?.length ? (
              <div className="p-6 text-center text-slate-400">No backend operational errors or warnings recorded.</div>
            ) : (
              app.logs.map((log) => (
                <div key={log.id} className="p-3 flex items-start justify-between gap-3">
                  <div>
                    <span className={`font-semibold uppercase mr-2 ${log.level === 'error' ? 'text-rose-600' : 'text-amber-600'}`}>
                      [{log.level}]
                    </span>
                    <span className="text-slate-700 dark:text-slate-200">{log.message}</span>
                  </div>
                  <span className="text-[11px] text-slate-400 shrink-0">{formatTimeLabel(log.timestamp)}</span>
                </div>
              ))
            )}
          </div>
        </Card>
      </div>
    </div>
  )
}
