import importlib.util
import os
import sys
import tempfile
import unittest
from pathlib import Path

MODULE_PATH = Path(__file__).resolve().parent / "daily-s3-backup.py"
SPEC = importlib.util.spec_from_file_location("daily_s3_backup", MODULE_PATH)
assert SPEC and SPEC.loader
runner = importlib.util.module_from_spec(SPEC)
sys.modules["daily_s3_backup"] = runner
SPEC.loader.exec_module(runner)


class DailyS3BackupTests(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.env_path = Path(self.tmpdir.name) / ".env"
        self.env_path.write_text("API_AUTH_TOKEN=test-secret-token-value\n", encoding="utf-8")
        self.lock_path = Path(self.tmpdir.name) / "backup.lock"
        self.cfg = runner.BackupRunnerConfig(
            base_url="http://127.0.0.1/api",
            env_file=str(self.env_path),
            lock_file=str(self.lock_path),
            request_timeout_sec=5.0,
            overall_timeout_sec=30.0,
            poll_interval_sec=0.0,
        )

    def tearDown(self):
        self.tmpdir.cleanup()

    def test_successful_backup_and_verification(self):
        calls = []
        poll_count = 0

        def mock_http(method, url, headers=None, payload=None, timeout=15.0):
            nonlocal poll_count
            calls.append((method, url, payload))
            if url.endswith("/health"):
                return 200, {"status": "ok"}
            if url.endswith("/backups/trigger"):
                self.assertEqual(payload["target"], "s3")
                self.assertEqual(payload["scheduled"], True)
                self.assertEqual(payload["scheduleDate"], "2026-11-26")
                return 202, {"backup": {"id": "bkp-1234", "status": "running"}}
            if url.endswith("/backups/bkp-1234"):
                poll_count += 1
                if poll_count == 1:
                    return 200, {"backup": {"id": "bkp-1234", "status": "running", "progress": 50}}
                return 200, {
                    "backup": {"id": "bkp-1234", "status": "completed", "fileCount": 3, "sizeBytes": 1024}
                }
            if url.endswith("/backups/bkp-1234/verify"):
                return 200, {
                    "verification": {"verified": True, "checkedFiles": 3, "missingKeys": [], "mismatchedKeys": []}
                }
            raise AssertionError(f"Unexpected call: {method} {url}")

        rc = runner.run_daily_backup(
            self.cfg, http_request=mock_http, sleep_fn=lambda _: None, today_fn=lambda: "2026-11-26"
        )
        self.assertEqual(rc, 0)
        self.assertEqual(len(calls), 5)

    def test_failed_backup(self):
        def mock_http(method, url, headers=None, payload=None, timeout=15.0):
            if url.endswith("/health"):
                return 200, {"status": "ok"}
            if url.endswith("/backups/trigger"):
                return 202, {"backup": {"id": "bkp-fail", "status": "running"}}
            if url.endswith("/backups/bkp-fail"):
                return 200, {"backup": {"id": "bkp-fail", "status": "failed", "error": "S3 timeout"}}
            raise AssertionError(f"Unexpected call: {method} {url}")

        rc = runner.run_daily_backup(
            self.cfg, http_request=mock_http, sleep_fn=lambda _: None, today_fn=lambda: "2026-11-26"
        )
        self.assertEqual(rc, 1)

    def test_failed_verification(self):
        def mock_http(method, url, headers=None, payload=None, timeout=15.0):
            if url.endswith("/health"):
                return 200, {"status": "ok"}
            if url.endswith("/backups/trigger"):
                return 202, {"backup": {"id": "bkp-verfail", "status": "running"}}
            if url.endswith("/backups/bkp-verfail"):
                return 200, {"backup": {"id": "bkp-verfail", "status": "completed", "fileCount": 2}}
            if url.endswith("/backups/bkp-verfail/verify"):
                return 200, {
                    "verification": {
                        "verified": False,
                        "checkedFiles": 2,
                        "missingKeys": ["k1"],
                        "mismatchedKeys": [],
                    }
                }
            raise AssertionError(f"Unexpected call: {method} {url}")

        rc = runner.run_daily_backup(
            self.cfg, http_request=mock_http, sleep_fn=lambda _: None, today_fn=lambda: "2026-11-26"
        )
        self.assertEqual(rc, 1)

    def test_existing_backup_conflict(self):
        def mock_http_dup(method, url, headers=None, payload=None, timeout=15.0):
            if url.endswith("/health"):
                return 200, {"status": "ok"}
            if url.endswith("/backups/trigger"):
                return 409, {
                    "error": "DUPLICATE_SCHEDULED_BACKUP",
                    "conflictingBackupId": "bkp-existing",
                    "message": "Already completed",
                }
            raise AssertionError(f"Unexpected call: {method} {url}")

        rc_dup = runner.run_daily_backup(
            self.cfg, http_request=mock_http_dup, sleep_fn=lambda _: None, today_fn=lambda: "2026-11-26"
        )
        self.assertEqual(rc_dup, 0)

        def mock_http_in_progress(method, url, headers=None, payload=None, timeout=15.0):
            if url.endswith("/health"):
                return 200, {"status": "ok"}
            if url.endswith("/backups/trigger"):
                return 409, {
                    "error": "BACKUP_IN_PROGRESS",
                    "conflictingBackupId": "bkp-running",
                    "message": "Backup running",
                }
            raise AssertionError(f"Unexpected call: {method} {url}")

        rc_prog = runner.run_daily_backup(
            self.cfg, http_request=mock_http_in_progress, sleep_fn=lambda _: None, today_fn=lambda: "2026-11-26"
        )
        self.assertEqual(rc_prog, 1)

    def test_backend_unavailable(self):
        def mock_http(method, url, headers=None, payload=None, timeout=15.0):
            raise ConnectionRefusedError("Connection refused")

        rc = runner.run_daily_backup(
            self.cfg, http_request=mock_http, sleep_fn=lambda _: None, today_fn=lambda: "2026-11-26"
        )
        self.assertEqual(rc, 1)

    def test_overlapping_execution_blocked_by_lock(self):
        fd = runner.acquire_lock(str(self.lock_path))
        try:
            rc = runner.run_daily_backup(
                self.cfg,
                http_request=lambda *args, **kwargs: self.fail("Should not call HTTP when locked"),
                sleep_fn=lambda _: None,
            )
            self.assertEqual(rc, 2)
        finally:
            runner.release_lock(fd)


if __name__ == "__main__":
    unittest.main(verbosity=2)
