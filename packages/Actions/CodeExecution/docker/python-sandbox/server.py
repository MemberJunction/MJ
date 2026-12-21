"""
Supervised persistent Python 3.12 kernel HTTP daemon for Agent Substrate
(ActorTemplate: mj-python-datascience).

Architecture & guarantees:
- Execution inside each stateful kernel is strictly serialized by a supervisor lock
  (`threading.Lock`) and runs in a supervised persistent worker subprocess so overlapping HTTP
  requests never race on `KERNEL_NAMESPACE`, `input`/`output`, or `sys.stdout`/`sys.stderr`.
- `sys.stdout` and `sys.stderr` are always restored inside a `try/finally` block inside the
  serialized execution boundary.
- Server-side deadlines (`timeoutSeconds`) and memory limits (`memoryLimitMB`, enforced via
  `resource.RLIMIT_AS` where supported by the host OS) are enforced by the supervisor: when a
  deadline expires or the worker terminates abnormally, the worker process is killed and replaced
  with a clean worker (`kernelReset: true`) so late work can never commit state to subsequent calls.
- Persistence by fidelity:
  - Warm idle / `MEMORY` fidelity: preserves in-memory kernel variables across turns.
  - Day-1 `DISK`/`ROOTFS` baseline: preserves `/workspace` files across suspend/resume; cold wake
    after disk-only suspend starts a fresh Python worker process.
"""

from __future__ import annotations

import importlib
import io
import json
import os
import select
import subprocess
import sys
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

WORKSPACE_DIR = os.environ.get("MJ_PYTHON_WORKSPACE_DIR", "/workspace")
PREIMPORT_MODULES: list[tuple[str, str]] = [
    ("pandas", "pd"),
    ("polars", "pl"),
    ("numpy", "np"),
    ("duckdb", "duckdb"),
    ("matplotlib", "matplotlib"),
    ("openpyxl", "openpyxl"),
]

DEFAULT_TIMEOUT_SECONDS = 30.0
MIN_TIMEOUT_SECONDS = 0.05
MAX_TIMEOUT_SECONDS = 120.0
MIN_MEMORY_MB = 8
MAX_MEMORY_MB = 512


def _build_initial_namespace() -> dict[str, Any]:
    """Pre-imports available data-science libraries for the kernel namespace."""
    namespace: dict[str, Any] = {}
    if os.environ.get("MJ_PYTHON_SKIP_PREIMPORTS") == "1":
        return namespace
    for module_name, alias in PREIMPORT_MODULES:
        try:
            mod = importlib.import_module(module_name)
            if module_name == "matplotlib":
                try:
                    mod.use("Agg")
                except Exception:
                    pass
            namespace[alias] = mod
        except ImportError:
            # Allow running in minimal environments (e.g. unit tests without data-science extras).
            pass
    return namespace


def _apply_memory_limit(memory_limit_mb: float | None) -> None:
    """Applies best-effort OS address-space limit inside the worker subprocess on Linux."""
    if memory_limit_mb is None or sys.platform != "linux":
        return
    try:
        import resource

        clamped_mb = max(MIN_MEMORY_MB, min(MAX_MEMORY_MB, int(memory_limit_mb)))
        limit_bytes = clamped_mb * 1024 * 1024
        soft, hard = resource.getrlimit(resource.RLIMIT_AS)
        if hard == resource.RLIM_INFINITY or limit_bytes <= hard:
            if soft == resource.RLIM_INFINITY or limit_bytes < soft:
                resource.setrlimit(resource.RLIMIT_AS, (limit_bytes, hard))
    except Exception:
        # Platform or sandbox may disallow lowering RLIMIT_AS below current RSS; fail safe.
        pass


def _execute_in_namespace(
    namespace: dict[str, Any],
    code: str,
    input_data: Any,
) -> dict[str, Any]:
    """
    Executes `code` against `namespace` with guaranteed `sys.stdout`/`sys.stderr` restoration.
    Caller must hold the serialization boundary.
    """
    namespace["input"] = input_data
    namespace["output"] = None

    stdout_buf = io.StringIO()
    stderr_buf = io.StringIO()
    orig_stdout = sys.stdout
    orig_stderr = sys.stderr
    start = time.monotonic()

    try:
        sys.stdout = stdout_buf
        sys.stderr = stderr_buf
        compiled = compile(code, "<mj-python-kernel>", "exec")
        exec(compiled, namespace)
        elapsed_ms = int((time.monotonic() - start) * 1000)
        logs = [line for line in stdout_buf.getvalue().splitlines() if line]
        logs.extend(line for line in stderr_buf.getvalue().splitlines() if line)
        output_value = namespace.get("output")
        return {
            "success": True,
            "output": output_value,
            "logs": logs,
            "executionTimeMs": elapsed_ms,
        }
    except SyntaxError as exc:
        elapsed_ms = int((time.monotonic() - start) * 1000)
        return {
            "success": False,
            "error": f"SyntaxError: {exc}",
            "errorType": "SYNTAX_ERROR",
            "logs": [line for line in stdout_buf.getvalue().splitlines() if line],
            "executionTimeMs": elapsed_ms,
        }
    except MemoryError:
        elapsed_ms = int((time.monotonic() - start) * 1000)
        return {
            "success": False,
            "error": "Code execution exceeded memory limit",
            "errorType": "MEMORY_LIMIT",
            "logs": [line for line in stdout_buf.getvalue().splitlines() if line],
            "executionTimeMs": elapsed_ms,
        }
    except Exception:
        elapsed_ms = int((time.monotonic() - start) * 1000)
        logs = [line for line in stdout_buf.getvalue().splitlines() if line]
        logs.extend(line for line in stderr_buf.getvalue().splitlines() if line)
        return {
            "success": False,
            "error": traceback.format_exc(),
            "errorType": "RUNTIME_ERROR",
            "logs": logs,
            "executionTimeMs": elapsed_ms,
        }
    finally:
        sys.stdout = orig_stdout
        sys.stderr = orig_stderr


def _run_worker_loop() -> None:
    """
    Persistent supervised kernel worker entrypoint (`python server.py --worker`).
    Communicates via dedicated duplicated stdin/stdout descriptors so user `print()` calls
    captured via `sys.stdout` never corrupt the JSON-lines protocol channel.
    """
    os.makedirs(WORKSPACE_DIR, exist_ok=True)
    os.chdir(WORKSPACE_DIR)

    proto_in_fd = os.dup(0)
    proto_out_fd = os.dup(1)
    proto_in = os.fdopen(proto_in_fd, "r", encoding="utf-8", buffering=1)
    proto_out = os.fdopen(proto_out_fd, "w", encoding="utf-8", buffering=1)

    namespace = _build_initial_namespace()
    proto_out.write(json.dumps({"ready": True}) + "\n")
    proto_out.flush()

    for raw_line in proto_in:
        line = raw_line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception as exc:
            resp: dict[str, Any] = {
                "success": False,
                "error": f"Invalid worker request: {exc}",
                "errorType": "RUNTIME_ERROR",
            }
        else:
            mem_mb = req.get("memoryLimitMB")
            if isinstance(mem_mb, (int, float)) and mem_mb > 0:
                _apply_memory_limit(float(mem_mb))
            resp = _execute_in_namespace(
                namespace,
                req.get("code", ""),
                req.get("inputData"),
            )
        proto_out.write(json.dumps(resp, default=str) + "\n")
        proto_out.flush()


class KernelSupervisor:
    """
    Serializes execution requests and enforces hard server-side deadlines and crash recovery
    over a persistent Python kernel subprocess.
    """

    def __init__(self, workspace_dir: str = WORKSPACE_DIR) -> None:
        self._lock = threading.Lock()
        self._workspace_dir = workspace_dir
        self._proc: subprocess.Popen[str] | None = None

    def _spawn_worker(self) -> subprocess.Popen[str]:
        env = os.environ.copy()
        env["MJ_PYTHON_WORKSPACE_DIR"] = self._workspace_dir
        proc = subprocess.Popen(
            [sys.executable, os.path.abspath(__file__), "--worker"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
            env=env,
        )
        assert proc.stdout is not None
        ready_line = self._readline_with_timeout(proc.stdout, 15.0)
        if not ready_line:
            self._terminate_proc(proc)
            raise RuntimeError("Python kernel worker failed to signal readiness")
        return proc

    def _ensure_worker(self) -> subprocess.Popen[str]:
        if self._proc is None or self._proc.poll() is not None:
            self._proc = self._spawn_worker()
        return self._proc

    @staticmethod
    def _terminate_proc(proc: subprocess.Popen[str] | None) -> None:
        if proc is None:
            return
        try:
            if proc.poll() is None:
                proc.kill()
            proc.wait(timeout=2.0)
        except Exception:
            pass
        for stream in (proc.stdin, proc.stdout, proc.stderr):
            if stream is not None:
                try:
                    stream.close()
                except Exception:
                    pass

    @staticmethod
    def _readline_with_timeout(stream: Any, timeout_seconds: float) -> str | None:
        fd = stream.fileno()
        deadline = time.monotonic() + timeout_seconds
        chunks: list[bytes] = []
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return None
            ready, _, _ = select.select([fd], [], [], remaining)
            if not ready:
                return None
            byte = os.read(fd, 1)
            if not byte:
                # EOF (worker crashed or exited)
                return b"".join(chunks).decode("utf-8", errors="replace") if chunks else ""
            chunks.append(byte)
            if byte == b"\n":
                return b"".join(chunks).decode("utf-8", errors="replace")

    def execute(
        self,
        code: str,
        input_data: Any = None,
        timeout_seconds: float | None = None,
        memory_limit_mb: float | None = None,
    ) -> dict[str, Any]:
        eff_timeout = DEFAULT_TIMEOUT_SECONDS
        if isinstance(timeout_seconds, (int, float)) and timeout_seconds > 0:
            eff_timeout = max(MIN_TIMEOUT_SECONDS, min(MAX_TIMEOUT_SECONDS, float(timeout_seconds)))

        with self._lock:
            start = time.monotonic()
            proc = self._ensure_worker()
            assert proc.stdin is not None and proc.stdout is not None

            request_line = json.dumps(
                {
                    "code": code,
                    "inputData": input_data,
                    "memoryLimitMB": memory_limit_mb,
                },
                default=str,
            ) + "\n"
            try:
                proc.stdin.write(request_line)
                proc.stdin.flush()
            except BrokenPipeError:
                self._terminate_proc(proc)
                self._proc = None
                proc = self._ensure_worker()
                assert proc.stdin is not None and proc.stdout is not None
                proc.stdin.write(request_line)
                proc.stdin.flush()

            response_line = self._readline_with_timeout(proc.stdout, eff_timeout)
            elapsed_ms = int((time.monotonic() - start) * 1000)

            if response_line is None:
                # Hard server-side deadline exceeded: terminate worker so late work cannot
                # mutate state after cancellation, and reset kernel cleanly for next call.
                self._terminate_proc(proc)
                self._proc = None
                return {
                    "success": False,
                    "error": f"Code execution timed out after {eff_timeout:.2f}s (kernel reset)",
                    "errorType": "TIMEOUT",
                    "logs": [],
                    "executionTimeMs": elapsed_ms,
                    "kernelReset": True,
                }

            if response_line == "":
                exit_code = proc.poll()
                self._terminate_proc(proc)
                self._proc = None
                is_oom = exit_code in (-9, 137)
                return {
                    "success": False,
                    "error": (
                        "Python kernel exceeded memory limit and was reset"
                        if is_oom
                        else f"Python kernel exited unexpectedly (code={exit_code}) and was reset"
                    ),
                    "errorType": "MEMORY_LIMIT" if is_oom else "RUNTIME_ERROR",
                    "logs": [],
                    "executionTimeMs": elapsed_ms,
                    "kernelReset": True,
                }

            result = json.loads(response_line)
            if "executionTimeMs" not in result:
                result["executionTimeMs"] = elapsed_ms
            return result

    def shutdown(self) -> None:
        with self._lock:
            self._terminate_proc(self._proc)
            self._proc = None


KERNEL_SUPERVISOR = KernelSupervisor()


class KernelHandler(BaseHTTPRequestHandler):
    supervisor: KernelSupervisor = KERNEL_SUPERVISOR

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

        timeout_seconds = payload.get("timeoutSeconds")
        memory_limit_mb = payload.get("memoryLimitMB")
        result = self.supervisor.execute(
            code=code,
            input_data=payload.get("inputData"),
            timeout_seconds=timeout_seconds if isinstance(timeout_seconds, (int, float)) else None,
            memory_limit_mb=memory_limit_mb if isinstance(memory_limit_mb, (int, float)) else None,
        )
        self._send_json(200, result)


class FastThreadingHTTPServer(ThreadingHTTPServer):
    """ThreadingHTTPServer subclass that skips blocking reverse-DNS getfqdn() on bind."""

    def server_bind(self) -> None:
        # Call socketserver.TCPServer.server_bind directly without HTTPServer's blocking getfqdn()
        super(ThreadingHTTPServer.__mro__[2], self).server_bind()
        host, port = self.server_address[:2]
        self.server_name = str(host)
        self.server_port = int(port)


def create_server(host: str = "0.0.0.0", port: int = 80, workspace_dir: str = WORKSPACE_DIR) -> tuple[ThreadingHTTPServer, KernelSupervisor]:
    supervisor = KernelSupervisor(workspace_dir=workspace_dir)

    class BoundKernelHandler(KernelHandler):
        pass

    BoundKernelHandler.supervisor = supervisor
    server = FastThreadingHTTPServer((host, port), BoundKernelHandler)
    return server, supervisor


def main() -> None:
    if "--worker" in sys.argv:
        _run_worker_loop()
        return

    os.makedirs(WORKSPACE_DIR, exist_ok=True)
    os.chdir(WORKSPACE_DIR)
    port = int(os.environ.get("PORT", "80"))
    server = FastThreadingHTTPServer(("0.0.0.0", port), KernelHandler)
    try:
        server.serve_forever()
    finally:
        KERNEL_SUPERVISOR.shutdown()


if __name__ == "__main__":
    main()
