import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { ThemeProvider } from './context/ThemeContext'
import AppLayout from './components/layout/AppLayout'
import DocumentsPage from './pages/FileManagerPage'
import BackupsPage from './pages/BackupsPage'
import RecoveryPage from './pages/RecoveryPage'
import SettingsPage from './pages/SettingsPage'
import DashboardPage from './pages/DashboardPage'
import MonitoringPage from './pages/MonitoringPage'
import ActivityLogsPage from './pages/ActivityLogsPage'

export default function App() {
  return (
    <ThemeProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<AppLayout />}>
            <Route index element={<Navigate to="/documents" replace />} />
            <Route path="documents" element={<DocumentsPage />} />
            <Route path="file-manager" element={<Navigate to="/documents" replace />} />
            <Route path="backups" element={<BackupsPage />} />
            <Route path="restore" element={<RecoveryPage />} />
            <Route path="recovery" element={<Navigate to="/restore" replace />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="dashboard" element={<DashboardPage />} />
            <Route path="monitoring" element={<MonitoringPage />} />
            <Route path="activity-logs" element={<ActivityLogsPage />} />
            <Route path="*" element={<Navigate to="/documents" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </ThemeProvider>
  )
}
