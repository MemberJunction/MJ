"""
Persistent Python 3.12 kernel HTTP daemon for Agent Substrate Golden Snapshots
(ActorTemplate: mj-python-datascience).

Pre-imports pandas, polars, numpy, matplotlib, duckdb, and openpyxl at startup so the
Golden Snapshot captures them already resident in RAM (0ms import latency on resume).
Namespace state persists in memory across turns and survives SuspendActor/ResumeActor.
"""

from __future__ import annotations

import contextlib
import io
import json
import os
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

# Pre-import data-science libraries before Golden Snapshot capture.
import duckdb  # noqa: F401
import matplotlib  # noqa: F401
import numpy as np  # noqa: F401
import openpyxl  # noqa: F401
import pandas as pd  # noqa: F401
import polars as pl  # noqa: F401

matplotlib.use("Agg")

WORKSPACE_DIR = "/workspace"
os.makedirs(WORKSPACE_DIR, exist_ok=True)
os.chdir(WORKSPACE_DIR)

# Persistent execution namespace shared across turns within this Actor.
KERNEL_NAMESPACE: dict[str, Any] = {
    "pd": pd,
    "pl": pl,
    "np": np,
    "duckdb": duckdb,
    "matplotlib": matplotlib,
    "openpyxl": openpyxl,
}


class KernelHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return

    def _send_json(self, status: int, body: dict[str, Any]) -> None:
        raw = json.dumps(body, default=str).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/healthz":
            self._send_json(200, {"status": "ok"})
            return
        self._send_json(404, {"error": "not found"})

    def do_POST(self) -> None:  # noqa: N802
        if self.path != "/v1/kernel/execute":
            self._send_json(404, {"error": "not found"})
            return

        length = int(self.headers.get("Content-Length", "0"))
        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception as exc:
            self._send_json(400, {"success": False, "error": f"Invalid JSON: {exc}", "errorType": "RUNTIME_ERROR"})
            return

        code = payload.get("code", "")
        if not isinstance(code, str) or not code.strip():
            self._send_json(400, {"success": False, "error": "code is required", "errorType": "RUNTIME_ERROR"})
            return

        KERNEL_NAMESPACE["input"] = payload.get("inputData")
        KERNEL_NAMESPACE["output"] = None

        stdout_buf = io.StringIO()
        stderr_buf = io.StringIO()
        start = time.monotonic()

        try:
            with contextlib.redirect_stdout(stdout_buf), contextlib.redirect_stderr(stderr_buf):
                exec(compile(code, "<mj-python-kernel>", "exec"), KERNEL_NAMESPACE)
            elapsed_ms = int((time.monotonic() - start) * 1000)
            logs = [line for line in stdout_buf.getvalue().splitlines() if line]
            err_lines = [line for line in stderr_buf.getvalue().splitlines() if line]
            logs.extend(err_lines)
            self._send_json(
                200,
                {
                    "success": True,
                    "output": KERNEL_NAMESPACE.get("output"),
                    "logs": logs,
                    "executionTimeMs": elapsed_ms,
                },
            )
        except Exception:
            elapsed_ms = int((time.monotonic() - start) * 1000)
            self._send_json(
                200,
                {
                    "success": False,
                    "error": traceback.format_exc(),
                    "errorType": "RUNTIME_ERROR",
                    "logs": [line for line in stdout_buf.getvalue().splitlines() if line],
                    "executionTimeMs": elapsed_ms,
                },
            )


def main() -> None:
    port = int(os.environ.get("PORT", "80"))
    server = ThreadingHTTPServer(("0.0.0.0", port), KernelHandler)
    server.serve_forever()


if __name__ == "__main__":
    main()
