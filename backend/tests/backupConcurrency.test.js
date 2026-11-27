import test from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import { createBackupRouter } from '../src/routes/backupRoutes.js'

function createInMemoryStore(initialBackups = []) {
  let backups = initialBackups.map((b) => ({ ...b }))
  let lock = Promise.resolve()
  const runLocked = (fn) => {
    const next = lock.then(fn, fn)
    lock = next.catch(() => {})
    return next
  }

  return {
    _getBackups: () => backups,
    async listFiles() {
      return [{ id: 'f-1', originalName: 'doc.txt', size: 10 }]
    },
    async listBackups() {
      return runLocked(async () => [...backups])
    },
    async getBackupById(id) {
      return runLocked(async () => backups.find((b) => b.id === id) || null)
    },
    async addBackup(record) {
      return runLocked(async () => {
        backups = [record, ...backups.filter((b) => b.id !== record.id)]
        return record
      })
    },
    async updateBackup(id, patch) {
      return runLocked(async () => {
        let updated = null
        backups = backups.map((b) => {
          if (b.id === id) {
            updated = { ...b, ...patch }
            return updated
          }
          return b
        })
        return updated
      })
    },
    async acquireS3BackupSlot(
      record,
      { scheduled = false, scheduleDate = null, staleAfterMs = 30 * 60 * 1000, isActivelyRunning = () => false, nowMs = Date.now() } = {}
    ) {
      return runLocked(async () => {
        const nowIso = new Date(nowMs).toISOString()
        backups = backups.map((b) => {
          if (b.storageProvider === 'aws-s3' && b.status === 'running' && !isActivelyRunning(b.id)) {
            const ref = Date.parse(b.lastProgressAt || b.createdAt || '')
            if (!Number.isFinite(ref) || nowMs - ref >= staleAfterMs) {
              return { ...b, status: 'interrupted', completedAt: nowIso, error: 'Stale backup interrupted.' }
            }
          }
          return b
        })

        const running = backups.find((b) => b.storageProvider === 'aws-s3' && b.status === 'running')
        if (running) {
          return { acquired: false, reason: 'BACKUP_IN_PROGRESS', conflictingBackup: running }
        }

        if (scheduled && scheduleDate) {
          const dup = backups.find(
            (b) => b.storageProvider === 'aws-s3' && b.status === 'completed' && b.scheduleDate === scheduleDate
          )
          if (dup) {
            return { acquired: false, reason: 'DUPLICATE_SCHEDULED_BACKUP', conflictingBackup: dup }
          }
        }

        backups = [record, ...backups]
        return { acquired: true, backup: record }
      })
    },
  }
}

function createMockRequest(method, url, body = {}) {
  return {
    method,
    url,
    originalUrl: url,
    path: url,
    headers: { 'content-type': 'application/json' },
    query: {},
    params: {},
    body,
    ip: '127.0.0.1',
    app: { get: () => false },
    user: { id: 'test-admin', role: 'admin' },
  }
}

function invokeTrigger(router, body) {
  return new Promise((resolve, reject) => {
    const req = createMockRequest('POST', '/trigger', body)
    let statusCode = 200
    const res = {
      status(code) {
        statusCode = code
        return this
      },
      json(payload) {
        resolve({ status: statusCode, body: payload })
        return this
      },
      setHeader() {},
      getHeader() {},
    }
    router(req, res, (err) => {
      if (err) return reject(err)
      reject(new Error('Route did not respond'))
    })
  })
}

async function withServer(router, fn) {
  const postTrigger = (body) => invokeTrigger(router, body)
  await fn(postTrigger)
}

test('normal S3 backup initiation returns 202 and completes asynchronously', async () => {
  const store = createInMemoryStore()
  const activeBackupIds = new Set()
  const router = createBackupRouter({
    metadataStore: store,
    activeBackupIds,
    s3BackupService: {
      isConfigured: () => true,
      verifyBucketAccess: async () => ({ accessible: true }),
      uploadFilesToS3: async (backupId) => ({
        bucket: 'recoverbox-backups-s3',
        prefix: `backups/${backupId}/`,
        manifestKey: `backups/${backupId}/manifest.json`,
        fileCount: 1,
        totalBytes: 10,
      }),
    },
    localStorageService: {},
    activityLogService: { recordActivity: async () => null },
  })

  await withServer(router, async (postTrigger) => {
    const res = await postTrigger({ target: 's3', scheduled: true, scheduleDate: '2026-11-26' })
    assert.equal(res.status, 202)
    const body = res.body
    assert.equal(body.backup.name, 'daily-s3-2026-11-26')
    assert.equal(body.backup.triggerSource, 'scheduled')
    assert.equal(body.backup.scheduleDate, '2026-11-26')

    await new Promise((r) => setTimeout(r, 30))
    const saved = await store.getBackupById(body.backup.id)
    assert.equal(saved.status, 'completed')
    assert.equal(activeBackupIds.size, 0)
  })
})

test('concurrent S3 backup requests reject second request with 409', async () => {
  const store = createInMemoryStore()
  const activeBackupIds = new Set()
  let releaseUpload
  const uploadGate = new Promise((resolve) => {
    releaseUpload = resolve
  })

  const router = createBackupRouter({
    metadataStore: store,
    activeBackupIds,
    s3BackupService: {
      isConfigured: () => true,
      verifyBucketAccess: async () => ({ accessible: true }),
      uploadFilesToS3: async (backupId) => {
        await uploadGate
        return {
          bucket: 'recoverbox-backups-s3',
          prefix: `backups/${backupId}/`,
          manifestKey: `backups/${backupId}/manifest.json`,
          fileCount: 1,
          totalBytes: 10,
        }
      },
    },
    localStorageService: {},
    activityLogService: { recordActivity: async () => null },
  })

  await withServer(router, async (postTrigger) => {
    const [r1, r2] = await Promise.all([
      postTrigger({ target: 's3', name: 'manual-1' }),
      postTrigger({ target: 's3', name: 'manual-2' }),
    ])
    const statuses = [r1.status, r2.status].sort((a, b) => a - b)
    assert.deepEqual(statuses, [202, 409])
    releaseUpload()
    await new Promise((r) => setTimeout(r, 30))
  })
})

test('duplicate scheduled backup for same date returns 409', async () => {
  const store = createInMemoryStore([
    {
      id: 'bkp-sched1',
      name: 'daily-s3-2026-11-26',
      storageProvider: 'aws-s3',
      status: 'completed',
      triggerSource: 'scheduled',
      scheduleDate: '2026-11-26',
      createdAt: '2026-11-26T02:00:00.000Z',
    },
  ])
  const router = createBackupRouter({
    metadataStore: store,
    s3BackupService: {
      verifyBucketAccess: async () => ({ accessible: true }),
      uploadFilesToS3: async () => ({ bucket: 'b', prefix: 'p/', manifestKey: 'p/m', fileCount: 1, totalBytes: 1 }),
    },
    localStorageService: {},
    activityLogService: { recordActivity: async () => null },
  })

  await withServer(router, async (postTrigger) => {
    const res = await postTrigger({ target: 's3', scheduled: true, scheduleDate: '2026-11-26' })
    assert.equal(res.status, 409)
    assert.equal(res.body.error, 'DUPLICATE_SCHEDULED_BACKUP')
  })
})

test('failed scheduled backup allows a new attempt for the same date', async () => {
  const store = createInMemoryStore([
    {
      id: 'bkp-fail1',
      name: 'daily-s3-2026-11-26',
      storageProvider: 'aws-s3',
      status: 'failed',
      triggerSource: 'scheduled',
      scheduleDate: '2026-11-26',
      createdAt: '2026-11-26T02:00:00.000Z',
    },
  ])
  const router = createBackupRouter({
    metadataStore: store,
    s3BackupService: {
      verifyBucketAccess: async () => ({ accessible: true }),
      uploadFilesToS3: async (id) => ({ bucket: 'b', prefix: `${id}/`, manifestKey: `${id}/m`, fileCount: 1, totalBytes: 1 }),
    },
    localStorageService: {},
    activityLogService: { recordActivity: async () => null },
  })

  await withServer(router, async (postTrigger) => {
    const res = await postTrigger({ target: 's3', scheduled: true, scheduleDate: '2026-11-26' })
    assert.equal(res.status, 202)
    await new Promise((r) => setTimeout(r, 30))
  })
})

test('stale running record is marked interrupted, while old active backup is protected', async () => {
  const oldTime = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()

  // 1. Old but NOT in activeBackupIds -> stale -> interrupted -> new backup succeeds
  const staleStore = createInMemoryStore([
    { id: 'bkp-stale', storageProvider: 'aws-s3', status: 'running', createdAt: oldTime, lastProgressAt: oldTime },
  ])
  const staleRouter = createBackupRouter({
    metadataStore: staleStore,
    activeBackupIds: new Set(),
    staleAfterMs: 30 * 60 * 1000,
    s3BackupService: {
      verifyBucketAccess: async () => ({ accessible: true }),
      uploadFilesToS3: async (id) => ({ bucket: 'b', prefix: `${id}/`, manifestKey: `${id}/m`, fileCount: 1, totalBytes: 1 }),
    },
    localStorageService: {},
    activityLogService: { recordActivity: async () => null },
  })

  await withServer(staleRouter, async (postTrigger) => {
    const res = await postTrigger({ target: 's3', name: 'after-stale' })
    assert.equal(res.status, 202)
    const oldRec = await staleStore.getBackupById('bkp-stale')
    assert.equal(oldRec.status, 'interrupted')
    await new Promise((r) => setTimeout(r, 30))
  })

  // 2. Old AND in activeBackupIds -> still running -> rejects concurrent request with 409
  const activeStore = createInMemoryStore([
    { id: 'bkp-active', storageProvider: 'aws-s3', status: 'running', createdAt: oldTime, lastProgressAt: oldTime },
  ])
  const activeRouter = createBackupRouter({
    metadataStore: activeStore,
    activeBackupIds: new Set(['bkp-active']),
    staleAfterMs: 30 * 60 * 1000,
    s3BackupService: { verifyBucketAccess: async () => ({ accessible: true }) },
    localStorageService: {},
    activityLogService: { recordActivity: async () => null },
  })

  await withServer(activeRouter, async (postTrigger) => {
    const res = await postTrigger({ target: 's3', name: 'blocked-by-active' })
    assert.equal(res.status, 409)
    const activeRec = await activeStore.getBackupById('bkp-active')
    assert.equal(activeRec.status, 'running')
  })
})

test('existing manual S3 and local backups remain compatible even after scheduled backup', async () => {
  const store = createInMemoryStore([
    {
      id: 'bkp-sched',
      name: 'daily-s3-2026-11-26',
      storageProvider: 'aws-s3',
      status: 'completed',
      triggerSource: 'scheduled',
      scheduleDate: '2026-11-26',
      createdAt: '2026-11-26T02:00:00.000Z',
    },
  ])
  const router = createBackupRouter({
    metadataStore: store,
    s3BackupService: {
      verifyBucketAccess: async () => ({ accessible: true }),
      uploadFilesToS3: async (id) => ({ bucket: 'b', prefix: `${id}/`, manifestKey: `${id}/m`, fileCount: 1, totalBytes: 1 }),
    },
    localStorageService: {
      createLocalSnapshot: async () => ({ totalBytes: 10, fileCount: 1, snapshotPath: '/tmp/x' }),
    },
    activityLogService: { recordActivity: async () => null },
  })

  await withServer(router, async (postTrigger) => {
    const manualS3 = await postTrigger({ target: 's3', name: 'manual-ad-hoc' })
    assert.equal(manualS3.status, 202)
    await new Promise((r) => setTimeout(r, 30))

    const manualLocal = await postTrigger({ target: 'local', name: 'local-ad-hoc' })
    assert.equal(manualLocal.status, 201)
  })
})
