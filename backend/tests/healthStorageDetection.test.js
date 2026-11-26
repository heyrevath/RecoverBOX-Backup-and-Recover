import test from 'node:test'
import assert from 'node:assert/strict'
import { detectStorageEnvironment } from '../src/routes/healthRoutes.js'

const EC2_HOST_MOUNTS = [
  '/dev/nvme0n1p1 / ext4 rw,relatime 0 0',
  '/dev/nvme1n1 /srv/app-data ext4 rw,relatime 0 0',
].join('\n')

const EC2_DOCKER_BIND_MOUNTS = [
  'overlay / overlay rw,relatime 0 0',
  '/dev/nvme0n1p1 /etc/hosts ext4 rw,relatime 0 0',
  '/dev/nvme0n1p1 /etc/resolv.conf ext4 rw,relatime 0 0',
  '/dev/nvme1n1 /app/data ext4 rw,relatime 0 0',
  '/dev/nvme1n1 /app/storage/backups ext4 rw,relatime 0 0',
  '/dev/nvme1n1 /app/storage/restored ext4 rw,relatime 0 0',
  '/dev/nvme1n1 /app/storage/uploads ext4 rw,relatime 0 0',
].join('\n')

const EC2_DOCKER_XFS_BIND_MOUNTS = [
  'overlay / overlay rw,relatime 0 0',
  '/dev/xvda1 /etc/hosts xfs rw,relatime 0 0',
  '/dev/xvdf /app/data xfs rw,relatime 0 0',
  '/dev/xvdf /app/storage/backups xfs rw,relatime 0 0',
  '/dev/xvdf /app/storage/restored xfs rw,relatime 0 0',
  '/dev/xvdf /app/storage/uploads xfs rw,relatime 0 0',
].join('\n')

const ROOT_FS_HOST_MOUNTS = [
  '/dev/nvme0n1p1 / ext4 rw,relatime 0 0',
].join('\n')

const ROOT_FS_DOCKER_BIND_MOUNTS = [
  'overlay / overlay rw,relatime 0 0',
  '/dev/nvme0n1p1 /etc/hosts ext4 rw,relatime 0 0',
  '/dev/nvme0n1p1 /app/data ext4 rw,relatime 0 0',
  '/dev/nvme0n1p1 /app/storage/backups ext4 rw,relatime 0 0',
  '/dev/nvme0n1p1 /app/storage/restored ext4 rw,relatime 0 0',
  '/dev/nvme0n1p1 /app/storage/uploads ext4 rw,relatime 0 0',
].join('\n')

const OVERLAY_ONLY_MOUNTS = [
  'overlay / overlay rw,relatime 0 0',
].join('\n')

test('detectStorageEnvironment detects direct host EBS mount under /srv/app-data', async () => {
  const res = await detectStorageEnvironment({
    platform: 'linux',
    ebsMountPath: '/srv/app-data',
    uploadDir: '/srv/app-data/uploads',
    backupDir: '/srv/app-data/backups',
    restoredDir: '/srv/app-data/restored',
    dataDir: '/srv/app-data/data',
    readMounts: async () => EC2_HOST_MOUNTS,
  })

  assert.equal(res.environment, 'ec2-ebs')
  assert.equal(res.isEbs, true)
  assert.equal(res.ebs.mounted, true)
  assert.equal(res.ebs.directoriesMapped, true)
  assert.equal(res.ebs.warning, null)
})

test('detectStorageEnvironment detects Docker bind-mounted EBS directories (ext4)', async () => {
  const res = await detectStorageEnvironment({
    platform: 'linux',
    ebsMountPath: '/srv/app-data',
    uploadDir: '/app/storage/uploads',
    backupDir: '/app/storage/backups',
    restoredDir: '/app/storage/restored',
    dataDir: '/app/data',
    readMounts: async () => EC2_DOCKER_BIND_MOUNTS,
  })

  assert.equal(res.environment, 'ec2-ebs')
  assert.equal(res.label, 'Primary EBS Storage')
  assert.equal(res.isEbs, true)
  assert.equal(res.capacitySource, 'EBS filesystem statistics (ext4)')
  assert.equal(res.ebs.mounted, true)
  assert.equal(res.ebs.directoriesMapped, true)
  assert.equal(res.ebs.warning, null)
})

test('detectStorageEnvironment supports non-nvme block devices and xfs', async () => {
  const res = await detectStorageEnvironment({
    platform: 'linux',
    ebsMountPath: '/srv/app-data',
    uploadDir: '/app/storage/uploads',
    backupDir: '/app/storage/backups',
    restoredDir: '/app/storage/restored',
    dataDir: '/app/data',
    readMounts: async () => EC2_DOCKER_XFS_BIND_MOUNTS,
  })

  assert.equal(res.environment, 'ec2-ebs')
  assert.equal(res.isEbs, true)
  assert.equal(res.capacitySource, 'EBS filesystem statistics (xfs)')
})

test('detectStorageEnvironment does not classify root filesystem directories as EBS', async () => {
  const hostRootRes = await detectStorageEnvironment({
    platform: 'linux',
    ebsMountPath: '/srv/app-data',
    uploadDir: '/app/storage/uploads',
    backupDir: '/app/storage/backups',
    restoredDir: '/app/storage/restored',
    dataDir: '/app/data',
    readMounts: async () => ROOT_FS_HOST_MOUNTS,
  })
  assert.equal(hostRootRes.environment, 'linux-host')
  assert.equal(hostRootRes.isEbs, false)
  assert.equal(hostRootRes.ebs.mounted, false)

  const dockerRootRes = await detectStorageEnvironment({
    platform: 'linux',
    ebsMountPath: '/srv/app-data',
    uploadDir: '/app/storage/uploads',
    backupDir: '/app/storage/backups',
    restoredDir: '/app/storage/restored',
    dataDir: '/app/data',
    readMounts: async () => ROOT_FS_DOCKER_BIND_MOUNTS,
  })
  assert.equal(dockerRootRes.environment, 'linux-host')
  assert.equal(dockerRootRes.isEbs, false)
  assert.equal(dockerRootRes.ebs.mounted, false)
})

test('detectStorageEnvironment does not classify Docker overlay storage as EBS', async () => {
  const res = await detectStorageEnvironment({
    platform: 'linux',
    ebsMountPath: '/srv/app-data',
    uploadDir: '/app/storage/uploads',
    backupDir: '/app/storage/backups',
    restoredDir: '/app/storage/restored',
    dataDir: '/app/data',
    readMounts: async () => OVERLAY_ONLY_MOUNTS,
  })

  assert.equal(res.environment, 'linux-host')
  assert.equal(res.isEbs, false)
  assert.equal(res.ebs.mounted, false)
})

test('detectStorageEnvironment handles unavailable mount information safely', async () => {
  const res = await detectStorageEnvironment({
    platform: 'linux',
    ebsMountPath: '/srv/app-data',
    uploadDir: '/app/storage/uploads',
    backupDir: '/app/storage/backups',
    restoredDir: '/app/storage/restored',
    dataDir: '/app/data',
    readMounts: async () => {
      throw new Error('ENOENT: /proc/mounts unavailable')
    },
  })

  assert.equal(res.environment, 'linux-host')
  assert.equal(res.isEbs, false)
  assert.equal(res.ebs.mounted, false)
  assert.ok(res.ebs.warning)
})
