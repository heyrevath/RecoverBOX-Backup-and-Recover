# RecoverBOX Disaster Recovery Runbook

## 1. Purpose and Recovery Objectives

This runbook documents the verified end-to-end procedure for recovering **RecoverBOX** onto a fresh Amazon EC2 instance from an encrypted S3 backup (`AES256`, `SHA-256` verified) without modifying or endangering existing production infrastructure.

### Recovery Objectives & Observed Baselines

| Metric | Target / Definition | Observed Simulation Result (`bkp-15e4a838` → `rcv-17b81293`) |
|---|---|---|
| **RTO (Infrastructure + App Provisioning)** | EC2 launch → application healthy (`GET /api/health` 200) | **5m 37.129s** (`337.129 s`) |
| **RTO (Data + Metadata Restoration)** | Recovery API initiation → job `completed` | **0.346 s** (`346 ms`) for 2 documents (`557,633` B) + 4 metadata files |
| **RPO (Scheduled Daily Backup)** | Worst-case data loss under 02:00 IST daily timer | Up to **24 hours** |
| **RPO (Manual Snapshot Simulation)** | Time between backup creation and recovery initiation | **29m 45.321s** (documents) / **29m 45.216s** (metadata) |

---

## 2. Production Architecture and AWS Components

| Component | Production Value / Configuration | Notes |
|---|---|---|
| **AWS Region** | `ap-south-1` (Mumbai) | Single-region deployment |
| **VPC / Subnet** | `vpc-0ec33347ff11f4dd9` / `subnet-0ce3c45b83e359eb3` (`ap-south-1a`) | Auto-assign public IP enabled |
| **Production EC2** | `i-0d699a74e9c8c9c0d` (`t3.micro`, `x86_64`, Ubuntu 24.04) | **Do not modify during DR tests** |
| **AMI Baseline** | `ami-032eca770b5d15e72` (`ubuntu-noble-24.04-amd64-server`) | IMDSv2 required, hop limit `2` |
| **Root EBS** | `8 GB` `gp3` (`/dev/sda1`) | OS and Docker runtime |
| **App-Data EBS** | `vol-0012020c3b6391099` (`5 GB` `gp3`, `ext4`, `/srv/app-data`) | Bind-mounted to `/app/data`, `/app/storage/{uploads,backups,restored}` |
| **IAM Instance Profile** | `recoverbox-ec2-role` | Provides S3 + CloudWatch access via IMDSv2 |
| **S3 Backup Bucket** | `recoverbox-backups-s3` | `AES256` server-side encryption, `backups/<backupId>/` prefix |
| **Application Stack** | `recoverbox-frontend` (Nginx `:80`) + `recoverbox-backend` (Node 20 `:4000`, non-root `node` UID `1000`) | Proxies `/api/*` from Nginx to `backend:4000` |
| **Scheduled Backups** | `recoverbox-daily-backup.timer` (`02:00 Asia/Kolkata`) | Host-level `systemd` unit calling `scripts/daily-s3-backup.py` |

---

## 3. AWS Prerequisites, IAM Permissions and Region

1. **Region & CLI:** All commands target `ap-south-1`. Ensure AWS CLI v2 (`aws`) is available on `PATH` (for example, `/Users/revath/.local/bin/aws` on macOS if `~/.local/bin` is not in `PATH`).
2. **Operator AWS Profile:** Use a provisioning-capable profile (e.g., `recoverbox-sdk` with `RecoverBOX-DR-Provisioning` inline policy attached to `recoverboxlocaldev` in account `024171230032`) having:
   * `ec2:DescribeImages`, `ec2:DescribeVpcs`, `ec2:DescribeSubnets`, `ec2:DescribeInstances`, `ec2:DescribeVolumes`
   * `ec2:CreateSecurityGroup`, `ec2:AuthorizeSecurityGroupIngress`, `ec2:CreateTags`
   * `ec2:RunInstances`, `ec2:CreateVolume`, `ec2:AttachVolume`, `ec2:TerminateInstances`, `ec2:DeleteVolume`, `ec2:DeleteSecurityGroup`
   * `iam:GetInstanceProfile`, `iam:PassRole` (for `recoverbox-ec2-role`)
   * `s3:ListBucket`, `s3:GetObject` (read-only verification on `recoverbox-backups-s3`)
3. **Preflight Verification:**
   ```bash
   MY_IP="$(curl -s https://checkip.amazonaws.com)/32"
   aws sts get-caller-identity --profile recoverbox-sdk
   aws ec2 describe-images --profile recoverbox-sdk --region ap-south-1 --image-ids ami-032eca770b5d15e72
   aws iam get-instance-profile --profile recoverbox-sdk --instance-profile-name recoverbox-ec2-role
   aws ec2 describe-subnets --profile recoverbox-sdk --region ap-south-1 --subnet-ids subnet-0ce3c45b83e359eb3
   aws s3 ls --profile recoverbox-sdk s3://recoverbox-backups-s3/backups/
   ```
   **Expected result:** Caller identity returns account `024171230032`, AMI state is `available` (`x86_64`), instance profile exists, subnet is in `ap-south-1a`, and `backups/` prefixes are listed.

---

## 4. Disaster Identification and Recovery Decision

Trigger full-instance DR only when one or more of the following occur:
* Production EC2 (`i-0d699a74e9c8c9c0d`) is terminated, unreachable, or unrecoverable across status checks.
* Production root or `/srv/app-data` EBS (`vol-0012020c3b6391099`) is corrupted or lost.
* Both `GET /api/health` and host SSH/Docker recovery fail.

**Decision Rule:**
* If only a subset of files was deleted on a healthy host, use **staging recovery** (`destinationMode: "staging"`).
* If provisioning a **replacement EC2** with an empty `/srv/app-data`, use **primary recovery** (`destinationMode: "primary"`) to restore both documents and metadata snapshots (`files.json`, `backups.json`, `recovery.json`, `activity-logs.json`).

---

## 5. Fresh EC2 Provisioning Procedure

1. **Determine current operator IP:**
   ```bash
   MY_IP="$(curl -s https://checkip.amazonaws.com)/32"
   ```
2. **Create a dedicated security group** (never modify the production security group):
   ```bash
   SG_ID=$(aws ec2 create-security-group \
     --profile recoverbox-sdk --region ap-south-1 \
     --group-name recoverbox-dr-test-sg \
     --description "Temporary RecoverBOX DR SG" \
     --vpc-id vpc-0ec33347ff11f4dd9 \
     --tag-specifications 'ResourceType=security-group,Tags=[{Key=Name,Value=recoverbox-dr-test-sg},{Key=Project,Value=RecoverBOX-DR-Test},{Key=Temporary,Value=true}]' \
     --query 'GroupId' --output text)

   aws ec2 authorize-security-group-ingress \
     --profile recoverbox-sdk --region ap-south-1 --group-id "$SG_ID" \
     --ip-permissions "[
       {\"IpProtocol\":\"tcp\",\"FromPort\":22,\"ToPort\":22,\"IpRanges\":[{\"CidrIp\":\"$MY_IP\",\"Description\":\"DR SSH\"}]},
       {\"IpProtocol\":\"tcp\",\"FromPort\":80,\"ToPort\":80,\"IpRanges\":[{\"CidrIp\":\"$MY_IP\",\"Description\":\"DR HTTP\"}]}
     ]"
   ```
   **Expected result:** Dedicated SG created with ports `22` and `80` restricted to `$MY_IP`.
3. **Launch the temporary EC2 instance** with IMDSv2 required and hop limit `2` (needed for Docker containers to reach `169.254.169.254`):
   ```bash
   INSTANCE_ID=$(aws ec2 run-instances \
     --profile recoverbox-sdk --region ap-south-1 \
     --image-id ami-032eca770b5d15e72 \
     --instance-type t3.micro \
     --key-name <YOUR_EC2_KEY_NAME> \
     --subnet-id subnet-0ce3c45b83e359eb3 \
     --security-group-ids "$SG_ID" \
     --iam-instance-profile Name=recoverbox-ec2-role \
     --metadata-options "HttpTokens=required,HttpPutResponseHopLimit=2,HttpEndpoint=enabled" \
     --block-device-mappings '[{"DeviceName":"/dev/sda1","Ebs":{"VolumeSize":8,"VolumeType":"gp3","DeleteOnTermination":true}}]' \
     --tag-specifications \
       'ResourceType=instance,Tags=[{Key=Name,Value=recoverbox-dr-test},{Key=Project,Value=RecoverBOX-DR-Test},{Key=Temporary,Value=true}]' \
       'ResourceType=volume,Tags=[{Key=Name,Value=recoverbox-dr-test-root},{Key=Project,Value=RecoverBOX-DR-Test},{Key=Temporary,Value=true}]' \
     --query 'Instances[0].InstanceId' --output text)

   aws ec2 wait instance-running --profile recoverbox-sdk --region ap-south-1 --instance-ids "$INSTANCE_ID"
   ```
   **Expected result:** Instance enters `running` state with a public IP and `recoverbox-ec2-role` attached.

---

## 6. Separate EBS Creation, Attachment, Formatting and Mounting

1. **Create and attach a separate `5 GB` `gp3` volume in `ap-south-1a`:**
   ```bash
   VOL_ID=$(aws ec2 create-volume \
     --profile recoverbox-sdk --region ap-south-1 \
     --availability-zone ap-south-1a --size 5 --volume-type gp3 \
     --tag-specifications 'ResourceType=volume,Tags=[{Key=Name,Value=recoverbox-dr-test-appdata},{Key=Project,Value=RecoverBOX-DR-Test},{Key=Temporary,Value=true}]' \
     --query 'VolumeId' --output text)

   aws ec2 wait volume-available --profile recoverbox-sdk --region ap-south-1 --volume-ids "$VOL_ID"
   aws ec2 attach-volume --profile recoverbox-sdk --region ap-south-1 \
     --volume-id "$VOL_ID" --instance-id "$INSTANCE_ID" --device /dev/xvdf
   ```
2. **Format as `ext4`, mount at `/srv/app-data`, and persist in `/etc/fstab`** (run on the DR EC2 host via SSH):
   > [!WARNING]
   > Confirm the target device size is `5G` (e.g., `/dev/nvme1n1`) before running `mkfs.ext4`. Never format the `8G` root volume or any device that already contains a filesystem.
   ```bash
   DEV=$(lsblk -dpno NAME,SIZE | awk '$2=="5G" {print $1; exit}')
   [ -n "$DEV" ] || { echo "ERROR: 5G EBS device not found"; exit 1; }
   if sudo blkid "$DEV" >/dev/null 2>&1; then
     echo "ERROR: Existing filesystem detected on $DEV; aborting mkfs.ext4"
     exit 1
   fi
   sudo mkfs.ext4 -F "$DEV"
   sudo mkdir -p /srv/app-data
   UUID=$(sudo blkid -s UUID -o value "$DEV")
   grep -q "$UUID" /etc/fstab || echo "UUID=$UUID /srv/app-data ext4 defaults,nofail 0 2" | sudo tee -a /etc/fstab >/dev/null
   sudo mount -a
   sudo umount /srv/app-data && sudo mount -a
   sudo mkdir -p /srv/app-data/{uploads,backups,restored,data}
   sudo chown -R ubuntu:ubuntu /srv/app-data
   ```
   **Expected result:** `findmnt /srv/app-data` shows `ext4` (`rw,relatime`), and directories match UID `1000` (same as container `node` user).

---

## 7. Docker Installation and Application Deployment

1. **Install Docker Engine and Docker Compose plugin** on the DR EC2 host:
   ```bash
   sudo apt-get update -qq && sudo apt-get install -y -qq ca-certificates curl
   sudo install -m 0755 -d /etc/apt/keyrings
   sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
   sudo chmod a+r /etc/apt/keyrings/docker.asc
   echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
   sudo apt-get update -qq
   sudo apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
   sudo usermod -aG docker ubuntu
   sudo systemctl enable --now docker
   ```
2. **Build `linux/amd64` images locally, transfer, and load:**
   ```bash
   # On operator workstation
   docker build --platform linux/amd64 -f backend/Dockerfile -t recoverbox-backend:dr-test backend
   docker build --platform linux/amd64 --build-arg VITE_API_BASE_URL=/api -f Dockerfile -t recoverbox-frontend:dr-test .
   docker save recoverbox-backend:dr-test recoverbox-frontend:dr-test | gzip > /tmp/recoverbox-dr-images.tar.gz
   scp -i <PATH_TO_KEY_PEM> /tmp/recoverbox-dr-images.tar.gz ubuntu@<DR_PUBLIC_IP>:/tmp/

   # On DR EC2
   gunzip -c /tmp/recoverbox-dr-images.tar.gz | docker load
   rm -f /tmp/recoverbox-dr-images.tar.gz
   ```
3. **Create `/home/ubuntu/recoverbox-dr/docker-compose.dr.yml`** matching the tested DR deployment (internal backend port `4000`, host frontend port `80`, `/srv/app-data/*` bind mounts, healthchecks, `restart: unless-stopped`, and `AWS_PROFILE=` unset so IMDSv2 is used):
   ```yaml
   services:
     backend:
       image: recoverbox-backend:dr-test
       container_name: recoverbox-backend
       expose:
         - "4000"
       env_file:
         - ./backend/.env
       environment:
         - PORT=4000
         - NODE_ENV=production
         - STORAGE_MODE=local
         - UPLOAD_DIR=/app/storage/uploads
         - RECOVERY_DIR=/app/storage/uploads
         - RECOVERY_STAGING_DIR=/app/storage/restored
         - BACKUP_DIR=/app/storage/backups
         - DATA_DIR=/app/data
         - AWS_REGION=ap-south-1
         - AWS_S3_BUCKET=recoverbox-backups-s3
         - AWS_BACKUP_ENABLED=true
         - AWS_CW_NAMESPACE=RecoverBox
         - AWS_PROFILE=
       volumes:
         - /srv/app-data/uploads:/app/storage/uploads
         - /srv/app-data/backups:/app/storage/backups
         - /srv/app-data/restored:/app/storage/restored
         - /srv/app-data/data:/app/data
       networks:
         - recoverbox-net
       healthcheck:
         test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:4000/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
         interval: 30s
         timeout: 5s
         retries: 3
         start_period: 10s
       mem_limit: 384m
       logging:
         driver: "json-file"
         options:
           max-size: "10m"
           max-file: "3"
       restart: unless-stopped

     frontend:
       image: recoverbox-frontend:dr-test
       container_name: recoverbox-frontend
       ports:
         - "80:80"
       depends_on:
         backend:
           condition: service_healthy
       networks:
         - recoverbox-net
       healthcheck:
         test: ["CMD", "wget", "-q", "--spider", "http://127.0.0.1/"]
         interval: 30s
         timeout: 5s
         retries: 3
         start_period: 5s
       mem_limit: 128m
       logging:
         driver: "json-file"
         options:
           max-size: "10m"
           max-file: "3"
       restart: unless-stopped

   networks:
     recoverbox-net:
       driver: bridge
   ```
   Start the DR stack:
   ```bash
   cd /home/ubuntu/recoverbox-dr
   docker compose -f docker-compose.dr.yml up -d
   docker compose -f docker-compose.dr.yml ps
   ```
   **Expected result:** Both `recoverbox-backend` and `recoverbox-frontend` report `Up (healthy)`.

---

## 8. Environment Configuration

Create `/home/ubuntu/recoverbox-dr/backend/.env` with `chmod 600`. **Generate a fresh DR token; never copy production secrets or configure static AWS keys.**

```dotenv
PORT=4000
NODE_ENV=production
CORS_ORIGIN=http://<DR_PUBLIC_IP>,http://localhost,http://127.0.0.1
STORAGE_MODE=local
UPLOAD_DIR=/app/storage/uploads
RECOVERY_DIR=/app/storage/uploads
RECOVERY_STAGING_DIR=/app/storage/restored
BACKUP_DIR=/app/storage/backups
DATA_DIR=/app/data
AWS_REGION=ap-south-1
AWS_S3_BUCKET=recoverbox-backups-s3
AWS_BACKUP_ENABLED=true
AWS_CW_NAMESPACE=RecoverBox
AUTH_ENABLED=true
API_AUTH_TOKEN=<GENERATED_VIA_openssl_rand_-hex_32>
```

> [!IMPORTANT]
> Do not install or enable `recoverbox-daily-backup.timer` on a temporary DR instance, to avoid duplicate scheduled S3 backups colliding with production.

All protected `/api/*` endpoints require `Authorization: Bearer $DR_TOKEN` (only `/api/health` is public). Load `API_AUTH_TOKEN` into `$DR_TOKEN` on the DR host without printing it:
```bash
DR_TOKEN=$(grep '^API_AUTH_TOKEN=' /home/ubuntu/recoverbox-dr/backend/.env | cut -d= -f2-)
```

---

## 9. S3 Backup Discovery and Selection

> [!CAUTION]
> **Do not call `POST /api/backups/:id/verify` before primary recovery on a fresh instance.** `POST /api/backups/:id/verify` writes the backup into `backups.json` and `activity-logs.json`, which causes `restoreMetadataSnapshotIfFresh()` to treat the instance as non-fresh and skip metadata restoration.

1. **Discover available S3 backups** (read-only):
   ```bash
   curl -sS -H "Authorization: Bearer $DR_TOKEN" http://127.0.0.1/api/recovery/backups
   ```
2. **Preview target backup** (`bkp-15e4a838`) and validate its manifest:
   ```bash
   curl -sS -H "Authorization: Bearer $DR_TOKEN" \
     "http://127.0.0.1/api/recovery/bkp-15e4a838/preview?destinationMode=primary"
   ```
   **Expected result:** Manifest `AES256` + `SHA-256` validation passes, `fileCount` matches expected count (`2`), `sufficientDiskSpace: true`, and `conflictCount: 0`.

---

## 10. Document and Metadata Restoration Through the RecoverBOX API

1. **Confirm pre-restore fresh state** (all protected `/api/*` endpoints require `Authorization: Bearer $DR_TOKEN`):
   ```bash
   curl -sS -H "Authorization: Bearer $DR_TOKEN" http://127.0.0.1/api/files
   curl -sS -H "Authorization: Bearer $DR_TOKEN" http://127.0.0.1/api/backups
   curl -sS -H "Authorization: Bearer $DR_TOKEN" http://127.0.0.1/api/recovery/history
   curl -sS -H "Authorization: Bearer $DR_TOKEN" http://127.0.0.1/api/logs
   ls -la /srv/app-data/uploads
   ```
   All four endpoints must return `0` items, and `/srv/app-data/uploads` must be empty.
2. **Initiate primary recovery** (`destinationMode: "primary"`, `allowUnverified: true` since `backups.json` is empty on a fresh host; `executeRestore` still verifies manifest and every object's `AES256`, size, and `SHA-256`):
   ```bash
   curl -sS -X POST http://127.0.0.1/api/recovery/bkp-15e4a838/restore \
     -H "Authorization: Bearer $DR_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"destinationMode":"primary","allowUnverified":true}'
   ```
   **Expected result:** Returns `HTTP 202` with a `job.id` (e.g., `rcv-17b81293`).
3. **Poll until terminal status:**
   ```bash
   curl -sS -H "Authorization: Bearer $DR_TOKEN" \
     http://127.0.0.1/api/recovery/history/<RECOVERY_ID>
   ```
   **Expected result:** `job.status` transitions to `completed`, `postRestoreVerification.verified` is `true`, and `metadataRestored.restored` is `true` (`backups.json`, `recovery.json`, `activity-logs.json` restored; `files.json` populated with restored document indexes).

---

## 11. Recovery Verification

Verify all of the following on the DR host after `job.status == "completed"`:

1. **Health & EBS & S3:** `curl -sS http://127.0.0.1/api/health` returns `HTTP 200`, `status: "ok"`, `storage.ebs.mounted: true`, `storage.writable: true`, `aws.s3Accessible: true`, and expected `stats.fileCount` (`2`) and `stats.backupCount` (`4`).
2. **Container Health:** `docker compose -f docker-compose.dr.yml ps` shows both containers `Up (healthy)`.
3. **Documents & SHA-256:** `GET /api/files` lists `2` files (`557,633` bytes total), and `sha256sum /srv/app-data/uploads/*` matches `job.restoredFiles[*].sha256`.
4. **Metadata Stores:** `GET /api/backups`, `GET /api/recovery/history`, and `GET /api/logs` return readable records without duplicates, and the active recovery job (`rcv-17b81293`) is preserved in `recovery.json`.

---

## 12. CloudWatch Monitoring Checks

Verify monitoring endpoints through the DR API:
```bash
curl -sS -H "Authorization: Bearer $DR_TOKEN" http://127.0.0.1/api/monitoring/metrics
curl -sS -H "Authorization: Bearer $DR_TOKEN" http://127.0.0.1/api/monitoring/overview
```
**Expected result:** Both endpoints return `HTTP 200`. (`/api/monitoring/metrics` returns `available: true` with EC2/CloudWatch metric structures; `/api/monitoring/overview` returns `ec2`, `metrics`, and `application` summaries.)

---

## 13. RTO/RPO Definitions and Current Experimental Measurements

### Simulation Reference (`i-016719bf2c61951b9`, `bkp-15e4a838` → `rcv-17b81293`, `Asia/Kolkata`)

| Measurement | Formula / Scope | Measured Value |
|---|---|---|
| **Infrastructure + App Provisioning** | `EC2 LaunchTime` (`13:33:54.000`) → Phase 2 `/api/health` 200 (`13:39:31.129`) | **5m 37.129s** (`337.129 s`) |
| **Data + Metadata Restoration** | `rcv-17b81293.startedAt` (`13:42:10.597`) → `completedAt` (`13:42:10.943`) | **0.346 s** (`346 ms`) |
| **Document Phase (Host `stat`)** | `startedAt` (`13:42:10.597`) → `files.json` mtime (`13:42:10.817`) | **0.220 s** (`220 ms`) |
| **Metadata Phase** | `verifiedAt` (`13:42:10.825`) → `completedAt` (`13:42:10.943`) | **0.118 s** (`118 ms`) |
| **Wall-Clock End-to-End (Gated)** | `EC2 LaunchTime` → `rcv-17b81293.completedAt` (includes `2m 39.468s` operator pause) | **8m 16.943s** (`496.943 s`) |
| **Document RPO** | `rcv-17b81293.startedAt` − `manifest.createdAt` (`13:12:25.276`) | **29m 45.321s** (`1,785.321 s`) |
| **Metadata RPO** | `rcv-17b81293.startedAt` − `manifest.metadata.snapshotTimestamp` (`13:12:25.381`) | **29m 45.216s** (`1,785.216 s`) |

### Measurement Limitations & Timing Instrumentation Status
* `cloudtrail:LookupEvents` was denied (`AccessDeniedException`), and `ec2:DescribeInstances` does not retain the exact `instance-running` timestamp.
* `validateManifestForRecovery()` ran before `startedAt` was recorded, so manifest validation time was not included in the `0.346 s` job duration.
* **Updated timing instrumentation:** Per-phase monotonic timing (`performance.now()`) and structured stdout phase logs (`manifestValidation`, `documentDownload`, `documentWrite`, `postRestoreVerification`, `metadataDownload`, `metadataRestore`, `overall`) are now implemented locally in [recoveryService.js](file:///Users/revath/.gemini/antigravity/scratch/recoverbox/backend/src/services/recoveryService.js) and verified across **33/33** backend unit tests, **but have not yet been deployed and validated on the DR instance**.

---

## 14. Troubleshooting and Common Failure Scenarios

| Symptom | Root Cause | Resolution |
|---|---|---|
| `metadataRestored.restored: false` (`not_fresh_instance`) | `files.json`, `backups.json`, `activity-logs.json`, `recovery.json` (other jobs), or `UPLOAD_DIR` was non-empty (e.g., `POST /api/backups/:id/verify` was called first) | On a DR test host, reset `/srv/app-data/uploads/*` and `/srv/app-data/data/*.json` to `[]` only on the temporary DR instance; never call `/verify` before `/restore`. |
| `aws: Your session has expired` | Local `aws login` session timed out | Reauthenticate locally via `aws login` before running EC2 provisioning commands. |
| `UnauthorizedOperation` on `ec2:*` / `iam:PassRole` | Provisioning policy missing on operator role | Attach/verify `RecoverBOX-DR-Provisioning` policy on the operator role (`recoverboxlocaldev`). |
| IMDSv2 / S3 credentials error inside container | `HttpPutResponseHopLimit` set to `1` instead of `2`, or `AWS_PROFILE` set in `.env` | Ensure EC2 metadata options use `HttpPutResponseHopLimit=2` and `.env` leaves `AWS_PROFILE` empty. |
| SSH/HTTP connection timed out | Operator public IP changed | Update only the temporary DR security group (`$SG_ID`; e.g., `sg-0424dfab681137494` in the completed drill) ingress rule to the new `/32` IP. |

---

## 15. Production Protection and Recovery Safety Precautions

* **Never** modify, stop, or terminate production EC2 (`i-0d699a74e9c8c9c0d`), production EBS (`vol-0012020c3b6391099`), production `.env`, or the production `recoverbox-daily-backup.timer`.
* **Never** delete or overwrite S3 objects in `recoverbox-backups-s3`.
* **Never** run `restoreMetadataSnapshotIfFresh` on a live production instance with existing data (enforced in code by 5-point fresh-instance checks in [metadataStore.js](file:///Users/revath/.gemini/antigravity/scratch/recoverbox/backend/src/services/metadataStore.js)).
* **Always** use a separate security group (`recoverbox-dr-test-sg`) and a freshly generated `API_AUTH_TOKEN` for DR exercises.

---

## 16. Temporary DR Infrastructure Cleanup Procedure

> [!CAUTION]
> Double-check all resource IDs and `Project=RecoverBOX-DR-Test` / `Temporary=true` tags before terminating or deleting anything. **Never** target production EC2 (`i-0d699a74e9c8c9c0d`) or production EBS (`vol-0012020c3b6391099`).
>
> For future drills, use the `$INSTANCE_ID`, `$VOL_ID`, and `$SG_ID` variables captured in Sections 5 and 6. (Completed drill reference IDs: EC2 `i-016719bf2c61951b9`, EBS `vol-04a706a44cbc4f08d`, SG `sg-0424dfab681137494`.)

1. **Verify target tags before deletion:**
   ```bash
   [ "$INSTANCE_ID" != "i-0d699a74e9c8c9c0d" ] || { echo "ABORT: production EC2 ID"; exit 1; }
   [ "$VOL_ID" != "vol-0012020c3b6391099" ] || { echo "ABORT: production EBS ID"; exit 1; }
   ```
2. **Terminate temporary DR EC2 (`$INSTANCE_ID`):**
   ```bash
   aws ec2 terminate-instances --profile recoverbox-sdk --region ap-south-1 --instance-ids "$INSTANCE_ID"
   aws ec2 wait instance-terminated --profile recoverbox-sdk --region ap-south-1 --instance-ids "$INSTANCE_ID"
   ```
3. **Delete temporary 5 GB app-data EBS (`$VOL_ID`):**
   ```bash
   aws ec2 wait volume-available --profile recoverbox-sdk --region ap-south-1 --volume-ids "$VOL_ID"
   aws ec2 delete-volume --profile recoverbox-sdk --region ap-south-1 --volume-id "$VOL_ID"
   ```
4. **Delete temporary security group (`$SG_ID`):**
   ```bash
   aws ec2 delete-security-group --profile recoverbox-sdk --region ap-south-1 --group-id "$SG_ID"
   ```
   **Expected result:** All temporary DR resources (`RecoverBOX-DR-Test`) are removed and ongoing DR charges stop.

---

## 17. Automation with Terraform, GitHub Actions and GHCR

> [!NOTE]
> Terraform DR provisioning (`infra/dr/`), GitHub Actions GHCR publishing (`.github/workflows/publish-dr-images.yml`), parameterized `docker-compose.dr.yml`, and `scripts/deploy-dr.sh` are implemented in the repository.
>
> **Validation Status:**
> 1. `.github/workflows/publish-dr-images.yml` succeeded for commit `b15fd23`, publishing `linux/amd64` images tagged `sha-b15fd23` and `main` to GHCR.
> 2. `scripts/deploy-dr.sh` has been validated in `DR_DEPLOY_MODE=bootstrap-test` against isolated bootstrap-test infrastructure.
> 3. For production-style DR deployments, prefer explicit immutable image tags (`IMAGE_TAG=sha-<commit>`) rather than mutable `main`.

1. **Terraform (`infra/dr/`):**
   * References existing VPC/subnet/IAM profile via `data` sources, provisions the dedicated `/32` SG, `t3.micro` EC2 (IMDSv2, hop limit `2`), and `5 GB` `gp3` EBS volume, and runs `cloud-init/bootstrap.sh.tftpl` to format/mount `/srv/app-data` and install Docker.
2. **GitHub Actions + GHCR (`.github/workflows/publish-dr-images.yml`):**
   * Runs backend tests (`node --test backend/tests/*.test.js`) and frontend build (`npm run build`), then pushes versioned `linux/amd64` images (`sha-<short_sha>`, `main`, and optional custom `image_tag`) to `ghcr.io/heyrevath/recoverbox-backend` and `ghcr.io/heyrevath/recoverbox-frontend` using `GITHUB_TOKEN` (`packages: write`).
3. **Automated DR Deployment (`scripts/deploy-dr.sh`):**
   * Resolves `instance_id` from `terraform -chdir=infra/dr output -raw instance_id`, refuses to target protected instances (`i-0d699a74e9c8c9c0d`, `i-016719bf2c61951b9`, and `i-079390a922985497a` in `bootstrap-test` mode), verifies `/srv/app-data` mount/writability, tags running containers as `:rollback-previous`, preserves any existing `.env` (or generates a fresh `API_AUTH_TOKEN`), runs `docker compose -f docker-compose.dr.yml pull && up -d`, and fails non-zero if health checks or smoke tests fail:
     ```bash
     IMAGE_TAG=sha-<commit> ./scripts/deploy-dr.sh
     ```
4. **Manual Deployment & Rollback Procedure:**
   * **Manual deployment** of an explicit GHCR tag on the target host (preserving `backend/.env` and `/srv/app-data`):
     ```bash
     cd /home/ubuntu/recoverbox-dr
     RECOVERBOX_BACKEND_IMAGE=ghcr.io/heyrevath/recoverbox-backend:sha-<commit> \
     RECOVERBOX_FRONTEND_IMAGE=ghcr.io/heyrevath/recoverbox-frontend:sha-<commit> \
       docker compose -f docker-compose.dr.yml up -d
     ```
   * **Rollback** to a prior `sha-<previous>` tag or the locally preserved `:rollback-previous` tag without modifying `backend/.env`, EBS mounts, or S3 backups:
     ```bash
     cd /home/ubuntu/recoverbox-dr
     RECOVERBOX_BACKEND_IMAGE=recoverbox-backend:rollback-previous \
     RECOVERBOX_FRONTEND_IMAGE=recoverbox-frontend:rollback-previous \
       docker compose -f docker-compose.dr.yml up -d --no-deps backend frontend
     ```
