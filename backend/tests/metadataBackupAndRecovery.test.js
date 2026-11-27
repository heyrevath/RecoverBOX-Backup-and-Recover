import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { Readable } from 'node:stream'

// Isolate DATA_DIR, UPLOAD_DIR, BACKUP_DIR, RECOVERY_STAGING_DIR before importing backend services
const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'rb-meta-test-'))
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
const { s3BackupService } = await import('../src/services/aws/s3BackupService.js')
const { recoveryService } = await import('../src/services/recoveryService.js')
const { getS3Client } = await import('../src/services/aws/awsClient.js')

const s3Client = getS3Client()
const s3Objects = new Map()

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

// Intercept S3Client.send with an in-memory S3 bucket store
s3Client.send = async (cmd) => {
  const name = cmd.constructor.name
  const input = cmd.input || {}
  if (name === 'HeadBucketCommand') {
    return {}
  }
  if (name === 'PutObjectCommand') {
    const chunks = []
    if (Buffer.isBuffer(input.Body) || typeof input.Body === 'string') {
      chunks.push(Buffer.isBuffer(input.Body) ? input.Body : Buffer.from(input.Body, 'utf8'))
    } else if (input.Body) {
      for await (const c of input.Body) {
        chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      }
    }
    const body = Buffer.concat(chunks)
    s3Objects.set(input.Key, {
      Body: body,
      ContentLength: body.length,
      ServerSideEncryption: input.ServerSideEncryption || 'AES256',
      Metadata: input.Metadata || {},
      ContentType: input.ContentType || 'application/octet-stream',
    })
    return { ETag: '"mock-etag"' }
  }
  if (name === 'GetObjectCommand') {
    const obj = s3Objects.get(input.Key)
    if (!obj) {
      const err = new Error('NoSuchKey')
      err.name = 'NoSuchKey'
      err.$metadata = { httpStatusCode: 404 }
      throw err
    }
    return {
      Body: Readable.from([obj.Body]),
      ContentLength: obj.Body.length,
      ServerSideEncryption: obj.ServerSideEncryption,
      Metadata: obj.Metadata,
      ContentType: obj.ContentType,
    }
  }
  if (name === 'ListObjectsV2Command') {
    const prefix = input.Prefix || ''
    const Contents = [...s3Objects.entries()]
      .filter(([k]) => k.startsWith(prefix))
      .map(([Key, val]) => ({ Key, Size: val.Body.length, LastModified: new Date() }))
    return { Contents, IsTruncated: false }
  }
  if (name === 'DeleteObjectsCommand') {
    for (const o of input.Delete?.Objects || []) {
      s3Objects.delete(o.Key)
    }
    return {}
  }
  throw new Error(`Unsupported mock S3 command: ${name}`)
}

// ─── Helper: reset all metadata to empty ─────────────────────────────────────
async function resetToFreshInstance() {
  await fs.writeFile(path.join(process.env.DATA_DIR, 'files.json'), '[]', 'utf8')
  await fs.writeFile(path.join(process.env.DATA_DIR, 'backups.json'), '[]', 'utf8')
  await fs.writeFile(path.join(process.env.DATA_DIR, 'recovery.json'), '[]', 'utf8')
  await fs.writeFile(path.join(process.env.DATA_DIR, 'activity-logs.json'), '[]', 'utf8')
  for (const f of await fs.readdir(process.env.UPLOAD_DIR)) {
    await fs.unlink(path.join(process.env.UPLOAD_DIR, f))
  }
}

// ════════════════════════════════════════════════════════════════════════════════
// TEST 1: Metadata snapshot creation, S3 upload, and verification
// ════════════════════════════════════════════════════════════════════════════════
test('metadata snapshot creation, S3 metadata upload, and checksum verification', async () => {
  s3Objects.clear()
  await fs.writeFile(
    path.join(process.env.UPLOAD_DIR, 'u1-hello.txt'),
    'hello world',
    'utf8'
  )
  await metadataStore.addFile({
    id: 'u1',
    name: 'hello.txt',
    originalName: 'hello.txt',
    storedFilename: 'u1-hello.txt',
    size: 11,
    mimeType: 'text/plain',
    storageProvider: 'local',
    uploadedAt: '2026-11-26T10:00:00.000Z',
  })
  await metadataStore.addBackup({
    id: 'bkp-prev',
    name: 'previous-backup',
    status: 'completed',
    storageProvider: 'aws-s3',
  })

  const snap = await metadataStore.snapshotMetadataFiles()
  assert.equal(snap.files.length, 4)
  assert.deepEqual(
    snap.files.map((f) => f.filename),
    ['files.json', 'backups.json', 'recovery.json', 'activity-logs.json']
  )

  const files = await metadataStore.listFiles()
  const uploadResult = await s3BackupService.uploadFilesToS3('bkp-meta-1', files, {
    name: 'with-metadata',
    metadataSnapshot: snap,
  })

  assert.equal(uploadResult.manifest.metadata.fileCount, 4)
  assert.equal(uploadResult.manifest.metadata.prefix, 'backups/bkp-meta-1/metadata/')
  assert.ok(s3Objects.has('backups/bkp-meta-1/metadata/files.json'))
  assert.ok(s3Objects.has('backups/bkp-meta-1/metadata/backups.json'))
  assert.ok(s3Objects.has('backups/bkp-meta-1/metadata/recovery.json'))
  assert.ok(s3Objects.has('backups/bkp-meta-1/metadata/activity-logs.json'))

  const verifyOk = await s3BackupService.verifyS3Backup('bkp-meta-1')
  assert.equal(verifyOk.verified, true)
  assert.equal(verifyOk.metadataVerification.present, true)
  assert.equal(verifyOk.metadataVerification.checkedFiles, 4)
  assert.equal(verifyOk.metadataVerification.verified, true)
})

// ════════════════════════════════════════════════════════════════════════════════
// TEST 2: Snapshot isolation from concurrent writes
// ════════════════════════════════════════════════════════════════════════════════
test('consistent snapshot behavior isolates concurrent writes after snapshot', async () => {
  const snap = await metadataStore.snapshotMetadataFiles()
  const snapFilesSha = snap.files.find((f) => f.filename === 'files.json').sha256

  // Mutate files.json after snapshot was taken
  await metadataStore.addFile({
    id: 'u-concurrent',
    name: 'later.txt',
    originalName: 'later.txt',
    storedFilename: 'later.txt',
    size: 5,
    storageProvider: 'local',
  })

  const snapFilesBuf = snap.files.find((f) => f.filename === 'files.json').content
  assert.equal(sha256(snapFilesBuf), snapFilesSha)
  const parsed = JSON.parse(snapFilesBuf.toString('utf8'))
  assert.equal(parsed.some((f) => f.id === 'u-concurrent'), false)
})

// ════════════════════════════════════════════════════════════════════════════════
// TEST 3: Verification catches missing/mismatched metadata objects
// ════════════════════════════════════════════════════════════════════════════════
test('verification fails on missing or mismatched metadata object', async () => {
  // Missing metadata object
  const savedObj = s3Objects.get('backups/bkp-meta-1/metadata/recovery.json')
  s3Objects.delete('backups/bkp-meta-1/metadata/recovery.json')
  const verifyMissing = await s3BackupService.verifyS3Backup('bkp-meta-1')
  assert.equal(verifyMissing.verified, false)
  assert.equal(verifyMissing.metadataVerification.verified, false)
  assert.equal(verifyMissing.metadataVerification.missingKeys.length, 1)

  // Mismatched checksum
  s3Objects.set('backups/bkp-meta-1/metadata/recovery.json', {
    ...savedObj,
    Body: Buffer.from('[{"corrupted":true}]', 'utf8'),
  })
  const verifyMismatch = await s3BackupService.verifyS3Backup('bkp-meta-1')
  assert.equal(verifyMismatch.verified, false)
  assert.equal(verifyMismatch.metadataVerification.verified, false)
  assert.ok(verifyMismatch.metadataVerification.mismatchedKeys.some((m) => m.reason === 'sha256_mismatch'))

  // Restore original object
  s3Objects.set('backups/bkp-meta-1/metadata/recovery.json', savedObj)
})

// ════════════════════════════════════════════════════════════════════════════════
// TEST 4: Legacy backup compatibility (no metadata section)
// ════════════════════════════════════════════════════════════════════════════════
test('backward compatibility with legacy backups without metadata section', async () => {
  const legacyDoc = Buffer.from('legacy content', 'utf8')
  const legacyDocKey = 'backups/bkp-legacy/f1-legacy.txt'
  s3Objects.set(legacyDocKey, {
    Body: legacyDoc,
    ContentLength: legacyDoc.length,
    ServerSideEncryption: 'AES256',
    Metadata: { sha256: sha256(legacyDoc) },
  })
  const legacyManifest = {
    backupId: 'bkp-legacy',
    name: 'legacy',
    createdAt: '2026-11-25T00:00:00.000Z',
    completedAt: '2026-11-25T00:01:00.000Z',
    fileCount: 1,
    totalBytes: legacyDoc.length,
    files: [
      {
        id: 'f1',
        originalName: 'legacy.txt',
        key: legacyDocKey,
        size: legacyDoc.length,
        sha256: sha256(legacyDoc),
      },
    ],
  }
  const rawManifest = JSON.stringify(legacyManifest, null, 2)
  s3Objects.set('backups/bkp-legacy/manifest.json', {
    Body: Buffer.from(rawManifest, 'utf8'),
    ContentLength: Buffer.byteLength(rawManifest),
    ServerSideEncryption: 'AES256',
    Metadata: { sha256: sha256(Buffer.from(rawManifest, 'utf8')) },
  })

  const verifyLegacy = await s3BackupService.verifyS3Backup('bkp-legacy')
  assert.equal(verifyLegacy.verified, true)
  assert.equal(verifyLegacy.metadataVerification.present, false)
  assert.equal(verifyLegacy.metadataVerification.verified, true)
})

// ════════════════════════════════════════════════════════════════════════════════
// TEST 5: excludeBackupId filters the in-flight backup from snapshot
// ════════════════════════════════════════════════════════════════════════════════
test('excludeBackupId removes in-flight backup from snapshot', async () => {
  await metadataStore.addBackup({
    id: 'bkp-inflight',
    name: 'inflight',
    status: 'running',
    storageProvider: 'aws-s3',
  })

  const snapWith = await metadataStore.snapshotMetadataFiles()
  const backupsWithBuf = snapWith.files.find((f) => f.filename === 'backups.json').content
  const backupsWith = JSON.parse(backupsWithBuf.toString('utf8'))
  assert.ok(backupsWith.some((b) => b.id === 'bkp-inflight'), 'without exclude, record should be present')

  const snapWithout = await metadataStore.snapshotMetadataFiles({ excludeBackupId: 'bkp-inflight' })
  const backupsWithoutBuf = snapWithout.files.find((f) => f.filename === 'backups.json').content
  const backupsWithout = JSON.parse(backupsWithoutBuf.toString('utf8'))
  assert.ok(!backupsWithout.some((b) => b.id === 'bkp-inflight'), 'with exclude, record must be absent')

  // Clean up
  await metadataStore.removeBackup('bkp-inflight')
})

// ════════════════════════════════════════════════════════════════════════════════
// TEST 6: Running backup records normalised to interrupted on restore
// ════════════════════════════════════════════════════════════════════════════════
test('restore normalises running backup records to interrupted', async () => {
  // Start from a clean state
  await resetToFreshInstance()

  // Create a snapshot that contains a running backup record
  await metadataStore.addBackup({
    id: 'bkp-was-running',
    name: 'running-backup',
    status: 'running',
    storageProvider: 'aws-s3',
  })
  const snap = await metadataStore.snapshotMetadataFiles()

  // Reset again to simulate a fresh replacement instance
  await resetToFreshInstance()

  // Add a recovery job representing the current operation
  await metadataStore.addRecoveryJob({ id: 'rcv-norm', status: 'in-progress' })

  const result = await metadataStore.restoreMetadataSnapshotIfFresh(
    snap.files.reduce((acc, f) => ({ ...acc, [f.filename]: f.content }), {}),
    { currentRecoveryId: 'rcv-norm' }
  )

  assert.equal(result.restored, true)
  const backups = await metadataStore.listBackups()
  const restored = backups.find((b) => b.id === 'bkp-was-running')
  assert.ok(restored, 'backup record should exist after restore')
  assert.equal(restored.status, 'interrupted', 'running must be normalised to interrupted')
})

// ════════════════════════════════════════════════════════════════════════════════
// TEST 7: Fresh-instance detection rejects server with existing user documents
// ════════════════════════════════════════════════════════════════════════════════
test('fresh-instance detection rejects when files.json has entries', async () => {
  await resetToFreshInstance()

  // Add a user file so the instance is not fresh
  await metadataStore.addFile({
    id: 'existing-doc',
    name: 'existing.pdf',
    originalName: 'existing.pdf',
    storedFilename: 'existing.pdf',
    size: 100,
    storageProvider: 'local',
  })

  const snap = await metadataStore.snapshotMetadataFiles()

  // Even though we pass currentRecoveryId, it should still reject
  await metadataStore.addRecoveryJob({ id: 'rcv-reject-files', status: 'in-progress' })

  const result = await metadataStore.restoreMetadataSnapshotIfFresh(
    snap.files.reduce((acc, f) => ({ ...acc, [f.filename]: f.content }), {}),
    { currentRecoveryId: 'rcv-reject-files' }
  )

  assert.equal(result.restored, false)
  assert.ok(result.reason.includes('files.json'))
})

// ════════════════════════════════════════════════════════════════════════════════
// TEST 8: Fresh-instance detection rejects when backup history exists
// ════════════════════════════════════════════════════════════════════════════════
test('fresh-instance detection rejects when backups.json has entries', async () => {
  await resetToFreshInstance()

  // Add a backup record (simulating prior backup history)
  await metadataStore.addBackup({
    id: 'bkp-old',
    name: 'old-backup',
    status: 'completed',
    storageProvider: 'aws-s3',
  })

  const snap = await metadataStore.snapshotMetadataFiles()
  await metadataStore.addRecoveryJob({ id: 'rcv-reject-bkp', status: 'in-progress' })

  const result = await metadataStore.restoreMetadataSnapshotIfFresh(
    snap.files.reduce((acc, f) => ({ ...acc, [f.filename]: f.content }), {}),
    { currentRecoveryId: 'rcv-reject-bkp' }
  )

  assert.equal(result.restored, false)
  assert.ok(result.reason.includes('backups.json'))
})

// ════════════════════════════════════════════════════════════════════════════════
// TEST 9: Fresh-instance detection rejects when activity logs exist
// ════════════════════════════════════════════════════════════════════════════════
test('fresh-instance detection rejects when activity-logs.json has entries', async () => {
  await resetToFreshInstance()

  await metadataStore.appendActivityLog({ id: 'log-old', action: 'something' })

  const snap = await metadataStore.snapshotMetadataFiles()
  await metadataStore.addRecoveryJob({ id: 'rcv-reject-logs', status: 'in-progress' })

  const result = await metadataStore.restoreMetadataSnapshotIfFresh(
    snap.files.reduce((acc, f) => ({ ...acc, [f.filename]: f.content }), {}),
    { currentRecoveryId: 'rcv-reject-logs' }
  )

  assert.equal(result.restored, false)
  assert.ok(result.reason.includes('activity-logs.json'))
})

// ════════════════════════════════════════════════════════════════════════════════
// TEST 10: Fresh-instance detection rejects when upload dir has real files
// ════════════════════════════════════════════════════════════════════════════════
test('fresh-instance detection rejects when upload directory has files', async () => {
  await resetToFreshInstance()

  // files.json is empty but there's an orphaned file on disk
  await fs.writeFile(path.join(process.env.UPLOAD_DIR, 'orphan.pdf'), 'data', 'utf8')

  const snap = await metadataStore.snapshotMetadataFiles()
  await metadataStore.addRecoveryJob({ id: 'rcv-reject-disk', status: 'in-progress' })

  const result = await metadataStore.restoreMetadataSnapshotIfFresh(
    snap.files.reduce((acc, f) => ({ ...acc, [f.filename]: f.content }), {}),
    { currentRecoveryId: 'rcv-reject-disk' }
  )

  assert.equal(result.restored, false)
  assert.ok(result.reason.includes('upload directory'))

  // Clean up
  await fs.unlink(path.join(process.env.UPLOAD_DIR, 'orphan.pdf'))
})

// ════════════════════════════════════════════════════════════════════════════════
// TEST 11: Rollback restores originals when third metadata write fails
// ════════════════════════════════════════════════════════════════════════════════
test('rollback restores original metadata if third metadata write fails mid-restore', async () => {
  await resetToFreshInstance()

  // Create a snapshot to restore from (with content for all four files)
  await metadataStore.addFile({
    id: 'f-snap',
    name: 'snap.txt',
    originalName: 'snap.txt',
    storedFilename: 'f-snap.txt',
    size: 4,
    storageProvider: 'local',
  })
  await metadataStore.addBackup({ id: 'bkp-snap', name: 'snap', status: 'completed', storageProvider: 'aws-s3' })
  await metadataStore.appendActivityLog({ id: 'log-snap', action: 'backup' })
  const snap = await metadataStore.snapshotMetadataFiles()

  // Reset to fresh and capture pre-restore state
  await resetToFreshInstance()
  await metadataStore.addRecoveryJob({ id: 'rcv-rollback', status: 'in-progress' })

  const preFiles = await fs.readFile(path.join(process.env.DATA_DIR, 'files.json'), 'utf8')
  const preBackups = await fs.readFile(path.join(process.env.DATA_DIR, 'backups.json'), 'utf8')
  const preRecovery = await fs.readFile(path.join(process.env.DATA_DIR, 'recovery.json'), 'utf8')
  const preLogs = await fs.readFile(path.join(process.env.DATA_DIR, 'activity-logs.json'), 'utf8')

  const snapshotMap = snap.files.reduce((acc, f) => ({ ...acc, [f.filename]: f.content }), {})

  // Intercept fs.rename to fail on the third file write (recovery.json),
  // after files.json and backups.json have already been written.
  const origRename = fs.rename
  let failOnRecoveryRename = true
  fs.rename = async (src, dest) => {
    if (failOnRecoveryRename && String(dest).endsWith('recovery.json')) {
      failOnRecoveryRename = false
      throw new Error('Simulated third metadata write failure')
    }
    return origRename(src, dest)
  }

  let result
  try {
    result = await metadataStore.restoreMetadataSnapshotIfFresh(
      snapshotMap,
      { currentRecoveryId: 'rcv-rollback' }
    )
  } finally {
    fs.rename = origRename
  }

  assert.equal(result.restored, false)
  assert.ok(result.reason.includes('Simulated third metadata write failure'))
  assert.notEqual(result.rollbackFailed, true)

  // Verify all four original files are restored intact
  const postFiles = await fs.readFile(path.join(process.env.DATA_DIR, 'files.json'), 'utf8')
  const postBackups = await fs.readFile(path.join(process.env.DATA_DIR, 'backups.json'), 'utf8')
  const postRecovery = await fs.readFile(path.join(process.env.DATA_DIR, 'recovery.json'), 'utf8')
  const postLogs = await fs.readFile(path.join(process.env.DATA_DIR, 'activity-logs.json'), 'utf8')

  assert.equal(postFiles, preFiles, 'files.json must be rolled back')
  assert.equal(postBackups, preBackups, 'backups.json must be rolled back')
  assert.equal(postRecovery, preRecovery, 'recovery.json must be unchanged after rollback')
  assert.equal(postLogs, preLogs, 'activity-logs.json must be unchanged after rollback')
})

// ════════════════════════════════════════════════════════════════════════════════
// TEST 12: Rollback failure is reported correctly
// ════════════════════════════════════════════════════════════════════════════════
test('rollback failure is reported with rollbackFailed flag', async () => {
  await resetToFreshInstance()
  await metadataStore.addBackup({ id: 'bkp-snap2', name: 'snap2', status: 'completed', storageProvider: 'aws-s3' })
  const snap = await metadataStore.snapshotMetadataFiles()

  await resetToFreshInstance()
  await metadataStore.addRecoveryJob({ id: 'rcv-rb-fail', status: 'in-progress' })
  const snapshotMap = snap.files.reduce((acc, f) => ({ ...acc, [f.filename]: f.content }), {})

  // Intercept fs.rename so both the 3rd write (recovery.json) AND the rollback renames fail
  const origRename = fs.rename
  let failWrites = false
  fs.rename = async (src, dest) => {
    if (String(dest).endsWith('recovery.json')) {
      failWrites = true
    }
    if (failWrites) {
      throw new Error('Simulated disk I/O failure during write/rollback')
    }
    return origRename(src, dest)
  }

  let result
  try {
    result = await metadataStore.restoreMetadataSnapshotIfFresh(
      snapshotMap,
      { currentRecoveryId: 'rcv-rb-fail' }
    )
  } finally {
    fs.rename = origRename
  }

  assert.equal(result.restored, false)
  assert.equal(result.rollbackFailed, true, 'should report rollbackFailed when rollback itself fails')
  assert.ok(result.reason.includes('Write failed:'))
  assert.ok(result.reason.includes('rollback also failed:'))
})

// ════════════════════════════════════════════════════════════════════════════════
// TEST 13: Staging recovery never overwrites existing metadata
// ════════════════════════════════════════════════════════════════════════════════
test('staging recovery never overwrites existing metadata', async () => {
  // Restore some known state first
  await resetToFreshInstance()
  await metadataStore.addFile({
    id: 'u1',
    name: 'hello.txt',
    originalName: 'hello.txt',
    storedFilename: 'u1-hello.txt',
    size: 11,
    storageProvider: 'local',
  })
  await metadataStore.addBackup({
    id: 'bkp-prev',
    name: 'previous-backup',
    status: 'completed',
    storageProvider: 'aws-s3',
  })
  await fs.writeFile(path.join(process.env.UPLOAD_DIR, 'u1-hello.txt'), 'hello world', 'utf8')

  const beforeFiles = await metadataStore.listFiles()
  const beforeBackups = await metadataStore.listBackups()

  const job = await recoveryService.initiateRestore('bkp-meta-1', {
    destinationMode: 'staging',
    allowUnverified: true,
  })
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 20))
    const cur = await metadataStore.getRecoveryJobById(job.id)
    if (cur.status === 'completed' || cur.status === 'failed') break
  }

  const finalJob = await metadataStore.getRecoveryJobById(job.id)
  assert.equal(finalJob.status, 'completed')
  assert.equal(finalJob.metadataRestored?.restored, false)
  assert.deepEqual(await metadataStore.listFiles(), beforeFiles)
  assert.deepEqual(await metadataStore.listBackups(), beforeBackups)
})

// ════════════════════════════════════════════════════════════════════════════════
// TEST 14: Fresh-instance primary recovery restores metadata and preserves
//          the current recovery job
// ════════════════════════════════════════════════════════════════════════════════
test('fresh-instance primary recovery restores metadata safely without corrupting current recovery job', async () => {
  // Wipe local DATA_DIR and UPLOAD_DIR to simulate a fresh replacement EC2 instance
  await resetToFreshInstance()

  const job = await recoveryService.initiateRestore('bkp-meta-1', {
    destinationMode: 'primary',
    allowUnverified: true,
  })
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 20))
    const cur = await metadataStore.getRecoveryJobById(job.id)
    if (cur.status === 'completed' || cur.status === 'failed') break
  }

  const finalJob = await metadataStore.getRecoveryJobById(job.id)
  assert.equal(finalJob.status, 'completed')
  assert.equal(finalJob.metadataRestored.restored, true, `reason=${finalJob.metadataRestored.reason} errors=${JSON.stringify(finalJob.errors)}`)
  assert.ok(finalJob.metadataRestored.restoredFiles.includes('backups.json'))
  assert.ok(finalJob.metadataRestored.restoredFiles.includes('recovery.json'))
  assert.ok(finalJob.metadataRestored.restoredFiles.includes('activity-logs.json'))

  // Current recovery job preserved in recovery.json and restored file readable in UPLOAD_DIR
  const allJobs = await metadataStore.listRecoveryJobs()
  assert.ok(allJobs.some((j) => j.id === job.id && j.status === 'completed'))
  const restoredFiles = await metadataStore.listFiles()
  assert.equal(restoredFiles.length, 1)
  const diskContent = await fs.readFile(path.join(process.env.UPLOAD_DIR, restoredFiles[0].storedFilename), 'utf8')
  assert.equal(diskContent, 'hello world')
})

// ════════════════════════════════════════════════════════════════════════════════
// TEST 15: Fresh-instance detection rejects when recovery.json has prior jobs
// ════════════════════════════════════════════════════════════════════════════════
test('fresh-instance detection rejects when recovery.json has prior jobs', async () => {
  await resetToFreshInstance()
  await metadataStore.addRecoveryJob({ id: 'rcv-prior-job', status: 'completed' })

  const snap = await metadataStore.snapshotMetadataFiles()
  await metadataStore.addRecoveryJob({ id: 'rcv-current-job', status: 'in-progress' })

  const result = await metadataStore.restoreMetadataSnapshotIfFresh(
    snap.files.reduce((acc, f) => ({ ...acc, [f.filename]: f.content }), Object.create(null)),
    { currentRecoveryId: 'rcv-current-job' }
  )

  assert.equal(result.restored, false)
  assert.ok(result.reason.includes('prior recovery jobs exist'))
})

// ════════════════════════════════════════════════════════════════════════════════
// TEST 16: Restored historical in-progress recovery jobs normalize to interrupted
// ════════════════════════════════════════════════════════════════════════════════
test('restore normalises historical in-progress recovery jobs to interrupted', async () => {
  await resetToFreshInstance()
  await metadataStore.addRecoveryJob({ id: 'rcv-old-inprogress', status: 'in-progress', progress: 40 })
  const snap = await metadataStore.snapshotMetadataFiles()

  await resetToFreshInstance()
  await metadataStore.addRecoveryJob({ id: 'rcv-active-now', status: 'in-progress', progress: 10 })

  const result = await metadataStore.restoreMetadataSnapshotIfFresh(
    snap.files.reduce((acc, f) => ({ ...acc, [f.filename]: f.content }), Object.create(null)),
    { currentRecoveryId: 'rcv-active-now' }
  )

  assert.equal(result.restored, true)
  const jobs = await metadataStore.listRecoveryJobs()
  const activeJob = jobs.find((j) => j.id === 'rcv-active-now')
  const historicalJob = jobs.find((j) => j.id === 'rcv-old-inprogress')
  assert.equal(activeJob.status, 'in-progress')
  assert.equal(historicalJob.status, 'interrupted')
})

// ════════════════════════════════════════════════════════════════════════════════
// TEST 17: Metadata restoration validates SHA-256, AES256, and allowed filenames
// ════════════════════════════════════════════════════════════════════════════════
test('metadata restoration rejects missing sha256, non-AES256 encryption, and unexpected filename', async () => {
  const manifestObj = s3Objects.get('backups/bkp-meta-1/manifest.json')
  const baseManifest = JSON.parse(manifestObj.Body.toString('utf8'))

  // Case A: missing sha256 on metadata entry
  const noShaManifest = {
    ...baseManifest,
    metadata: {
      ...baseManifest.metadata,
      files: baseManifest.metadata.files.map((f, idx) => (idx === 0 ? { ...f, sha256: undefined } : f)),
    },
  }
  await resetToFreshInstance()
  await metadataStore.addRecoveryJob({ id: 'rcv-nosha-2', status: 'in-progress' })
  await recoveryService.executeRestore('rcv-nosha-2', noShaManifest, {
    targetDir: process.env.UPLOAD_DIR,
    destinationMode: 'primary',
    conflictPolicy: 'skip',
    allowUnverified: true,
  })
  const savedNoSha = await metadataStore.getRecoveryJobById('rcv-nosha-2')
  assert.equal(savedNoSha.metadataRestored.restored, false)
  assert.ok(savedNoSha.metadataRestored.reason.includes('Missing SHA-256'))
  assert.ok(savedNoSha.errors.some((e) => e.includes('Missing SHA-256')))

  // Case B: non-AES256 encryption on metadata object
  await resetToFreshInstance()
  await metadataStore.addRecoveryJob({ id: 'rcv-noaes', status: 'in-progress' })
  const origMetaObj = s3Objects.get('backups/bkp-meta-1/metadata/files.json')
  s3Objects.set('backups/bkp-meta-1/metadata/files.json', {
    ...origMetaObj,
    ServerSideEncryption: null,
  })
  await recoveryService.executeRestore('rcv-noaes', baseManifest, {
    targetDir: process.env.UPLOAD_DIR,
    destinationMode: 'primary',
    conflictPolicy: 'skip',
    allowUnverified: true,
  })
  s3Objects.set('backups/bkp-meta-1/metadata/files.json', origMetaObj)
  const savedNoAes = await metadataStore.getRecoveryJobById('rcv-noaes')
  assert.equal(savedNoAes.metadataRestored.restored, false)
  assert.ok(savedNoAes.metadataRestored.reason.includes('AES256'))
  assert.ok(savedNoAes.errors.some((e) => e.includes('AES256')))

  // Case C: unexpected / prototype-property filename
  await resetToFreshInstance()
  await metadataStore.addRecoveryJob({ id: 'rcv-proto', status: 'in-progress' })
  const protoManifest = {
    ...baseManifest,
    metadata: {
      ...baseManifest.metadata,
      files: [{ ...baseManifest.metadata.files[0], filename: '__proto__' }],
    },
  }
  await recoveryService.executeRestore('rcv-proto', protoManifest, {
    targetDir: process.env.UPLOAD_DIR,
    destinationMode: 'primary',
    conflictPolicy: 'skip',
    allowUnverified: true,
  })
  const savedProto = await metadataStore.getRecoveryJobById('rcv-proto')
  assert.equal(savedProto.metadataRestored.restored, false)
  assert.ok(savedProto.metadataRestored.reason.includes('Unexpected metadata filename'))
  assert.ok(savedProto.errors.some((e) => e.includes('Unexpected metadata filename')))
})

// ════════════════════════════════════════════════════════════════════════════════
// TEST 18: Unsuccessful metadata restoration is recorded in recovery errors
// ════════════════════════════════════════════════════════════════════════════════
test('unsuccessful metadata restoration records reason in recovery errors', async () => {
  await resetToFreshInstance()
  // files.json is empty, but backups.json has an existing record -> not fresh!
  await metadataStore.addBackup({ id: 'bkp-existing', name: 'existing', status: 'completed', storageProvider: 'aws-s3' })

  const job = await recoveryService.initiateRestore('bkp-meta-1', {
    destinationMode: 'primary',
    allowUnverified: true,
  })
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 20))
    const cur = await metadataStore.getRecoveryJobById(job.id)
    if (cur.status === 'completed' || cur.status === 'failed') break
  }

  const finalJob = await metadataStore.getRecoveryJobById(job.id)
  assert.equal(finalJob.status, 'completed')
  assert.equal(finalJob.metadataRestored.restored, false)
  assert.ok(finalJob.metadataRestored.reason.includes('backups.json'))
  assert.ok(finalJob.errors.some((e) => e.includes('Metadata restore skipped:') && e.includes('backups.json')))
})

// ════════════════════════════════════════════════════════════════════════════════
// TEST 19: validateManifestForRecovery rejects metadata path traversal
// ════════════════════════════════════════════════════════════════════════════════
test('validateManifestForRecovery rejects metadata path traversal', async () => {
  const traversalManifest = {
    backupId: 'bkp-traversal',
    name: 'traversal',
    createdAt: '2026-11-25T00:00:00.000Z',
    completedAt: '2026-11-25T00:01:00.000Z',
    fileCount: 0,
    totalBytes: 0,
    files: [],
    metadata: {
      prefix: 'backups/bkp-traversal/metadata/',
      files: [
        {
          filename: 'files.json',
          key: 'backups/bkp-traversal/metadata/../../etc/passwd',
          size: 2,
          sha256: sha256(Buffer.from('[]', 'utf8')),
        },
      ],
    },
  }
  const raw = JSON.stringify(traversalManifest, null, 2)
  s3Objects.set('backups/bkp-traversal/manifest.json', {
    Body: Buffer.from(raw, 'utf8'),
    ContentLength: Buffer.byteLength(raw),
    ServerSideEncryption: 'AES256',
    Metadata: { sha256: sha256(Buffer.from(raw, 'utf8')) },
  })

  await assert.rejects(
    () => s3BackupService.validateManifestForRecovery('bkp-traversal'),
    (err) => err.code === 'MANIFEST_PATH_VIOLATION' && err.statusCode === 422
  )
})

// ════════════════════════════════════════════════════════════════════════════════
// TEST 20: Successful recovery records per-phase and overall timing
// ════════════════════════════════════════════════════════════════════════════════
test('successful fresh-instance recovery records per-phase and overall timing', async () => {
  await resetToFreshInstance()

  const job = await recoveryService.initiateRestore('bkp-meta-1', {
    destinationMode: 'primary',
    allowUnverified: true,
  })
  assert.equal(job.timing.manifestValidation.status, 'completed')
  assert.equal(typeof job.timing.manifestValidation.durationMs, 'number')

  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 20))
    const cur = await metadataStore.getRecoveryJobById(job.id)
    if (cur.status === 'completed' || cur.status === 'failed') break
  }

  const finalJob = await metadataStore.getRecoveryJobById(job.id)
  assert.equal(finalJob.status, 'completed')
  for (const phase of [
    'manifestValidation',
    'documentDownload',
    'documentWrite',
    'postRestoreVerification',
    'metadataDownload',
    'metadataRestore',
    'overall',
  ]) {
    assert.ok(finalJob.timing[phase], `missing timing.${phase}`)
    assert.equal(finalJob.timing[phase].status, 'completed', `expected ${phase} completed`)
    assert.equal(typeof finalJob.timing[phase].durationMs, 'number')
    assert.ok(finalJob.timing[phase].durationMs >= 0)
    assert.ok(finalJob.timing[phase].startedAt)
    assert.ok(finalJob.timing[phase].completedAt)
  }
  assert.equal(finalJob.timing.overall.failedPhase, null)
  assert.equal(typeof finalJob.timing.overall.totalWithManifestValidationMs, 'number')
})

// ════════════════════════════════════════════════════════════════════════════════
// TEST 21: Failed recovery records failedPhase and elapsed phase duration
// ════════════════════════════════════════════════════════════════════════════════
test('failed recovery records failedPhase and phase duration in timing', async () => {
  await resetToFreshInstance()
  await metadataStore.addRecoveryJob({ id: 'rcv-fail-timing', status: 'in-progress' })

  const manifestObj = s3Objects.get('backups/bkp-meta-1/manifest.json')
  const baseManifest = JSON.parse(manifestObj.Body.toString('utf8'))
  const missingDocManifest = {
    ...baseManifest,
    files: [{ ...baseManifest.files[0], key: 'backups/bkp-meta-1/does-not-exist.txt' }],
  }

  await recoveryService.executeRestore('rcv-fail-timing', missingDocManifest, {
    targetDir: process.env.UPLOAD_DIR,
    destinationMode: 'primary',
    conflictPolicy: 'skip',
    allowUnverified: true,
    manifestTiming: { startedAt: new Date().toISOString(), completedAt: new Date().toISOString(), durationMs: 1.5, status: 'completed' },
  })

  const failedJob = await metadataStore.getRecoveryJobById('rcv-fail-timing')
  assert.equal(failedJob.status, 'failed')
  assert.equal(failedJob.timing.documentDownload.status, 'failed')
  assert.equal(typeof failedJob.timing.documentDownload.durationMs, 'number')
  assert.ok(failedJob.timing.documentDownload.durationMs >= 0)
  assert.equal(failedJob.timing.overall.status, 'failed')
  assert.equal(failedJob.timing.overall.failedPhase, 'documentDownload')
  assert.equal(typeof failedJob.timing.overall.durationMs, 'number')

  // Cleanup temp directory
  await fs.rm(tmpRoot, { recursive: true, force: true })
})
