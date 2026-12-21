"""Deterministic concurrency, stream-restoration, and server-side deadline tests for server.py."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import time
import unittest
import http.client
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import server as py_server


class PythonKernelServerTest(unittest.TestCase):
    def setUp(self) -> None:
        self._prev_skip = os.environ.get("MJ_PYTHON_SKIP_PREIMPORTS")
        os.environ["MJ_PYTHON_SKIP_PREIMPORTS"] = "1"
        self._tmpdir = tempfile.TemporaryDirectory()
        self.httpd, self.supervisor = py_server.create_server(
            host="127.0.0.1",
            port=0,
            workspace_dir=self._tmpdir.name,
        )
        self.port = self.httpd.server_address[1]
        self._thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self._thread.start()

    def tearDown(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()
        self.supervisor.shutdown()
        self._tmpdir.cleanup()
        if self._prev_skip is None:
            os.environ.pop("MJ_PYTHON_SKIP_PREIMPORTS", None)
        else:
            os.environ["MJ_PYTHON_SKIP_PREIMPORTS"] = self._prev_skip

    def _exec(self, payload: dict) -> dict:
        data = json.dumps(payload).encode("utf-8")
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=15)
        try:
            conn.request(
                "POST",
                "/v1/kernel/execute",
                body=data,
                headers={"Content-Type": "application/json"},
            )
            resp = conn.getresponse()
            self.assertEqual(resp.status, 200)
            return json.loads(resp.read().decode("utf-8"))
        finally:
            conn.close()

    def test_concurrent_executions_do_not_corrupt_results_and_restore_stdout(self) -> None:
        results: dict[str, dict] = {}
        errors: list[Exception] = []

        def run_req(label: str, sleep_sec: float) -> None:
            try:
                results[label] = self._exec(
                    {
                        "code": (
                            "import sys, time\n"
                            f"time.sleep({sleep_sec})\n"
                            "print(f'log-{input}')\n"
                            "output = input\n"
                        ),
                        "inputData": label,
                        "timeoutSeconds": 10,
                    }
                )
            except Exception as exc:
                errors.append(exc)

        t_a = threading.Thread(target=run_req, args=("A", 0.2))
        t_b = threading.Thread(target=run_req, args=("B", 0.05))
        t_a.start()
        time.sleep(0.03)
        t_b.start()
        t_a.join(timeout=10)
        t_b.join(timeout=10)

        self.assertEqual(errors, [])
        self.assertTrue(results["A"]["success"])
        self.assertTrue(results["B"]["success"])
        self.assertEqual(results["A"]["output"], "A")
        self.assertEqual(results["B"]["output"], "B")
        self.assertEqual(results["A"]["logs"], ["log-A"])
        self.assertEqual(results["B"]["logs"], ["log-B"])

        # Verify _execute_in_namespace always restores sys.stdout and sys.stderr (on success and error)
        orig_out, orig_err = sys.stdout, sys.stderr
        ns: dict = {}
        ok_res = py_server._execute_in_namespace(ns, "print('hi')\noutput = 123", None)
        self.assertTrue(ok_res["success"])
        self.assertIs(sys.stdout, orig_out)
        self.assertIs(sys.stderr, orig_err)

        err_res = py_server._execute_in_namespace(ns, "raise RuntimeError('boom')", None)
        self.assertFalse(err_res["success"])
        self.assertIs(sys.stdout, orig_out)
        self.assertIs(sys.stderr, orig_err)

    def test_warm_state_persists_across_turns(self) -> None:
        r1 = self._exec({"code": "acc = 41\noutput = acc"})
        self.assertTrue(r1["success"])
        self.assertEqual(r1["output"], 41)

        r2 = self._exec({"code": "output = acc + 1"})
        self.assertTrue(r2["success"])
        self.assertEqual(r2["output"], 42)

    def test_server_side_timeout_terminates_execution_and_resets_kernel_cleanly(self) -> None:
        # Establish warm state before timeout
        self._exec({"code": "before_timeout = 'initial'\noutput = before_timeout"})

        started = time.monotonic()
        timed_out = self._exec(
            {
                "code": (
                    "import time\n"
                    "time.sleep(5)\n"
                    "late_mutation = 'must_never_commit'\n"
                    "output = late_mutation\n"
                ),
                "timeoutSeconds": 0.4,
            }
        )
        elapsed = time.monotonic() - started
        self.assertFalse(timed_out["success"])
        self.assertEqual(timed_out["errorType"], "TIMEOUT")
        self.assertTrue(timed_out.get("kernelReset"))
        self.assertLess(elapsed, 2.5)

        # Next execution runs on a clean reset worker with zero late mutation
        after = self._exec(
            {
                "code": "output = {'has_late': 'late_mutation' in globals(), 'has_old': 'before_timeout' in globals()}"
            }
        )
        self.assertTrue(after["success"])
        self.assertEqual(after["output"], {"has_late": False, "has_old": False})


if __name__ == "__main__":
    unittest.main()
