import { useState } from 'react'
import {
  Save,
  CheckCircle2,
  Lock,
  Globe,
  Database,
  Server
} from 'lucide-react'

export default function SettingsPage() {
  const [savedSuccess, setSavedSuccess] = useState(false)
  const [drRegion, setDrRegion] = useState('ap-southeast-1')
  const [bucket, setBucket] = useState('recoverbox-prod-backups')
  const [retention, setRetention] = useState(30)

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault()
    setSavedSuccess(true)
    setTimeout(() => setSavedSuccess(false), 3000)
  }

  return (
    <div className="space-y-6">
      {savedSuccess && (
        <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 rounded-xl flex items-center gap-2 text-xs font-medium">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
          <span>Configuration saved successfully.</span>
        </div>
      )}

      <form onSubmit={handleSave} className="bg-white dark:bg-[#0f172a] rounded-2xl shadow-sm border border-slate-200/60 dark:border-slate-800 p-6 md:p-8 space-y-6 transition-colors duration-200">
        <div className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-slate-800">
          <div>
            <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100">Platform Settings</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">AWS infrastructure policies and S3 replication</p>
          </div>
          <button
            type="submit"
            className="bg-[#1d6ee5] hover:bg-blue-700 text-white px-4 py-2 rounded-lg text-sm font-medium transition-colors inline-flex items-center gap-2 shadow-xs cursor-pointer"
          >
            <Save className="w-4 h-4" />
            <span>Save Settings</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-sm">
          <div>
            <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1 text-xs">Primary AWS Region</label>
            <input
              type="text"
              disabled
              value="ap-south-1 (Asia Pacific - Mumbai)"
              className="w-full bg-slate-100 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-600 dark:text-slate-400 text-sm cursor-not-allowed font-mono"
            />
          </div>

          <div>
            <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1 text-xs">Secondary Failover Region</label>
            <select
              value={drRegion}
              onChange={(e) => setDrRegion(e.target.value)}
              className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-800 dark:text-slate-100 text-sm focus:outline-none focus:ring-1 focus:ring-blue-500"
            >
              <option value="ap-southeast-1">ap-southeast-1 (Singapore)</option>
              <option value="eu-central-1">eu-central-1 (Frankfurt)</option>
              <option value="us-east-1">us-east-1 (N. Virginia)</option>
            </select>
          </div>

          <div>
            <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1 text-xs">Primary S3 Bucket</label>
            <input
              type="text"
              value={bucket}
              onChange={(e) => setBucket(e.target.value)}
              className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-800 dark:text-slate-100 text-sm font-mono focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
          </div>

          <div>
            <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1 text-xs">Snapshot Retention (Days)</label>
            <input
              type="number"
              value={retention}
              onChange={(e) => setRetention(Number(e.target.value))}
              className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-800 dark:text-slate-100 text-sm focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
          </div>
        </div>

        <div className="p-4 bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 rounded-xl text-xs text-slate-600 dark:text-slate-400 space-y-1">
          <p className="font-semibold text-slate-800 dark:text-slate-200">IAM Role Security Notice:</p>
          <p>
            RecoverBox connects to your AWS account via instance metadata IAM roles. No AWS access keys or secrets are stored in this frontend.
          </p>
        </div>
      </form>
    </div>
  )
}
