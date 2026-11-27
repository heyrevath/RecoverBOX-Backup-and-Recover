#!/usr/bin/env python3
"""Host-level automated daily S3 backup runner for RecoverBOX."""

from __future__ import annotations

import datetime as dt
import fcntl
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")
DEFAULT_BASE_URL = "http://127.0.0.1/api"
DEFAULT_ENV_FILE = "/home/ubuntu/recoverbox-app/backend/.env"
DEFAULT_LOCK_FILE = "/tmp/recoverbox-daily-s3-backup.lock"


@dataclass
class BackupRunnerConfig:
    base_url: str = DEFAULT_BASE_URL
    env_file: str = DEFAULT_ENV_FILE
    lock_file: str = DEFAULT_LOCK_FILE
    request_timeout_sec: float = 15.0
    overall_timeout_sec: float = 1800.0
    poll_interval_sec: float = 5.0


def _now_ist_iso() -> str:
    return dt.datetime.now(IST).isoformat(timespec="seconds")


def _today_ist_date() -> str:
    return dt.datetime.now(IST).strftime("%Y-%m-%d")


def _redact(text: str, token: str = "") -> str:
    out = re.sub(r"Bearer\s+[A-Za-z0-9._-]+", "Bearer [REDACTED]", str(text), flags=re.IGNORECASE)
    if token:
        out = out.replace(token, "[REDACTED]")
    return out


def log_info(message: str, token: str = "") -> None:
    print(f"[{_now_ist_iso()}] [INFO] {_redact(message, token)}", flush=True)


def log_error(message: str, token: str = "") -> None:
    print(f"[{_now_ist_iso()}] [ERROR] {_redact(message, token)}", file=sys.stderr, flush=True)


def load_api_token(env_file: str) -> str:
    path = Path(env_file)
    if not path.is_file():
        raise FileNotFoundError(f"Production environment file not found: {env_file}")

    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("API_AUTH_TOKEN="):
            value = line.split("=", 1)[1].strip()
            if (value.startswith('"') and value.endswith('"')) or (
                value.startswith("'") and value.endswith("'")
            ):
                value = value[1:-1]
            if not value:
                raise ValueError("API_AUTH_TOKEN is empty in environment file.")
            return value

    raise ValueError("API_AUTH_TOKEN not found in environment file.")


def default_http_request(
    method: str,
    url: str,
    headers: dict[str, str] | None = None,
    payload: dict[str, Any] | None = None,
    timeout: float = 15.0,
) -> tuple[int, dict[str, Any]]:
    req_headers = dict(headers or {})
    data: bytes | None = None
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json")

    req = urllib.request.Request(url=url, data=data, headers=req_headers, method=method.upper())
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            parsed = json.loads(raw) if raw else {}
            return resp.status, parsed
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw) if raw else {}
        except json.JSONDecodeError:
            parsed = {"message": raw}
        return exc.code, parsed


def acquire_lock(lock_file: str) -> int:
    lock_path = Path(lock_file)
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(lock_path), os.O_CREAT | os.O_RDWR, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(fd)
        raise
    os.ftruncate(fd, 0)
    os.write(fd, f"{os.getpid()}\n".encode("ascii"))
    return fd


def release_lock(fd: int | None) -> None:
    if fd is None:
        return
    try:
        fcntl.flock(fd, fcntl.LOCK_UN)
    finally:
        os.close(fd)


def run_daily_backup(
    config: BackupRunnerConfig,
    http_request: Callable[..., tuple[int, dict[str, Any]]] = default_http_request,
    sleep_fn: Callable[[float], None] = time.sleep,
    monotonic_fn: Callable[[], float] = time.monotonic,
    today_fn: Callable[[], str] = _today_ist_date,
) -> int:
    lock_fd: int | None = None
    token = ""

    try:
        try:
            lock_fd = acquire_lock(config.lock_file)
        except BlockingIOError:
            log_error(f"Another daily backup process already holds lock {config.lock_file}. Aborting.")
            return 2

        token = load_api_token(config.env_file)
        base = config.base_url.rstrip("/")
        auth_headers = {"Authorization": f"Bearer {token}"}
        deadline = monotonic_fn() + config.overall_timeout_sec

        # 1. Pre-flight backend health check
        try:
            health_status, health_body = http_request(
                "GET", f"{base}/health", headers=None, payload=None, timeout=config.request_timeout_sec
            )
        except Exception as exc:
            log_error(f"Backend health check failed: {exc}", token)
            return 1

        if health_status != 200 or health_body.get("status") != "ok":
            log_error(
                f"Backend unhealthy (HTTP {health_status}, status={health_body.get('status')}).",
                token,
            )
            return 1

        schedule_date = today_fn()
        log_info(f"Backend healthy. Triggering scheduled S3 backup for {schedule_date} (Asia/Kolkata).")

        # 2. Trigger scheduled S3 backup
        trigger_payload = {
            "target": "s3",
            "type": "snapshot",
            "scheduled": True,
            "scheduleDate": schedule_date,
        }
        try:
            trig_status, trig_body = http_request(
                "POST",
                f"{base}/backups/trigger",
                headers=auth_headers,
                payload=trigger_payload,
                timeout=config.request_timeout_sec,
            )
        except Exception as exc:
            log_error(f"Failed to trigger S3 backup: {exc}", token)
            return 1

        if trig_status == 409:
            err_code = trig_body.get("error") or "CONFLICT"
            conflict_id = trig_body.get("conflictingBackupId")
            msg = trig_body.get("message") or "Conflicting backup exists."
            if err_code == "DUPLICATE_SCHEDULED_BACKUP":
                log_info(
                    f"Skipping duplicate scheduled backup for {schedule_date} "
                    f"(existing backupId={conflict_id}): {msg}",
                    token,
                )
                return 0
            log_error(
                f"Backup conflict ({err_code}, conflictingBackupId={conflict_id}): {msg}",
                token,
            )
            return 1

        if trig_status not in (200, 201, 202):
            log_error(
                f"Unexpected response triggering backup (HTTP {trig_status}): {trig_body.get('message', trig_body)}",
                token,
            )
            return 1

        backup_obj = trig_body.get("backup") or {}
        backup_id = backup_obj.get("id")
        if not backup_id:
            log_error("Trigger response missing backup.id.", token)
            return 1

        log_info(f"Backup initiated: backupId={backup_id}, status={backup_obj.get('status')}", token)

        # 3. Poll backup status until completed or terminal failure
        terminal_failure = {"failed", "interrupted", "cancelled", "error"}
        final_backup: dict[str, Any] = backup_obj

        while True:
            status_val = final_backup.get("status")
            if status_val == "completed":
                break
            if status_val in terminal_failure:
                log_error(
                    f"Backup {backup_id} ended with terminal status={status_val}: "
                    f"{final_backup.get('error', 'unknown error')}",
                    token,
                )
                return 1

            if monotonic_fn() >= deadline:
                log_error(
                    f"Timed out waiting for backup {backup_id} after {config.overall_timeout_sec}s "
                    f"(last status={status_val}).",
                    token,
                )
                return 1

            sleep_fn(config.poll_interval_sec)

            try:
                poll_status, poll_body = http_request(
                    "GET",
                    f"{base}/backups/{backup_id}",
                    headers=auth_headers,
                    payload=None,
                    timeout=config.request_timeout_sec,
                )
            except Exception as exc:
                log_error(f"Error polling backup {backup_id}: {exc}", token)
                return 1

            if poll_status != 200:
                log_error(
                    f"Failed polling backup {backup_id} (HTTP {poll_status}): {poll_body.get('message', poll_body)}",
                    token,
                )
                return 1

            final_backup = poll_body.get("backup") or {}

        file_count = final_backup.get("fileCount")
        size_bytes = final_backup.get("sizeBytes")
        log_info(
            f"Backup completed: backupId={backup_id}, status=completed, fileCount={file_count}, sizeBytes={size_bytes}.",
            token,
        )

        # 4. Verify completed backup integrity
        try:
            ver_status, ver_body = http_request(
                "POST",
                f"{base}/backups/{backup_id}/verify",
                headers=auth_headers,
                payload={},
                timeout=config.request_timeout_sec,
            )
        except Exception as exc:
            log_error(f"Verification request failed for backup {backup_id}: {exc}", token)
            return 1

        if ver_status != 200:
            log_error(
                f"Verification failed for backup {backup_id} (HTTP {ver_status}): {ver_body.get('message', ver_body)}",
                token,
            )
            return 1

        verification = ver_body.get("verification") or {}
        is_verified = verification.get("verified") is True
        checked_files = verification.get("checkedFiles")
        missing_count = len(verification.get("missingKeys") or [])
        mismatched_count = len(verification.get("mismatchedKeys") or [])

        if not is_verified:
            log_error(
                f"Backup verification FAILED: backupId={backup_id}, verified=False, "
                f"checkedFiles={checked_files}, missing={missing_count}, mismatched={mismatched_count}.",
                token,
            )
            return 1

        log_info(
            f"Backup verification PASSED: backupId={backup_id}, verified=True, "
            f"fileCount={file_count}, checkedFiles={checked_files}.",
            token,
        )
        return 0
    except Exception as exc:
        log_error(f"Unhandled error during daily backup: {exc}", token)
        return 1
    finally:
        release_lock(lock_fd)


def main() -> int:
    cfg = BackupRunnerConfig(
        base_url=os.environ.get("RECOVERBOX_API_BASE_URL", DEFAULT_BASE_URL),
        env_file=os.environ.get("RECOVERBOX_ENV_FILE", DEFAULT_ENV_FILE),
        lock_file=os.environ.get("RECOVERBOX_LOCK_FILE", DEFAULT_LOCK_FILE),
        request_timeout_sec=float(os.environ.get("RECOVERBOX_REQUEST_TIMEOUT_SEC", "15")),
        overall_timeout_sec=float(os.environ.get("RECOVERBOX_OVERALL_TIMEOUT_SEC", "1800")),
        poll_interval_sec=float(os.environ.get("RECOVERBOX_POLL_INTERVAL_SEC", "5")),
    )
    return run_daily_backup(cfg)


if __name__ == "__main__":
    sys.exit(main())
