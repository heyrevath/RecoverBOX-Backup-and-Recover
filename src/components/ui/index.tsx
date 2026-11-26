import { ReactNode } from 'react'
import { useTheme } from '../../context/ThemeContext'

// ── Card ──────────────────────────────────────────────────────────────
interface CardProps {
  children: ReactNode
  className?: string
  noPadding?: boolean
}
export function Card({ children, className = '', noPadding = false }: CardProps) {
  const { isDark } = useTheme()
  return (
    <div
      className={`rounded-xl border shadow-sm transition-all duration-200 hover:shadow-md ${
        isDark ? 'bg-[#0f172a] border-slate-800 text-slate-100' : 'bg-white border-slate-200/90 text-slate-900'
      } ${noPadding ? '' : 'p-5'} ${className}`}
    >
      {children}
    </div>
  )
}

// ── Page Header ───────────────────────────────────────────────────────
interface PageHeaderProps {
  title: string
  subtitle?: string
  actions?: ReactNode
}
export function PageHeader({ title, subtitle, actions }: PageHeaderProps) {
  const { isDark } = useTheme()
  return (
    <div className={`flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b ${isDark ? 'border-slate-800' : 'border-slate-200/70'}`}>
      <div>
        <h1 className={`text-2xl font-bold tracking-tight ${isDark ? 'text-white' : 'text-slate-900'}`}>{title}</h1>
        {subtitle && <p className={`text-sm mt-1 ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2.5 flex-wrap">{actions}</div>}
    </div>
  )
}

// ── Stat Card ─────────────────────────────────────────────────────────
interface StatCardProps {
  label: string
  value: string | number
  sub?: string
  icon: ReactNode
  iconBg: string
  trend?: { dir: 'up' | 'down'; value: string }
}
export function StatCard({ label, value, sub, icon, iconBg, trend }: StatCardProps) {
  const { isDark } = useTheme()
  return (
    <div className={`rounded-xl border p-5 shadow-sm flex items-start justify-between gap-4 transition-colors ${
      isDark ? 'bg-[#0f172a] border-slate-800 text-slate-100' : 'bg-white border-slate-200/90 text-slate-900'
    }`}>
      <div className="min-w-0 flex-1">
        <p className={`text-xs font-semibold uppercase tracking-wider ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>{label}</p>
        <p className={`text-2xl font-extrabold mt-1 tracking-tight ${isDark ? 'text-white' : 'text-slate-900'}`}>{value}</p>
        <div className="flex items-center gap-2 mt-1.5 flex-wrap">
          {sub && <span className={`text-xs font-medium ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>{sub}</span>}
          {trend && (
            <span
              className={`inline-flex items-center text-xs font-semibold px-1.5 py-0.5 rounded ${
                trend.dir === 'up'
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800'
                  : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-400 border border-rose-200 dark:border-rose-800'
              }`}
            >
              {trend.dir === 'up' ? '↑' : '↓'} {trend.value}
            </span>
          )}
        </div>
      </div>
      <div className={`p-3 rounded-xl shrink-0 ${iconBg}`}>{icon}</div>
    </div>
  )
}

// ── Progress Bar ──────────────────────────────────────────────────────
interface ProgressBarProps {
  value: number
  color?: string
  label?: string
  size?: 'sm' | 'md'
}
export function ProgressBar({
  value,
  color = 'bg-blue-600',
  label,
  size = 'md',
}: ProgressBarProps) {
  const clamped = Math.min(100, Math.max(0, value))
  const heightClass = size === 'sm' ? 'h-1.5' : 'h-2'

  return (
    <div>
      {label && (
        <div className="flex justify-between items-center mb-1 text-xs">
          <span className="text-slate-600 dark:text-slate-400 font-medium">{label}</span>
          <span className="font-semibold text-slate-800 dark:text-slate-200">{clamped}%</span>
        </div>
      )}
      <div className={`w-full ${heightClass} bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden`}>
        <div
          className={`${heightClass} rounded-full transition-all duration-300 ${color}`}
          style={{ width: `${clamped}%` }}
        />
      </div>
    </div>
  )
}

// ── Empty State ───────────────────────────────────────────────────────
interface EmptyStateProps {
  icon: ReactNode
  title: string
  desc?: string
  action?: ReactNode
}
export function EmptyState({ icon, title, desc, action }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
      <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 text-slate-400 dark:text-slate-400 mb-3 border border-slate-100 dark:border-slate-700">
        {icon}
      </div>
      <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">{title}</h3>
      {desc && <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-sm">{desc}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

// ── Section Header ────────────────────────────────────────────────────
interface SectionHeaderProps {
  title: string
  subtitle?: string
  action?: ReactNode
}
export function SectionHeader({ title, subtitle, action }: SectionHeaderProps) {
  return (
    <div className="flex items-center justify-between mb-4">
      <div>
        <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 tracking-tight">{title}</h2>
        {subtitle && <p className="text-xs text-slate-400 dark:text-slate-500 mt-0.5">{subtitle}</p>}
      </div>
      {action}
    </div>
  )
}
