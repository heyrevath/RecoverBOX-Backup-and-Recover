import { useEffect, useState, useCallback } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { Sun, Moon, Lock, LogOut, AlertCircle, Loader } from 'lucide-react'
import { useTheme } from '../../context/ThemeContext'
import { apiClient, authService, healthService } from '../../services/api'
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

interface HealthData {
  status?: string
  storage?: {
    environment?: string
    isEbs?: boolean
    label?: string
    ebs?: { mountPath?: string; mounted?: boolean }
  }
  aws?: {
    region?: string
    s3Configured?: boolean
    s3Accessible?: boolean
    s3Bucket?: string | null
  }
}

function formatHealthBanner(data: HealthData): string {
  const env = data?.storage?.environment
  let storagePart = data?.storage?.label || 'Local storage active'
  if (env === 'ec2-ebs' && data?.storage?.isEbs) {
    storagePart = `EBS ${data?.storage?.ebs?.mountPath || '/srv/app-data'} mounted`
  } else if (env === 'docker-local') {
    storagePart = 'Local Docker Development'
  } else if (env === 'local-development') {
    storagePart = 'Local Development (macOS)'
  }

  let s3Part = 'S3 not configured'
  if (data?.aws?.s3Accessible) {
    s3Part = `S3 (${data.aws.s3Bucket}) connected`
  } else if (data?.aws?.s3Configured) {
    s3Part = `S3 (${data.aws.s3Bucket}) unreachable`
  }

  return `${storagePart} · ${s3Part}`
}

export default function AppLayout() {
  const location = useLocation()
  const { isDark, setTheme } = useTheme()
  const pageName = pageTitles[location.pathname] || 'Documents'
  const [health, setHealth] = useState<HealthData | null>(null)
  const [healthText, setHealthText] = useState('Checking backend environment...')
  const [isHealthy, setIsHealthy] = useState(true)

  const [authState, setAuthState] = useState<'checking' | 'authenticated' | 'required'>('checking')
  const [tokenInput, setTokenInput] = useState('')
  const [authError, setAuthError] = useState<string | null>(null)
  const [isVerifying, setIsVerifying] = useState(false)

  const checkAuth = useCallback(async () => {
    setAuthState('checking')
    setAuthError(null)
    try {
      await apiClient.get('/files')
      setAuthState('authenticated')
    } catch (err: any) {
      if (err?.response?.status === 401) {
        setAuthState('required')
      } else {
        // Non-auth error (e.g. backend temporarily down): allow layout to render error banner
        setAuthState('authenticated')
      }
    }
  }, [])

  useEffect(() => {
    checkAuth()

    const onUnauthorized = () => {
      setAuthState('required')
      setAuthError('Session token missing or invalid. Enter your API authentication token.')
    }
    const onAuthChanged = () => {
      checkAuth()
    }

    window.addEventListener('rb-auth-unauthorized', onUnauthorized)
    window.addEventListener('rb-auth-changed', onAuthChanged)
    return () => {
      window.removeEventListener('rb-auth-unauthorized', onUnauthorized)
      window.removeEventListener('rb-auth-changed', onAuthChanged)
    }
  }, [checkAuth])

  useEffect(() => {
    let active = true
    const fetchHealth = async () => {
      try {
        const res = await healthService.check()
        if (!active) return
        const data: HealthData = res.data
        setHealth(data)
        if (data?.status === 'ok') {
          setIsHealthy(true)
          setHealthText(formatHealthBanner(data))
        } else {
          setIsHealthy(false)
          setHealthText('Backend storage degraded')
        }
      } catch {
        if (!active) return
        setHealth(null)
        setIsHealthy(false)
        setHealthText('Backend offline')
      }
    }
    fetchHealth()
    return () => { active = false }
  }, [])

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = tokenInput.trim()
    if (!trimmed) {
      setAuthError('Please enter your API authentication token.')
      return
    }
    setIsVerifying(true)
    setAuthError(null)
    try {
      await authService.verifyToken(trimmed)
      authService.setToken(trimmed)
      setTokenInput('')
      setAuthState('authenticated')
    } catch (err: any) {
      setAuthError(
        err?.response?.status === 401
          ? 'Invalid API authentication token.'
          : err?.response?.data?.message || 'Unable to verify token with backend.'
      )
    } finally {
      setIsVerifying(false)
    }
  }

  const handleSignOut = () => {
    authService.clearToken()
    setAuthState('required')
  }

  return (
    <div className={`flex min-h-screen ${isDark ? 'dark bg-[#070d19] text-slate-100' : 'bg-[#f0f4f9] text-slate-800'} antialiased font-sans transition-colors duration-200`}>
      <Sidebar health={health} />

      <div className="flex-1 min-w-0 flex flex-col p-6 md:p-10 overflow-y-auto">
        <div className="max-w-6xl w-full mx-auto space-y-6">
          <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <h1 className={`text-2xl font-bold tracking-tight ${isDark ? 'text-white' : 'text-slate-900'}`}>
              {pageName}
            </h1>

            <div className="flex items-center gap-3 shrink-0 flex-wrap">
              <div
                className={`inline-flex items-center gap-2 px-4 py-1.5 text-white text-xs sm:text-sm font-medium rounded-full shadow-xs transition-colors ${
                  isHealthy ? 'bg-[#007a52]' : 'bg-amber-600'
                }`}
              >
                <span>{healthText}</span>
              </div>

              {authState === 'authenticated' && authService.hasStoredToken() && (
                <button
                  type="button"
                  onClick={handleSignOut}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-semibold transition-colors cursor-pointer ${
                    isDark
                      ? 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                  title="Clear stored API token"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign Out</span>
                </button>
              )}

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

          <main>
            {authState === 'checking' ? (
              <div className="py-20 flex flex-col items-center justify-center text-slate-400 text-sm gap-2">
                <Loader className="w-5 h-5 animate-spin text-blue-600" />
                <span>Verifying API authentication...</span>
              </div>
            ) : authState === 'required' ? (
              <div className="max-w-md mx-auto mt-10">
                <form
                  onSubmit={handleLogin}
                  className={`rounded-2xl border p-6 md:p-8 space-y-5 shadow-sm ${
                    isDark ? 'bg-[#0f172a] border-slate-800 text-slate-100' : 'bg-white border-slate-200 text-slate-800'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <div className="p-2.5 rounded-xl bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400">
                      <Lock className="w-5 h-5" />
                    </div>
                    <div>
                      <h2 className="text-base font-bold">RecoverBOX Authentication</h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Enter your backend API token to access protected endpoints.
                      </p>
                    </div>
                  </div>

                  {authError && (
                    <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{authError}</span>
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-semibold mb-1.5">API Authentication Token</label>
                    <input
                      type="password"
                      autoComplete="current-password"
                      placeholder="Enter API_AUTH_TOKEN"
                      value={tokenInput}
                      onChange={(e) => setTokenInput(e.target.value)}
                      className={`w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                        isDark ? 'bg-slate-900 border-slate-700 text-slate-100' : 'bg-slate-50 border-slate-200 text-slate-900'
                      }`}
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={isVerifying}
                    className="w-full py-2.5 bg-[#1d6ee5] hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-semibold rounded-lg transition-colors cursor-pointer"
                  >
                    {isVerifying ? 'Verifying...' : 'Sign In'}
                  </button>
                </form>
              </div>
            ) : (
              <Outlet />
            )}
          </main>
        </div>
      </div>
    </div>
  )
}
