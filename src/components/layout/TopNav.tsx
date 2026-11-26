import { useState } from 'react'
import {
  Bell,
  Globe,
  CheckCircle2,
  AlertTriangle,
  ChevronDown,
  User,
  ShieldCheck,
  Search,
  ExternalLink
} from 'lucide-react'

export default function TopNav() {
  const [showNotifications, setShowNotifications] = useState(false)
  const [showProfileMenu, setShowProfileMenu] = useState(false)

  const region = import.meta.env.VITE_AWS_REGION || 'ap-south-1'

  const notifications = [
    {
      id: 1,
      title: 'Daily snapshot completed',
      desc: 'vol-0abc003 (prod-db-01) backup finished successfully.',
      time: '12m ago',
      type: 'success',
    },
    {
      id: 2,
      title: 'High CPU Utilization Alert',
      desc: 'Instance i-0abc1235 exceeded 85% CPU limit.',
      time: '45m ago',
      type: 'warning',
    },
    {
      id: 3,
      title: 'S3 Cross-region sync verified',
      desc: 'ap-south-1 -> ap-southeast-1 synchronization validated.',
      time: '2h ago',
      type: 'info',
    },
  ]

  return (
    <header className="h-16 bg-white border-b border-slate-200 px-6 flex items-center justify-between z-20 shrink-0">
      {/* Search & Breadcrumb info */}
      <div className="flex items-center gap-4">
        <div className="relative hidden md:block w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search resources, backups, logs..."
            className="w-full bg-slate-50 border border-slate-200 rounded-lg pl-9 pr-3 py-1.5 text-xs text-slate-700 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all"
          />
        </div>
      </div>

      {/* Right side controls */}
      <div className="flex items-center gap-3">
        {/* AWS Region Badge */}
        <div className="flex items-center gap-2 px-3 py-1.5 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg text-xs transition-colors">
          <Globe className="w-4 h-4 text-orange-500" />
          <div className="flex items-center gap-1.5 font-medium text-slate-700">
            <span className="text-slate-400 text-[11px]">Region:</span>
            <span className="font-semibold text-slate-900">{region}</span>
            <span className="text-[10px] text-slate-400">(Asia Pacific - Mumbai)</span>
          </div>
        </div>

        {/* System Health Status */}
        <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 bg-emerald-50 border border-emerald-200/60 rounded-lg text-xs">
          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          <span className="font-medium text-emerald-800">System Healthy</span>
        </div>

        {/* Notifications Dropdown */}
        <div className="relative">
          <button
            onClick={() => setShowNotifications(!showNotifications)}
            className="relative p-2 text-slate-500 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors"
            title="Notifications"
          >
            <Bell className="w-4 h-4" />
            <span className="absolute top-1.5 right-1.5 w-2 h-2 bg-blue-600 rounded-full ring-2 ring-white"></span>
          </button>

          {showNotifications && (
            <div className="absolute right-0 mt-2 w-80 bg-white border border-slate-200 rounded-xl shadow-xl py-2 z-50">
              <div className="px-4 py-2 border-b border-slate-100 flex items-center justify-between">
                <span className="font-semibold text-xs text-slate-800">Notifications</span>
                <span className="text-[11px] text-blue-600 hover:underline cursor-pointer">Mark all read</span>
              </div>
              <div className="max-h-72 overflow-y-auto divide-y divide-slate-50">
                {notifications.map((n) => (
                  <div key={n.id} className="p-3 hover:bg-slate-50 transition-colors cursor-pointer">
                    <div className="flex items-start gap-2.5">
                      {n.type === 'warning' ? (
                        <AlertTriangle className="w-4 h-4 text-amber-500 mt-0.5 shrink-0" />
                      ) : (
                        <CheckCircle2 className="w-4 h-4 text-emerald-500 mt-0.5 shrink-0" />
                      )}
                      <div>
                        <p className="text-xs font-semibold text-slate-800">{n.title}</p>
                        <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">{n.desc}</p>
                        <span className="text-[10px] text-slate-400 mt-1 block">{n.time}</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* User Profile */}
        <div className="relative">
          <button
            onClick={() => setShowProfileMenu(!showProfileMenu)}
            className="flex items-center gap-2 p-1.5 hover:bg-slate-100 rounded-lg transition-colors border border-transparent hover:border-slate-200"
          >
            <div className="w-7 h-7 rounded-full bg-navy-800 text-white flex items-center justify-center font-bold text-xs">
              AD
            </div>
            <div className="hidden lg:block text-left text-xs">
              <div className="font-semibold text-slate-800 leading-tight">Admin User</div>
              <div className="text-[10px] text-slate-400">AWS DevOps</div>
            </div>
            <ChevronDown className="w-3.5 h-3.5 text-slate-400 hidden lg:block" />
          </button>

          {showProfileMenu && (
            <div className="absolute right-0 mt-2 w-52 bg-white border border-slate-200 rounded-xl shadow-xl py-1.5 z-50 text-xs">
              <div className="px-3 py-2 border-b border-slate-100">
                <p className="font-semibold text-slate-800">Admin Account</p>
                <p className="text-[11px] text-slate-400 truncate">admin@recoverbox.aws</p>
              </div>
              <div className="py-1">
                <a href="#/settings" className="block px-3 py-1.5 hover:bg-slate-50 text-slate-600">
                  Account Settings
                </a>
                <a href="#/monitoring" className="block px-3 py-1.5 hover:bg-slate-50 text-slate-600">
                  CloudWatch Preferences
                </a>
              </div>
              <div className="border-t border-slate-100 pt-1">
                <button
                  onClick={() => alert('Signing out is handled via SSO / Auth gateway')}
                  className="w-full text-left px-3 py-1.5 hover:bg-red-50 text-red-600 font-medium"
                >
                  Sign Out
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  )
}
