import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'rb-cancel-test-'))
process.env.DATA_DIR = path.join(tmpRoot, 'data')
process.env.UPLOAD_DIR = path.join(tmpRoot, 'uploads')
process.env.RECOVERY_DIR = path.join(tmpRoot, 'uploads')
process.env.RECOVERY_STAGING_DIR = path.join(tmpRoot, 'restored')
process.env.BACKUP_DIR = path.join(tmpRoot, 'backups')
process.env.AWS_BACKUP_ENABLED = 'true'
process.env.AWS_S3_BUCKET = 'test-recoverbox-bucket'
process.env.AWS_REGION = 'ap-south-1'
delete process.env.BACKUP_CANCELLATION_ENABLED

await fs.mkdir(process.env.DATA_DIR, { recursive: true })
await fs.mkdir(process.env.UPLOAD_DIR, { recursive: true })
await fs.mkdir(process.env.RECOVERY_STAGING_DIR, { recursive: true })
await fs.mkdir(process.env.BACKUP_DIR, { recursive: true })

const { config } = await import('../src/config/env.js')
const { metadataStore } = await import('../src/services/metadataStore.js')
const { s3BackupService } = await import('../src/services/aws/s3BackupService.js')
const { getS3Client } = await import('../src/services/aws/awsClient.js')
const { createBackupRouter } = await import('../src/routes/backupRoutes.js')

const s3Client = getS3Client()

function invokeRoute(router, method, url, body = {}) {
  return new Promise((resolve, reject) => {
    const req = {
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
      reject(new Error(`Route ${method} ${url} did not respond`))
    })
  })
}

function createMockS3Store({ onPutObject, onCopyObject } = {}) {
  const objects = new Map([
    ['backups/bkp-existing/doc.txt', Buffer.from('existing-backup-data')],
    ['backups/bkp-existing/manifest.json', Buffer.from('{"backupId":"bkp-existing"}')],
  ])
  const deletedBatches = []

  s3Client.send = async (cmd, options = {}) => {
    const signal = options?.abortSignal
    if (signal?.aborted) {
      const err = new Error('Aborted')
      err.name = 'AbortError'
      throw err
    }

    const name = cmd.constructor.name
    const input = cmd.input || {}
    if (name === 'HeadBucketCommand') return {}

    if (name === 'HeadObjectCommand') {
      return {
        ContentLength: 128,
        ContentType: 'text/plain',
        Metadata: { sha256: 'a'.repeat(64) },
      }
    }

    if (name === 'CopyObjectCommand') {
      if (onCopyObject) {
        await onCopyObject(input, signal)
      }
      if (signal?.aborted) {
        const err = new Error('Aborted')
        err.name = 'AbortError'
        throw err
      }
      objects.set(input.Key, Buffer.from('copied-s3-object'))
      return { CopyObjectResult: { ETag: '"copy-etag"' } }
    }

    if (name === 'PutObjectCommand') {
      if (onPutObject) {
        await onPutObject(input, signal)
      }
      if (signal?.aborted) {
        const err = new Error('Aborted')
        err.name = 'AbortError'
        throw err
      }
      const buf =
        Buffer.isBuffer(input.Body) || input.Body instanceof Uint8Array || typeof input.Body === 'string'
          ? Buffer.from(input.Body)
          : Buffer.from(
              await new Promise((resolve, reject) => {
                const chunks = []
                input.Body.on('data', (c) => chunks.push(Buffer.from(c)))
                input.Body.on('end', () => resolve(Buffer.concat(chunks)))
                input.Body.on('error', reject)
              })
            )
      objects.set(input.Key, buf)
      return { ETag: '"mock-etag"' }
    }

    if (name === 'DeleteObjectsCommand') {
      const keys = (input.Delete?.Objects || []).map((o) => o.Key)
      deletedBatches.push(keys)
      for (const k of keys) objects.delete(k)
      return { Deleted: keys.map((Key) => ({ Key })) }
    }

    throw new Error(`Unexpected S3 command: ${name}`)
  }

  return { objects, deletedBatches }
}

test('BACKUP_CANCELLATION_ENABLED defaults to false and endpoint rejects when disabled', async () => {
  assert.equal(config.aws.backupCancellationEnabled, false)
  const router = createBackupRouter({
    metadataStore,
    s3BackupService,
    localStorageService: {},
    activityLogService: { recordActivity: async () => null },
  })
  const res = await invokeRoute(router, 'POST', '/bkp-any/cancel')
  assert.equal(res.status, 403)
  assert.equal(res.body.error, 'BACKUP_CANCELLATION_DISABLED')
})

test('cancellation during document upload cleans up partial objects, marks interrupted, releases slot, and allows subsequent backup', async () => {
  const storedFilename = 'cancel-doc-1.txt'
  await fs.writeFile(path.join(process.env.UPLOAD_DIR, storedFilename), 'hello cancel test')
  await metadataStore.addFile({
    id: 'file-cancel-1',
    originalName: 'cancel-doc-1.txt',
    storedFilename,
    size: 17,
    mimeType: 'text/plain',
    storageProvider: 'local',
    uploadedAt: new Date().toISOString(),
  })

  let signalUploadStarted
  const uploadStarted = new Promise((r) => {
    signalUploadStarted = r
  })

  const { objects, deletedBatches } = createMockS3Store({
    onPutObject: async (input, signal) => {
      if (input.Key.includes('cancel-doc-1.txt')) {
        signalUploadStarted()
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 2000)
          signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer)
              const err = new Error('Aborted')
              err.name = 'AbortError'
              reject(err)
            },
            { once: true }
          )
        })
      }
    },
  })

  const activeBackupIds = new Set()
  const activeBackupControllers = new Map()
  const router = createBackupRouter({
    metadataStore,
    s3BackupService,
    localStorageService: {},
    activityLogService: { recordActivity: async () => null },
    activeBackupIds,
    activeBackupControllers,
    cancellationEnabled: true,
  })

  const triggerRes = await invokeRoute(router, 'POST', '/trigger', { target: 's3', name: 'cancel-during-doc' })
  assert.equal(triggerRes.status, 202)
  const backupId = triggerRes.body.backup.id

  await uploadStarted
  const cancelRes = await invokeRoute(router, 'POST', `/${backupId}/cancel`)
  assert.equal(cancelRes.status, 200)
  assert.equal(cancelRes.body.backup.status, 'interrupted')

  assert.equal(activeBackupIds.size, 0)
  assert.equal(activeBackupControllers.size, 0)
  assert.equal(objects.has(`backups/${backupId}/manifest.json`), false)
  assert.equal(objects.has('backups/bkp-existing/manifest.json'), true)
  assert.equal(objects.has('backups/bkp-existing/doc.txt'), true)
  assert.ok(deletedBatches.every((b) => b.every((k) => k.startsWith(`backups/${backupId}/`))))

  // Subsequent normal backup succeeds
  createMockS3Store()
  const nextRes = await invokeRoute(router, 'POST', '/trigger', { target: 's3', name: 'post-cancel-ok' })
  assert.equal(nextRes.status, 202)
  await new Promise((r) => setTimeout(r, 80))
  const savedNext = await metadataStore.getBackupById(nextRes.body.backup.id)
  assert.equal(savedNext.status, 'completed')
  assert.equal(activeBackupIds.size, 0)
})

test('cancellation during metadata upload and before manifest creation cleans up partial objects and never writes manifest', async () => {
  const { objects, deletedBatches } = createMockS3Store({
    onPutObject: async (input, signal) => {
      if (input.Key.includes('/metadata/backups.json')) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 2000)
          signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer)
              const err = new Error('Aborted')
              err.name = 'AbortError'
              reject(err)
            },
            { once: true }
          )
        })
      }
    },
  })

  const activeBackupIds = new Set()
  const activeBackupControllers = new Map()
  const router = createBackupRouter({
    metadataStore,
    s3BackupService,
    localStorageService: {},
    activityLogService: { recordActivity: async () => null },
    activeBackupIds,
    activeBackupControllers,
    cancellationEnabled: true,
  })

  const triggerRes = await invokeRoute(router, 'POST', '/trigger', { target: 's3', name: 'cancel-during-meta' })
  assert.equal(triggerRes.status, 202)
  const backupId = triggerRes.body.backup.id

  // Wait until document + first metadata file have been uploaded
  for (let i = 0; i < 50; i += 1) {
    if ([...objects.keys()].some((k) => k.startsWith(`backups/${backupId}/metadata/`))) break
    await new Promise((r) => setTimeout(r, 15))
  }

  const cancelRes = await invokeRoute(router, 'POST', `/${backupId}/cancel`)
  assert.equal(cancelRes.status, 200)
  assert.equal(cancelRes.body.backup.status, 'interrupted')
  assert.equal(objects.has(`backups/${backupId}/manifest.json`), false)
  assert.equal(
    [...objects.keys()].some((k) => k.startsWith(`backups/${backupId}/`)),
    false
  )
  assert.ok(deletedBatches.flat().some((k) => k.startsWith(`backups/${backupId}/`)))
  assert.equal(objects.has('backups/bkp-existing/manifest.json'), true)

  // Cancellation before manifest creation directly via s3BackupService
  const ac = new AbortController()
  const { objects: objects2 } = createMockS3Store({
    onPutObject: async (input) => {
      if (input.Key.endsWith('/metadata/recovery.json')) {
        ac.abort()
      }
    },
  })
  const files = await metadataStore.listFiles()
  await assert.rejects(
    () => s3BackupService.uploadFilesToS3('bkp-pre-manifest', files, { name: 'pre-manifest' }, null, { abortSignal: ac.signal }),
    (err) => err.code === 'BACKUP_CANCELLED'
  )
  assert.equal(objects2.has('backups/bkp-pre-manifest/manifest.json'), false)
  assert.equal([...objects2.keys()].some((k) => k.startsWith('backups/bkp-pre-manifest/')), false)
})

test('cancellation after completion is rejected (409) and unknown backup ID is rejected (404)', async () => {
  createMockS3Store()
  const router = createBackupRouter({
    metadataStore,
    s3BackupService,
    localStorageService: {},
    activityLogService: { recordActivity: async () => null },
    cancellationEnabled: true,
  })

  const unknownRes = await invokeRoute(router, 'POST', '/bkp-does-not-exist/cancel')
  assert.equal(unknownRes.status, 404)

  const triggerRes = await invokeRoute(router, 'POST', '/trigger', { target: 's3', name: 'complete-first' })
  assert.equal(triggerRes.status, 202)
  await new Promise((r) => setTimeout(r, 80))

  const cancelCompleted = await invokeRoute(router, 'POST', `/${triggerRes.body.backup.id}/cancel`)
  assert.equal(cancelCompleted.status, 409)
  assert.equal(cancelCompleted.body.error, 'BACKUP_ALREADY_COMPLETED')
})

test('cancellation aborts in-flight S3-to-S3 CopyObjectCommand and leaves existing backups untouched', async () => {
  let sawCopySignal = false
  const ac = new AbortController()
  const { objects } = createMockS3Store({
    onCopyObject: async (_input, signal) => {
      sawCopySignal = Boolean(signal)
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 2000)
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            const err = new Error('Aborted')
            err.name = 'AbortError'
            reject(err)
          },
          { once: true }
        )
        ac.abort()
      })
    },
  })

  await assert.rejects(
    () =>
      s3BackupService.uploadFilesToS3(
        'bkp-s3-copy-cancel',
        [
          {
            id: 's3-file-1',
            originalName: 's3-doc.txt',
            s3Bucket: 'test-recoverbox-bucket',
            s3Key: 'uploads/s3-file-1-s3-doc.txt',
            size: 128,
            mimeType: 'text/plain',
            storageProvider: 'aws-s3',
          },
        ],
        { name: 'copy-cancel-test' },
        null,
        { abortSignal: ac.signal }
      ),
    (err) => err.code === 'BACKUP_CANCELLED'
  )

  assert.equal(sawCopySignal, true)
  assert.equal(objects.has('backups/bkp-s3-copy-cancel/manifest.json'), false)
  assert.equal(objects.has('backups/bkp-existing/manifest.json'), true)
})

test('manifest race ordering A: cancellation while manifest PutObjectCommand is pending cleans up and marks interrupted', async () => {
  let signalManifestStarted
  const manifestStarted = new Promise((r) => {
    signalManifestStarted = r
  })
  let resolveManifestWait
  const manifestGate = new Promise((r) => {
    resolveManifestWait = r
  })

  const { objects, deletedBatches } = createMockS3Store({
    onPutObject: async (input) => {
      if (input.Key.endsWith('/manifest.json')) {
        signalManifestStarted()
        await manifestGate
      }
    },
  })

  const activeBackupIds = new Set()
  const activeBackupControllers = new Map()
  const router = createBackupRouter({
    metadataStore,
    s3BackupService,
    localStorageService: {},
    activityLogService: { recordActivity: async () => null },
    activeBackupIds,
    activeBackupControllers,
    cancellationEnabled: true,
  })

  const triggerRes = await invokeRoute(router, 'POST', '/trigger', { target: 's3', name: 'manifest-race-a' })
  assert.equal(triggerRes.status, 202)
  const backupId = triggerRes.body.backup.id

  await manifestStarted
  const cancelPromise = invokeRoute(router, 'POST', `/${backupId}/cancel`)
  // Allow cancel handler to abort controller, then release the mocked S3 call
  await new Promise((r) => setTimeout(r, 15))
  resolveManifestWait()

  const cancelRes = await cancelPromise
  assert.equal(cancelRes.status, 200)
  assert.equal(cancelRes.body.backup.status, 'interrupted')

  const saved = await metadataStore.getBackupById(backupId)
  assert.equal(saved.status, 'interrupted')
  assert.equal(objects.has(`backups/${backupId}/manifest.json`), false)
  assert.equal([...objects.keys()].some((k) => k.startsWith(`backups/${backupId}/`)), false)
  assert.ok(deletedBatches.flat().some((k) => k.startsWith(`backups/${backupId}/`)))
  assert.equal(objects.has('backups/bkp-existing/manifest.json'), true)
  assert.equal(activeBackupIds.size, 0)
  assert.equal(activeBackupControllers.size, 0)

  // Subsequent normal backup succeeds
  createMockS3Store()
  const nextRes = await invokeRoute(router, 'POST', '/trigger', { target: 's3', name: 'post-race-a-ok' })
  assert.equal(nextRes.status, 202)
  await new Promise((r) => setTimeout(r, 80))
  assert.equal((await metadataStore.getBackupById(nextRes.body.backup.id)).status, 'completed')
})

test('manifest race ordering B: cancellation after manifest upload completes and finalization begins returns 409', async () => {
  const { objects } = createMockS3Store()
  let signalFinalizing
  const finalizingStarted = new Promise((r) => {
    signalFinalizing = r
  })
  let releaseFinalizing
  const finalizingGate = new Promise((r) => {
    releaseFinalizing = r
  })

  const wrappedStore = {
    listFiles: () => metadataStore.listFiles(),
    listBackups: () => metadataStore.listBackups(),
    getBackupById: (id) => metadataStore.getBackupById(id),
    addBackup: (r) => metadataStore.addBackup(r),
    removeBackup: (id) => metadataStore.removeBackup(id),
    acquireS3BackupSlot: (r, opts) => metadataStore.acquireS3BackupSlot(r, opts),
    async updateBackup(id, patch) {
      if (patch?.status === 'completed') {
        signalFinalizing()
        await finalizingGate
      }
      return metadataStore.updateBackup(id, patch)
    },
  }

  const activeBackupIds = new Set()
  const activeBackupControllers = new Map()
  const router = createBackupRouter({
    metadataStore: wrappedStore,
    s3BackupService,
    localStorageService: {},
    activityLogService: { recordActivity: async () => null },
    activeBackupIds,
    activeBackupControllers,
    cancellationEnabled: true,
  })

  const triggerRes = await invokeRoute(router, 'POST', '/trigger', { target: 's3', name: 'manifest-race-b' })
  assert.equal(triggerRes.status, 202)
  const backupId = triggerRes.body.backup.id

  await finalizingStarted
  const cancelRes = await invokeRoute(router, 'POST', `/${backupId}/cancel`)
  assert.equal(cancelRes.status, 409)
  assert.equal(cancelRes.body.error, 'BACKUP_ALREADY_COMPLETING')

  releaseFinalizing()
  await new Promise((r) => setTimeout(r, 50))

  const saved = await metadataStore.getBackupById(backupId)
  assert.equal(saved.status, 'completed')
  assert.equal(objects.has(`backups/${backupId}/manifest.json`), true)
  assert.equal(activeBackupIds.size, 0)
  assert.equal(activeBackupControllers.size, 0)

  // Subsequent normal backup succeeds
  const nextRes = await invokeRoute(router, 'POST', '/trigger', { target: 's3', name: 'post-race-b-ok' })
  assert.equal(nextRes.status, 202)
  await new Promise((r) => setTimeout(r, 80))
  assert.equal((await metadataStore.getBackupById(nextRes.body.backup.id)).status, 'completed')
})
