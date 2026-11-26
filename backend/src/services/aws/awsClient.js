import { S3Client } from '@aws-sdk/client-s3'
import { EC2Client } from '@aws-sdk/client-ec2'
import { CloudWatchClient } from '@aws-sdk/client-cloudwatch'
import { config } from '../../config/env.js'

let cachedS3Client = null

/**
 * Modular AWS SDK v3 client factory.
 * Uses the default AWS SDK credential provider chain (EC2 IAM Role, env vars, shared config).
 * Never hardcode credentials in application code.
 */
export function getS3Client() {
  if (!cachedS3Client) {
    cachedS3Client = new S3Client({ region: config.aws.region })
  }
  return cachedS3Client
}

export function createS3Client() {
  return getS3Client()
}

export function createEC2Client() {
  return new EC2Client({ region: config.aws.region })
}

export function createCloudWatchClient() {
  return new CloudWatchClient({ region: config.aws.region })
}
