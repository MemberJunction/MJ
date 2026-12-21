"""
Supervised persistent Python 3.12 kernel HTTP daemon for Agent Substrate
(ActorTemplate: mj-python-datascience).

Architecture & guarantees:
- Execution inside each stateful kernel is strictly serialized by a supervisor condition/lock
  and runs in a supervised persistent worker subprocess so overlapping HTTP requests never race
  on `KERNEL_NAMESPACE`, `input`/`output`, or `sys.stdout`/`sys.stderr`.
- `sys.stdout` and `sys.stderr` are always restored inside a `try/finally` block inside the
  serialized execution boundary.
- Server-side deadlines (`timeoutSeconds`) are anchored at request accept time and cover queue
  wait, worker startup, and active execution. Expired or cancelled queued requests are discarded
  before dispatch without mutating kernel state; active requests that exceed their deadline or
  are cancelled via `/v1/kernel/cancel` kill and replace the worker (`kernelReset: true`) so
  late work can never commit state to subsequent calls.
- Memory limits (`memoryLimitMB`) are applied per request via `resource.RLIMIT_AS` on Linux
  without silently keeping a smaller prior soft limit or swallowing enforcement errors.
- Strict JSON serialization (`allow_nan=False`) rejects non-finite floats (`NaN`, `Infinity`)
  with a structured `RUNTIME_ERROR` so JavaScript clients never fail parsing responses.
- Persistence by effective snapshot fidelity:
  - Warm idle / achieved `MEMORY` fidelity: preserves in-memory kernel variables across turns.
  - Day-1 `DISK`/`ROOTFS` baseline (or downgraded `MEMORY` preference): preserves `/workspace`
    files across suspend/resume; cold wake starts a fresh Python worker process.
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
POLL_SLICE_SECONDS = 0.05
WORKER_READY_CAP_SECONDS = 15.0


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


def _apply_memory_limit(memory_limit_mb: float | None, resource_module: Any = None) -> str | None:
    """
    Applies the requested OS address-space limit (`RLIMIT_AS`) inside the worker subprocess on
    Linux. Always updates the soft limit (both lowering and raising back up to the hard limit)
    so a smaller prior request never leaves a sticky smaller cap for later requests.

    Returns `None` on success (or when not applicable on non-Linux hosts), or an error string
    when enforcement fails so callers never silently swallow failures.
    """
    if memory_limit_mb is None:
        return None
    if resource_module is None and sys.platform != "linux":
        return None

    try:
        res_mod = resource_module
        if res_mod is None:
            import resource as res_mod  # type: ignore[no-redef]

        clamped_mb = max(MIN_MEMORY_MB, min(MAX_MEMORY_MB, int(memory_limit_mb)))
        limit_bytes = clamped_mb * 1024 * 1024
        soft, hard = res_mod.getrlimit(res_mod.RLIMIT_AS)
        if hard != res_mod.RLIM_INFINITY and limit_bytes > hard:
            return (
                f"Requested memoryLimitMB ({clamped_mb} MB) exceeds worker hard RLIMIT_AS "
                f"({hard // (1024 * 1024)} MB)"
            )
        if soft != limit_bytes:
            res_mod.setrlimit(res_mod.RLIMIT_AS, (limit_bytes, hard))
        return None
    except Exception as exc:
        return f"Failed to enforce memoryLimitMB ({memory_limit_mb} MB) via RLIMIT_AS: {exc}"


def _serialize_strict_json(payload: dict[str, Any]) -> str:
    """
    Serializes a kernel response with `allow_nan=False` so non-finite Python floats (`NaN`,
    `Infinity`, `-Infinity`) never produce invalid JSON that JavaScript `response.json()` rejects.
    """
    try:
        return json.dumps(payload, default=str, allow_nan=False)
    except ValueError as exc:
        fallback = {
            "success": False,
            "error": (
                "Execution output contains non-finite numeric values (NaN/Infinity) that cannot "
                f"be serialized to strict JSON: {exc}"
            ),
            "errorType": "RUNTIME_ERROR",
            "logs": payload.get("logs", []) if isinstance(payload.get("logs"), list) else [],
            "executionTimeMs": payload.get("executionTimeMs", 0),
        }
        return json.dumps(fallback, default=str, allow_nan=False)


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
            limit_err: str | None = None
            if isinstance(mem_mb, (int, float)) and mem_mb > 0:
                limit_err = _apply_memory_limit(float(mem_mb))
            if limit_err is not None:
                resp = {
                    "success": False,
                    "error": limit_err,
                    "errorType": "MEMORY_LIMIT",
                    "logs": [],
                    "executionTimeMs": 0,
                }
            else:
                resp = _execute_in_namespace(
                    namespace,
                    req.get("code", ""),
                    req.get("inputData"),
                )
        proto_out.write(_serialize_strict_json(resp) + "\n")
        proto_out.flush()


class KernelSupervisor:
    """
    Serializes execution requests and enforces hard server-side deadlines (covering queue wait,
    worker startup, and active execution), caller cancellation, and crash recovery over a
    persistent Python kernel subprocess.
    """

    def __init__(self, workspace_dir: str = WORKSPACE_DIR) -> None:
        self._cond = threading.Condition()
        self._busy = False
        self._workspace_dir = workspace_dir
        self._proc: subprocess.Popen[str] | None = None
        self._requests_lock = threading.Lock()
        self._active_requests: dict[str, threading.Event] = {}
        # Retains cancel intent for requestIds whose /v1/kernel/cancel arrived before /v1/kernel/execute registered.
        self._pre_cancelled: dict[str, float] = {}

    def _prune_pre_cancelled_locked(self, now: float) -> None:
        cutoff = now - 300.0
        stale = [rid for rid, ts in self._pre_cancelled.items() if ts < cutoff]
        for rid in stale:
            self._pre_cancelled.pop(rid, None)
        while len(self._pre_cancelled) > 1024:
            oldest_key = next(iter(self._pre_cancelled))
            self._pre_cancelled.pop(oldest_key, None)

    def cancel(self, request_id: str) -> bool:
        """Signals cancellation for a queued, running, or not-yet-registered execution request."""
        if not request_id:
            return False
        with self._requests_lock:
            event = self._active_requests.get(request_id)
            if event is not None:
                event.set()
            else:
                now = time.monotonic()
                self._prune_pre_cancelled_locked(now)
                self._pre_cancelled[request_id] = now
        with self._cond:
            self._cond.notify_all()
        return True

    def _spawn_worker(
        self,
        deadline: float,
        cancel_event: threading.Event | None,
    ) -> tuple[subprocess.Popen[str] | None, str | None]:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return None, "timeout"
        if cancel_event is not None and cancel_event.is_set():
            return None, "cancelled"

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
        ready_deadline = min(deadline, time.monotonic() + WORKER_READY_CAP_SECONDS)
        ready_line, abort_reason = self._readline_until(proc.stdout, ready_deadline, cancel_event)
        if abort_reason is not None or not ready_line:
            self._terminate_proc(proc)
            return None, abort_reason or "startup_failed"
        return proc, None

    def _ensure_worker(
        self,
        deadline: float,
        cancel_event: threading.Event | None,
    ) -> tuple[subprocess.Popen[str] | None, str | None]:
        if self._proc is None or self._proc.poll() is not None:
            proc, reason = self._spawn_worker(deadline, cancel_event)
            if proc is None:
                return None, reason
            self._proc = proc
        return self._proc, None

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
    def _write_line_until(
        stream: Any,
        payload: str,
        deadline: float,
        cancel_event: threading.Event | None,
    ) -> str | None:
        """
        Writes UTF-8 `payload` to worker stdin using non-blocking `select` slices bounded by
        `deadline` and `cancel_event`, preventing large payloads or stalled workers from blocking
        indefinitely past the request deadline. Returns `None` on success or abort reason string.
        """
        fd = stream.fileno()
        data = payload.encode("utf-8")
        view = memoryview(data)
        written = 0
        was_blocking = os.get_blocking(fd)
        try:
            os.set_blocking(fd, False)
            while written < len(data):
                if cancel_event is not None and cancel_event.is_set():
                    return "cancelled"
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return "timeout"
                _, writable, _ = select.select([], [fd], [], min(remaining, POLL_SLICE_SECONDS))
                if not writable:
                    continue
                try:
                    n = os.write(fd, view[written:])
                    if n == 0:
                        return "broken_pipe"
                    written += n
                except BlockingIOError:
                    continue
                except BrokenPipeError:
                    return "broken_pipe"
            return None
        finally:
            try:
                os.set_blocking(fd, was_blocking)
            except Exception:
                pass

    @staticmethod
    def _readline_until(
        stream: Any,
        deadline: float,
        cancel_event: threading.Event | None,
    ) -> tuple[str | None, str | None]:
        """
        Reads one newline-delimited UTF-8 line from `stream` until `deadline` or `cancel_event`.
        Returns `(line, None)` on data/EOF, or `(None, 'timeout'|'cancelled')` when aborted.
        """
        fd = stream.fileno()
        chunks: list[bytes] = []
        while True:
            if cancel_event is not None and cancel_event.is_set():
                return None, "cancelled"
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return None, "timeout"
            wait_slice = min(remaining, POLL_SLICE_SECONDS)
            ready, _, _ = select.select([fd], [], [], wait_slice)
            if not ready:
                continue
            byte = os.read(fd, 1)
            if not byte:
                # EOF (worker crashed or exited)
                return (b"".join(chunks).decode("utf-8", errors="replace") if chunks else ""), None
            chunks.append(byte)
            if byte == b"\n":
                return b"".join(chunks).decode("utf-8", errors="replace"), None

    def _acquire_slot(self, deadline: float, cancel_event: threading.Event | None) -> str | None:
        """Waits for exclusive worker ownership until `deadline` or `cancel_event`."""
        with self._cond:
            while self._busy:
                if cancel_event is not None and cancel_event.is_set():
                    return "cancelled"
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return "timeout"
                self._cond.wait(timeout=min(remaining, POLL_SLICE_SECONDS))
            if cancel_event is not None and cancel_event.is_set():
                return "cancelled"
            if deadline - time.monotonic() <= 0:
                return "timeout"
            self._busy = True
            return None

    def _release_slot(self) -> None:
        with self._cond:
            self._busy = False
            self._cond.notify_all()

    def execute(
        self,
        code: str,
        input_data: Any = None,
        timeout_seconds: float | None = None,
        memory_limit_mb: float | None = None,
        request_id: str | None = None,
        cancel_event: threading.Event | None = None,
    ) -> dict[str, Any]:
        eff_timeout = DEFAULT_TIMEOUT_SECONDS
        if isinstance(timeout_seconds, (int, float)) and timeout_seconds > 0:
            eff_timeout = max(MIN_TIMEOUT_SECONDS, min(MAX_TIMEOUT_SECONDS, float(timeout_seconds)))

        accepted_at = time.monotonic()
        deadline = accepted_at + eff_timeout
        effective_cancel = cancel_event if cancel_event is not None else threading.Event()

        if request_id:
            with self._requests_lock:
                if self._pre_cancelled.pop(request_id, None) is not None:
                    effective_cancel.set()
                self._active_requests[request_id] = effective_cancel

        acquired = False
        try:
            wait_abort = self._acquire_slot(deadline, effective_cancel)
            if wait_abort is not None:
                elapsed_ms = int((time.monotonic() - accepted_at) * 1000)
                if wait_abort == "cancelled":
                    return {
                        "success": False,
                        "error": "Code execution was cancelled while queued",
                        "errorType": "TIMEOUT",
                        "logs": [],
                        "executionTimeMs": elapsed_ms,
                        "kernelReset": False,
                    }
                return {
                    "success": False,
                    "error": f"Code execution timed out after {eff_timeout:.2f}s while queued",
                    "errorType": "TIMEOUT",
                    "logs": [],
                    "executionTimeMs": elapsed_ms,
                    "kernelReset": False,
                }
            acquired = True

            proc, spawn_err = self._ensure_worker(deadline, effective_cancel)
            if proc is None:
                elapsed_ms = int((time.monotonic() - accepted_at) * 1000)
                if spawn_err == "cancelled":
                    return {
                        "success": False,
                        "error": "Code execution was cancelled during kernel startup",
                        "errorType": "TIMEOUT",
                        "logs": [],
                        "executionTimeMs": elapsed_ms,
                        "kernelReset": True,
                    }
                if spawn_err == "timeout":
                    return {
                        "success": False,
                        "error": f"Code execution timed out after {eff_timeout:.2f}s during kernel startup",
                        "errorType": "TIMEOUT",
                        "logs": [],
                        "executionTimeMs": elapsed_ms,
                        "kernelReset": True,
                    }
                return {
                    "success": False,
                    "error": "Python kernel worker failed to signal readiness",
                    "errorType": "RUNTIME_ERROR",
                    "logs": [],
                    "executionTimeMs": elapsed_ms,
                    "kernelReset": True,
                }

            # Re-check deadline/cancellation immediately before writing to worker stdin.
            if effective_cancel.is_set() or deadline - time.monotonic() <= 0:
                elapsed_ms = int((time.monotonic() - accepted_at) * 1000)
                was_cancel = effective_cancel.is_set()
                return {
                    "success": False,
                    "error": (
                        "Code execution was cancelled before dispatch"
                        if was_cancel
                        else f"Code execution timed out after {eff_timeout:.2f}s before dispatch"
                    ),
                    "errorType": "TIMEOUT",
                    "logs": [],
                    "executionTimeMs": elapsed_ms,
                    "kernelReset": False,
                }

            assert proc.stdin is not None and proc.stdout is not None
            request_line = json.dumps(
                {
                    "code": code,
                    "inputData": input_data,
                    "memoryLimitMB": memory_limit_mb,
                },
                default=str,
            ) + "\n"
            write_err = self._write_line_until(proc.stdin, request_line, deadline, effective_cancel)
            if write_err == "broken_pipe":
                self._terminate_proc(proc)
                self._proc = None
                proc, retry_err = self._ensure_worker(deadline, effective_cancel)
                if proc is None:
                    elapsed_ms = int((time.monotonic() - accepted_at) * 1000)
                    return {
                        "success": False,
                        "error": (
                            f"Code execution timed out after {eff_timeout:.2f}s while restarting kernel"
                            if retry_err == "timeout"
                            else "Python kernel worker restart aborted"
                        ),
                        "errorType": "TIMEOUT" if retry_err in ("timeout", "cancelled") else "RUNTIME_ERROR",
                        "logs": [],
                        "executionTimeMs": elapsed_ms,
                        "kernelReset": True,
                    }
                assert proc.stdin is not None and proc.stdout is not None
                write_err = self._write_line_until(proc.stdin, request_line, deadline, effective_cancel)

            if write_err is not None:
                self._terminate_proc(proc)
                self._proc = None
                elapsed_ms = int((time.monotonic() - accepted_at) * 1000)
                return {
                    "success": False,
                    "error": (
                        "Code execution was cancelled while sending request to kernel (kernel reset)"
                        if write_err == "cancelled"
                        else f"Code execution timed out after {eff_timeout:.2f}s while sending request to kernel (kernel reset)"
                        if write_err == "timeout"
                        else "Python kernel worker stdin closed unexpectedly (kernel reset)"
                    ),
                    "errorType": "TIMEOUT" if write_err in ("timeout", "cancelled") else "RUNTIME_ERROR",
                    "logs": [],
                    "executionTimeMs": elapsed_ms,
                    "kernelReset": True,
                }

            response_line, read_abort = self._readline_until(proc.stdout, deadline, effective_cancel)
            elapsed_ms = int((time.monotonic() - accepted_at) * 1000)

            if read_abort is not None or response_line is None:
                # Hard server-side deadline/cancellation: terminate worker so late work cannot
                # mutate state after cancellation, and reset kernel cleanly for next call.
                self._terminate_proc(proc)
                self._proc = None
                return {
                    "success": False,
                    "error": (
                        "Code execution was cancelled by caller (kernel reset)"
                        if read_abort == "cancelled"
                        else f"Code execution timed out after {eff_timeout:.2f}s (kernel reset)"
                    ),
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
        finally:
            if acquired:
                self._release_slot()
            if request_id:
                with self._requests_lock:
                    self._active_requests.pop(request_id, None)

    def shutdown(self) -> None:
        with self._cond:
            while self._busy:
                self._cond.wait(timeout=0.05)
            self._terminate_proc(self._proc)
            self._proc = None


KERNEL_SUPERVISOR = KernelSupervisor()


class KernelHandler(BaseHTTPRequestHandler):
    supervisor: KernelSupervisor = KERNEL_SUPERVISOR

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return

    def _send_json(self, status: int, body: dict[str, Any]) -> None:
        raw = _serialize_strict_json(body).encode("utf-8")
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
        if self.path == "/v1/kernel/cancel":
            length = int(self.headers.get("Content-Length", "0"))
            try:
                payload = json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}
            except Exception as exc:
                self._send_json(400, {"cancelled": False, "error": f"Invalid JSON: {exc}"})
                return
            req_id = payload.get("requestId", "")
            cancelled = self.supervisor.cancel(req_id) if isinstance(req_id, str) else False
            self._send_json(200, {"cancelled": cancelled, "requestId": req_id})
            return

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
        request_id = payload.get("requestId")
        result = self.supervisor.execute(
            code=code,
            input_data=payload.get("inputData"),
            timeout_seconds=timeout_seconds if isinstance(timeout_seconds, (int, float)) else None,
            memory_limit_mb=memory_limit_mb if isinstance(memory_limit_mb, (int, float)) else None,
            request_id=request_id if isinstance(request_id, str) and request_id.strip() else None,
        )
        try:
            self._send_json(200, result)
        except (BrokenPipeError, ConnectionResetError):
            # Client already disconnected while waiting for response.
            return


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
