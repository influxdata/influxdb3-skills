"""Regression checks for the packaged health diagnostic's verdicts."""
import io
import os
from contextlib import redirect_stdout
from pathlib import Path
import runpy
import sys
import unittest
from unittest.mock import Mock, patch


SCRIPT = Path(__file__).resolve().parents[1] / "skills/influxdb/application/examples/diagnose/diagnose.py"


class DiagnosticTests(unittest.TestCase):
    def setUp(self):
        # The HTTP functions are replaced below. Keep these tests runnable
        # without the example's third-party dependencies or a database.
        with patch.dict(sys.modules, requests=Mock(), dotenv=Mock()):
            self.main = runpy.run_path(str(SCRIPT))["main"]

    def run_probe(self, create_status, query_results, delete_status=200):
        query = Mock(side_effect=query_results)
        delete = Mock(return_value=delete_status)
        probes = dict(
            head_ping=lambda *_: (401, {}),
            get_ping=lambda *_: (200, {}),
            list_dbs=lambda *_: ["events"],
            create_db=lambda *_: create_status,
            query_sql=query,
            write_lp=lambda *_: 204,
            delete_db=delete,
        )
        output = io.StringIO()
        with patch.dict(os.environ, INFLUXDB_HOST="http://fixture.invalid", INFLUXDB_TOKEN="fixture",
                        INFLUXDB_DATABASE="events"), patch.dict(self.main.__globals__, probes), \
                patch("time.sleep"), redirect_stdout(output):
            status = self.main()
        return status, output.getvalue(), query, delete

    def test_empty_readback_cannot_pass(self):
        status, report, _, delete = self.run_probe(200, [[{"n": 0}]] * 6)
        self.assertNotEqual(status, 0)
        self.assertNotIn("Full health: OK", report)
        delete.assert_called_once()

    def test_delayed_visibility_can_pass(self):
        status, report, query, delete = self.run_probe(200, [[{"n": 0}], [{"n": 1}]])
        self.assertEqual(status, 0)
        self.assertIn("Full health: OK", report)
        self.assertEqual(query.call_count, 2)
        delete.assert_called_once()

    def test_failed_cleanup_cannot_pass(self):
        status, report, _, _ = self.run_probe(200, [[{"n": 1}]], delete_status=500)
        self.assertNotEqual(status, 0)
        self.assertNotIn("Full health: OK", report)

    def test_creation_failure_does_not_imply_read_access(self):
        status, report, query, delete = self.run_probe(422, [])
        self.assertNotEqual(status, 0)
        self.assertNotIn("Read-side health: OK", report)
        query.assert_not_called()
        delete.assert_not_called()

    def test_denied_creation_requires_a_successful_read(self):
        for rows, expected in [(None, 1), ([], 0)]:
            with self.subTest(rows=rows):
                status, report, query, delete = self.run_probe(403, [rows])
                self.assertEqual(status, expected)
                self.assertEqual("Read-side health: OK" in report, expected == 0)
                self.assertEqual(query.call_args.args[-1], "SHOW TABLES")
                delete.assert_not_called()


if __name__ == "__main__":
    unittest.main()
