import axios from 'axios'

const baseURL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:4000/api'

export const apiClient = axios.create({
  baseURL,
  timeout: 15000,
  headers: { 'Content-Type': 'application/json' },
})

export const authService = {
  getToken: () => localStorage.getItem('rb_token') || import.meta.env.VITE_API_AUTH_TOKEN || '',
  hasStoredToken: () => Boolean(localStorage.getItem('rb_token')),
  setToken: (token: string) => {
    localStorage.setItem('rb_token', token.trim())
    window.dispatchEvent(new Event('rb-auth-changed'))
  },
  clearToken: () => {
    localStorage.removeItem('rb_token')
    window.dispatchEvent(new Event('rb-auth-changed'))
  },
  verifyToken: (token: string) =>
    axios.get(`${baseURL}/files`, {
      timeout: 10000,
      headers: { Authorization: `Bearer ${token.trim()}` },
    }),
}

// Request interceptor — attach auth token when available
apiClient.interceptors.request.use((config) => {
  const token = authService.getToken()
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

// Response interceptor — global error handling
apiClient.interceptors.response.use(
  (res) => res,
  (err) => {
    if (err?.response?.status === 401) {
      window.dispatchEvent(new Event('rb-auth-unauthorized'))
    }
    console.error('[API Error]', err?.response?.data || err.message)
    return Promise.reject(err)
  }
)

// ── Service modules ───────────────────────────────────────────────────

export const backupService = {
  list:    ()         => apiClient.get('/backups'),
  get:     (id: string) => apiClient.get(`/backups/${id}`),
  trigger: (payload: object) => apiClient.post('/backups/trigger', payload),
  verify:  (id: string) => apiClient.post(`/backups/${id}/verify`),
  delete:  (id: string) => apiClient.delete(`/backups/${id}`),
}

export const recoveryService = {
  listBackups: () => apiClient.get('/recovery/backups'),
  preview:     (backupId: string, destinationMode: 'staging' | 'primary' = 'staging') =>
    apiClient.get(`/recovery/${backupId}/preview`, { params: { destinationMode } }),
  restore:     (backupId: string, payload: { conflictPolicy?: string; confirmOverwrite?: boolean; allowUnverified?: boolean; destinationMode?: 'staging' | 'primary' }) =>
    apiClient.post(`/recovery/${backupId}/restore`, payload),
  history:     () => apiClient.get('/recovery/history'),
  jobStatus:   (recoveryId: string) => apiClient.get(`/recovery/history/${recoveryId}`),
}

export const instanceService = {
  list:    ()         => apiClient.get('/instances'),
  get:     (id: string) => apiClient.get(`/instances/${id}`),
  start:   (id: string) => apiClient.post(`/instances/${id}/start`),
  stop:    (id: string) => apiClient.post(`/instances/${id}/stop`),
}

export const monitoringService = {
  instances:   () => apiClient.get('/monitoring/instances'),
  metrics:     (hours = 6, instanceId?: string) =>
    apiClient.get('/monitoring/metrics', { params: { hours, ...(instanceId ? { instanceId } : {}) } }),
  application: () => apiClient.get('/monitoring/application'),
  overview:    (hours = 6, instanceId?: string) =>
    apiClient.get('/monitoring/overview', { params: { hours, ...(instanceId ? { instanceId } : {}) } }),
}

export const storageService = {
  ebsVolumes: () => apiClient.get('/storage/ebs'),
  s3Buckets:  () => apiClient.get('/storage/s3'),
}

export const healthService = {
  check: () => apiClient.get('/health'),
}

export const fileService = {
  list:    (path?: string) => apiClient.get('/files', { params: path ? { path } : undefined }),
  upload:  (formData: FormData) => apiClient.post('/files/upload', formData, { headers: { 'Content-Type': 'multipart/form-data' } }),
  delete:  (id: string) => apiClient.delete(`/files/${id}`),
  viewUrl: (id: string) => {
    const token = localStorage.getItem('rb_token') || import.meta.env.VITE_API_AUTH_TOKEN
    return token
      ? `${baseURL}/files/${id}/view?token=${encodeURIComponent(token)}`
      : `${baseURL}/files/${id}/view`
  },
  download:(id: string) => {
    const token = localStorage.getItem('rb_token') || import.meta.env.VITE_API_AUTH_TOKEN
    return token
      ? `${baseURL}/files/${id}/download?token=${encodeURIComponent(token)}`
      : `${baseURL}/files/${id}/download`
  },
}

export const logsService = {
  list:    (params?: Record<string, string>) => apiClient.get('/logs', { params }),
}
