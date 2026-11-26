import { DescribeInstancesCommand } from '@aws-sdk/client-ec2'
import { GetMetricDataCommand, DescribeAlarmsCommand, ListMetricsCommand } from '@aws-sdk/client-cloudwatch'
import { createEC2Client, createCloudWatchClient } from './aws/awsClient.js'
import { config } from '../config/env.js'
import { metadataStore } from './metadataStore.js'

const MAX_APP_LOGS = 100
const appLogBuffer = []
const CACHE_TTL_MS = 30 * 1000
const DIMENSION_CACHE_TTL_MS = 5 * 60 * 1000
const cache = {
  instances: { data: null, expiresAt: 0 },
  metrics: new Map(),
  dimensions: new Map(),
}

function isAwsPermissionError(err) {
  const name = err?.name || ''
  const code = err?.Code || err?.code || ''
  const status = err?.$metadata?.httpStatusCode
  return (
    name === 'UnauthorizedOperation' ||
    name === 'AccessDenied' ||
    name === 'AccessDeniedException' ||
    code === 'UnauthorizedOperation' ||
    code === 'AccessDenied' ||
    status === 403
  )
}

function isAwsCredentialError(err) {
  const name = err?.name || ''
  return (
    name === 'CredentialsProviderError' ||
    name === 'InvalidAccessKeyId' ||
    name === 'SignatureDoesNotMatch' ||
    name === 'ExpiredToken'
  )
}

export function recordAppLog({ level = 'info', category = 'system', message, statusCode = null }) {
  const entry = {
    id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    level,
    category,
    message: String(message || '').slice(0, 300),
    statusCode,
    timestamp: new Date().toISOString(),
  }
  appLogBuffer.unshift(entry)
  if (appLogBuffer.length > MAX_APP_LOGS) {
    appLogBuffer.length = MAX_APP_LOGS
  }
}

export const monitoringService = {
  clearCache() {
    cache.instances = { data: null, expiresAt: 0 }
    cache.metrics.clear()
    cache.dimensions.clear()
  },

  async discoverCustomDimensions(cw, namespace, instanceId) {
    const dimCacheKey = `${namespace}:${instanceId}`
    const nowMs = Date.now()
    const cached = cache.dimensions.get(dimCacheKey)
    if (cached && nowMs < cached.expiresAt) {
      return cached.data
    }

    const fallback = {
      discovered: false,
      permissionMissing: false,
      memDimensions: [{ Name: 'InstanceId', Value: instanceId }],
      diskTargets: [],
      reason: null,
    }

    try {
      const [memList, diskList] = await Promise.all([
        cw.send(
          new ListMetricsCommand({
            Namespace: namespace,
            MetricName: 'mem_used_percent',
            Dimensions: [{ Name: 'InstanceId', Value: instanceId }],
          })
        ),
        cw.send(
          new ListMetricsCommand({
            Namespace: namespace,
            MetricName: 'disk_used_percent',
            Dimensions: [{ Name: 'InstanceId', Value: instanceId }],
          })
        ),
      ])

      const memMetric = (memList.Metrics || [])[0]
      const memDimensions =
        memMetric && Array.isArray(memMetric.Dimensions) && memMetric.Dimensions.length > 0
          ? memMetric.Dimensions
          : [{ Name: 'InstanceId', Value: instanceId }]

      const diskTargets = []
      const seenPaths = new Set()
      for (const m of diskList.Metrics || []) {
        const dims = m.Dimensions || []
        const pathDim = dims.find((d) => d.Name === 'path')?.Value || null
        if (pathDim !== '/' && pathDim !== '/srv/app-data') continue
        if (seenPaths.has(pathDim)) continue
        seenPaths.add(pathDim)
        diskTargets.push({
          id: pathDim === '/' ? 'diskRoot' : 'diskAppData',
          path: pathDim,
          device: dims.find((d) => d.Name === 'device')?.Value || null,
          fstype: dims.find((d) => d.Name === 'fstype')?.Value || null,
          dimensions: dims,
        })
      }

      const result = {
        discovered: true,
        permissionMissing: false,
        memDimensions,
        diskTargets,
        reason: null,
      }
      cache.dimensions.set(dimCacheKey, { data: result, expiresAt: nowMs + DIMENSION_CACHE_TTL_MS })
      return result
    } catch (err) {
      if (isAwsPermissionError(err)) {
        return {
          ...fallback,
          permissionMissing: true,
          reason: 'IAM role lacks cloudwatch:ListMetrics permission to discover per-mount disk dimensions (path, device, fstype).',
        }
      }
      return {
        ...fallback,
        reason: err?.message || 'Unable to discover custom CloudWatch metric dimensions.',
      }
    }
  },

  async getEC2Instances() {
    const now = Date.now()
    if (cache.instances.data && now < cache.instances.expiresAt) {
      return cache.instances.data
    }

    const ec2 = createEC2Client()
    const instances = []
    let nextToken = undefined

    try {
      do {
        const res = await ec2.send(
          new DescribeInstancesCommand({
            MaxResults: 50,
            NextToken: nextToken,
          })
        )
        for (const reservation of res.Reservations || []) {
          for (const inst of reservation.Instances || []) {
            const nameTag = (inst.Tags || []).find((t) => t.Key === 'Name')?.Value || null
            instances.push({
              id: inst.InstanceId,
              name: nameTag || inst.InstanceId,
              state: inst.State?.Name || 'unknown',
              type: inst.InstanceType || 'unknown',
              az: inst.Placement?.AvailabilityZone || 'unknown',
              privateIp: inst.PrivateIpAddress || null,
              publicIp: inst.PublicIpAddress || null,
              launchTime: inst.LaunchTime ? inst.LaunchTime.toISOString() : null,
            })
          }
        }
        nextToken = res.NextToken
      } while (nextToken)

      const result = {
        available: true,
        region: config.aws.region,
        instances,
        fetchedAt: new Date().toISOString(),
      }
      cache.instances = { data: result, expiresAt: now + CACHE_TTL_MS }
      return result
    } catch (err) {
      const reason = isAwsPermissionError(err)
        ? 'IAM role lacks ec2:DescribeInstances permission.'
        : isAwsCredentialError(err)
          ? 'AWS credentials are missing, invalid, or expired.'
          : err?.message || 'Unable to retrieve EC2 instance metadata.'

      return {
        available: false,
        region: config.aws.region,
        errorCode: isAwsPermissionError(err) ? 'AWS_ACCESS_DENIED' : err?.name || 'EC2_ERROR',
        reason,
        instances: [],
        fetchedAt: new Date().toISOString(),
      }
    }
  },

  async getCloudWatchMetrics({ instanceId = '', hours = 6 } = {}) {
    const clampedHours = Math.min(Math.max(Number(hours) || 6, 1), 24)
    const cacheKey = `${instanceId || 'none'}:${clampedHours}`
    const nowMs = Date.now()
    const cached = cache.metrics.get(cacheKey)
    if (cached && nowMs < cached.expiresAt) {
      return cached.data
    }

    const endTime = new Date(nowMs)
    const startTime = new Date(nowMs - clampedHours * 60 * 60 * 1000)
    const periodSeconds = 300
    const cw = createCloudWatchClient()

    let targetInstanceId = instanceId
    if (!targetInstanceId) {
      const ec2Info = await this.getEC2Instances()
      if (ec2Info.available && ec2Info.instances.length > 0) {
        const running = ec2Info.instances.find((i) => i.state === 'running') || ec2Info.instances[0]
        targetInstanceId = running.id
      }
    }

    // Fetch alarms
    let alarmsState = { available: false, alarms: [], reason: null }
    try {
      const alarmRes = await cw.send(new DescribeAlarmsCommand({ MaxRecords: 50 }))
      alarmsState = {
        available: true,
        alarms: (alarmRes.MetricAlarms || []).map((a) => ({
          id: a.AlarmArn || a.AlarmName,
          name: a.AlarmName,
          metric: `${a.Namespace}/${a.MetricName}`,
          state: a.StateValue || 'INSUFFICIENT_DATA',
          threshold: a.Threshold ?? null,
          unit: a.Unit || '',
          resource: (a.Dimensions || []).map((d) => `${d.Name}=${d.Value}`).join(', ') || 'account',
          updatedAt: a.StateUpdatedTimestamp ? a.StateUpdatedTimestamp.toISOString() : null,
        })),
        reason: null,
      }
    } catch (err) {
      alarmsState = {
        available: false,
        alarms: [],
        reason: isAwsPermissionError(err)
          ? 'IAM role lacks cloudwatch:DescribeAlarms permission.'
          : err?.message || 'Unable to query CloudWatch alarms.',
      }
    }

    if (!targetInstanceId) {
      return {
        available: false,
        namespace: config.aws.cwNamespace,
        instanceId: null,
        periodSeconds,
        startTime: startTime.toISOString(),
        endTime: endTime.toISOString(),
        reason: 'No EC2 instance ID available to query CloudWatch metrics.',
        cpu: { available: false, datapoints: [], latest: null, reason: 'No EC2 instance selected.' },
        network: { available: false, datapoints: [], latestInBytes: null, latestOutBytes: null, reason: 'No EC2 instance selected.' },
        memory: { available: false, datapoints: [], latest: null, reason: 'No EC2 instance selected.' },
        disk: { available: false, datapoints: [], latestUsedPercent: null, mounts: [], root: null, appData: null, reason: 'No EC2 instance selected.' },
        alarms: alarmsState,
        fetchedAt: new Date().toISOString(),
      }
    }

    const cwNamespace = config.aws.cwNamespace
    const dimInfo = await this.discoverCustomDimensions(cw, cwNamespace, targetInstanceId)

    const queries = [
      {
        Id: 'cpu',
        MetricStat: {
          Metric: { Namespace: 'AWS/EC2', MetricName: 'CPUUtilization', Dimensions: [{ Name: 'InstanceId', Value: targetInstanceId }] },
          Period: periodSeconds,
          Stat: 'Average',
        },
        ReturnData: true,
      },
      {
        Id: 'netIn',
        MetricStat: {
          Metric: { Namespace: 'AWS/EC2', MetricName: 'NetworkIn', Dimensions: [{ Name: 'InstanceId', Value: targetInstanceId }] },
          Period: periodSeconds,
          Stat: 'Sum',
        },
        ReturnData: true,
      },
      {
        Id: 'netOut',
        MetricStat: {
          Metric: { Namespace: 'AWS/EC2', MetricName: 'NetworkOut', Dimensions: [{ Name: 'InstanceId', Value: targetInstanceId }] },
          Period: periodSeconds,
          Stat: 'Sum',
        },
        ReturnData: true,
      },
      {
        Id: 'mem',
        MetricStat: {
          Metric: { Namespace: cwNamespace, MetricName: 'mem_used_percent', Dimensions: dimInfo.memDimensions },
          Period: periodSeconds,
          Stat: 'Average',
        },
        ReturnData: true,
      },
    ]

    if (dimInfo.diskTargets.length > 0) {
      for (const dt of dimInfo.diskTargets) {
        queries.push({
          Id: dt.id,
          MetricStat: {
            Metric: { Namespace: cwNamespace, MetricName: 'disk_used_percent', Dimensions: dt.dimensions },
            Period: periodSeconds,
            Stat: 'Average',
          },
          ReturnData: true,
        })
      }
    } else if (!dimInfo.discovered) {
      queries.push({
        Id: 'diskFallback',
        MetricStat: {
          Metric: { Namespace: cwNamespace, MetricName: 'disk_used_percent', Dimensions: [{ Name: 'InstanceId', Value: targetInstanceId }] },
          Period: periodSeconds,
          Stat: 'Average',
        },
        ReturnData: true,
      })
    }

    try {
      const metricRes = await cw.send(
        new GetMetricDataCommand({
          StartTime: startTime,
          EndTime: endTime,
          MetricDataQueries: queries,
          ScanBy: 'TimestampAscending',
        })
      )

      const byId = new Map((metricRes.MetricDataResults || []).map((r) => [r.Id, r]))
      const toPoints = (id) => {
        const item = byId.get(id)
        if (!item || !Array.isArray(item.Timestamps) || !Array.isArray(item.Values)) return []
        return item.Timestamps.map((ts, idx) => ({
          timestamp: ts instanceof Date ? ts.toISOString() : new Date(ts).toISOString(),
          value: Number(item.Values[idx].toFixed(2)),
        }))
      }

      const cpuPoints = toPoints('cpu')
      const netInPoints = toPoints('netIn')
      const netOutPoints = toPoints('netOut')
      const memPoints = toPoints('mem')

      const netMap = new Map()
      for (const p of netInPoints) {
        netMap.set(p.timestamp, { timestamp: p.timestamp, inBytes: p.value, outBytes: 0 })
      }
      for (const p of netOutPoints) {
        const existing = netMap.get(p.timestamp) || { timestamp: p.timestamp, inBytes: 0, outBytes: 0 }
        existing.outBytes = p.value
        netMap.set(p.timestamp, existing)
      }
      const networkPoints = Array.from(netMap.values()).sort((a, b) => a.timestamp.localeCompare(b.timestamp))

      const mounts = dimInfo.diskTargets.map((dt) => {
        const pts = toPoints(dt.id)
        return {
          path: dt.path,
          device: dt.device,
          fstype: dt.fstype,
          available: pts.length > 0,
          datapoints: pts,
          latestUsedPercent: pts.length > 0 ? pts[pts.length - 1].value : null,
          reason: pts.length === 0 ? `No disk_used_percent datapoints for ${dt.path}.` : null,
        }
      })

      const rootMount = mounts.find((m) => m.path === '/') || null
      const appDataMount = mounts.find((m) => m.path === '/srv/app-data') || null
      const fallbackDiskPts = dimInfo.diskTargets.length === 0 ? toPoints('diskFallback') : []

      const diskSeriesMap = new Map()
      for (const p of rootMount?.datapoints || []) {
        diskSeriesMap.set(p.timestamp, { timestamp: p.timestamp, root: p.value, appData: null })
      }
      for (const p of appDataMount?.datapoints || []) {
        const existing = diskSeriesMap.get(p.timestamp) || { timestamp: p.timestamp, root: null, appData: null }
        existing.appData = p.value
        diskSeriesMap.set(p.timestamp, existing)
      }
      if (mounts.length === 0 && fallbackDiskPts.length > 0) {
        for (const p of fallbackDiskPts) {
          diskSeriesMap.set(p.timestamp, { timestamp: p.timestamp, root: p.value, appData: null })
        }
      }
      const diskPoints = Array.from(diskSeriesMap.values()).sort((a, b) => a.timestamp.localeCompare(b.timestamp))

      const diskAvailable = Boolean(rootMount?.available || appDataMount?.available || fallbackDiskPts.length > 0)
      const primaryDiskLatest =
        rootMount?.latestUsedPercent ??
        appDataMount?.latestUsedPercent ??
        (fallbackDiskPts.length > 0 ? fallbackDiskPts[fallbackDiskPts.length - 1].value : null)

      const diskReason = diskAvailable
        ? null
        : dimInfo.permissionMissing
          ? dimInfo.reason
          : `No disk_used_percent datapoints found in namespace "${cwNamespace}" for / or /srv/app-data.`

      const result = {
        available: true,
        namespace: cwNamespace,
        instanceId: targetInstanceId,
        periodSeconds,
        startTime: startTime.toISOString(),
        endTime: endTime.toISOString(),
        cpu: {
          available: cpuPoints.length > 0,
          datapoints: cpuPoints,
          latest: cpuPoints.length > 0 ? cpuPoints[cpuPoints.length - 1].value : null,
          reason: cpuPoints.length === 0 ? 'No CPUUtilization datapoints published in selected window.' : null,
        },
        network: {
          available: networkPoints.length > 0,
          datapoints: networkPoints,
          latestInBytes: networkPoints.length > 0 ? networkPoints[networkPoints.length - 1].inBytes : null,
          latestOutBytes: networkPoints.length > 0 ? networkPoints[networkPoints.length - 1].outBytes : null,
          reason: networkPoints.length === 0 ? 'No NetworkIn/NetworkOut datapoints published in selected window.' : null,
        },
        memory: {
          available: memPoints.length > 0,
          datapoints: memPoints,
          latest: memPoints.length > 0 ? memPoints[memPoints.length - 1].value : null,
          reason: memPoints.length === 0 ? `No mem_used_percent datapoints found in namespace "${cwNamespace}".` : null,
        },
        disk: {
          available: diskAvailable,
          datapoints: diskPoints,
          latestUsedPercent: primaryDiskLatest,
          mounts,
          root: rootMount,
          appData: appDataMount,
          reason: diskReason,
        },
        alarms: alarmsState,
        fetchedAt: new Date().toISOString(),
      }

      cache.metrics.set(cacheKey, { data: result, expiresAt: nowMs + CACHE_TTL_MS })
      return result
    } catch (err) {
      const reason = isAwsPermissionError(err)
        ? 'IAM role lacks cloudwatch:GetMetricData permission.'
        : isAwsCredentialError(err)
          ? 'AWS credentials are missing, invalid, or expired.'
          : err?.message || 'Unable to retrieve CloudWatch metrics.'

      return {
        available: false,
        namespace: cwNamespace,
        instanceId: targetInstanceId,
        periodSeconds,
        startTime: startTime.toISOString(),
        endTime: endTime.toISOString(),
        errorCode: isAwsPermissionError(err) ? 'AWS_ACCESS_DENIED' : err?.name || 'CLOUDWATCH_ERROR',
        reason,
        cpu: { available: false, datapoints: [], latest: null, reason },
        network: { available: false, datapoints: [], latestInBytes: null, latestOutBytes: null, reason },
        memory: { available: false, datapoints: [], latest: null, reason },
        disk: { available: false, datapoints: [], latestUsedPercent: null, mounts: [], root: null, appData: null, reason },
        alarms: alarmsState,
        fetchedAt: new Date().toISOString(),
      }
    }
  },

  async getApplicationMonitoring() {
    const [backups, recoveryJobs] = await Promise.all([
      metadataStore.listBackups(),
      metadataStore.listRecoveryJobs(),
    ])

    const backupsSummary = {
      total: backups.length,
      completed: backups.filter((b) => b.status === 'completed').length,
      running: backups.filter((b) => b.status === 'running').length,
      failed: backups.filter((b) => b.status === 'failed').length,
      recent: backups.slice(0, 5).map((b) => ({
        id: b.id,
        name: b.name,
        status: b.status,
        storageProvider: b.storageProvider || 'local',
        createdAt: b.createdAt,
        error: b.error || null,
      })),
    }

    const recoverySummary = {
      total: recoveryJobs.length,
      completed: recoveryJobs.filter((j) => j.status === 'completed').length,
      inProgress: recoveryJobs.filter((j) => j.status === 'in-progress').length,
      partial: recoveryJobs.filter((j) => j.status === 'partial').length,
      failed: recoveryJobs.filter((j) => j.status === 'failed' || j.status === 'interrupted').length,
      recent: recoveryJobs.slice(0, 5).map((j) => ({
        id: j.id,
        backupId: j.backupId,
        backupName: j.backupName,
        status: j.status,
        startedAt: j.startedAt,
        errors: j.errors || [],
      })),
    }

    const errors = appLogBuffer.filter((l) => l.level === 'error')

    return {
      logs: appLogBuffer.slice(0, 30),
      errors: errors.slice(0, 20),
      backupsSummary,
      recoverySummary,
      fetchedAt: new Date().toISOString(),
    }
  },
}
