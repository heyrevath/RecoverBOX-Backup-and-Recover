import { NavLink } from 'react-router-dom'
import {
  FileText,
  RotateCcw,
  RefreshCw,
  Settings,
  LayoutDashboard,
  Activity,
  ScrollText
} from 'lucide-react'
import { useTheme } from '../../context/ThemeContext'

interface SidebarHealthInfo {
  storage?: {
    environment?: string
    isEbs?: boolean
    label?: string
  }
  aws?: {
    region?: string
    s3Configured?: boolean
    s3Accessible?: boolean
  }
}

function getEnvironmentLabel(health?: SidebarHealthInfo | null): string {
  const env = health?.storage?.environment
  if (env === 'ec2-ebs' && health?.storage?.isEbs) return 'Production EC2 · EBS mounted'
  if (env === 'docker-local') return 'Local Docker Development'
  if (env === 'local-development') return 'Local Development'
  if (env === 'linux-host') return 'Linux Host (EBS Unverified)'
  return 'Checking environment...'
}

export default function Sidebar({ health }: { health?: SidebarHealthInfo | null }) {
  const { isDark } = useTheme()

  const mainNav = [
    { to: '/documents', icon: FileText, label: 'Documents', fillIcon: true },
    { to: '/backups', icon: RotateCcw, label: 'Backups' },
    { to: '/restore', icon: RefreshCw, label: 'Restore' },
    { to: '/settings', icon: Settings, label: 'Settings' },
  ]

  const secondaryNav = [
    { to: '/dashboard', icon: LayoutDashboard, label: 'Dashboard' },
    { to: '/monitoring', icon: Activity, label: 'Monitoring' },
    { to: '/activity-logs', icon: ScrollText, label: 'Activity Logs' },
  ]

  return (
    <aside className={`w-56 shrink-0 ${isDark ? 'bg-[#0c1427] border-slate-800/80' : 'bg-[#f0f4f9] border-transparent'} border-r min-h-screen py-6 px-4 flex flex-col justify-between select-none transition-colors duration-200`}>
      <div className="space-y-6">
        {/* Brand Logo with Dynamic Color for Dark/Light Visibility */}
        <div className="px-2 pt-1 pb-2">
          <NavLink to="/documents" className="inline-block transition-opacity hover:opacity-90">
            <img
              src={isDark ? '/recoverbox-logo-white.png' : '/recoverbox-logo.png'}
              alt="RecoverBox"
              className="h-7 max-w-[180px] w-auto object-contain transition-all duration-200"
            />
          </NavLink>
        </div>

        {/* Main Nav Items */}
        <nav className="space-y-1.5">
          {mainNav.map((item) => {
            const Icon = item.icon
            return (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  `flex items-center gap-3 px-4 py-2.5 rounded-xl text-sm font-medium transition-all duration-150 ${
                    isActive
                      ? 'bg-[#d8e2ee] text-slate-900 dark:bg-blue-600/20 dark:text-blue-400 dark:border dark:border-blue-500/30 shadow-xs font-semibold'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/50 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800/50'
                  }`
                }
              >
                <Icon
                  size={19}
                  className={`shrink-0 ${item.fillIcon ? 'fill-current' : ''}`}
                />
                <span>{item.label}</span>
              </NavLink>
            )
          })}
        </nav>

        {/* Secondary / Advanced Navigation */}
        <div className="pt-4 border-t border-slate-200/60 dark:border-slate-800/80">
          <div className="px-4 pb-2 text-[11px] font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wider">
            Cloud Platform
          </div>
          <nav className="space-y-1">
            {secondaryNav.map((item) => {
              const Icon = item.icon
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  className={({ isActive }) =>
                    `flex items-center gap-3 px-4 py-2 rounded-xl text-xs font-medium transition-all ${
                      isActive
                        ? 'bg-[#d8e2ee] text-slate-900 dark:bg-blue-600/20 dark:text-blue-400 dark:border dark:border-blue-500/30 font-semibold'
                        : 'text-slate-500 hover:text-slate-800 hover:bg-slate-200/40 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-slate-800/40'
                    }`
                  }
                >
                  <Icon size={16} className="shrink-0" />
                  <span>{item.label}</span>
                </NavLink>
              )
            })}
          </nav>
        </div>
      </div>

      {/* Environment & Cloud Region Indicator */}
      <div className="px-3 py-2.5 bg-white/70 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-800 rounded-xl text-[11px] text-slate-500 dark:text-slate-400 transition-colors">
        <span className="block font-semibold text-slate-700 dark:text-slate-200">
          AWS {health?.aws?.region || 'ap-south-1'}
        </span>
        <span>{getEnvironmentLabel(health)}</span>
      </div>
    </aside>
  )
}
