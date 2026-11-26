import { useEffect, useState } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { Sun, Moon } from 'lucide-react'
import { useTheme } from '../../context/ThemeContext'
import { healthService } from '../../services/api'
import Sidebar from './Sidebar'

const pageTitles: Record<string, string> = {
  '/documents': 'Documents',
  '/file-manager': 'Documents',
  '/backups': 'Backups',
  '/restore': 'Restore',
  '/recovery': 'Restore',
  '/settings': 'Settings',
  '/dashboard': 'Dashboard',
  '/monitoring': 'Monitoring',
  '/activity-logs': 'Activity Logs',
}

export default function AppLayout() {
  const location = useLocation()
  const { isDark, setTheme } = useTheme()
  const pageName = pageTitles[location.pathname] || 'Documents'
  const [healthText, setHealthText] = useState('Local storage active · Checking backend...')
  const [isHealthy, setIsHealthy] = useState(true)

  useEffect(() => {
    let active = true
    const fetchHealth = async () => {
      try {
        const res = await healthService.check()
        if (!active) return
        const data = res.data
        if (data?.status === 'ok') {
          setIsHealthy(true)
          setHealthText(
            data?.aws?.s3Configured
              ? `EBS /srv/app-data mounted & S3 (${data.aws.s3Bucket}) active`
              : 'Backend online · Local persistent storage active'
          )
        } else {
          setIsHealthy(false)
          setHealthText('Backend storage degraded')
        }
      } catch {
        if (!active) return
        setIsHealthy(false)
        setHealthText('Backend offline · Start server on port 4000')
      }
    }
    fetchHealth()
    return () => { active = false }
  }, [])

  return (
    <div className={`flex min-h-screen ${isDark ? 'dark bg-[#070d19] text-slate-100' : 'bg-[#f0f4f9] text-slate-800'} antialiased font-sans transition-colors duration-200`}>
      {/* Light/Dark Sidebar with dynamically colored Logo */}
      <Sidebar />

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col p-6 md:p-10 overflow-y-auto">
        <div className="max-w-6xl w-full mx-auto space-y-6">
          {/* Top Header */}
          <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <h1 className={`text-2xl font-bold tracking-tight ${isDark ? 'text-white' : 'text-slate-900'}`}>
              {pageName}
            </h1>

            {/* Right side controls: Status Badge + Dark/Light Theme Option */}
            <div className="flex items-center gap-3 shrink-0 flex-wrap">
              {/* Status Pill Badge */}
              <div
                className={`inline-flex items-center gap-2 px-4 py-1.5 text-white text-xs sm:text-sm font-medium rounded-full shadow-xs transition-colors ${
                  isHealthy ? 'bg-[#007a52]' : 'bg-amber-600'
                }`}
              >
                <span>{healthText}</span>
              </div>

              {/* Dark and Light Theme Switcher */}
              <div className={`flex items-center p-1 rounded-full border text-xs shadow-xs transition-colors ${
                isDark ? 'border-slate-700 bg-slate-800' : 'border-slate-300 bg-slate-200'
              }`}>
                <button
                  type="button"
                  onClick={() => setTheme('light')}
                  className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold transition-all cursor-pointer ${
                    !isDark
                      ? 'bg-white text-slate-900 shadow-sm ring-1 ring-slate-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                  title="Switch to Light theme"
                >
                  <Sun className={`w-3.5 h-3.5 ${!isDark ? 'text-amber-500' : 'text-slate-400'}`} />
                  <span className={!isDark ? 'text-slate-900 font-bold' : 'text-slate-400'}>Light</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTheme('dark')}
                  className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold transition-all cursor-pointer ${
                    isDark
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                  title="Switch to Dark theme"
                >
                  <Moon className={`w-3.5 h-3.5 ${isDark ? 'text-white' : 'text-slate-600'}`} />
                  <span className={isDark ? 'text-white font-bold' : 'text-slate-600'}>Dark</span>
                </button>
              </div>
            </div>
          </header>

          {/* Page Body */}
          <main>
            <Outlet />
          </main>
        </div>
      </div>
    </div>
  )
}
