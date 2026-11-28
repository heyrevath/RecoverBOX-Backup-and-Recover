#!/usr/bin/env bash
set -euo pipefail

# Automated RecoverBOX DR deployment script.
# Pulls versioned linux/amd64 GHCR images onto a Terraform-provisioned DR EC2 host,
# preserves existing .env, and verifies health, EBS mount, S3 access, and monitoring.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DR_DEPLOY_MODE="${DR_DEPLOY_MODE:-dr}"
EXPECTED_BOOTSTRAP_INSTANCE_ID="${EXPECTED_BOOTSTRAP_INSTANCE_ID:-}"
if [ "$DR_DEPLOY_MODE" = "dr" ]; then
  TF_DIR="${TF_DIR:-$REPO_ROOT/infra/dr}"
  EXPECTED_PROJECT_TAG="RecoverBOX-DR-Test"
elif [ "$DR_DEPLOY_MODE" = "bootstrap-test" ]; then
  [ -n "$EXPECTED_BOOTSTRAP_INSTANCE_ID" ] || {
    echo "ABORT: DR_DEPLOY_MODE=bootstrap-test requires EXPECTED_BOOTSTRAP_INSTANCE_ID" >&2
    exit 1
  }
  TF_DIR="$REPO_ROOT/infra/dr-bootstrap-test"
  EXPECTED_PROJECT_TAG="RecoverBOX-Bootstrap-Validation"
else
  echo "ABORT: Invalid DR_DEPLOY_MODE '$DR_DEPLOY_MODE' (expected 'dr' or 'bootstrap-test')" >&2
  exit 1
fi
COMPOSE_FILE="${COMPOSE_FILE:-$REPO_ROOT/docker-compose.dr.yml}"

IMAGE_TAG="${IMAGE_TAG:-main}"
BACKEND_IMAGE="${RECOVERBOX_BACKEND_IMAGE:-ghcr.io/heyrevath/recoverbox-backend:${IMAGE_TAG}}"
FRONTEND_IMAGE="${RECOVERBOX_FRONTEND_IMAGE:-ghcr.io/heyrevath/recoverbox-frontend:${IMAGE_TAG}}"

if [ "$IMAGE_TAG" = "main" ] && [ -z "${RECOVERBOX_BACKEND_IMAGE:-}" ] && [ -z "${RECOVERBOX_FRONTEND_IMAGE:-}" ]; then
  echo "[DR Deploy] WARNING: IMAGE_TAG defaulted to mutable 'main'. Prefer an explicit immutable tag such as IMAGE_TAG=sha-<commit>." >&2
fi

if [[ ! "$IMAGE_TAG" =~ ^[a-zA-Z0-9._-]+$ ]]; then
  echo "ABORT: Invalid IMAGE_TAG '$IMAGE_TAG'" >&2
  exit 1
fi
if [[ ! "$BACKEND_IMAGE" =~ ^ghcr\.io/heyrevath/recoverbox-backend(:[a-zA-Z0-9._-]+|@sha256:[a-f0-9]{64})$ ]]; then
  echo "ABORT: Invalid backend image '$BACKEND_IMAGE'" >&2
  exit 1
fi
if [[ ! "$FRONTEND_IMAGE" =~ ^ghcr\.io/heyrevath/recoverbox-frontend(:[a-zA-Z0-9._-]+|@sha256:[a-f0-9]{64})$ ]]; then
  echo "ABORT: Invalid frontend image '$FRONTEND_IMAGE'" >&2
  exit 1
fi

AWS_REGION="${AWS_REGION:-ap-south-1}"
if [ "$AWS_REGION" != "ap-south-1" ]; then
  echo "ABORT: AWS_REGION must be ap-south-1 (got '$AWS_REGION')" >&2
  exit 1
fi
if [ -z "${AWS_PROFILE+x}" ]; then
  if [ "${GITHUB_ACTIONS:-false}" = "true" ] || [ -n "${AWS_SESSION_TOKEN:-}" ]; then
    AWS_PROFILE=""
  else
    AWS_PROFILE="recoverbox-sdk"
  fi
fi
AWS_PROFILE_ARGS=()
if [ -n "$AWS_PROFILE" ]; then
  AWS_PROFILE_ARGS=(--profile "$AWS_PROFILE")
else
  unset AWS_PROFILE
fi
AWS_S3_BUCKET="${AWS_S3_BUCKET:-recoverbox-backups-s3}"

# Resolve trusted AWS CLI binary (ignore any caller-supplied AWS_BIN)
AWS_BIN="$(command -v aws || true)"
if [ -z "$AWS_BIN" ] && [ -x "$HOME/.local/bin/aws" ]; then
  AWS_BIN="$HOME/.local/bin/aws"
fi
if [ -z "$AWS_BIN" ] || [ ! -x "$AWS_BIN" ]; then
  echo "ERROR: AWS CLI not found or not executable – cannot validate identity" >&2
  exit 1
fi

# 0. Validate AWS identity (account & assumed role) before any remote action
IDENTITY=$("$AWS_BIN" sts get-caller-identity \
  "${AWS_PROFILE_ARGS[@]}" \
  --region "$AWS_REGION" \
  --output json)
ACCOUNT_ID=$(echo "$IDENTITY" | python3 -c "import sys,json; print(json.load(sys.stdin)['Account'])")
ARN=$(echo "$IDENTITY" | python3 -c "import sys,json; print(json.load(sys.stdin)['Arn'])")
if [ "$ACCOUNT_ID" != "024171230032" ]; then
  echo "ABORT: AWS account $ACCOUNT_ID does not match expected 024171230032" >&2
  exit 1
fi
if [[ "$ARN" != *"assumed-role/recoverboxlocaldev/"* ]] && [[ "$ARN" != *"assumed-role/recoverbox-github-deploy/"* ]]; then
  echo "ABORT: AWS caller ARN $ARN is not an authorized deployment role" >&2
  exit 1
fi

SSH_USER="${SSH_USER:-ubuntu}"
SSH_KEY="${SSH_KEY:-$HOME/Downloads/recoverbox-key.pem}"
REMOTE_DIR="${REMOTE_DIR:-/home/ubuntu/recoverbox-dr}"

GHCR_USER="${GHCR_USER:-heyrevath}"
if [[ ! "$GHCR_USER" =~ ^[a-zA-Z0-9-]+$ ]]; then
  echo "ABORT: Invalid GHCR_USER '$GHCR_USER'" >&2
  exit 1
fi
GHCR_READ_TOKEN="${GHCR_READ_TOKEN:-}"

[ -f "$COMPOSE_FILE" ] || { echo "ERROR: Missing $COMPOSE_FILE" >&2; exit 1; }
[ -f "$SSH_KEY" ] || { echo "ERROR: Missing SSH key $SSH_KEY" >&2; exit 1; }

# Resolve target EC2 instance ID (prefer explicit EXPECTED_BOOTSTRAP_INSTANCE_ID in CI/bootstrap-test;
# cross-check local Terraform state when present without requiring it on CI runners)
if [ "$DR_DEPLOY_MODE" = "bootstrap-test" ]; then
  INSTANCE_ID="$EXPECTED_BOOTSTRAP_INSTANCE_ID"
  if [ -f "$TF_DIR/terraform.tfstate" ] && command -v terraform >/dev/null 2>&1; then
    TF_INSTANCE_ID="$(terraform -chdir="$TF_DIR" output -raw instance_id 2>/dev/null || true)"
    if [ -n "$TF_INSTANCE_ID" ] && [ "$TF_INSTANCE_ID" != "$INSTANCE_ID" ]; then
      echo "ABORT: Terraform instance_id '$TF_INSTANCE_ID' != EXPECTED_BOOTSTRAP_INSTANCE_ID '$INSTANCE_ID'" >&2
      exit 1
    fi
  fi
else
  INSTANCE_ID="$(terraform -chdir="$TF_DIR" output -raw instance_id)"
fi

if [[ ! "$INSTANCE_ID" =~ ^i-[a-f0-9]{8,17}$ ]]; then
  echo "ABORT: Invalid or missing target instance ID '$INSTANCE_ID'" >&2
  exit 1
fi
[ "$INSTANCE_ID" != "i-0d699a74e9c8c9c0d" ] || { echo "ABORT: Refusing to target production EC2" >&2; exit 1; }
[ "$INSTANCE_ID" != "i-016719bf2c61951b9" ] || { echo "ABORT: Refusing to target first manual DR instance" >&2; exit 1; }
if [ "$DR_DEPLOY_MODE" = "bootstrap-test" ]; then
  [ "$INSTANCE_ID" != "i-079390a922985497a" ] || { echo "ABORT: Refusing to target primary DR instance in bootstrap-test mode" >&2; exit 1; }
fi

# Verify EC2 instance details: running, region ap-south-1, project tags, exact IAM role
INSTANCE_JSON=$("$AWS_BIN" ec2 describe-instances \
  "${AWS_PROFILE_ARGS[@]}" \
  --region "$AWS_REGION" \
  --instance-ids "$INSTANCE_ID" \
  --output json)

PUBLIC_IP=$(INSTANCE_JSON="$INSTANCE_JSON" python3 - "$INSTANCE_ID" "$EXPECTED_PROJECT_TAG" <<'PYEOF'
import os, sys, json

instance_id = sys.argv[1]
expected_project_tag = sys.argv[2]
try:
    data = json.loads(os.environ["INSTANCE_JSON"])
    reservations = data.get("Reservations") or []
    if not reservations or not reservations[0].get("Instances"):
        raise ValueError(f"Instance {instance_id} not found in DescribeInstances response")
    inst = reservations[0]["Instances"][0]
except Exception as e:
    print(f"ABORT: Malformed or empty DescribeInstances response: {e}", file=sys.stderr)
    sys.exit(1)

state = inst.get("State", {}).get("Name", "")
if state != "running":
    print(f"ABORT: Instance {instance_id} state is '{state}' (expected running)", file=sys.stderr)
    sys.exit(1)

az = inst.get("Placement", {}).get("AvailabilityZone", "")
if not az.startswith("ap-south-1"):
    print(f"ABORT: Instance {instance_id} AZ '{az}' is not in ap-south-1", file=sys.stderr)
    sys.exit(1)

expected_profile = "arn:aws:iam::024171230032:instance-profile/recoverbox-ec2-role"
profile_arn = inst.get("IamInstanceProfile", {}).get("Arn", "")
if profile_arn != expected_profile:
    print(f"ABORT: Instance {instance_id} IAM profile '{profile_arn}' != '{expected_profile}'", file=sys.stderr)
    sys.exit(1)

tags = {t["Key"]: t["Value"] for t in inst.get("Tags", [])}
if not (tags.get("Project") == expected_project_tag and tags.get("ManagedBy") == "Terraform" and tags.get("Temporary") == "true"):
    print(f"ABORT: Instance {instance_id} tags do not match Terraform project tags: {tags}", file=sys.stderr)
    sys.exit(1)

pub_ip = inst.get("PublicIpAddress", "")
if not pub_ip or pub_ip == "None":
    print(f"ERROR: Could not resolve public IP for instance {instance_id}", file=sys.stderr)
    sys.exit(1)

print(pub_ip)
PYEOF
)

SSH_OPTS=(-i "$SSH_KEY" -o ConnectTimeout=15 -o StrictHostKeyChecking=accept-new)
echo "[DR Deploy] Target instance=$INSTANCE_ID public_ip=$PUBLIC_IP tag=$IMAGE_TAG"

# 1. Pre-flight check on DR EC2: EBS mount, block device, filesystem, writability, Docker
ssh "${SSH_OPTS[@]}" "${SSH_USER}@${PUBLIC_IP}" bash -s <<'EOF'
set -euo pipefail
MOUNT_INFO=$(findmnt -no SOURCE,FSTYPE /srv/app-data || true)
[ -n "$MOUNT_INFO" ] || { echo "ERROR: /srv/app-data is not a mounted filesystem" >&2; exit 1; }
SRC=$(echo "$MOUNT_INFO" | awk '{print $1}')
FSTYPE=$(echo "$MOUNT_INFO" | awk '{print $2}')
[ "$FSTYPE" = "ext4" ] || { echo "ERROR: /srv/app-data filesystem is '$FSTYPE' (expected ext4)" >&2; exit 1; }
[ -b "$SRC" ] || { echo "ERROR: Mount source '$SRC' is not a block device" >&2; exit 1; }
# Verify the block device is an Amazon EBS NVMe volume (nvmeXnY) and not root disk
ROOT_DEV=$(findmnt -no SOURCE /)
ROOT_PK=$(lsblk -no PKNAME "$ROOT_DEV" 2>/dev/null || true)
ROOT_DISK="${ROOT_PK:+/dev/$ROOT_PK}"
[ "$SRC" != "$ROOT_DEV" ] && [ "$SRC" != "$ROOT_DISK" ] || { echo "ERROR: /srv/app-data is mounted on the root device '$ROOT_DEV'" >&2; exit 1; }
DEV_TYPE=$(lsblk -no TYPE "$SRC" 2>/dev/null | head -n1 | tr -d '[:space:]')
[ "$DEV_TYPE" = "disk" ] || { echo "ERROR: Mount source '$SRC' has type '$DEV_TYPE' (expected disk)" >&2; exit 1; }
MODEL=$(lsblk -no MODEL "$SRC" 2>/dev/null | head -n1 | tr -d '[:space:]')
if [[ "$MODEL" != *"AmazonElasticBlockStore"* ]] || [[ "$SRC" != /dev/nvme* ]]; then
  echo "ERROR: Device '$SRC' (model '$MODEL') is not an Amazon EBS NVMe volume" >&2
  exit 1
fi
for d in uploads backups restored data; do
  [ -d "/srv/app-data/$d" ] && [ -w "/srv/app-data/$d" ] || {
    echo "ERROR: /srv/app-data/$d missing or not writable" >&2
    exit 1
  }
done
command -v docker >/dev/null 2>&1 || { echo "ERROR: Docker not installed" >&2; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "ERROR: Docker Compose plugin not installed" >&2; exit 1; }
mkdir -p /home/ubuntu/recoverbox-dr/backend
EOF

# 2. Transfer Compose file
scp "${SSH_OPTS[@]}" "$COMPOSE_FILE" "${SSH_USER}@${PUBLIC_IP}:${REMOTE_DIR}/docker-compose.dr.yml" >/dev/null

# 3. Create DR .env ONLY if it does not already exist (never overwrite or print secrets)
ssh "${SSH_OPTS[@]}" "${SSH_USER}@${PUBLIC_IP}" bash -s -- "$PUBLIC_IP" "$AWS_REGION" "$AWS_S3_BUCKET" <<'EOF'
set -euo pipefail
DR_IP="$1"
REGION="$2"
BUCKET="$3"
ENV_FILE="/home/ubuntu/recoverbox-dr/backend/.env"

if [ ! -f "$ENV_FILE" ]; then
  DR_TOKEN=$(openssl rand -hex 32)
  umask 077
  cat > "$ENV_FILE" <<ENV
PORT=4000
NODE_ENV=production
CORS_ORIGIN=http://${DR_IP},http://localhost,http://127.0.0.1
STORAGE_MODE=local
UPLOAD_DIR=/app/storage/uploads
RECOVERY_DIR=/app/storage/uploads
RECOVERY_STAGING_DIR=/app/storage/restored
BACKUP_DIR=/app/storage/backups
DATA_DIR=/app/data
AWS_REGION=${REGION}
AWS_S3_BUCKET=${BUCKET}
AWS_BACKUP_ENABLED=true
AWS_CW_NAMESPACE=RecoverBox
AUTH_ENABLED=true
API_AUTH_TOKEN=${DR_TOKEN}
ENV
  chmod 600 "$ENV_FILE"
  echo "[DR Deploy] Created new DR .env (mode 600)"
else
  python3 - "$ENV_FILE" "$DR_IP" <<'PYEOF'
import sys
from pathlib import Path

env_path = Path(sys.argv[1])
dr_ip = sys.argv[2]
expected_origin = f"http://{dr_ip}"
lines = env_path.read_text().splitlines()
updated = False
found_cors = False
new_lines = []
for line in lines:
    if line.startswith("CORS_ORIGIN="):
        found_cors = True
        origins = [o.strip() for o in line.split("=", 1)[1].split(",") if o.strip()]
        if expected_origin not in origins:
            origins.insert(0, expected_origin)
            line = "CORS_ORIGIN=" + ",".join(origins)
            updated = True
    new_lines.append(line)
if not found_cors:
    new_lines.append(f"CORS_ORIGIN={expected_origin},http://localhost,http://127.0.0.1")
    updated = True
if updated:
    env_path.write_text("\n".join(new_lines) + "\n")
    env_path.chmod(0o600)
    print("[DR Deploy] Preserved existing DR .env (updated CORS_ORIGIN for current IP)")
else:
    print("[DR Deploy] Preserved existing DR .env")
PYEOF
fi
EOF

# 4. Ephemeral GHCR login (only when GHCR_READ_TOKEN is provided), pull, and start
cleanup_ghcr_login() {
  if [ -n "$GHCR_READ_TOKEN" ]; then
    ssh "${SSH_OPTS[@]}" "${SSH_USER}@${PUBLIC_IP}" "docker logout ghcr.io >/dev/null 2>&1 || true"
  fi
}
trap cleanup_ghcr_login EXIT

if [ -n "$GHCR_READ_TOKEN" ]; then
  printf '%s' "$GHCR_READ_TOKEN" | ssh "${SSH_OPTS[@]}" "${SSH_USER}@${PUBLIC_IP}" \
    sh -c 'docker login ghcr.io -u "$1" --password-stdin >/dev/null' _ "$GHCR_USER"
fi

ssh "${SSH_OPTS[@]}" "${SSH_USER}@${PUBLIC_IP}" bash -s -- "$BACKEND_IMAGE" "$FRONTEND_IMAGE" "$AWS_REGION" "$AWS_S3_BUCKET" <<'EOF'
set -euo pipefail
export RECOVERBOX_BACKEND_IMAGE="$1"
export RECOVERBOX_FRONTEND_IMAGE="$2"
export AWS_REGION="$3"
export AWS_S3_BUCKET="$4"

cd /home/ubuntu/recoverbox-dr

# Record currently deployed immutable image references and preserve rollback tags
PREV_BACKEND_REF=$(docker inspect --format '{{index .RepoDigests 0}}' recoverbox-backend 2>/dev/null || docker inspect --format '{{.Config.Image}}' recoverbox-backend 2>/dev/null || true)
PREV_FRONTEND_REF=$(docker inspect --format '{{index .RepoDigests 0}}' recoverbox-frontend 2>/dev/null || docker inspect --format '{{.Config.Image}}' recoverbox-frontend 2>/dev/null || true)
PREV_BACKEND_ID=$(docker inspect --format '{{.Image}}' recoverbox-backend 2>/dev/null || true)
PREV_FRONTEND_ID=$(docker inspect --format '{{.Image}}' recoverbox-frontend 2>/dev/null || true)
echo "[DR Deploy] Previous backend=${PREV_BACKEND_REF:-none} (${PREV_BACKEND_ID:-none})"
echo "[DR Deploy] Previous frontend=${PREV_FRONTEND_REF:-none} (${PREV_FRONTEND_ID:-none})"

HAS_ROLLBACK_BACKEND=false
HAS_ROLLBACK_FRONTEND=false
if [ -n "$PREV_BACKEND_ID" ] && docker tag "$PREV_BACKEND_ID" "recoverbox-backend:rollback-previous" >/dev/null 2>&1; then
  HAS_ROLLBACK_BACKEND=true
fi
if [ -n "$PREV_FRONTEND_ID" ] && docker tag "$PREV_FRONTEND_ID" "recoverbox-frontend:rollback-previous" >/dev/null 2>&1; then
  HAS_ROLLBACK_FRONTEND=true
fi

rollback_release() {
  echo "[DR Deploy] Deployment or verification failed — initiating automatic rollback..." >&2
  if [ "$HAS_ROLLBACK_BACKEND" = "true" ] && [ "$HAS_ROLLBACK_FRONTEND" = "true" ]; then
    RECOVERBOX_BACKEND_IMAGE="recoverbox-backend:rollback-previous" \
    RECOVERBOX_FRONTEND_IMAGE="recoverbox-frontend:rollback-previous" \
      docker compose -f docker-compose.dr.yml up -d --no-deps backend frontend || return 1
    for _ in $(seq 1 30); do
      RB_B=$(docker inspect --format '{{.State.Health.Status}}' recoverbox-backend 2>/dev/null || echo "starting")
      RB_F=$(docker inspect --format '{{.State.Health.Status}}' recoverbox-frontend 2>/dev/null || echo "starting")
      if [ "$RB_B" = "healthy" ] && [ "$RB_F" = "healthy" ]; then
        echo "[DR Deploy] Rollback succeeded (backend=$RB_B, frontend=$RB_F)." >&2
        return 0
      fi
      sleep 2
    done
    echo "[DR Deploy] ERROR: Rollback health check failed (backend=${RB_B:-unknown}, frontend=${RB_F:-unknown})." >&2
    docker compose -f docker-compose.dr.yml ps >&2 || true
    docker logs --tail 30 recoverbox-backend >&2 2>&1 || true
    return 1
  else
    echo "[DR Deploy] WARN: No previous running images available for automatic rollback." >&2
    return 1
  fi
}

if ! docker compose -f docker-compose.dr.yml pull; then
  echo "ERROR: Failed to pull images ($RECOVERBOX_BACKEND_IMAGE, $RECOVERBOX_FRONTEND_IMAGE)" >&2
  exit 1
fi

if ! docker compose -f docker-compose.dr.yml up -d; then
  echo "ERROR: docker compose up -d failed" >&2
  rollback_release || true
  exit 1
fi

for _ in $(seq 1 30); do
  B_HEALTH=$(docker inspect --format '{{.State.Health.Status}}' recoverbox-backend 2>/dev/null || echo "starting")
  F_HEALTH=$(docker inspect --format '{{.State.Health.Status}}' recoverbox-frontend 2>/dev/null || echo "starting")
  if [ "$B_HEALTH" = "healthy" ] && [ "$F_HEALTH" = "healthy" ]; then
    break
  fi
  sleep 2
done

B_HEALTH=$(docker inspect --format '{{.State.Health.Status}}' recoverbox-backend 2>/dev/null || echo "unknown")
F_HEALTH=$(docker inspect --format '{{.State.Health.Status}}' recoverbox-frontend 2>/dev/null || echo "unknown")
if [ "$B_HEALTH" != "healthy" ] || [ "$F_HEALTH" != "healthy" ]; then
  echo "ERROR: Containers failed health check (backend=$B_HEALTH, frontend=$F_HEALTH)" >&2
  docker compose -f docker-compose.dr.yml ps
  docker logs --tail 30 recoverbox-backend 2>&1 || true
  rollback_release || true
  exit 1
fi

# Verify frontend, backend health, EBS, S3, auth, and monitoring without printing secrets
if ! python3 - <<'PYEOF'
import json, urllib.request, urllib.error
from pathlib import Path

token = None
for line in Path('/home/ubuntu/recoverbox-dr/backend/.env').read_text().splitlines():
    if line.strip().startswith('API_AUTH_TOKEN='):
        token = line.strip().split('=', 1)[1].strip()
        break
assert token, 'API_AUTH_TOKEN missing in DR .env'

# Public checks
with urllib.request.urlopen('http://127.0.0.1/', timeout=10) as r:
    assert r.status == 200, f'Frontend / returned {r.status}'

with urllib.request.urlopen('http://127.0.0.1/api/health', timeout=10) as r:
    assert r.status == 200, f'/api/health returned {r.status}'
    health = json.loads(r.read().decode())

assert health.get('storage', {}).get('ebs', {}).get('mounted') is True, 'EBS not mounted'
assert health.get('storage', {}).get('writable') is True, 'EBS not writable'
assert health.get('aws', {}).get('s3Accessible') is True, f"S3 inaccessible: {health.get('aws', {}).get('s3Error')}"

# Auth enforcement check
try:
    urllib.request.urlopen('http://127.0.0.1/api/files', timeout=10)
    raise AssertionError('Unauthenticated /api/files unexpectedly succeeded')
except urllib.error.HTTPError as e:
    assert e.code == 401, f'Expected 401 on unauth /api/files, got {e.code}'

# Monitoring checks
for ep in ['/api/monitoring/metrics', '/api/monitoring/overview']:
    req = urllib.request.Request(f'http://127.0.0.1{ep}', headers={'Authorization': f'Bearer {token}'})
    with urllib.request.urlopen(req, timeout=15) as r:
        assert r.status == 200, f'{ep} returned {r.status}'

print(json.dumps({
    'status': 'healthy',
    'ebs_mounted': True,
    'ebs_writable': True,
    's3_accessible': True,
    'auth_enforced': True,
    'monitoring_ok': True,
}))
PYEOF
then
  echo "ERROR: Post-deployment verification failed" >&2
  rollback_release || true
  exit 1
fi
EOF

echo "[DR Deploy] Completed successfully."
