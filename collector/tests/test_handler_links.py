import os
import pathlib
import sys
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
os.environ.setdefault("AWS_DEFAULT_REGION", "eu-central-1")
os.environ.setdefault("BRONZE_BUCKET", "test-bucket")
os.environ.setdefault("MANIFEST_TABLE", "test-table")
os.environ.setdefault("GENESYS_API_HOST", "api.mypurecloud.de")

import handler  # noqa: E402

EXECUTION_ID = "5c1550fd-dbb7-5da1-b337-25b42af123d7"
OTHER_EXECUTION_ID = "6d2661fe-ecc8-4eb2-8448-36c53bf234e8"
FAKE_URI = "https://api-downloads.mypurecloud.de/fake/history.json?Signature=placeholder"
NOW = datetime(2026, 12, 3, 12, 0, tzinfo=timezone.utc)


def item(uri=FAKE_URI, expiry=NOW + timedelta(hours=1)):
    return {
        "messageId": "message-1",
        "orgId": "org-1",
        "executionId": EXECUTION_ID,
        "occurred": "2026-12-03T12:00:00Z",
        "uri": uri,
        "ttl": 3600,
        "expiry": expiry,
        "receivedAt": NOW,
        "eventTime": "2026-12-03T11:59:59Z",
        "receiveCount": 1,
        "lastAttempt": False,
        "executionItemsTruncated": False,
    }


def download(document_execution_id):
    return {
        "probe": {
            "httpStatus": 200,
            "documentExecutionId": document_execution_id,
            "sha256": "0" * 64,
            "bytes": 2,
            "elapsedMs": 1.0,
        },
        "bytes": b"{}",
    }


class DirectLinkProblemTest(unittest.TestCase):
    def test_accepts_a_live_link_on_the_region_download_host(self):
        self.assertIsNone(handler._direct_link_problem(item(), NOW))

    def test_refuses_other_hosts(self):
        for uri in (
            "https://api-downloads.mypurecloud.ie/fake/history.json",
            "https://api-downloads.mypurecloud.de.attacker.test/x",
            "https://169.254.169.254/latest/meta-data",
        ):
            self.assertIn("host", handler._direct_link_problem(item(uri=uri), NOW))

    def test_refuses_non_https_credentials_and_ports(self):
        for uri in (
            "http://api-downloads.mypurecloud.de/x",
            "https://user:pass@api-downloads.mypurecloud.de/x",
            "https://api-downloads.mypurecloud.de:8443/x",
            "https://api-downloads.mypurecloud.de:notaport/x",
        ):
            self.assertIsNotNone(handler._direct_link_problem(item(uri=uri), NOW))

    def test_skips_a_link_within_a_minute_of_expiry(self):
        self.assertIn(
            "expired",
            handler._direct_link_problem(item(expiry=NOW + timedelta(seconds=59)), NOW),
        )
        self.assertIsNone(handler._direct_link_problem(item(expiry=None), NOW))


class ArchiveDirectTest(unittest.TestCase):
    def setUp(self):
        patches = [
            mock.patch.object(handler, "_set_status"),
            mock.patch.object(handler, "_put_json"),
            mock.patch.object(handler, "_s3"),
        ]
        self.set_status, self.put_json, self.s3 = (p.start() for p in patches)
        for patch in patches:
            self.addCleanup(patch.stop)

    def test_archives_a_document_that_names_the_execution(self):
        with mock.patch.object(handler, "_download", return_value=download(EXECUTION_ID.upper())):
            self.assertTrue(handler._archive_direct(item()))
        self.s3.put_object.assert_called_once()
        self.assertEqual(self.set_status.call_args.args[2], "ARCHIVED")

    def test_routes_a_document_for_another_execution_to_jobs(self):
        with mock.patch.object(handler, "_download", return_value=download(OTHER_EXECUTION_ID)):
            self.assertFalse(handler._archive_direct(item()))
        self.s3.put_object.assert_not_called()
        self.assertEqual(self.set_status.call_args.args[2], "RECOVERY_REQUIRED")
        self.assertIn("different execution", self.set_status.call_args.kwargs["recoveryReason"])


class HandlerRoutingTest(unittest.TestCase):
    def test_foreign_link_goes_to_jobs_without_being_fetched(self):
        foreign = item(uri="https://api-downloads.mypurecloud.ie/fake/history.json")
        with mock.patch.object(handler, "_prepare", return_value=foreign), \
                mock.patch.object(handler, "_set_status"), \
                mock.patch.object(handler, "_download") as fetch, \
                mock.patch.object(handler, "_archive_via_jobs", return_value=[]) as via_jobs:
            result = handler.handler({"Records": [{"messageId": "message-1"}]}, None)

        fetch.assert_not_called()
        self.assertEqual(via_jobs.call_args.args[0], [foreign])
        self.assertEqual(result, {"batchItemFailures": []})

    def test_usable_link_never_reaches_jobs(self):
        live = item(expiry=datetime.now(timezone.utc) + timedelta(hours=1))
        with mock.patch.object(handler, "_prepare", return_value=live), \
                mock.patch.object(handler, "_archive_direct", return_value=True), \
                mock.patch.object(handler, "_archive_via_jobs", return_value=[]) as via_jobs:
            handler.handler({"Records": [{"messageId": "message-1"}]}, None)

        self.assertEqual(via_jobs.call_args.args[0], [])


if __name__ == "__main__":
    unittest.main()
