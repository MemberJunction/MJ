"""
Real HTTP + supervised-worker tests for the Agent Substrate Python sandbox kernel daemon.

Verifies:
1. Overlapping concurrent HTTP requests do not corrupt `input`/`output`/`sys.stdout`/`sys.stderr`
   and always restore `sys.stdout`/`sys.stderr` on both success and exception paths.
2. Warm state persists across sequential requests on the same worker.
3. Server-side `timeoutSeconds` enforces an absolute deadline from accept time covering queue
   wait, startup, and active execution: expired queued requests are discarded before dispatch
   without mutating state, and active timeouts kill/replace the worker (`kernelReset=True`).
4. Caller cancellation via `/v1/kernel/cancel` aborts queued or running requests cleanly.
5. Non-finite floats (`NaN`, `Infinity`) return strict valid JSON errors rather than invalid tokens.
6. Linux `RLIMIT_AS` enforcement raises soft limits back up for subsequent larger requests and
   surfaces enforcement errors instead of swallowing them.
"""

from __future__ import annotations

import http.client
import json
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
import server as py_server  # noqa: E402


class FakeResourceModule:
    RLIMIT_AS = 9
    RLIM_INFINITY = -1

    def __init__(self, soft: int, hard: int, fail_setrlimit: bool = False) -> None:
        self.soft = soft
        self.hard = hard
        self.fail_setrlimit = fail_setrlimit
        self.calls: list[tuple[int, int]] = []

    def getrlimit(self, _res: int) -> tuple[int, int]:
        return (self.soft, self.hard)

    def setrlimit(self, _res: int, limits: tuple[int, int]) -> None:
        if self.fail_setrlimit:
            raise ValueError("simulated setrlimit failure")
        self.calls.append(limits)
        self.soft, self.hard = limits


class PythonSandboxServerTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.server, self.supervisor = py_server.create_server(
            host="127.0.0.1",
            port=0,
            workspace_dir=self.tmpdir.name,
        )
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.supervisor.shutdown()
        self.tmpdir.cleanup()

    def _post(self, path: str, payload: dict[str, Any]) -> dict[str, Any]:
        data = json.dumps(payload).encode("utf-8")
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=15)
        try:
            conn.request(
                "POST",
                path,
                body=data,
                headers={"Content-Type": "application/json"},
            )
            resp = conn.getresponse()
            self.assertEqual(resp.status, 200)
            raw = resp.read().decode("utf-8")
            # Ensure strictly valid RFC 8259 JSON (reject NaN/Infinity constants)
            def _reject_constant(token: str) -> Any:
                raise ValueError(f"Non-standard JSON constant emitted: {token}")
            return json.loads(raw, parse_constant=_reject_constant)
        finally:
            conn.close()

    def _exec(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self._post("/v1/kernel/execute", payload)

    def test_concurrent_executions_do_not_corrupt_results_and_restore_stdout(self) -> None:
        results: dict[str, dict[str, Any]] = {}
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

        # Verify _execute_in_namespace always restores sys.stdout and sys.stderr
        orig_out, orig_err = sys.stdout, sys.stderr
        ns: dict[str, Any] = {}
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

        after = self._exec(
            {
                "code": "output = {'has_late': 'late_mutation' in globals(), 'has_old': 'before_timeout' in globals()}"
            }
        )
        self.assertTrue(after["success"])
        self.assertEqual(after["output"], {"has_late": False, "has_old": False})

    def test_queued_request_expires_by_accept_time_deadline_without_mutating_state(self) -> None:
        # Warm up the worker first so Request A starts immediately
        warm = self._exec({"code": "seed = 1\noutput = seed"})
        self.assertTrue(warm["success"])

        results: dict[str, dict[str, Any]] = {}

        def run_a() -> None:
            results["A"] = self._exec(
                {
                    "code": "import time\ntime.sleep(0.5)\noutput = 'done-a'",
                    "timeoutSeconds": 5.0,
                }
            )

        def run_b() -> None:
            results["B"] = self._exec(
                {
                    "code": "expired_var = 42\noutput = expired_var",
                    "timeoutSeconds": 0.15,
                }
            )

        t_a = threading.Thread(target=run_a)
        t_b = threading.Thread(target=run_b)
        t_a.start()
        time.sleep(0.05)
        t_b.start()
        t_b.join(timeout=5)
        t_a.join(timeout=5)

        self.assertTrue(results["A"]["success"])
        self.assertEqual(results["A"]["output"], "done-a")
        self.assertFalse(results["B"]["success"])
        self.assertEqual(results["B"]["errorType"], "TIMEOUT")
        self.assertFalse(results["B"].get("kernelReset"))

        # Request C confirms Request B never ran and never mutated state, while warm state survived
        after = self._exec({"code": "output = {'has_expired': 'expired_var' in globals(), 'seed': seed}"})
        self.assertTrue(after["success"])
        self.assertEqual(after["output"], {"has_expired": False, "seed": 1})

    def test_cancel_endpoint_aborts_active_execution_and_prevents_mutation(self) -> None:
        results: dict[str, dict[str, Any]] = {}
        req_id = "cancel-req-1"

        def run_long() -> None:
            results["long"] = self._exec(
                {
                    "requestId": req_id,
                    "code": "import time\ntime.sleep(5)\ncancelled_var = 'bad'\noutput = cancelled_var",
                    "timeoutSeconds": 10.0,
                }
            )

        t = threading.Thread(target=run_long)
        t.start()
        time.sleep(0.15)
        cancel_resp = self._post("/v1/kernel/cancel", {"requestId": req_id})
        t.join(timeout=5)

        self.assertTrue(cancel_resp["cancelled"])
        self.assertFalse(results["long"]["success"])
        self.assertEqual(results["long"]["errorType"], "TIMEOUT")
        self.assertTrue(results["long"].get("kernelReset"))

        check = self._exec({"code": "output = 'cancelled_var' in globals()"})
        self.assertTrue(check["success"])
        self.assertEqual(check["output"], False)

    def test_non_finite_floats_return_strict_json_error(self) -> None:
        nan_res = self._exec({"code": "output = float('nan')"})
        self.assertFalse(nan_res["success"])
        self.assertEqual(nan_res["errorType"], "RUNTIME_ERROR")
        self.assertIn("non-finite", nan_res["error"].lower())

        inf_res = self._exec({"code": "output = {'val': float('inf')}"})
        self.assertFalse(inf_res["success"])
        self.assertEqual(inf_res["errorType"], "RUNTIME_ERROR")

    def test_memory_limit_updates_both_down_and_up_and_surfaces_failures(self) -> None:
        mb = 1024 * 1024
        fake_res = FakeResourceModule(soft=512 * mb, hard=512 * mb)

        # Lower soft limit to 64 MB
        err1 = py_server._apply_memory_limit(64, resource_module=fake_res)
        self.assertIsNone(err1)
        self.assertEqual(fake_res.soft, 64 * mb)

        # Subsequent higher limit (256 MB) raises soft limit back up rather than staying sticky at 64 MB
        err2 = py_server._apply_memory_limit(256, resource_module=fake_res)
        self.assertIsNone(err2)
        self.assertEqual(fake_res.soft, 256 * mb)

        # Requesting above hard limit surfaces explicit error instead of swallowing
        capped_res = FakeResourceModule(soft=128 * mb, hard=128 * mb)
        err3 = py_server._apply_memory_limit(256, resource_module=capped_res)
        self.assertIsNotNone(err3)
        self.assertIn("exceeds worker hard RLIMIT_AS", err3 or "")

        # setrlimit exception is surfaced explicitly instead of swallowed
        failing_res = FakeResourceModule(soft=512 * mb, hard=512 * mb, fail_setrlimit=True)
        err4 = py_server._apply_memory_limit(128, resource_module=failing_res)
        self.assertIsNotNone(err4)
        self.assertIn("simulated setrlimit failure", err4 or "")


    def test_cancel_before_execute_registration_prevents_mutation(self) -> None:
        req_id = "pre-cancel-req-1"
        cancel_resp = self._post("/v1/kernel/cancel", {"requestId": req_id})
        self.assertTrue(cancel_resp["cancelled"])

        exec_resp = self._exec(
            {
                "requestId": req_id,
                "code": "pre_cancelled_var = 'must_not_run'\noutput = pre_cancelled_var",
                "timeoutSeconds": 5.0,
            }
        )
        self.assertFalse(exec_resp["success"])
        self.assertEqual(exec_resp["errorType"], "TIMEOUT")

        check = self._exec({"code": "output = 'pre_cancelled_var' in globals()"})
        self.assertTrue(check["success"])
        self.assertEqual(check["output"], False)


if __name__ == "__main__":
    unittest.main()
