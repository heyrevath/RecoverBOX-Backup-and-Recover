import { useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Server,
  HardDrive,
  Database,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Clock,
  ArrowUpRight,
  ShieldCheck,
  Cpu,
  Layers,
  Archive,
  Play,
  RotateCw,
  Download,
  Activity,
  ArrowRight
} from 'lucide-react'
import { useTheme } from '../context/ThemeContext'
import {
  mockEC2Instances,
  mockEBSVolumes,
  mockS3Buckets,
  mockBackups,
  mockRecoveryJobs
} from '../data/mockData'

export default function DashboardPage() {
  const { isDark } = useTheme()
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [notification, setNotification] = useState<string | null>(null)

  const runningInstances = mockEC2Instances.filter((i) => i.state === 'running').length
  const totalEBSUsed = mockEBSVolumes.reduce((s, v) => s + v.used, 0)
  const totalEBSSize = mockEBSVolumes.reduce((s, v) => s + v.size, 0)
  const totalS3Size = mockS3Buckets.reduce((s, b) => s + b.size, 0)
  const totalS3Objects = mockS3Buckets.reduce((s, b) => s + b.objects, 0)
  const completedBackups = mockBackups.filter((b) => b.status === 'completed').length

  const handleRefresh = () => {
    setIsRefreshing(true)
    setTimeout(() => {
      setIsRefreshing(false)
      setNotification('Disaster Recovery telemetry synced with AWS ap-south-1.')
      setTimeout(() => setNotification(null), 3500)
    }, 600)
  }

  const triggerInstantBackup = () => {
    setNotification('Snapshot triggered for all active EBS volumes.')
    setTimeout(() => setNotification(null), 4000)
  }

  return (
    <div className="space-y-6">
      {/* Toast Notification */}
      {notification && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-semibold flex items-center justify-between transition-all ${
            isDark
              ? 'bg-emerald-950/60 border-emerald-800 text-emerald-300'
              : 'bg-emerald-50 border-emerald-300 text-emerald-900 shadow-xs'
          }`}
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <span>{notification}</span>
          </div>
          <button onClick={() => setNotification(null)} className="hover:opacity-75 font-bold px-2 py-0.5">
            ✕
          </button>
        </div>
      )}

      {/* ── Top Executive Disaster Recovery Overview Banner ── */}
      <div
        className={`rounded-2xl border p-6 md:p-8 space-y-6 transition-colors duration-200 ${
          isDark
            ? 'bg-[#0f172a] border-slate-800 text-slate-100 shadow-sm'
            : 'bg-white border-slate-200/90 text-slate-900 shadow-xs'
        }`}
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="flex h-2.5 w-2.5 relative">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-500 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-600"></span>
              </span>
              <span className={`text-xs font-bold uppercase tracking-wider ${
                isDark ? 'text-emerald-400' : 'text-emerald-700'
              }`}>
                Disaster Recovery System Active
              </span>
            </div>
            <h2 className={`text-xl sm:text-2xl font-extrabold tracking-tight mt-1.5 ${
              isDark ? 'text-white' : 'text-slate-900'
            }`}>
              AWS Cloud Workload Protection
            </h2>
            <p className={`text-xs mt-1 max-w-xl font-medium ${
              isDark ? 'text-slate-400' : 'text-slate-600'
            }`}>
              Continuous replication from <span className={`font-bold ${isDark ? 'text-slate-200' : 'text-slate-900'}`}>ap-south-1 (Mumbai)</span> to secondary vault in <span className={`font-bold ${isDark ? 'text-slate-200' : 'text-slate-900'}`}>ap-southeast-1 (Singapore)</span>.
            </p>
          </div>

          <div className="flex items-center gap-3 shrink-0 flex-wrap">
            <button
              onClick={handleRefresh}
              className={`px-3 py-2 rounded-lg text-xs font-semibold border flex items-center gap-1.5 transition-colors cursor-pointer ${
                isDark
                  ? 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
                  : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50 shadow-xs'
              }`}
            >
              <RotateCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-blue-600' : ''}`} />
              <span>Sync Cloud</span>
            </button>
            <button
              onClick={triggerInstantBackup}
              className="px-4 py-2 bg-[#1d6ee5] hover:bg-blue-700 text-white text-xs font-bold rounded-lg shadow-xs transition-colors inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>Trigger Backup</span>
            </button>
            <Link
              to="/restore"
              className={`px-4 py-2 border rounded-lg text-xs font-bold transition-colors inline-flex items-center gap-1.5 ${
                isDark
                  ? 'border-sky-500/50 text-sky-400 bg-slate-900/60 hover:bg-sky-950/40'
                  : 'border-sky-500 text-sky-700 bg-sky-50/60 hover:bg-sky-100 shadow-xs'
              }`}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Restore Drill</span>
            </Link>
          </div>
        </div>

        {/* ── Key SLA Badges Strip (Crystal clear colors) ── */}
        <div
          className={`grid grid-cols-2 sm:grid-cols-4 gap-3 pt-4 border-t ${
            isDark ? 'border-slate-800/80' : 'border-slate-100'
          }`}
        >
          <div className={`p-3.5 rounded-xl border transition-colors ${
            isDark
              ? 'bg-slate-900/60 border-slate-800'
              : 'bg-[#f8fafc] border-slate-200/90'
          }`}>
            <span className={`text-[11px] font-bold uppercase tracking-wider block ${
              isDark ? 'text-slate-400' : 'text-slate-600'
            }`}>Recovery Point (RPO)</span>
            <span className={`text-xl font-black mt-0.5 block ${
              isDark ? 'text-white' : 'text-slate-900'
            }`}>4 mins</span>
            <span className={`text-[11px] font-semibold ${
              isDark ? 'text-emerald-400' : 'text-emerald-700'
            }`}>Target &lt; 15 min · Compliant</span>
          </div>

          <div className={`p-3.5 rounded-xl border transition-colors ${
            isDark
              ? 'bg-slate-900/60 border-slate-800'
              : 'bg-[#f8fafc] border-slate-200/90'
          }`}>
            <span className={`text-[11px] font-bold uppercase tracking-wider block ${
              isDark ? 'text-slate-400' : 'text-slate-600'
            }`}>Recovery Time (RTO)</span>
            <span className={`text-xl font-black mt-0.5 block ${
              isDark ? 'text-white' : 'text-slate-900'
            }`}>8 mins</span>
            <span className={`text-[11px] font-semibold ${
              isDark ? 'text-emerald-400' : 'text-emerald-700'
            }`}>Target &lt; 30 min · Compliant</span>
          </div>

          <div className={`p-3.5 rounded-xl border transition-colors ${
            isDark
              ? 'bg-slate-900/60 border-slate-800'
              : 'bg-[#f8fafc] border-slate-200/90'
          }`}>
            <span className={`text-[11px] font-bold uppercase tracking-wider block ${
              isDark ? 'text-slate-400' : 'text-slate-600'
            }`}>Encryption Standard</span>
            <span className={`text-xl font-black mt-0.5 block ${
              isDark ? 'text-white' : 'text-slate-900'
            }`}>AES-256 KMS</span>
            <span className={`text-[11px] font-medium ${
              isDark ? 'text-slate-400' : 'text-slate-600'
            }`}>At rest &amp; in transit</span>
          </div>

          <div className={`p-3.5 rounded-xl border transition-colors ${
            isDark
              ? 'bg-slate-900/60 border-slate-800'
              : 'bg-[#f8fafc] border-slate-200/90'
          }`}>
            <span className={`text-[11px] font-bold uppercase tracking-wider block ${
              isDark ? 'text-slate-400' : 'text-slate-600'
            }`}>Replication Health</span>
            <span className={`text-xl font-black mt-0.5 block ${
              isDark ? 'text-white' : 'text-slate-900'
            }`}>100% Synced</span>
            <span className={`text-[11px] font-semibold ${
              isDark ? 'text-emerald-400' : 'text-emerald-700'
            }`}>0 sync discrepancies</span>
          </div>
        </div>
      </div>

      {/* ── 4 Modern Core Metric Cards (Guaranteed high visibility) ── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Card 1 */}
        <div
          className={`rounded-2xl border p-5 shadow-xs transition-all duration-200 ${
            isDark ? 'bg-[#0f172a] border-slate-800 text-slate-100' : 'bg-white border-slate-200/90 text-slate-900'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className={`text-xs font-bold uppercase tracking-wider ${
              isDark ? 'text-slate-400' : 'text-slate-600'
            }`}>
              EC2 Fleet Protection
            </span>
            <div className={`p-2.5 rounded-xl ${
              isDark ? 'bg-blue-950/60 text-blue-400' : 'bg-blue-50 text-blue-700 border border-blue-100'
            }`}>
              <Server className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-3">
            <span className={`text-3xl font-black tracking-tight block ${
              isDark ? 'text-white' : 'text-slate-900'
            }`}>
              {runningInstances} / {mockEC2Instances.length} Nodes
            </span>
            <p className={`text-xs mt-1.5 font-medium ${
              isDark ? 'text-slate-400' : 'text-slate-600'
            }`}>
              All production nodes scheduled for hourly AMI snapshot
            </p>
          </div>
        </div>

        {/* Card 2 */}
        <div
          className={`rounded-2xl border p-5 shadow-xs transition-all duration-200 ${
            isDark ? 'bg-[#0f172a] border-slate-800 text-slate-100' : 'bg-white border-slate-200/90 text-slate-900'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className={`text-xs font-bold uppercase tracking-wider ${
              isDark ? 'text-slate-400' : 'text-slate-600'
            }`}>
              EBS Storage Allocated
            </span>
            <div className={`p-2.5 rounded-xl ${
              isDark ? 'bg-indigo-950/60 text-indigo-400' : 'bg-indigo-50 text-indigo-700 border border-indigo-100'
            }`}>
              <HardDrive className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-3">
            <span className={`text-3xl font-black tracking-tight block ${
              isDark ? 'text-white' : 'text-slate-900'
            }`}>
              {totalEBSSize} GiB
            </span>
            <p className={`text-xs mt-1.5 font-medium ${
              isDark ? 'text-slate-400' : 'text-slate-600'
            }`}>
              {totalEBSUsed} GiB in active use ({Math.round((totalEBSUsed / totalEBSSize) * 100)}% capacity)
            </p>
          </div>
        </div>

        {/* Card 3 */}
        <div
          className={`rounded-2xl border p-5 shadow-xs transition-all duration-200 ${
            isDark ? 'bg-[#0f172a] border-slate-800 text-slate-100' : 'bg-white border-slate-200/90 text-slate-900'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className={`text-xs font-bold uppercase tracking-wider ${
              isDark ? 'text-slate-400' : 'text-slate-600'
            }`}>
              S3 DR Vault Storage
            </span>
            <div className={`p-2.5 rounded-xl ${
              isDark ? 'bg-amber-950/60 text-amber-400' : 'bg-amber-50 text-amber-700 border border-amber-100'
            }`}>
              <Archive className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-3">
            <span className={`text-3xl font-black tracking-tight block ${
              isDark ? 'text-white' : 'text-slate-900'
            }`}>
              {(totalS3Size / 1024).toFixed(2)} TB
            </span>
            <p className={`text-xs mt-1.5 font-medium ${
              isDark ? 'text-slate-400' : 'text-slate-600'
            }`}>
              {totalS3Objects.toLocaleString()} archived documents &amp; WAL logs
            </p>
          </div>
        </div>

        {/* Card 4 */}
        <div
          className={`rounded-2xl border p-5 shadow-xs transition-all duration-200 ${
            isDark ? 'bg-[#0f172a] border-slate-800 text-slate-100' : 'bg-white border-slate-200/90 text-slate-900'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className={`text-xs font-bold uppercase tracking-wider ${
              isDark ? 'text-slate-400' : 'text-slate-600'
            }`}>
              Backup Success Rate
            </span>
            <div className={`p-2.5 rounded-xl ${
              isDark ? 'bg-emerald-950/60 text-emerald-400' : 'bg-emerald-50 text-emerald-700 border border-emerald-100'
            }`}>
              <ShieldCheck className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-3">
            <span className={`text-3xl font-black tracking-tight block ${
              isDark ? 'text-white' : 'text-slate-900'
            }`}>
              99.98%
            </span>
            <p className={`text-xs mt-1.5 font-bold ${
              isDark ? 'text-emerald-400' : 'text-emerald-700'
            }`}>
              {completedBackups} verified backups · 0 data loss
            </p>
          </div>
        </div>
      </div>

      {/* ── Disaster Recovery Replication Pipeline ── */}
      <div
        className={`rounded-2xl border p-6 md:p-7 shadow-xs transition-colors duration-200 ${
          isDark ? 'bg-[#0f172a] border-slate-800 text-slate-100' : 'bg-white border-slate-200/90 text-slate-900'
        }`}
      >
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className={`text-base font-extrabold ${isDark ? 'text-white' : 'text-slate-900'}`}>
              Active Disaster Recovery Pipeline
            </h3>
            <p className={`text-xs mt-0.5 font-medium ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
              Automated end-to-end sync between AWS primary zone and secondary recovery vault
            </p>
          </div>
          <span className={`text-xs font-bold flex items-center gap-1 ${
            isDark ? 'text-blue-400' : 'text-blue-700'
          }`}>
            <span>ap-south-1</span>
            <ArrowRight className="w-3.5 h-3.5" />
            <span>ap-southeast-1</span>
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 pt-2">
          {/* Stage 1 */}
          <div className={`p-4 rounded-xl border transition-colors ${
            isDark ? 'bg-slate-900/60 border-slate-800' : 'bg-[#f8fafc] border-slate-200'
          }`}>
            <span className="text-[11px] font-black text-blue-600 dark:text-blue-400 uppercase tracking-wider">Step 1</span>
            <h4 className={`text-xs font-bold mt-1 ${isDark ? 'text-slate-100' : 'text-slate-900'}`}>EC2 Workloads</h4>
            <p className={`text-[11px] mt-1 font-medium ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>4 production instances actively running</p>
            <div className={`mt-3 flex items-center gap-1.5 text-[11px] font-bold ${
              isDark ? 'text-emerald-400' : 'text-emerald-700'
            }`}>
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Healthy</span>
            </div>
          </div>

          {/* Stage 2 */}
          <div className={`p-4 rounded-xl border transition-colors ${
            isDark ? 'bg-slate-900/60 border-slate-800' : 'bg-[#f8fafc] border-slate-200'
          }`}>
            <span className="text-[11px] font-black text-blue-600 dark:text-blue-400 uppercase tracking-wider">Step 2</span>
            <h4 className={`text-xs font-bold mt-1 ${isDark ? 'text-slate-100' : 'text-slate-900'}`}>EBS Snapshots</h4>
            <p className={`text-[11px] mt-1 font-medium ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>Hourly incremental volume snapshots</p>
            <div className={`mt-3 flex items-center gap-1.5 text-[11px] font-bold ${
              isDark ? 'text-emerald-400' : 'text-emerald-700'
            }`}>
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>12 min ago</span>
            </div>
          </div>

          {/* Stage 3 */}
          <div className={`p-4 rounded-xl border transition-colors ${
            isDark ? 'bg-slate-900/60 border-slate-800' : 'bg-[#f8fafc] border-slate-200'
          }`}>
            <span className="text-[11px] font-black text-blue-600 dark:text-blue-400 uppercase tracking-wider">Step 3</span>
            <h4 className={`text-xs font-bold mt-1 ${isDark ? 'text-slate-100' : 'text-slate-900'}`}>Primary S3 Vault</h4>
            <p className={`text-[11px] mt-1 font-medium ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>Encrypted with KMS key &amp; object lock</p>
            <div className={`mt-3 flex items-center gap-1.5 text-[11px] font-bold ${
              isDark ? 'text-emerald-400' : 'text-emerald-700'
            }`}>
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Versioned</span>
            </div>
          </div>

          {/* Stage 4 */}
          <div className={`p-4 rounded-xl border transition-colors ${
            isDark ? 'bg-slate-900/60 border-slate-800' : 'bg-[#f8fafc] border-slate-200'
          }`}>
            <span className="text-[11px] font-black text-blue-600 dark:text-blue-400 uppercase tracking-wider">Step 4</span>
            <h4 className={`text-xs font-bold mt-1 ${isDark ? 'text-slate-100' : 'text-slate-900'}`}>Cross-Region DR</h4>
            <p className={`text-[11px] mt-1 font-medium ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>Replicated to Singapore failover zone</p>
            <div className={`mt-3 flex items-center gap-1.5 text-[11px] font-bold ${
              isDark ? 'text-emerald-400' : 'text-emerald-700'
            }`}>
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Ready (RTO: 8m)</span>
            </div>
          </div>
        </div>
      </div>

      {/* ── Two Column Storage Breakdown & EC2 Nodes ── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Protected EBS Volumes */}
        <div
          className={`rounded-2xl border p-6 shadow-xs transition-colors duration-200 ${
            isDark ? 'bg-[#0f172a] border-slate-800 text-slate-100' : 'bg-white border-slate-200/90 text-slate-900'
          }`}
        >
          <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
            <div>
              <h3 className={`text-sm font-bold ${isDark ? 'text-white' : 'text-slate-900'}`}>
                Protected EBS Storage Volumes
              </h3>
              <p className={`text-xs mt-0.5 font-medium ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
                Primary block devices backed up to S3
              </p>
            </div>
            <Link
              to="/backups"
              className={`text-xs font-bold flex items-center gap-1 ${
                isDark ? 'text-blue-400 hover:text-blue-300' : 'text-blue-700 hover:text-blue-800'
              }`}
            >
              <span>Manage Backups</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800 pt-1">
            {mockEBSVolumes.map((vol) => {
              const pct = Math.round((vol.used / vol.size) * 100)
              return (
                <div key={vol.id} className="py-3.5 space-y-2">
                  <div className="flex justify-between items-center text-xs">
                    <div>
                      <span className={`font-bold ${isDark ? 'text-slate-200' : 'text-slate-900'}`}>{vol.name}</span>
                      <span className={`text-[11px] font-mono ml-2 font-medium ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>({vol.id})</span>
                    </div>
                    <span className={`font-mono font-bold ${isDark ? 'text-slate-300' : 'text-slate-800'}`}>
                      {vol.used} / {vol.size} GiB ({pct}%)
                    </span>
                  </div>
                  <div className={`w-full h-2 rounded-full overflow-hidden ${
                    isDark ? 'bg-slate-800' : 'bg-slate-200'
                  }`}>
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        pct > 80 ? 'bg-rose-500' : pct > 60 ? 'bg-amber-500' : 'bg-blue-600'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        {/* S3 Disaster Recovery Vaults */}
        <div
          className={`rounded-2xl border p-6 shadow-xs transition-colors duration-200 ${
            isDark ? 'bg-[#0f172a] border-slate-800 text-slate-100' : 'bg-white border-slate-200/90 text-slate-900'
          }`}
        >
          <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
            <div>
              <h3 className={`text-sm font-bold ${isDark ? 'text-white' : 'text-slate-900'}`}>
                S3 Archival &amp; Replication Vaults
              </h3>
              <p className={`text-xs mt-0.5 font-medium ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
                Encrypted object stores with versioning enabled
              </p>
            </div>
            <Link
              to="/documents"
              className={`text-xs font-bold flex items-center gap-1 ${
                isDark ? 'text-blue-400 hover:text-blue-300' : 'text-blue-700 hover:text-blue-800'
              }`}
            >
              <span>View Documents</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          <div className="space-y-3 pt-3">
            {mockS3Buckets.map((b) => (
              <div
                key={b.name}
                className={`p-3.5 rounded-xl border flex items-center justify-between transition-colors ${
                  isDark
                    ? 'border-slate-800 bg-slate-900/60'
                    : 'border-slate-200 bg-[#f8fafc]'
                }`}
              >
                <div className="min-w-0 pr-3">
                  <div className="flex items-center gap-2">
                    <Archive className={`w-4 h-4 shrink-0 ${isDark ? 'text-blue-400' : 'text-blue-600'}`} />
                    <span className={`text-xs font-extrabold truncate ${isDark ? 'text-slate-200' : 'text-slate-900'}`}>{b.name}</span>
                  </div>
                  <p className={`text-[11px] mt-1 ml-6 font-medium ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
                    {b.objects.toLocaleString()} objects · {b.region}
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <span className={`text-xs font-black ${isDark ? 'text-slate-100' : 'text-slate-900'}`}>{b.size} GB</span>
                  <span className={`block text-[10px] font-bold ${isDark ? 'text-emerald-400' : 'text-emerald-700'}`}>
                    AES-256 KMS
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ── Recent Snapshots & Recovery Points Table ── */}
      <div
        className={`rounded-2xl border p-6 md:p-8 space-y-4 shadow-xs transition-colors duration-200 ${
          isDark ? 'bg-[#0f172a] border-slate-800 text-slate-100' : 'bg-white border-slate-200/90 text-slate-900'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-slate-100 dark:border-slate-800">
          <div>
            <h3 className={`text-base font-extrabold ${isDark ? 'text-white' : 'text-slate-900'}`}>
              Recent Recovery Points &amp; Snapshots
            </h3>
            <p className={`text-xs mt-0.5 font-medium ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
              Point-in-time state images available for immediate instance or volume restore
            </p>
          </div>
          <Link
            to="/backups"
            className={`text-xs font-bold inline-flex items-center gap-1 ${
              isDark ? 'text-blue-400 hover:text-blue-300' : 'text-blue-700 hover:text-blue-800'
            }`}
          >
            <span>All Snapshot History</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </Link>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className={`border-b text-xs font-bold uppercase tracking-wider ${
                isDark ? 'border-slate-800 text-slate-400' : 'border-slate-200 text-slate-700'
              }`}>
                <th className="py-3 px-3">Snapshot / Workload</th>
                <th className="py-3 px-3">Source Resource</th>
                <th className="py-3 px-3">Size</th>
                <th className="py-3 px-3">Timestamp</th>
                <th className="py-3 px-3">Status</th>
                <th className="py-3 px-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs font-medium">
              {mockBackups.slice(0, 5).map((b) => (
                <tr key={b.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors">
                  <td className={`py-3.5 px-3 font-semibold ${isDark ? 'text-slate-200' : 'text-slate-900'}`}>
                    {b.name}
                  </td>
                  <td className={`py-3.5 px-3 font-mono font-medium ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
                    {b.source}
                  </td>
                  <td className={`py-3.5 px-3 font-mono font-bold ${isDark ? 'text-slate-300' : 'text-slate-800'}`}>
                    {b.size > 0 ? `${(b.size / 1024).toFixed(1)} GB` : '—'}
                  </td>
                  <td className={`py-3.5 px-3 ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
                    {new Date(b.createdAt).toLocaleDateString()}
                  </td>
                  <td className="py-3.5 px-3">
                    <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                      isDark
                        ? 'bg-emerald-950/60 text-emerald-300 border border-emerald-800'
                        : 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                    }`}>
                      <CheckCircle2 className="w-3 h-3" /> Completed
                    </span>
                  </td>
                  <td className="py-3.5 px-3 text-right">
                    <div className="inline-flex items-center gap-2">
                      <Link
                        to="/restore"
                        className={`border px-3.5 py-1 rounded-md text-xs font-medium transition-colors ${
                          isDark
                            ? 'border-sky-500/50 text-sky-400 hover:bg-sky-950/40 bg-slate-900/50'
                            : 'border-sky-400 text-sky-700 hover:bg-sky-50 bg-white shadow-2xs'
                        }`}
                      >
                        Restore
                      </Link>
                      <button
                        onClick={() => {
                          setNotification(`Verified integrity for ${b.name}: 100% Valid`)
                          setTimeout(() => setNotification(null), 3000)
                        }}
                        className="bg-[#1d6ee5] hover:bg-blue-700 text-white px-3.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer shadow-2xs"
                      >
                        Verify
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
