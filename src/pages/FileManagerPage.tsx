import { useState, useRef, useMemo, useEffect } from 'react'
import {
  FileText,
  Search,
  Filter,
  X,
  Upload,
  Download,
  Trash2,
  CheckCircle2,
  AlertCircle,
  ExternalLink
} from 'lucide-react'
import { apiClient, fileService } from '../services/api'
import { useTheme } from '../context/ThemeContext'

interface FormattedFile {
  id: string
  name: string
  sizeText: string
  dateText: string
  rawSize: number
  type: string
  storageProvider?: string
}

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

function formatBackendFile(f: any): FormattedFile {
  const dateSource = f.uploadedAt || f.lastModified || new Date().toISOString()
  return {
    id: f.id,
    name: f.name,
    sizeText: formatFileSize(Number(f.size) || 0),
    dateText: new Date(dateSource).toLocaleDateString('en-US', {
      month: 'short',
      day: '2-digit',
      year: 'numeric',
    }),
    rawSize: Number(f.size) || 0,
    type: (f.type || f.name?.split('.').pop() || 'unknown').toLowerCase(),
    storageProvider: f.storageProvider || 'local',
  }
}

export default function DocumentsPage() {
  const { isDark } = useTheme()
  const [documents, setDocuments] = useState<FormattedFile[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [isUploading, setIsUploading] = useState(false)
  const [search, setSearch] = useState('')
  const [typeFilter, setTypeFilter] = useState<string>('all')
  const [showFilterMenu, setShowFilterMenu] = useState(false)
  const [previewDoc, setPreviewDoc] = useState<FormattedFile | null>(null)
  const [textPreview, setTextPreview] = useState<string | null>(null)
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const showNotification = (text: string, type: 'success' | 'error' = 'success') => {
    setNotification({ type, text })
    setTimeout(() => setNotification(null), 3500)
  }

  useEffect(() => {
    let active = true
    const loadFiles = async () => {
      try {
        const res = await fileService.list()
        if (!active) return
        const list = Array.isArray(res.data?.files) ? res.data.files : []
        setDocuments(list.map(formatBackendFile))
      } catch (err: any) {
        if (!active) return
        showNotification(err?.response?.data?.message || 'Unable to connect to backend file service.', 'error')
      } finally {
        if (active) setIsLoading(false)
      }
    }
    loadFiles()
    return () => { active = false }
  }, [])

  useEffect(() => {
    const TEXT_EXTS = new Set(['txt', 'md', 'json', 'csv', 'xml', 'log'])
    if (!previewDoc || !TEXT_EXTS.has(previewDoc.type)) {
      setTextPreview(null)
      setLoadingPreview(false)
      return
    }
    let active = true
    setLoadingPreview(true)
    apiClient
      .get(`/files/${previewDoc.id}/view`, { responseType: 'text', transformResponse: [(data) => data] })
      .then((res) => {
        if (active) setTextPreview(typeof res.data === 'string' ? res.data : JSON.stringify(res.data, null, 2))
      })
      .catch(() => {
        if (active) setTextPreview('Unable to load text preview.')
      })
      .finally(() => {
        if (active) setLoadingPreview(false)
      })
    return () => { active = false }
  }, [previewDoc])

  // Filter documents by search and file type
  const filteredDocs = useMemo(() => {
    return documents.filter((doc) => {
      const matchSearch = doc.name.toLowerCase().includes(search.toLowerCase().trim())
      const matchType = typeFilter === 'all' || doc.type === typeFilter
      return matchSearch && matchType
    })
  }, [documents, search, typeFilter])

  // Real file upload to backend
  const handleFileUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return
    const formData = new FormData()
    Array.from(files).forEach((f) => formData.append('files', f))

    setIsUploading(true)
    try {
      const res = await fileService.upload(formData)
      const created = Array.isArray(res.data?.files) ? res.data.files.map(formatBackendFile) : []
      setDocuments((prev) => [...created, ...prev])
      showNotification(`Uploaded ${created.length} file(s) to persistent storage.`)
    } catch (err: any) {
      showNotification(err?.response?.data?.message || 'File upload failed.', 'error')
    } finally {
      setIsUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const handleDelete = async (doc: FormattedFile) => {
    if (!confirm(`Are you sure you want to delete ${doc.name}?`)) return
    try {
      await fileService.delete(doc.id)
      setDocuments((prev) => prev.filter((d) => d.id !== doc.id))
      showNotification(`Deleted ${doc.name}`)
      if (previewDoc?.id === doc.id) setPreviewDoc(null)
    } catch (err: any) {
      showNotification(err?.response?.data?.message || `Failed to delete ${doc.name}.`, 'error')
    }
  }

  const handleDownload = (doc: FormattedFile) => {
    const url = fileService.download(doc.id)
    const link = document.createElement('a')
    link.href = url
    link.setAttribute('download', doc.name)
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    showNotification(`Downloading ${doc.name}...`)
  }

  return (
    <div className="space-y-4">
      {/* Hidden File Input */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => handleFileUpload(e.target.files)}
      />

      {/* Toast Notification */}
      {notification && (
        <div
          className={`p-3 rounded-xl border flex items-center justify-between text-xs font-medium animate-in fade-in ${
            notification.type === 'error'
              ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300'
              : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
          }`}
        >
          <div className="flex items-center gap-2">
            {notification.type === 'error' ? (
              <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            )}
            <span>{notification.text}</span>
          </div>
          <button onClick={() => setNotification(null)} className="hover:opacity-80">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main White/Dark Document Card */}
      <div className={`rounded-2xl shadow-sm border p-6 md:p-8 space-y-6 transition-colors duration-200 ${
        isDark ? 'bg-[#0f172a] border-slate-800 text-slate-100' : 'bg-white border-slate-200/60 text-slate-800'
      }`}>
        {/* Top Controls Row */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          {/* Drag & Drop Zone Box */}
          <div
            onClick={() => fileInputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault()
              setIsDragging(true)
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault()
              setIsDragging(false)
              handleFileUpload(e.dataTransfer.files)
            }}
            className={`border border-dashed rounded-xl px-5 py-3 bg-white dark:bg-slate-900/60 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer flex items-center gap-2.5 transition-colors select-none ${
              isDragging ? 'border-blue-500 bg-blue-50/50 dark:bg-blue-900/20' : 'border-slate-300 dark:border-slate-700'
            }`}
          >
            <FileText className="w-5 h-5 text-slate-500 dark:text-slate-400 shrink-0" />
            <span className="text-slate-600 dark:text-slate-300 text-sm font-medium">
              {isUploading ? 'Uploading files...' : 'Drag & drop files here or click to upload'}
            </span>
          </div>

          {/* Search Box & Filter Button */}
          <div className="flex items-center gap-3">
            {/* Search Input */}
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search documents..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-56 sm:w-64 border border-slate-200 dark:border-slate-700 rounded-lg pl-9 pr-3 py-2 text-sm text-slate-700 dark:text-slate-200 placeholder:text-slate-400 dark:placeholder:text-slate-500 bg-white dark:bg-slate-900 focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500"
              />
              {search && (
                <button
                  onClick={() => setSearch('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Filter Button */}
            <div className="relative">
              <button
                onClick={() => setShowFilterMenu(!showFilterMenu)}
                className={`border rounded-lg px-3.5 py-2 text-sm font-medium flex items-center gap-1.5 transition-colors ${
                  typeFilter !== 'all' || showFilterMenu
                    ? 'border-blue-500 text-blue-600 dark:text-blue-400 bg-blue-50/50 dark:bg-blue-950/40'
                    : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                <Filter className="w-4 h-4" />
                <span>Filter</span>
              </button>

              {/* Filter Dropdown */}
              {showFilterMenu && (
                <div className="absolute right-0 mt-2 w-44 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-lg py-1.5 z-20 text-xs">
                  <div className="px-3 py-1 text-slate-400 dark:text-slate-500 font-semibold uppercase tracking-wider text-[10px]">
                    Filter by Extension
                  </div>
                  {['all', 'pdf', 'docx', 'zip', 'png'].map((ext) => (
                    <button
                      key={ext}
                      onClick={() => {
                        setTypeFilter(ext)
                        setShowFilterMenu(false)
                      }}
                      className={`w-full text-left px-3 py-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 uppercase font-medium ${
                        typeFilter === ext ? 'text-blue-600 dark:text-blue-400 font-bold bg-blue-50/40 dark:bg-blue-950/30' : 'text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {ext === 'all' ? 'All Formats' : `.${ext}`}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Clean Documents Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200/90 dark:border-slate-800 text-sm text-slate-800 dark:text-slate-200 font-semibold">
                <th className="pb-3.5 font-semibold">File Name</th>
                <th className="pb-3.5 font-semibold w-28">Size</th>
                <th className="pb-3.5 font-semibold w-36">Upload Date</th>
                <th className="pb-3.5 font-semibold w-64">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {isLoading ? (
                <tr>
                  <td colSpan={4} className="py-12 text-center text-slate-400 dark:text-slate-500 text-sm">
                    Loading documents from backend...
                  </td>
                </tr>
              ) : filteredDocs.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-12 text-center text-slate-400 dark:text-slate-500 text-sm">
                    {documents.length === 0
                      ? 'No documents uploaded yet. Drop files above to upload.'
                      : 'No documents match your search or filter.'}
                  </td>
                </tr>
              ) : (
                filteredDocs.map((doc) => (
                  <tr key={doc.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40 transition-colors">
                    {/* File Name */}
                    <td className="py-3.5 text-sm text-slate-800 dark:text-slate-100 font-normal">
                      {doc.name}
                    </td>

                    {/* Size */}
                    <td className="py-3.5 text-sm text-slate-700 dark:text-slate-300 font-normal">
                      {doc.sizeText}
                    </td>

                    {/* Upload Date */}
                    <td className="py-3.5 text-sm text-slate-700 dark:text-slate-300 font-normal">
                      {doc.dateText}
                    </td>

                    {/* Actions: View, Download, Delete buttons */}
                    <td className="py-3.5">
                      <div className="flex items-center gap-2">
                        {/* View Button */}
                        <button
                          onClick={() => setPreviewDoc(doc)}
                          className="border border-[#38bdf8] dark:border-sky-500/50 text-[#0284c7] dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/40 px-4 py-1 rounded-md text-sm font-normal bg-white dark:bg-slate-900/50 transition-colors"
                        >
                          View
                        </button>

                        {/* Download Button */}
                        <button
                          onClick={() => handleDownload(doc)}
                          className="bg-[#1d6ee5] hover:bg-blue-700 text-white px-4 py-1 rounded-md text-sm font-normal transition-colors"
                        >
                          Download
                        </button>

                        {/* Delete Button */}
                        <button
                          onClick={() => handleDelete(doc)}
                          className="border border-[#fca5a5] dark:border-rose-500/40 text-[#ef4444] dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 px-4 py-1 rounded-md text-sm font-normal bg-white dark:bg-slate-900/50 transition-colors"
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* In-Browser Document Preview Modal */}
      {previewDoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl border border-slate-200 dark:border-slate-800 max-w-3xl w-full p-6 space-y-4 animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="min-w-0 pr-4">
                <span className="text-xs font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider block">
                  In-Browser File Viewer
                </span>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                  {previewDoc.name} · {previewDoc.sizeText} · {previewDoc.dateText}
                </p>
              </div>
              <button
                onClick={() => setPreviewDoc(null)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Inline Content Viewer */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 overflow-hidden">
              {['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp'].includes(previewDoc.type) ? (
                <div className="flex items-center justify-center p-4 max-h-[60vh] overflow-auto">
                  <img
                    src={fileService.viewUrl(previewDoc.id)}
                    alt={previewDoc.name}
                    className="max-h-[55vh] w-auto object-contain rounded-lg"
                  />
                </div>
              ) : previewDoc.type === 'pdf' ? (
                <iframe
                  src={fileService.viewUrl(previewDoc.id)}
                  title={previewDoc.name}
                  className="w-full h-[60vh] bg-white"
                />
              ) : ['txt', 'md', 'json', 'csv', 'xml', 'log'].includes(previewDoc.type) ? (
                <div className="p-4 max-h-[60vh] overflow-auto">
                  {loadingPreview ? (
                    <p className="text-xs text-slate-400">Loading file contents...</p>
                  ) : (
                    <pre className="text-xs font-mono text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words">
                      {textPreview}
                    </pre>
                  )}
                </div>
              ) : (
                <div className="p-8 text-center space-y-2">
                  <FileText className="w-8 h-8 text-slate-400 mx-auto" />
                  <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
                    Inline preview is not supported for <span className="font-mono">.{previewDoc.type}</span> files.
                  </p>
                  <p className="text-[11px] text-slate-400">
                    You can open it in a new browser tab or download it below.
                  </p>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 pt-1">
              <a
                href={fileService.viewUrl(previewDoc.id)}
                target="_blank"
                rel="noopener noreferrer"
                className="px-4 py-2 border border-sky-500/50 text-sky-700 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/40 font-medium text-xs rounded-lg transition-colors inline-flex items-center gap-1.5"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Open in New Tab</span>
              </a>
              <button
                onClick={() => handleDownload(previewDoc)}
                className="flex-1 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-medium text-xs rounded-lg transition-colors"
              >
                Download Document
              </button>
              <button
                onClick={() => setPreviewDoc(null)}
                className="px-4 py-2 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium text-xs rounded-lg transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
