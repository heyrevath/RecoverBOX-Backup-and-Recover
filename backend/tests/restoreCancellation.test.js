import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'rb-restore-cancel-'))
process.env.DATA_DIR = path.join(tmpRoot, 'data')
process.env.UPLOAD_DIR = path.join(tmpRoot, 'uploads')
process.env.RECOVERY_DIR = path.join(tmpRoot, 'uploads')
process.env.RECOVERY_STAGING_DIR = path.join(tmpRoot, 'restored')
process.env.BACKUP_DIR = path.join(tmpRoot, 'backups')
process.env.AWS_BACKUP_ENABLED = 'true'
process.env.AWS_S3_BUCKET = 'test-recoverbox-bucket'
process.env.AWS_REGION = 'ap-south-1'

await fs.mkdir(process.env.DATA_DIR, { recursive: true })
await fs.mkdir(process.env.UPLOAD_DIR, { recursive: true })
await fs.mkdir(process.env.RECOVERY_STAGING_DIR, { recursive: true })
await fs.mkdir(process.env.BACKUP_DIR, { recursive: true })

const { metadataStore } = await import('../src/services/metadataStore.js')
const { recoveryService } = await import('../src/services/recoveryService.js')
const { getS3Client } = await import('../src/services/aws/awsClient.js')
const { default: recoveryRoutes } = await import('../src/routes/recoveryRoutes.js')

const s3Client = getS3Client()

function invokeRoute(router, method, url, body = {}, user = { id: 'test-admin', role: 'admin' }) {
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
      user,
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

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function setupMockS3({ files, onGetObject } = {}) {
  const manifest = {
    backupId: 'bkp-restore-test',
    name: 'restore-cancel-test',
    createdAt: new Date().toISOString(),
    totalBytes: files.reduce((sum, f) => sum + f.content.length, 0),
    files: files.map((f) => ({
      id: f.id,
      originalName: f.originalName,
      key: `backups/bkp-restore-test/${f.originalName}`,
      size: f.content.length,
      sha256: sha256(f.content),
      mimeType: 'text/plain',
    })),
  }
  const manifestBuf = Buffer.from(JSON.stringify(manifest))
  const objects = new Map([
    ['backups/bkp-restore-test/manifest.json', manifestBuf],
    ...files.map((f) => [`backups/bkp-restore-test/${f.originalName}`, f.content]),
  ])

  s3Client.send = async (cmd, options = {}) => {
    const signal = options?.abortSignal
    if (signal?.aborted) {
      const err = new Error('Aborted')
      err.name = 'AbortError'
      throw err
    }

    const name = cmd.constructor.name
    if (name === 'GetObjectCommand') {
      const key = cmd.input.Key
      if (onGetObject) {
        const custom = await onGetObject(key, signal)
        if (custom) return custom
      }
      const data = objects.get(key)
      if (!data) {
        const err = new Error(`NoSuchKey: ${key}`)
        err.name = 'NoSuchKey'
        throw err
      }
      return {
        ServerSideEncryption: 'AES256',
        ContentLength: data.length,
        Metadata: {
          sha256: sha256(data),
        },
        Body: Readable.from([data]),
      }
    }

    if (name === 'HeadObjectCommand') {
      const key = cmd.input.Key
      const data = objects.get(key)
      if (!data) {
        const err = new Error(`NotFound: ${key}`)
        err.name = 'NotFound'
        throw err
      }
      return {
        ServerSideEncryption: 'AES256',
        ContentLength: data.length,
      }
    }

    throw new Error(`Unexpected S3 command in test: ${name}`)
  }

  return { objects }
}

async function seedVerifiedBackup() {
  const existing = await metadataStore.getBackupById('bkp-restore-test')
  if (!existing) {
    await metadataStore.addBackup({
      id: 'bkp-restore-test',
      name: 'restore-cancel-test',
      status: 'completed',
      verificationStatus: 'verified',
      storageProvider: 'aws-s3',
      s3Bucket: 'test-recoverbox-bucket',
      s3Prefix: 'backups/bkp-restore-test/',
      manifestKey: 'backups/bkp-restore-test/manifest.json',
      createdAt: new Date().toISOString(),
    })
  }
}

test('non-admin user cannot cancel a restore (403) and unknown ID returns 404', async () => {
  const forbidden = await invokeRoute(
    recoveryRoutes,
    'POST',
    '/rcv-missing/cancel',
    {},
    { id: 'viewer', role: 'viewer' }
  )
  assert.equal(forbidden.status, 403)

  await assert.rejects(
    () => recoveryService.cancelRestore('rcv-does-not-exist'),
    (err) => err.statusCode === 404 && err.code === 'RECOVERY_NOT_FOUND'
  )
})

test('cancellation during S3 download aborts stream, cleans temp files, marks interrupted, and releases registry', async () => {
  await seedVerifiedBackup()
  const fileA = { id: 'f-a', originalName: 'alpha.txt', content: Buffer.from('alpha-data-123') }
  const fileB = { id: 'f-b', originalName: 'beta.txt', content: Buffer.from('beta-data-456') }

  let downloadStartedResolve
  const downloadStarted = new Promise((r) => {
    downloadStartedResolve = r
  })

  setupMockS3({
    files: [fileA, fileB],
    onGetObject: async (key, signal) => {
      if (key.endsWith('beta.txt')) {
        downloadStartedResolve()
        const stream = new Readable({
          read() {},
        })
        if (signal) {
          signal.addEventListener(
            'abort',
            () => {
              const err = new Error('Aborted mid-stream')
              err.name = 'AbortError'
              stream.destroy(err)
            },
            { once: true }
          )
        }
        return {
          ServerSideEncryption: 'AES256',
          ContentLength: fileB.content.length,
          Body: stream,
        }
      }
      return null
    },
  })

  const initRes = await invokeRoute(recoveryRoutes, 'POST', '/bkp-restore-test/restore', {
    destinationMode: 'staging',
    allowUnverified: true,
  })
  assert.equal(initRes.status, 202)
  const recoveryId = initRes.body.job.id
  assert.ok(recoveryService.getActiveRecoveryIds().includes(recoveryId))

  await downloadStarted

  const cancelRes = await invokeRoute(recoveryRoutes, 'POST', `/${recoveryId}/cancel`, {})
  assert.equal(cancelRes.status, 200)
  assert.equal(cancelRes.body.job.status, 'interrupted')
  assert.equal(cancelRes.body.job.restoredFileCount, 1)
  assert.ok(cancelRes.body.job.errors.some((e) => e.includes('cancelled')))
  assert.equal(recoveryService.getActiveRecoveryIds().length, 0)

  const stagingDir = path.join(process.env.RECOVERY_STAGING_DIR, recoveryId)
  const entries = await fs.readdir(stagingDir)
  assert.equal(entries.some((n) => n.startsWith('.restore-') && n.endsWith('.tmp')), false)

  // Subsequent cancel on interrupted job returns 409
  await assert.rejects(
    () => recoveryService.cancelRestore(recoveryId),
    (err) => err.statusCode === 409 && err.code === 'RECOVERY_NOT_ACTIVE'
  )
})

test('primary-mode cancellation preserves existing user files and metadata, then subsequent restore succeeds', async () => {
  await seedVerifiedBackup()
  const existingBytes = Buffer.from('user-existing-important-data')
  const existingStored = 'existing-doc-keep.txt'
  await fs.writeFile(path.join(process.env.UPLOAD_DIR, existingStored), existingBytes)
  await metadataStore.addFile({
    id: 'existing-file-1',
    name: 'keep.txt',
    originalName: 'keep.txt',
    storedFilename: existingStored,
    size: existingBytes.length,
    storageProvider: 'local',
    uploadedAt: new Date().toISOString(),
  })

  const fileC = { id: 'f-c', originalName: 'gamma.txt', content: Buffer.from('gamma-payload-789') }
  let pauseResolve
  const paused = new Promise((r) => {
    pauseResolve = r
  })

  setupMockS3({
    files: [fileC],
    onGetObject: async (key, signal) => {
      if (key.endsWith('gamma.txt')) {
        pauseResolve()
        await new Promise((_, reject) => {
          signal.addEventListener(
            'abort',
            () => {
              const err = new Error('Aborted')
              err.name = 'AbortError'
              reject(err)
            },
            { once: true }
          )
        })
      }
      return null
    },
  })

  const initRes = await invokeRoute(recoveryRoutes, 'POST', '/bkp-restore-test/restore', {
    destinationMode: 'primary',
    conflictPolicy: 'skip',
    allowUnverified: true,
  })
  assert.equal(initRes.status, 202)
  const recoveryId = initRes.body.job.id

  await paused
  const cancelRes = await invokeRoute(recoveryRoutes, 'POST', `/${recoveryId}/cancel`, {})
  assert.equal(cancelRes.status, 200)
  assert.equal(cancelRes.body.job.status, 'interrupted')

  // Existing file on disk and metadata preserved
  const diskData = await fs.readFile(path.join(process.env.UPLOAD_DIR, existingStored))
  assert.deepEqual(diskData, existingBytes)
  const filesList = await metadataStore.listFiles()
  assert.ok(filesList.some((f) => f.id === 'existing-file-1'))

  // No .restore-*.tmp files left behind
  const uploadEntries = await fs.readdir(process.env.UPLOAD_DIR)
  assert.equal(uploadEntries.some((n) => n.startsWith('.restore-') && n.endsWith('.tmp')), false)

  // Subsequent normal staging restore completes cleanly and verifies SHA-256
  setupMockS3({ files: [fileC] })
  const nextRes = await invokeRoute(recoveryRoutes, 'POST', '/bkp-restore-test/restore', {
    destinationMode: 'staging',
    allowUnverified: true,
  })
  assert.equal(nextRes.status, 202)
  const nextId = nextRes.body.job.id

  let finalJob = null
  for (let i = 0; i < 40; i += 1) {
    finalJob = await metadataStore.getRecoveryJobById(nextId)
    if (finalJob.status === 'completed' || finalJob.status === 'failed') break
    await new Promise((r) => setTimeout(r, 25))
  }
  assert.equal(finalJob.status, 'completed')
  assert.equal(finalJob.postRestoreVerification.verified, true)

  // Completed restore cannot be cancelled (409 RECOVERY_ALREADY_COMPLETED)
  await assert.rejects(
    () => recoveryService.cancelRestore(nextId),
    (err) => err.statusCode === 409 && err.code === 'RECOVERY_ALREADY_COMPLETED'
  )

  const restoredDisk = await fs.readFile(path.join(process.env.RECOVERY_STAGING_DIR, nextId, 'gamma.txt'))
  assert.equal(sha256(restoredDisk), sha256(fileC.content))
})

test.after(async () => {
  await fs.rm(tmpRoot, { recursive: true, force: true })
})
