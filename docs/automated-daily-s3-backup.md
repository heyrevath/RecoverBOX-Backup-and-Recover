# Automated Daily S3 Backup (systemd)

## How It Works
1. `recoverbox-daily-backup.timer` triggers `recoverbox-daily-backup.service` once daily at **02:00 AM Asia/Kolkata** (`Persistent=true`, `RandomizedDelaySec=5m`).
2. `recoverbox-daily-backup.service` runs `/home/ubuntu/recoverbox-app/scripts/daily-s3-backup.py` as user `ubuntu`.
3. `daily-s3-backup.py`:
   - Acquires an exclusive non-blocking `flock` on `/tmp/recoverbox-daily-s3-backup.lock` to prevent overlapping runs.
   - Reads `API_AUTH_TOKEN` from `/home/ubuntu/recoverbox-app/backend/.env` in memory without logging or exposing it.
   - Verifies backend readiness via `GET http://127.0.0.1/api/health`.
   - Calls `POST http://127.0.0.1/api/backups/trigger` with `target: "s3"`, `type: "snapshot"`, `scheduled: true`, and `scheduleDate` (`YYYY-MM-DD` in `Asia/Kolkata`).
   - Handles HTTP `409` safely (`DUPLICATE_SCHEDULED_BACKUP` exits `0` without creating a duplicate; `BACKUP_IN_PROGRESS` exits `1`).
   - Polls `GET /api/backups/:id` until `completed` or terminal failure, then calls `POST /api/backups/:id/verify` and exits `0` only if `verified: true`.

## Installation on EC2
```bash
# Copy runner and unit files to EC2 deployment directory
mkdir -p /home/ubuntu/recoverbox-app/scripts
chmod 700 /home/ubuntu/recoverbox-app/scripts/daily-s3-backup.py

# Install systemd unit files
sudo cp /home/ubuntu/recoverbox-app/systemd/recoverbox-daily-backup.service /etc/systemd/system/
sudo cp /home/ubuntu/recoverbox-app/systemd/recoverbox-daily-backup.timer /etc/systemd/system/

# Reload systemd and enable the timer
sudo systemctl daemon-reload
sudo systemctl enable --now recoverbox-daily-backup.timer
```

## Operations
- **Check timer status**:
  ```bash
  systemctl list-timers recoverbox-daily-backup.timer
  systemctl status recoverbox-daily-backup.timer
  ```
- **Inspect execution logs**:
  ```bash
  journalctl -u recoverbox-daily-backup.service -n 100 --no-pager
  ```
- **Run the service manually**:
  ```bash
  sudo systemctl start recoverbox-daily-backup.service
  ```
- **Disable the timer**:
  ```bash
  sudo systemctl disable --now recoverbox-daily-backup.timer
  ```
