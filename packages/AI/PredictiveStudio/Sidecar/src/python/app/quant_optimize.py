"""Constrained linear and mixed-integer linear optimization endpoint (`POST /quant/optimize`).

Uses ``scipy.optimize.linprog`` (HiGHS) for pure continuous LPs and ``scipy.optimize.milp``
(HiGHS) when any variable carries ``integer`` or ``binary`` integrality. Zero extra dependencies
beyond the already-pinned ``numpy`` and ``scipy`` packages.
"""

from __future__ import annotations

import atexit
import heapq
import math
import os
import pickle
import selectors
import struct
import subprocess
import sys
import threading
import time
from types import SimpleNamespace
from typing import Dict, List, Literal, Optional, Set, Tuple

import numpy as np
from pydantic import BaseModel, Field
from scipy.optimize import Bounds, LinearConstraint, linprog, milp

from .failures import RequestRefused

Sense = Literal["maximize", "minimize"]
IntegralityKind = Literal["continuous", "integer", "binary"]
OptimizeStatus = Literal["optimal", "infeasible", "unbounded", "iteration_limit", "error"]

# Well below the TypeScript MLSidecar default 300s request timeout so runaway MILPs
# terminate cleanly inside Python instead of leaving worker threads and RSS tied up.
DEFAULT_TIME_LIMIT_SECONDS = 30.0
MIN_POSITIVE_TIME_LIMIT_SECONDS = 1e-6
FEASIBILITY_ABS_TOL = 1e-6
FEASIBILITY_REL_TOL = 1e-7
FEASIBILITY_EVAL_REL_TOL = 1e-14
MIP_GAP_NUMERICAL_TOL = 1e-9
MIP_ABS_GAP_TOL = 1e-6
MIP_ABS_GAP_REL_TERM_TOL = 1e-9
MIP_GAP_DENOM_FLOOR = 1e-10
RAY_IMPROVEMENT_REL_TOL = 1e-9
RAY_CONSTRAINT_REL_TOL = 1e-8
MAX_BOUND_PROP_PASSES = 20
BOUND_PROP_REL_PAD = 1e-14
BOUND_PROP_MAX_PAD = 1e-7
BOUND_PROP_INT_PAD = 1e-9
BOUND_PROP_REL_IMPROVE = 1e-9
BOUND_PROP_REL_CHANGE = 1e-6
BOUND_PROP_CONFLICT_TOL = 1e-7
LARGE_COEFF_RATIO_THRESHOLD = 1e5
CROSS_CHECK_REL_TOL = 1e-6
CROSS_CHECK_ABS_TOL = 1e-6
DIRECT_SUM_NZ_LIMIT = 64
MAX_NOPRE_WORKERS = 4
WORKER_KILL_WAIT_SECONDS = 2.0
WORKER_ALARM_GRACE_SECONDS = 2
# POSIX alarm(2) takes an unsigned int and macOS clamps values above 1e8 s (~3.17 years).
MAX_WORKER_ALARM_SECONDS = 100_000_000
# Well below macOS select(2) and Linux epoll(2) (~2.1e6 s) timeout limits.
MAX_SELECT_TIMEOUT_SECONDS = 3600.0
WORKER_HEADER_STRUCT = struct.Struct(">Q")

_SCIPY_MILP = milp

_NOPRE_WORKER_SOURCE = """
import math
import os
import pickle
import signal
import struct
import sys

_ALARM_GRACE_SECONDS = __ALARM_GRACE_SECONDS__
_MAX_ALARM_SECONDS = __MAX_ALARM_SECONDS__
_HAS_SIGALRM = os.name == "posix" and hasattr(signal, "SIGALRM") and hasattr(signal, "alarm")
if _HAS_SIGALRM:
    signal.signal(signal.SIGALRM, signal.SIG_DFL)

_proto_fd = os.dup(1)
_devnull_fd = os.open(os.devnull, os.O_WRONLY)
os.dup2(_devnull_fd, 1)
os.close(_devnull_fd)
_proto_in = sys.stdin.buffer
_proto_out = os.fdopen(_proto_fd, "wb", buffering=0)
_HEADER = struct.Struct(">Q")

import numpy as np
from scipy.optimize import Bounds, LinearConstraint, milp


def _read_exact(n):
    chunks = []
    remaining = n
    while remaining > 0:
        chunk = _proto_in.read(remaining)
        if not chunk:
            return None
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


while True:
    hdr = _read_exact(_HEADER.size)
    if hdr is None:
        break
    (size,) = _HEADER.unpack(hdr)
    payload = _read_exact(size)
    if payload is None:
        break
    try:
        req = pickle.loads(payload)
        constraints = []
        if req["a_ub"] is not None and req["b_ub"] is not None:
            constraints.append(LinearConstraint(req["a_ub"], -np.inf, req["b_ub"]))
        if req["a_eq"] is not None and req["b_eq"] is not None:
            constraints.append(LinearConstraint(req["a_eq"], req["b_eq"], req["b_eq"]))
        alarm_set = False
        if _HAS_SIGALRM:
            raw_limit = req.get("options", {}).get("time_limit")
            if raw_limit is not None:
                limit_val = float(raw_limit)
                if math.isfinite(limit_val) and limit_val > 0.0:
                    if limit_val >= _MAX_ALARM_SECONDS:
                        alarm_seconds = _MAX_ALARM_SECONDS
                    else:
                        alarm_seconds = min(
                            max(1, math.ceil(limit_val) + _ALARM_GRACE_SECONDS),
                            _MAX_ALARM_SECONDS,
                        )
                    signal.alarm(alarm_seconds)
                    alarm_set = True
        try:
            res = milp(
                c=req["c"],
                integrality=req["integ"],
                bounds=Bounds(req["lb"], req["ub"]),
                constraints=constraints if constraints else None,
                options=req["options"],
            )
        finally:
            if alarm_set:
                signal.alarm(0)
        raw_x = getattr(res, "x", None)
        raw_fun = getattr(res, "fun", None)
        raw_dual = getattr(res, "mip_dual_bound", None)
        raw_gap = getattr(res, "mip_gap", None)
        resp = {
            "status": int(res.status),
            "success": bool(res.success),
            "x": None if raw_x is None else np.asarray(raw_x, dtype=np.float64),
            "fun": None if raw_fun is None else float(raw_fun),
            "mip_dual_bound": None if raw_dual is None else float(raw_dual),
            "mip_gap": None if raw_gap is None else float(raw_gap),
            "message": str(getattr(res, "message", "")),
        }
    except Exception as exc:
        resp = {
            "status": 4,
            "success": False,
            "x": None,
            "fun": None,
            "mip_dual_bound": None,
            "mip_gap": None,
            "message": f"MILP subprocess error: {exc}",
        }
    body = pickle.dumps(resp, protocol=5)
    _proto_out.write(_HEADER.pack(len(body)))
    _proto_out.write(body)
""".replace("__ALARM_GRACE_SECONDS__", str(WORKER_ALARM_GRACE_SECONDS)).replace(
    "__MAX_ALARM_SECONDS__", str(MAX_WORKER_ALARM_SECONDS)
)


class _NopreWorker:
    """Reusable subprocess handle for killable ``presolve=False`` MILP solves."""

    def __init__(self, proc: subprocess.Popen[bytes]) -> None:
        self.proc = proc


_NOPRE_POOL_LOCK = threading.Lock()
_NOPRE_WORKER_POOL: List[_NopreWorker] = []
_NOPRE_ACTIVE_WORKERS: Set[_NopreWorker] = set()


def _terminate_nopre_worker(worker: _NopreWorker) -> None:
    with _NOPRE_POOL_LOCK:
        _NOPRE_ACTIVE_WORKERS.discard(worker)
    proc = worker.proc
    try:
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=WORKER_KILL_WAIT_SECONDS)
    except Exception:
        pass
    for stream in (proc.stdin, proc.stdout):
        if stream is not None:
            try:
                stream.close()
            except Exception:
                pass


def _shutdown_nopre_workers() -> None:
    with _NOPRE_POOL_LOCK:
        workers = list(_NOPRE_WORKER_POOL) + list(_NOPRE_ACTIVE_WORKERS)
        _NOPRE_WORKER_POOL.clear()
        _NOPRE_ACTIVE_WORKERS.clear()
    for worker in workers:
        _terminate_nopre_worker(worker)


atexit.register(_shutdown_nopre_workers)


def _acquire_nopre_worker() -> _NopreWorker:
    while True:
        with _NOPRE_POOL_LOCK:
            worker = _NOPRE_WORKER_POOL.pop() if _NOPRE_WORKER_POOL else None
            if worker is not None:
                _NOPRE_ACTIVE_WORKERS.add(worker)
        if worker is None:
            break
        if worker.proc.poll() is None:
            return worker
        _terminate_nopre_worker(worker)

    env = os.environ.copy()
    env.setdefault("OMP_NUM_THREADS", "1")
    env.setdefault("OPENBLAS_NUM_THREADS", "1")
    env.setdefault("MKL_NUM_THREADS", "1")
    env.setdefault("NUMEXPR_NUM_THREADS", "1")
    proc = subprocess.Popen(
        [sys.executable, "-c", _NOPRE_WORKER_SOURCE],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        bufsize=0,
        env=env,
    )
    worker = _NopreWorker(proc)
    with _NOPRE_POOL_LOCK:
        _NOPRE_ACTIVE_WORKERS.add(worker)
    return worker


def _release_nopre_worker(worker: _NopreWorker) -> None:
    if worker.proc.poll() is not None:
        _terminate_nopre_worker(worker)
        return
    with _NOPRE_POOL_LOCK:
        _NOPRE_ACTIVE_WORKERS.discard(worker)
        if len(_NOPRE_WORKER_POOL) < MAX_NOPRE_WORKERS:
            _NOPRE_WORKER_POOL.append(worker)
            return
    _terminate_nopre_worker(worker)


def _write_with_deadline(fd: int, data: bytes, hard_deadline: float) -> bool:
    view = memoryview(data)
    written = 0
    total = len(data)
    with selectors.DefaultSelector() as sel:
        sel.register(fd, selectors.EVENT_WRITE)
        while written < total:
            rem = hard_deadline - time.monotonic()
            if rem <= 0.0:
                return False
            events = sel.select(timeout=min(rem, MAX_SELECT_TIMEOUT_SECONDS))
            if not events:
                if hard_deadline - time.monotonic() <= 0.0:
                    return False
                continue
            try:
                n = os.write(fd, view[written:])
            except BlockingIOError:
                continue
            if n == 0:
                raise BrokenPipeError("MILP worker stdin closed unexpectedly.")
            written += n
    return True


def _read_exact_with_deadline(fd: int, n_bytes: int, hard_deadline: float) -> Optional[bytes]:
    chunks: List[bytes] = []
    remaining = n_bytes
    with selectors.DefaultSelector() as sel:
        sel.register(fd, selectors.EVENT_READ)
        while remaining > 0:
            rem = hard_deadline - time.monotonic()
            if rem <= 0.0:
                return None
            events = sel.select(timeout=min(rem, MAX_SELECT_TIMEOUT_SECONDS))
            if not events:
                if hard_deadline - time.monotonic() <= 0.0:
                    return None
                continue
            try:
                chunk = os.read(fd, remaining)
            except BlockingIOError:
                continue
            if not chunk:
                raise EOFError("MILP worker stdout closed unexpectedly.")
            chunks.append(chunk)
            remaining -= len(chunk)
    return b"".join(chunks)


def _timeout_milp_result(message: str) -> object:
    return SimpleNamespace(
        status=1,
        success=False,
        x=None,
        fun=None,
        mip_dual_bound=None,
        mip_gap=None,
        message=message,
    )


def _error_milp_result(message: str) -> object:
    return SimpleNamespace(
        status=4,
        success=False,
        x=None,
        fun=None,
        mip_dual_bound=None,
        mip_gap=None,
        message=message,
    )


def _run_milp_presolve_disabled(
    c: np.ndarray,
    integ: np.ndarray,
    lb: np.ndarray,
    ub: np.ndarray,
    a_ub: Optional[np.ndarray],
    b_ub: Optional[np.ndarray],
    a_eq: Optional[np.ndarray],
    b_eq: Optional[np.ndarray],
    timeout: float,
    mip_rel_gap: Optional[float] = None,
) -> object:
    """Run ``scipy.optimize.milp`` with ``presolve=False`` under a hard killable deadline.

    HiGHS can ignore ``time_limit`` and hang indefinitely in C++ when ``presolve=False`` is
    combined with large big-M domains. Executing these calls in a killable subprocess enforces
    the wall-clock deadline outside HiGHS so FastAPI worker threads are never trapped.
    """
    options: Dict[str, object] = {"presolve": False, "time_limit": max(timeout, MIN_POSITIVE_TIME_LIMIT_SECONDS)}
    if mip_rel_gap is not None:
        options["mip_rel_gap"] = mip_rel_gap

    # Preserve unit tests that monkeypatch `quant_optimize.milp`.
    if milp is not _SCIPY_MILP:
        return milp(
            c=c,
            integrality=integ,
            bounds=Bounds(lb, ub),
            constraints=_build_linear_constraints(a_ub, b_ub, a_eq, b_eq),
            options=options,
        )

    hard_deadline = time.monotonic() + max(timeout, MIN_POSITIVE_TIME_LIMIT_SECONDS)
    payload = pickle.dumps(
        {
            "c": c,
            "integ": integ,
            "lb": lb,
            "ub": ub,
            "a_ub": a_ub,
            "b_ub": b_ub,
            "a_eq": a_eq,
            "b_eq": b_eq,
            "options": options,
        },
        protocol=5,
    )
    frame = WORKER_HEADER_STRUCT.pack(len(payload)) + payload

    worker: Optional[_NopreWorker] = None
    reusable = False
    try:
        worker = _acquire_nopre_worker()
        if worker.proc.stdin is None or worker.proc.stdout is None:
            return _error_milp_result("MILP worker pipes unavailable.")
        if os.name == "posix" and hasattr(os, "set_blocking"):
            stdin_fd = worker.proc.stdin.fileno()
            stdout_fd = worker.proc.stdout.fileno()
            os.set_blocking(stdin_fd, False)
            os.set_blocking(stdout_fd, False)

            if not _write_with_deadline(stdin_fd, frame, hard_deadline):
                return _timeout_milp_result(
                    "MILP solve with presolve disabled exceeded wall-clock time limit and was terminated."
                )
            hdr = _read_exact_with_deadline(stdout_fd, WORKER_HEADER_STRUCT.size, hard_deadline)
            if hdr is None:
                return _timeout_milp_result(
                    "MILP solve with presolve disabled exceeded wall-clock time limit and was terminated."
                )
            (resp_size,) = WORKER_HEADER_STRUCT.unpack(hdr)
            resp_bytes = _read_exact_with_deadline(stdout_fd, resp_size, hard_deadline)
            if resp_bytes is None:
                return _timeout_milp_result(
                    "MILP solve with presolve disabled exceeded wall-clock time limit and was terminated."
                )
            resp = pickle.loads(resp_bytes)
            reusable = True
            return SimpleNamespace(**resp)

        # Portable fallback for non-POSIX platforms: one-shot communicate with timeout.
        rem = hard_deadline - time.monotonic()
        if rem <= 0.0:
            return _timeout_milp_result(
                "MILP solve with presolve disabled exceeded wall-clock time limit and was terminated."
            )
        out, _ = worker.proc.communicate(input=frame, timeout=rem)
        if len(out) < WORKER_HEADER_STRUCT.size:
            return _error_milp_result("MILP worker exited without returning a result.")
        (resp_size,) = WORKER_HEADER_STRUCT.unpack(out[: WORKER_HEADER_STRUCT.size])
        resp_bytes = out[WORKER_HEADER_STRUCT.size : WORKER_HEADER_STRUCT.size + resp_size]
        if len(resp_bytes) != resp_size:
            return _error_milp_result("MILP worker returned a truncated result.")
        resp = pickle.loads(resp_bytes)
        return SimpleNamespace(**resp)
    except subprocess.TimeoutExpired:
        return _timeout_milp_result(
            "MILP solve with presolve disabled exceeded wall-clock time limit and was terminated."
        )
    except Exception as exc:
        return _error_milp_result(f"MILP solve with presolve disabled failed: {exc}")
    finally:
        if worker is not None:
            if reusable:
                _release_nopre_worker(worker)
            else:
                _terminate_nopre_worker(worker)


class OptimizeRequest(BaseModel):
    """``POST /quant/optimize`` request payload."""

    sense: Sense = "maximize"
    objective: List[float]
    variable_names: Optional[List[str]] = None
    bounds: Optional[List[Tuple[Optional[float], Optional[float]]]] = None
    integrality: Optional[List[IntegralityKind]] = None
    A_ub: Optional[List[List[float]]] = None
    b_ub: Optional[List[float]] = None
    A_eq: Optional[List[List[float]]] = None
    b_eq: Optional[List[float]] = None
    mip_rel_gap: float = 0.0
    time_limit: Optional[float] = None


class ConstraintSlacks(BaseModel):
    """Constraint slacks/residuals evaluated at the optimal solution vector."""

    ub_slacks: List[float] = Field(default_factory=list)
    eq_residuals: List[float] = Field(default_factory=list)


class OptimizeResponse(BaseModel):
    """``POST /quant/optimize`` response payload."""

    status: OptimizeStatus
    feasible: bool
    objective_value: Optional[float] = None
    solution: Optional[List[float]] = None
    solution_by_name: Optional[Dict[str, float]] = None
    constraint_slacks: Optional[ConstraintSlacks] = None
    mip_gap: Optional[float] = None
    message: str


def _assert_finite_vector(vec: List[float], label: str) -> np.ndarray:
    if any(not math.isfinite(float(v)) for v in vec):
        raise RequestRefused(f"{label} must contain only finite numbers.")
    return np.asarray(vec, dtype=np.float64)


def _assert_finite_matrix(
    mat: List[List[float]], expected_cols: int, label: str
) -> np.ndarray:
    if len(mat) == 0:
        raise RequestRefused(f"{label} must not be empty when supplied.")
    for row_idx, row in enumerate(mat):
        if len(row) != expected_cols:
            raise RequestRefused(
                f"{label}[{row_idx}] has {len(row)} columns, expected {expected_cols}."
            )
        if any(not math.isfinite(float(v)) for v in row):
            raise RequestRefused(f"{label}[{row_idx}] must contain only finite numbers.")
    return np.asarray(mat, dtype=np.float64)


def _validate_and_resolve_bounds(
    req: OptimizeRequest, n_vars: int
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    if req.integrality is not None and len(req.integrality) != n_vars:
        raise RequestRefused(
            f"integrality length ({len(req.integrality)}) must match objective length ({n_vars})."
        )
    if req.bounds is not None and len(req.bounds) != n_vars:
        raise RequestRefused(
            f"bounds length ({len(req.bounds)}) must match objective length ({n_vars})."
        )

    integ = np.zeros(n_vars, dtype=np.int64)
    lb = np.zeros(n_vars, dtype=np.float64)
    ub = np.full(n_vars, np.inf, dtype=np.float64)

    for i in range(n_vars):
        kind: IntegralityKind = req.integrality[i] if req.integrality is not None else "continuous"
        if kind == "binary":
            integ[i] = 1
            lb[i] = 0.0
            ub[i] = 1.0
        elif kind == "integer":
            integ[i] = 1
            lb[i] = 0.0
            ub[i] = np.inf
        else:
            integ[i] = 0

        if req.bounds is not None:
            raw_lo, raw_hi = req.bounds[i]
            if raw_lo is not None:
                lo_val = float(raw_lo)
                if not math.isfinite(lo_val):
                    raise RequestRefused(f"bounds[{i}][0] must be finite or null.")
                lb[i] = max(lb[i], lo_val) if kind == "binary" else lo_val
            elif kind != "binary":
                lb[i] = -np.inf
            if raw_hi is not None:
                hi_val = float(raw_hi)
                if not math.isfinite(hi_val):
                    raise RequestRefused(f"bounds[{i}][1] must be finite or null.")
                ub[i] = min(ub[i], hi_val) if kind == "binary" else hi_val

        if lb[i] > ub[i]:
            raise RequestRefused(f"bounds[{i}] lower bound ({lb[i]}) exceeds upper bound ({ub[i]}).")

    return lb, ub, integ


def _validate_constraints(
    req: OptimizeRequest, n_vars: int
) -> Tuple[Optional[np.ndarray], Optional[np.ndarray], Optional[np.ndarray], Optional[np.ndarray]]:
    a_ub: Optional[np.ndarray] = None
    b_ub: Optional[np.ndarray] = None
    if (req.A_ub is None) != (req.b_ub is None):
        raise RequestRefused("A_ub and b_ub must both be provided or both omitted.")
    if req.A_ub is not None and req.b_ub is not None:
        a_ub = _assert_finite_matrix(req.A_ub, n_vars, "A_ub")
        b_ub = _assert_finite_vector(req.b_ub, "b_ub")
        if a_ub.shape[0] != b_ub.shape[0]:
            raise RequestRefused(
                f"A_ub row count ({a_ub.shape[0]}) must match b_ub length ({b_ub.shape[0]})."
            )

    a_eq: Optional[np.ndarray] = None
    b_eq: Optional[np.ndarray] = None
    if (req.A_eq is None) != (req.b_eq is None):
        raise RequestRefused("A_eq and b_eq must both be provided or both omitted.")
    if req.A_eq is not None and req.b_eq is not None:
        a_eq = _assert_finite_matrix(req.A_eq, n_vars, "A_eq")
        b_eq = _assert_finite_vector(req.b_eq, "b_eq")
        if a_eq.shape[0] != b_eq.shape[0]:
            raise RequestRefused(
                f"A_eq row count ({a_eq.shape[0]}) must match b_eq length ({b_eq.shape[0]})."
            )

    return a_ub, b_ub, a_eq, b_eq


def _map_scipy_status(status: int, success: bool) -> OptimizeStatus:
    if success or status == 0:
        return "optimal"
    if status == 1:
        return "iteration_limit"
    if status == 2:
        return "infeasible"
    if status == 3:
        return "unbounded"
    return "error"


def _extract_mip_gap(res: object) -> Optional[float]:
    raw_gap = getattr(res, "mip_gap", None)
    if raw_gap is None:
        return None
    gap_val = float(raw_gap)
    return gap_val if math.isfinite(gap_val) else None


def _extract_mip_dual_bound(res: object) -> Optional[float]:
    raw_bound = getattr(res, "mip_dual_bound", None)
    if raw_bound is None:
        return None
    bound_val = float(raw_bound)
    return bound_val if math.isfinite(bound_val) else None


def _compute_mip_gap(primal_obj: float, dual_bound: Optional[float]) -> Optional[float]:
    """Compute HiGHS-compatible relative MIP gap in canonical minimization form."""
    if dual_bound is None or not math.isfinite(dual_bound) or not math.isfinite(primal_obj):
        return None
    diff = primal_obj - dual_bound
    if diff <= 0.0:
        return 0.0
    denom = max(abs(primal_obj), MIP_GAP_DENOM_FLOOR)
    gap = diff / denom
    return gap if math.isfinite(gap) else None


def _remaining_time(deadline: float) -> Optional[float]:
    rem = deadline - time.monotonic()
    if rem <= 0.0:
        return None
    return max(rem, MIN_POSITIVE_TIME_LIMIT_SECONDS)


def _to_scipy_bounds(lb: np.ndarray, ub: np.ndarray) -> List[Tuple[Optional[float], Optional[float]]]:
    return [
        (None if np.isinf(lo) else float(lo), None if np.isinf(hi) else float(hi))
        for lo, hi in zip(lb, ub)
    ]


def _build_linear_constraints(
    a_ub: Optional[np.ndarray],
    b_ub: Optional[np.ndarray],
    a_eq: Optional[np.ndarray],
    b_eq: Optional[np.ndarray],
) -> Optional[List[LinearConstraint]]:
    constraints: List[LinearConstraint] = []
    if a_ub is not None and b_ub is not None:
        constraints.append(LinearConstraint(a_ub, -np.inf, b_ub))
    if a_eq is not None and b_eq is not None:
        constraints.append(LinearConstraint(a_eq, b_eq, b_eq))
    return constraints if constraints else None


def _propagate_row_le(
    row: np.ndarray,
    rhs: float,
    lb: np.ndarray,
    ub: np.ndarray,
    integ: np.ndarray,
) -> bool:
    """Apply activity-based bound tightening for a single ``row @ x <= rhs`` inequality.

    Returns ``True`` when at least one variable bound tightened meaningfully. Never declares
    infeasibility or cuts off feasible points due to floating-point rounding.
    """
    nz = np.flatnonzero(row != 0.0)
    if nz.size == 0:
        return False

    term_lbs = np.empty(nz.size, dtype=np.float64)
    inf_count = 0
    inf_pos = -1
    finite_sum = 0.0
    finite_abs_sum = 0.0

    for pos in range(nz.size):
        j = int(nz[pos])
        a = float(row[j])
        bound_val = float(lb[j]) if a > 0.0 else float(ub[j])
        if not math.isfinite(bound_val):
            term_lbs[pos] = -math.inf
            inf_count += 1
            inf_pos = pos
            if inf_count >= 2:
                return False
            continue
        with np.errstate(over="ignore", invalid="ignore"):
            term = a * bound_val
        if not math.isfinite(term):
            term_lbs[pos] = -math.inf
            inf_count += 1
            inf_pos = pos
            if inf_count >= 2:
                return False
            continue
        term_lbs[pos] = term
        finite_sum += term
        finite_abs_sum += abs(term)

    if not math.isfinite(finite_sum) or not math.isfinite(finite_abs_sum):
        return False

    positions = (inf_pos,) if inf_count == 1 else range(nz.size)
    changed = False

    for pos in positions:
        j = int(nz[pos])
        a = float(row[j])
        if inf_count == 1:
            other_min = finite_sum
            other_abs = finite_abs_sum
        else:
            t_j = float(term_lbs[pos])
            other_abs = max(0.0, finite_abs_sum - abs(t_j))
            if nz.size <= DIRECT_SUM_NZ_LIMIT and abs(t_j) > 0.5 * finite_abs_sum:
                recomputed = 0.0
                for k in range(nz.size):
                    if k != pos:
                        recomputed += float(term_lbs[k])
                if math.isfinite(recomputed):
                    other_min = recomputed
                else:
                    other_min = finite_sum - t_j
            else:
                other_min = finite_sum - t_j

        if not math.isfinite(other_min):
            continue

        has_rounding_risk = (other_min != 0.0) or (a != 1.0 and a != -1.0)
        pad = (
            min(BOUND_PROP_REL_PAD * max(1.0, abs(rhs), other_abs), BOUND_PROP_MAX_PAD)
            if has_rounding_risk
            else 0.0
        )
        with np.errstate(over="ignore", invalid="ignore"):
            cand = (rhs - other_min + pad) / a
        if not math.isfinite(cand):
            continue

        if a > 0.0:
            if integ[j] > 0:
                cand = float(math.floor(cand + BOUND_PROP_INT_PAD * max(1.0, abs(cand))))
            cur_lo = float(lb[j])
            if math.isfinite(cur_lo) and cand < cur_lo:
                if cand >= cur_lo - BOUND_PROP_CONFLICT_TOL * max(1.0, abs(cur_lo)):
                    cand = cur_lo
                else:
                    continue
            cur_hi = float(ub[j])
            if not math.isfinite(cur_hi):
                ub[j] = cand
                changed = True
            elif cand < cur_hi - BOUND_PROP_REL_IMPROVE * max(1.0, abs(cur_hi)):
                if cand < cur_hi - BOUND_PROP_REL_CHANGE * max(1.0, abs(cur_hi)):
                    changed = True
                ub[j] = cand
        else:
            if integ[j] > 0:
                cand = float(math.ceil(cand - BOUND_PROP_INT_PAD * max(1.0, abs(cand))))
            cur_hi = float(ub[j])
            if math.isfinite(cur_hi) and cand > cur_hi:
                if cand <= cur_hi + BOUND_PROP_CONFLICT_TOL * max(1.0, abs(cur_hi)):
                    cand = cur_hi
                else:
                    continue
            cur_lo = float(lb[j])
            if not math.isfinite(cur_lo):
                lb[j] = cand
                changed = True
            elif cand > cur_lo + BOUND_PROP_REL_IMPROVE * max(1.0, abs(cur_lo)):
                if cand > cur_lo + BOUND_PROP_REL_CHANGE * max(1.0, abs(cur_lo)):
                    changed = True
                lb[j] = cand

    return changed


def _propagate_bounds(
    lb: np.ndarray,
    ub: np.ndarray,
    integ: np.ndarray,
    a_ub: Optional[np.ndarray],
    b_ub: Optional[np.ndarray],
    a_eq: Optional[np.ndarray],
    b_eq: Optional[np.ndarray],
) -> Tuple[np.ndarray, np.ndarray]:
    """Derive implied finite variable bounds via iterative activity-based propagation (FBBT)."""
    prop_lb = lb.copy()
    prop_ub = ub.copy()
    if a_ub is None and a_eq is None:
        return prop_lb, prop_ub

    for _ in range(MAX_BOUND_PROP_PASSES):
        changed = False
        if a_ub is not None and b_ub is not None:
            for r in range(b_ub.shape[0]):
                if _propagate_row_le(a_ub[r], float(b_ub[r]), prop_lb, prop_ub, integ):
                    changed = True
        if a_eq is not None and b_eq is not None:
            for r in range(b_eq.shape[0]):
                rhs = float(b_eq[r])
                if _propagate_row_le(a_eq[r], rhs, prop_lb, prop_ub, integ):
                    changed = True
                if _propagate_row_le(-a_eq[r], -rhs, prop_lb, prop_ub, integ):
                    changed = True
        if not changed:
            break

    return prop_lb, prop_ub


def _row_has_large_coeff_ratio(row: np.ndarray, rhs: Optional[float] = None) -> bool:
    """Return ``True`` when a row has >= 2 nonzeros with large coefficient or RHS scaling."""
    nz = np.flatnonzero(row != 0.0)
    if nz.size < 2:
        return False
    abs_vals = np.abs(row[nz])
    min_abs = float(np.min(abs_vals))
    max_abs = float(np.max(abs_vals))
    if min_abs <= 0.0:
        return False
    with np.errstate(over="ignore", invalid="ignore"):
        if max_abs / min_abs >= LARGE_COEFF_RATIO_THRESHOLD:
            return True
        if rhs is not None:
            abs_rhs = abs(float(rhs))
            if abs_rhs > 0.0 and max_abs / abs_rhs >= LARGE_COEFF_RATIO_THRESHOLD:
                return True
    return False


def _has_large_coeff_ratio_risk(
    a_ub: Optional[np.ndarray],
    a_eq: Optional[np.ndarray],
    b_ub: Optional[np.ndarray] = None,
    b_eq: Optional[np.ndarray] = None,
) -> bool:
    """Return ``True`` when any constraint row has >= 2 nonzeros with large coefficient/RHS ratio."""
    if a_ub is not None:
        for r in range(a_ub.shape[0]):
            rhs_val = float(b_ub[r]) if b_ub is not None else None
            if _row_has_large_coeff_ratio(a_ub[r], rhs_val):
                return True
    if a_eq is not None:
        for r in range(a_eq.shape[0]):
            rhs_val = float(b_eq[r]) if b_eq is not None else None
            if _row_has_large_coeff_ratio(a_eq[r], rhs_val):
                return True
    return False


def _values_agree(a: Optional[float], b: Optional[float]) -> bool:
    if a is None or b is None:
        return a is None and b is None
    if not (math.isfinite(a) and math.isfinite(b)):
        return False
    scale = max(1.0, abs(a), abs(b))
    return abs(a - b) <= CROSS_CHECK_ABS_TOL + CROSS_CHECK_REL_TOL * scale


def _wrap_res_with_dual_bound(res: object, dual_bound: Optional[float]) -> object:
    return SimpleNamespace(
        status=getattr(res, "status", 0),
        success=getattr(res, "success", True),
        x=getattr(res, "x", None),
        fun=getattr(res, "fun", None),
        mip_dual_bound=dual_bound,
        mip_gap=getattr(res, "mip_gap", None),
        message=getattr(res, "message", ""),
    )


def _crosscheck_presolve_disabled(
    res: object,
    c: np.ndarray,
    integ: np.ndarray,
    lb: np.ndarray,
    ub: np.ndarray,
    a_ub: Optional[np.ndarray],
    b_ub: Optional[np.ndarray],
    a_eq: Optional[np.ndarray],
    b_eq: Optional[np.ndarray],
    mip_rel_gap: float,
    deadline: float,
    message: str,
    orig_lb: Optional[np.ndarray] = None,
    orig_ub: Optional[np.ndarray] = None,
) -> Tuple[OptimizeStatus, Optional[object], str]:
    """Cross-check a presolved optimal MILP result with ``presolve=False``.

    Triggered whenever any constraint row contains two or more nonzeros whose
    ``max_abs / min_abs`` coefficient ratio reaches ``LARGE_COEFF_RATIO_THRESHOLD``,
    regardless of whether variable bounds are tight or unbounded (HiGHS presolve can
    incorrectly fix variables even on small, fully bounded big-M models). When the two
    solves disagree on objective or dual bound, preserves the more conservative dual bound
    and adopts a strictly better feasible non-presolved solution or routes fractional
    iterates into verified branching instead of trusting the presolved result alone.
    """
    rem = _remaining_time(deadline)
    if rem is None:
        return (
            "iteration_limit",
            res,
            "Time limit reached before cross-checking MILP with presolve disabled.",
        )

    check_lb = orig_lb if orig_lb is not None else lb
    check_ub = orig_ub if orig_ub is not None else ub
    has_distinct_orig = not (np.array_equal(check_lb, lb) and np.array_equal(check_ub, ub))

    nopre_res = _run_milp_presolve_disabled(
        c=c,
        integ=integ,
        lb=lb,
        ub=ub,
        a_ub=a_ub,
        b_ub=b_ub,
        a_eq=a_eq,
        b_eq=b_eq,
        timeout=rem,
        mip_rel_gap=mip_rel_gap,
    )
    nopre_code = int(nopre_res.status)
    if nopre_code == 1:
        return (
            "iteration_limit",
            res,
            "Cross-check with presolve disabled hit time limit before confirming optimality.",
        )
    if nopre_code == 2:
        # Check whether presolve=True actually produced a verified integer-feasible witness.
        # If it only passed via HiGHS integrality tolerance on a big-M row, confirm infeasibility
        # with presolve=False on the un-propagated bounds instead of returning 'error'.
        res_x = getattr(res, "x", None)
        pre_ok = False
        if res_x is not None:
            pre_arr = np.asarray(res_x, dtype=np.float64)
            if np.all(np.isfinite(pre_arr)):
                pre_rounded = _round_integer_vars(pre_arr, integ)
                pre_ok, _ = _check_solution_feasibility(
                    pre_rounded, check_lb, check_ub, a_ub, b_ub, a_eq, b_eq
                )
        if not pre_ok:
            if not has_distinct_orig:
                return (
                    "infeasible",
                    None,
                    "Problem is infeasible (confirmed with presolve disabled).",
                )
            rem_orig = _remaining_time(deadline)
            if rem_orig is None:
                return (
                    "iteration_limit",
                    res,
                    "Time limit reached before confirming MILP infeasibility with presolve disabled.",
                )
            orig_nopre_res = _run_milp_presolve_disabled(
                c=c,
                integ=integ,
                lb=check_lb,
                ub=check_ub,
                a_ub=a_ub,
                b_ub=b_ub,
                a_eq=a_eq,
                b_eq=b_eq,
                timeout=rem_orig,
                mip_rel_gap=mip_rel_gap,
            )
            orig_nopre_code = int(orig_nopre_res.status)
            if orig_nopre_code == 1:
                return (
                    "iteration_limit",
                    res,
                    "Cross-check with presolve disabled hit time limit before confirming infeasibility.",
                )
            if orig_nopre_code == 2:
                return (
                    "infeasible",
                    None,
                    "Problem is infeasible (confirmed with presolve disabled).",
                )
            if bool(orig_nopre_res.success) or orig_nopre_code == 0:
                nopre_res = orig_nopre_res
                nopre_code = orig_nopre_code
            else:
                return (
                    "error",
                    None,
                    (
                        "Presolved and non-presolved MILP solves disagreed under large coefficient "
                        f"ratios (presolve=False status={orig_nopre_code}: "
                        f"{getattr(orig_nopre_res, 'message', '')})."
                    ),
                )

    if not (bool(nopre_res.success) or nopre_code == 0):
        return (
            "error",
            None,
            (
                "Presolved and non-presolved MILP solves disagreed under large coefficient "
                f"ratios (presolve=False status={nopre_code}: {getattr(nopre_res, 'message', '')})."
            ),
        )

    raw_fun_pre = getattr(res, "fun", None)
    raw_fun_nopre = getattr(nopre_res, "fun", None)
    fun_pre = float(raw_fun_pre) if raw_fun_pre is not None else None
    fun_nopre = float(raw_fun_nopre) if raw_fun_nopre is not None else None
    dual_pre = _extract_mip_dual_bound(res)
    dual_nopre = _extract_mip_dual_bound(nopre_res)

    if _values_agree(fun_pre, fun_nopre) and _values_agree(dual_pre, dual_nopre):
        return "optimal", res, message

    # Disagreement: take the more conservative (lower, in minimization form) dual bound.
    dual_candidates = [d for d in (dual_pre, dual_nopre) if d is not None]
    conservative_dual = min(dual_candidates) if dual_candidates else None

    nopre_x = getattr(nopre_res, "x", None)
    if nopre_x is not None:
        nopre_arr = np.asarray(nopre_x, dtype=np.float64)
        if np.all(np.isfinite(nopre_arr)):
            nopre_rounded = _round_integer_vars(nopre_arr, integ)
            nopre_ok, _ = _check_solution_feasibility(
                nopre_rounded, check_lb, check_ub, a_ub, b_ub, a_eq, b_eq
            )
            if not nopre_ok:
                # Route the fractional non-presolved iterate through verified branching.
                return (
                    "optimal",
                    _wrap_res_with_dual_bound(nopre_res, conservative_dual),
                    (
                        f"{message} (presolve cross-check disagreed; resolving via verified branching)."
                    ),
                )
            res_x = getattr(res, "x", None)
            pre_arr = np.asarray(res_x, dtype=np.float64) if res_x is not None else None
            if pre_arr is not None and np.all(np.isfinite(pre_arr)):
                pre_rounded = _round_integer_vars(pre_arr, integ)
                pre_ok, _ = _check_solution_feasibility(
                    pre_rounded, check_lb, check_ub, a_ub, b_ub, a_eq, b_eq
                )
                if pre_ok and float(c @ nopre_rounded) < float(c @ pre_rounded):
                    return (
                        "optimal",
                        _wrap_res_with_dual_bound(nopre_res, conservative_dual),
                        f"{message} (presolve cross-check found a better feasible solution).",
                    )
                if not pre_ok and conservative_dual is not None:
                    nopre_obj = float(c @ nopre_rounded)
                    nopre_gap = _compute_mip_gap(nopre_obj, conservative_dual)
                    nopre_scale = _objective_term_scale(c, nopre_rounded)
                    if _gap_within_tolerance(
                        nopre_gap, mip_rel_gap, nopre_obj, conservative_dual, nopre_scale
                    ):
                        return (
                            "optimal",
                            _wrap_res_with_dual_bound(nopre_res, conservative_dual),
                            f"{message} (presolve cross-check found a verified optimal solution).",
                        )
            else:
                return (
                    "optimal",
                    _wrap_res_with_dual_bound(nopre_res, conservative_dual),
                    f"{message} (presolve cross-check provided a verified feasible solution).",
                )

    return (
        "optimal",
        _wrap_res_with_dual_bound(res, conservative_dual),
        (
            f"{message} (presolve cross-check disagreed on dual bound; "
            "using conservative dual bound)."
        ),
    )


def _find_improving_ray(
    c: np.ndarray,
    a_ub: Optional[np.ndarray],
    a_eq: Optional[np.ndarray],
    lb: np.ndarray,
    ub: np.ndarray,
    deadline: float,
) -> Optional[np.ndarray]:
    """Solve a compactly bounded recession-ray LP over ``[-1, 1]^n``.

    Returns a verified improving feasible direction ``d`` with ``c @ d < 0`` if one
    exists, or ``None`` otherwise. Because ``d = 0`` is always feasible and every
    coordinate is bounded, this auxiliary LP is guaranteed bounded and feasible.
    """
    rem = _remaining_time(deadline)
    if rem is None:
        return None

    ray_bounds = [
        (0.0 if np.isfinite(lo) else -1.0, 0.0 if np.isfinite(hi) else 1.0)
        for lo, hi in zip(lb, ub)
    ]
    b_ub_zero = np.zeros(a_ub.shape[0], dtype=np.float64) if a_ub is not None else None
    b_eq_zero = np.zeros(a_eq.shape[0], dtype=np.float64) if a_eq is not None else None

    ray_res = linprog(
        c=c,
        A_ub=a_ub,
        b_ub=b_ub_zero,
        A_eq=a_eq,
        b_eq=b_eq_zero,
        bounds=ray_bounds,
        method="highs",
        options={"time_limit": rem},
    )
    if int(ray_res.status) != 0 or ray_res.x is None:
        return None

    d = np.asarray(ray_res.x, dtype=np.float64)
    if not np.all(np.isfinite(d)):
        return None

    c_scale = max(float(np.linalg.norm(c, ord=np.inf)), 1e-12)
    with np.errstate(over="ignore", invalid="ignore"):
        dir_deriv = float(c @ d)
    if not math.isfinite(dir_deriv) or dir_deriv >= -RAY_IMPROVEMENT_REL_TOL * c_scale:
        return None

    if a_ub is not None:
        with np.errstate(over="ignore", invalid="ignore"):
            lhs = a_ub @ d
        row_scales = np.maximum(1.0, np.sum(np.abs(a_ub), axis=1))
        if not np.all(np.isfinite(lhs)) or np.any(lhs > RAY_CONSTRAINT_REL_TOL * row_scales):
            return None

    if a_eq is not None:
        with np.errstate(over="ignore", invalid="ignore"):
            lhs = a_eq @ d
        row_scales = np.maximum(1.0, np.sum(np.abs(a_eq), axis=1))
        if not np.all(np.isfinite(lhs)) or np.any(np.abs(lhs) > RAY_CONSTRAINT_REL_TOL * row_scales):
            return None

    return d


def _solve_lp_with_disambiguation(
    c: np.ndarray,
    a_ub: Optional[np.ndarray],
    b_ub: Optional[np.ndarray],
    a_eq: Optional[np.ndarray],
    b_eq: Optional[np.ndarray],
    lb: np.ndarray,
    ub: np.ndarray,
    deadline: float,
) -> Tuple[OptimizeStatus, Optional[object], str]:
    """Solve a pure LP with HiGHS and disambiguate false infeasible/unknown statuses."""
    rem = _remaining_time(deadline)
    if rem is None:
        return "iteration_limit", None, "Time limit reached."

    scipy_bounds = _to_scipy_bounds(lb, ub)
    res = linprog(
        c=c,
        A_ub=a_ub,
        b_ub=b_ub,
        A_eq=a_eq,
        b_eq=b_eq,
        bounds=scipy_bounds,
        method="highs",
        options={"time_limit": rem},
    )
    status_code = int(res.status)
    mapped_status = _map_scipy_status(status_code, bool(res.success))
    message = str(getattr(res, "message", mapped_status))

    if status_code not in (2, 4):
        return mapped_status, res, message

    rem = _remaining_time(deadline)
    if rem is None:
        return "iteration_limit", res, "Time limit reached."

    feas_res = linprog(
        c=np.zeros(c.shape[0], dtype=np.float64),
        A_ub=a_ub,
        b_ub=b_ub,
        A_eq=a_eq,
        b_eq=b_eq,
        bounds=scipy_bounds,
        method="highs",
        options={"presolve": False, "time_limit": rem},
    )
    feas_status = int(feas_res.status)
    if feas_status == 1:
        # Never return the zero-objective feasibility helper's iterate as an incumbent.
        return "iteration_limit", None, str(getattr(feas_res, "message", "Time limit reached."))
    if feas_status == 2:
        return "infeasible", None, "Problem is infeasible (confirmed infeasible with zero objective)."
    if not (bool(feas_res.success) or feas_status == 0):
        feas_msg = str(getattr(feas_res, "message", "unknown error"))
        return (
            "error",
            None,
            (
                f"Presolve-disabled LP feasibility confirmation failed "
                f"(status={feas_status}: {feas_msg}); "
                f"initial solver status was '{mapped_status}' ({message})."
            ),
        )

    rem = _remaining_time(deadline)
    if rem is None:
        return "iteration_limit", res, "Time limit reached."

    nopre_res = linprog(
        c=c,
        A_ub=a_ub,
        b_ub=b_ub,
        A_eq=a_eq,
        b_eq=b_eq,
        bounds=scipy_bounds,
        method="highs",
        options={"presolve": False, "time_limit": rem},
    )
    nopre_code = int(nopre_res.status)
    nopre_mapped = _map_scipy_status(nopre_code, bool(nopre_res.success))
    nopre_msg = str(getattr(nopre_res, "message", nopre_mapped))
    if nopre_code == 3:
        return "unbounded", nopre_res, "Problem is unbounded (confirmed with presolve disabled)."
    if nopre_code in (0, 1) or bool(nopre_res.success):
        return nopre_mapped, nopre_res, nopre_msg

    # HiGHS can return status 4 (Unknown) even with presolve disabled on unbounded LPs;
    # prove unboundedness directly via a bounded improving recession ray.
    if _find_improving_ray(c, a_ub, a_eq, lb, ub, deadline) is not None:
        return "unbounded", None, "Problem is unbounded (confirmed feasible with improving recession ray)."

    return nopre_mapped, nopre_res, nopre_msg


def _reconcile_with_lp_relaxation(
    mapped_status: OptimizeStatus,
    res: Optional[object],
    lp_status: OptimizeStatus,
    lp_res: Optional[object],
    c: np.ndarray,
    integ: np.ndarray,
    lb: np.ndarray,
    ub: np.ndarray,
    a_ub: Optional[np.ndarray],
    b_ub: Optional[np.ndarray],
    a_eq: Optional[np.ndarray],
    b_eq: Optional[np.ndarray],
    message: str,
) -> Tuple[OptimizeStatus, Optional[object], str]:
    """Guard against HiGHS MILP returning a suboptimal solution when the LP relaxation is integral."""
    if mapped_status != "optimal" or res is None or lp_status != "optimal" or lp_res is None:
        return mapped_status, res, message

    lp_x = getattr(lp_res, "x", None)
    if lp_x is None:
        return mapped_status, res, message
    lp_arr = np.asarray(lp_x, dtype=np.float64)
    if not np.all(np.isfinite(lp_arr)):
        return mapped_status, res, message

    lp_rounded = _round_integer_vars(lp_arr, integ)
    lp_ok, _ = _check_solution_feasibility(lp_rounded, lb, ub, a_ub, b_ub, a_eq, b_eq)
    if not lp_ok:
        return mapped_status, res, message

    lp_obj = float(c @ lp_rounded)
    if not math.isfinite(lp_obj):
        return mapped_status, res, message

    res_x = getattr(res, "x", None)
    if res_x is None:
        return mapped_status, res, message
    res_arr = np.asarray(res_x, dtype=np.float64)
    if not np.all(np.isfinite(res_arr)):
        return mapped_status, res, message
    res_rounded = _round_integer_vars(res_arr, integ)
    res_ok, _ = _check_solution_feasibility(res_rounded, lb, ub, a_ub, b_ub, a_eq, b_eq)
    if not res_ok:
        return mapped_status, res, message

    res_obj = float(c @ res_rounded)
    scale = max(1.0, abs(res_obj), abs(lp_obj))
    tol = CROSS_CHECK_ABS_TOL + CROSS_CHECK_REL_TOL * scale
    if lp_obj >= res_obj - tol:
        return mapped_status, res, message

    raw_lp_fun = getattr(lp_res, "fun", None)
    lp_fun = float(raw_lp_fun) if raw_lp_fun is not None and math.isfinite(float(raw_lp_fun)) else None
    res_dual = _extract_mip_dual_bound(res)
    dual_contradicted = res_dual is None or lp_obj < res_dual - tol
    lp_is_exact_opt = lp_fun is not None and _values_agree(lp_fun, lp_obj)
    if not dual_contradicted and not lp_is_exact_opt:
        return mapped_status, res, message

    if lp_fun is None:
        return (
            "error",
            None,
            (
                "MILP solution was strictly dominated by an integer-feasible LP relaxation point "
                "and no valid LP dual bound was available."
            ),
        )

    dual_bound = min(lp_fun, lp_obj) if lp_is_exact_opt else lp_fun
    reconciled_gap = _compute_mip_gap(lp_obj, dual_bound)
    reconciled_res = SimpleNamespace(
        status=0,
        success=True,
        x=lp_rounded,
        fun=lp_obj,
        mip_dual_bound=dual_bound,
        mip_gap=reconciled_gap,
        message=f"{message} (adopted strictly better integer-feasible LP relaxation optimum).",
    )
    return "optimal", reconciled_res, str(reconciled_res.message)


def _solve_milp_with_disambiguation(
    c: np.ndarray,
    integ: np.ndarray,
    lb: np.ndarray,
    ub: np.ndarray,
    a_ub: Optional[np.ndarray],
    b_ub: Optional[np.ndarray],
    a_eq: Optional[np.ndarray],
    b_eq: Optional[np.ndarray],
    mip_rel_gap: float,
    deadline: float,
) -> Tuple[OptimizeStatus, Optional[object], str]:
    """Pre-check MILP boundedness via LP relaxation, propagate bounds, then solve with HiGHS."""
    prop_lb, prop_ub = _propagate_bounds(lb, ub, integ, a_ub, b_ub, a_eq, b_eq)
    used_prop_bounds = not (np.array_equal(prop_lb, lb) and np.array_equal(prop_ub, ub))
    eff_lb, eff_ub = prop_lb, prop_ub
    constraints = _build_linear_constraints(a_ub, b_ub, a_eq, b_eq)

    lp_status, lp_res, _lp_msg = _solve_lp_with_disambiguation(
        c, a_ub, b_ub, a_eq, b_eq, eff_lb, eff_ub, deadline
    )
    if lp_status in ("infeasible", "error") and used_prop_bounds:
        orig_lp_status, orig_lp_res, _orig_lp_msg = _solve_lp_with_disambiguation(
            c, a_ub, b_ub, a_eq, b_eq, lb, ub, deadline
        )
        if orig_lp_status != lp_status:
            eff_lb, eff_ub = lb, ub
            used_prop_bounds = False
            lp_status = orig_lp_status
            lp_res = orig_lp_res

    bounds_obj = Bounds(eff_lb, eff_ub)
    if lp_status == "infeasible":
        return "infeasible", None, "Problem is infeasible (LP relaxation is infeasible)."
    if lp_status == "iteration_limit":
        return "iteration_limit", None, "Time limit reached during LP relaxation."
    if lp_status == "unbounded":
        rem = _remaining_time(deadline)
        if rem is None:
            return "iteration_limit", None, "Time limit reached."
        feas_res = milp(
            c=np.zeros(c.shape[0], dtype=np.float64),
            integrality=integ,
            bounds=bounds_obj,
            constraints=constraints,
            options={"time_limit": rem},
        )
        feas_code = int(feas_res.status)
        if feas_code in (2, 4) and used_prop_bounds:
            rem_fb = _remaining_time(deadline)
            if rem_fb is None:
                return "iteration_limit", None, "Time limit reached."
            eff_lb, eff_ub = lb, ub
            used_prop_bounds = False
            bounds_obj = Bounds(eff_lb, eff_ub)
            feas_res = milp(
                c=np.zeros(c.shape[0], dtype=np.float64),
                integrality=integ,
                bounds=bounds_obj,
                constraints=constraints,
                options={"time_limit": rem_fb},
            )
            feas_code = int(feas_res.status)
        if feas_code in (2, 4):
            # Confirm infeasibility/unknown with presolve disabled under a hard deadline;
            # HiGHS presolve can falsely declare feasible big-M MILPs infeasible.
            rem_nopre = _remaining_time(deadline)
            if rem_nopre is None:
                return "iteration_limit", None, "Time limit reached."
            feas_res = _run_milp_presolve_disabled(
                c=np.zeros(c.shape[0], dtype=np.float64),
                integ=integ,
                lb=lb,
                ub=ub,
                a_ub=a_ub,
                b_ub=b_ub,
                a_eq=a_eq,
                b_eq=b_eq,
                timeout=rem_nopre,
            )
            feas_code = int(feas_res.status)
        if feas_code == 0:
            return (
                "unbounded",
                None,
                "Problem is unbounded (LP relaxation is unbounded and MILP is feasible).",
            )
        if feas_code == 2:
            return "infeasible", None, "Problem is infeasible (confirmed infeasible with zero objective)."
        # Never return the zero-objective feasibility helper's iterate as an incumbent.
        if feas_code == 1:
            return "iteration_limit", None, str(getattr(feas_res, "message", "Time limit reached."))
        return "error", None, str(getattr(feas_res, "message", "error"))

    rem = _remaining_time(deadline)
    if rem is None:
        return "iteration_limit", None, "Time limit reached."

    res = milp(
        c=c,
        integrality=integ,
        bounds=bounds_obj,
        constraints=constraints,
        options={"mip_rel_gap": mip_rel_gap, "time_limit": rem},
    )
    status_code = int(res.status)
    if status_code in (2, 4) and used_prop_bounds:
        rem_fb = _remaining_time(deadline)
        if rem_fb is None:
            return "iteration_limit", None, "Time limit reached."
        eff_lb, eff_ub = lb, ub
        used_prop_bounds = False
        bounds_obj = Bounds(eff_lb, eff_ub)
        res = milp(
            c=c,
            integrality=integ,
            bounds=bounds_obj,
            constraints=constraints,
            options={"mip_rel_gap": mip_rel_gap, "time_limit": rem_fb},
        )
        status_code = int(res.status)

    mapped_status = _map_scipy_status(status_code, bool(res.success))
    message = str(getattr(res, "message", mapped_status))

    if mapped_status == "optimal" and _has_large_coeff_ratio_risk(a_ub, a_eq, b_ub, b_eq):
        xc_status, xc_res, xc_msg = _crosscheck_presolve_disabled(
            res,
            c,
            integ,
            eff_lb,
            eff_ub,
            a_ub,
            b_ub,
            a_eq,
            b_eq,
            mip_rel_gap,
            deadline,
            message,
            orig_lb=lb,
            orig_ub=ub,
        )
        return _reconcile_with_lp_relaxation(
            xc_status, xc_res, lp_status, lp_res, c, integ, lb, ub, a_ub, b_ub, a_eq, b_eq, xc_msg
        )

    if status_code not in (2, 4):
        return _reconcile_with_lp_relaxation(
            mapped_status, res, lp_status, lp_res, c, integ, lb, ub, a_ub, b_ub, a_eq, b_eq, message
        )

    rem = _remaining_time(deadline)
    if rem is None:
        return "iteration_limit", res, "Time limit reached."

    feas_res = _run_milp_presolve_disabled(
        c=np.zeros(c.shape[0], dtype=np.float64),
        integ=integ,
        lb=eff_lb,
        ub=eff_ub,
        a_ub=a_ub,
        b_ub=b_ub,
        a_eq=a_eq,
        b_eq=b_eq,
        timeout=rem,
    )
    feas_code = int(feas_res.status)
    if feas_code == 1:
        # Never return the zero-objective feasibility helper's iterate as an incumbent.
        return "iteration_limit", None, str(getattr(feas_res, "message", "Time limit reached."))
    if feas_code == 2:
        return "infeasible", None, "Problem is infeasible (confirmed infeasible with zero objective)."
    if bool(feas_res.success) or feas_code == 0:
        rem = _remaining_time(deadline)
        if rem is None:
            return "iteration_limit", res, "Time limit reached."
        nopre_res = _run_milp_presolve_disabled(
            c=c,
            integ=integ,
            lb=eff_lb,
            ub=eff_ub,
            a_ub=a_ub,
            b_ub=b_ub,
            a_eq=a_eq,
            b_eq=b_eq,
            timeout=rem,
            mip_rel_gap=mip_rel_gap,
        )
        nopre_code = int(nopre_res.status)
        nopre_mapped = _map_scipy_status(nopre_code, bool(nopre_res.success))
        nopre_msg = str(getattr(nopre_res, "message", nopre_mapped))
        if nopre_code == 4:
            all_bounds_finite = bool(np.all(np.isfinite(lb)) and np.all(np.isfinite(ub)))
            if (
                not all_bounds_finite
                and lp_status != "optimal"
                and (
                    lp_status == "unbounded"
                    or _find_improving_ray(c, a_ub, a_eq, lb, ub, deadline) is not None
                )
            ):
                return (
                    "unbounded",
                    None,
                    "Problem is unbounded (confirmed feasible with improving recession ray).",
                )
        return _reconcile_with_lp_relaxation(
            nopre_mapped,
            nopre_res,
            lp_status,
            lp_res,
            c,
            integ,
            lb,
            ub,
            a_ub,
            b_ub,
            a_eq,
            b_eq,
            nopre_msg,
        )

    feas_msg = str(getattr(feas_res, "message", "unknown error"))
    return (
        "error",
        None,
        (
            f"Presolve-disabled MILP feasibility confirmation failed "
            f"(status={feas_code}: {feas_msg}); "
            f"initial solver status was '{mapped_status}' ({message})."
        ),
    )


def _row_feasibility_tol(rhs: float, row_dot: float) -> float:
    """Return float64 evaluation tolerance for a linear constraint row."""
    return FEASIBILITY_ABS_TOL + FEASIBILITY_EVAL_REL_TOL * (abs(rhs) + row_dot)


def _check_solution_feasibility(
    sol: np.ndarray,
    lb: np.ndarray,
    ub: np.ndarray,
    a_ub: Optional[np.ndarray],
    b_ub: Optional[np.ndarray],
    a_eq: Optional[np.ndarray],
    b_eq: Optional[np.ndarray],
) -> Tuple[bool, str]:
    """Verify all bound, inequality, and equality constraints against strict float64 tolerances."""
    for i in range(sol.shape[0]):
        val = float(sol[i])
        if np.isfinite(lb[i]):
            tol = FEASIBILITY_ABS_TOL + FEASIBILITY_REL_TOL * abs(float(lb[i]))
            if val < float(lb[i]) - tol:
                return False, f"variable x{i} ({val}) violates lower bound ({lb[i]})"
        if np.isfinite(ub[i]):
            tol = FEASIBILITY_ABS_TOL + FEASIBILITY_REL_TOL * abs(float(ub[i]))
            if val > float(ub[i]) + tol:
                return False, f"variable x{i} ({val}) violates upper bound ({ub[i]})"

    if a_ub is not None and b_ub is not None:
        with np.errstate(over="ignore", invalid="ignore"):
            lhs = a_ub @ sol
            row_dots = np.abs(a_ub) @ np.abs(sol)
        if not np.all(np.isfinite(lhs)) or not np.all(np.isfinite(row_dots)):
            return False, "inequality constraint evaluation produced non-finite values"
        for i in range(b_ub.shape[0]):
            tol = _row_feasibility_tol(float(b_ub[i]), float(row_dots[i]))
            if float(lhs[i]) > float(b_ub[i]) + tol:
                return False, f"inequality constraint {i} violated by {float(lhs[i] - b_ub[i]):.6g}"

    if a_eq is not None and b_eq is not None:
        with np.errstate(over="ignore", invalid="ignore"):
            lhs = a_eq @ sol
            row_dots = np.abs(a_eq) @ np.abs(sol)
        if not np.all(np.isfinite(lhs)) or not np.all(np.isfinite(row_dots)):
            return False, "equality constraint evaluation produced non-finite values"
        for i in range(b_eq.shape[0]):
            tol = _row_feasibility_tol(float(b_eq[i]), float(row_dots[i]))
            if abs(float(lhs[i] - b_eq[i])) > tol:
                return False, f"equality constraint {i} violated by {float(lhs[i] - b_eq[i]):.6g}"

    return True, ""


def _round_integer_vars(raw_sol: np.ndarray, integ: np.ndarray) -> np.ndarray:
    sol_arr = np.asarray(raw_sol, dtype=np.float64).copy()
    for i in range(sol_arr.shape[0]):
        if integ[i] > 0:
            sol_arr[i] = float(round(sol_arr[i]))
    return sol_arr


def _try_refit_fixed_integers(
    rounded_sol: np.ndarray,
    c: np.ndarray,
    integ: np.ndarray,
    lb: np.ndarray,
    ub: np.ndarray,
    a_ub: Optional[np.ndarray],
    b_ub: Optional[np.ndarray],
    a_eq: Optional[np.ndarray],
    b_eq: Optional[np.ndarray],
    deadline: float,
) -> Optional[np.ndarray]:
    """Attempt to repair continuous variables while fixing integer variables at rounded values.

    Only returns a verified feasible vector — never certifies optimality on its own.
    """
    for i in range(rounded_sol.shape[0]):
        if integ[i] > 0 and (rounded_sol[i] < lb[i] or rounded_sol[i] > ub[i]):
            return None

    rem = _remaining_time(deadline)
    if rem is None:
        return None

    fixed_lb = lb.copy()
    fixed_ub = ub.copy()
    for i in range(rounded_sol.shape[0]):
        if integ[i] > 0:
            fixed_lb[i] = rounded_sol[i]
            fixed_ub[i] = rounded_sol[i]

    refit_res = linprog(
        c=c,
        A_ub=a_ub,
        b_ub=b_ub,
        A_eq=a_eq,
        b_eq=b_eq,
        bounds=_to_scipy_bounds(fixed_lb, fixed_ub),
        method="highs",
        options={"time_limit": rem},
    )
    if not (bool(refit_res.success) or int(refit_res.status) == 0) or refit_res.x is None:
        return None

    refit_sol = np.asarray(refit_res.x, dtype=np.float64).copy()
    for i in range(refit_sol.shape[0]):
        if integ[i] > 0:
            refit_sol[i] = rounded_sol[i]
    if not np.all(np.isfinite(refit_sol)):
        return None

    ok_after, _ = _check_solution_feasibility(refit_sol, lb, ub, a_ub, b_ub, a_eq, b_eq)
    return refit_sol if ok_after else None


def _branch_split_values(raw_val: float, lo: float, hi: float) -> Optional[Tuple[float, float]]:
    """Return consecutive integers ``(split_floor, split_ceil)`` strictly partitioning ``[lo, hi]``.

    Returns ``None`` when ``raw_val`` is already integral or no valid integer split exists
    within ``[lo, hi]``.
    """
    floor_val = float(math.floor(raw_val))
    ceil_val = floor_val + 1.0
    if not (raw_val > floor_val and raw_val < ceil_val):
        return None
    if raw_val < lo and math.isfinite(lo):
        lo_int = float(math.ceil(lo))
        floor_val = lo_int
        ceil_val = lo_int + 1.0
    elif raw_val > hi and math.isfinite(hi):
        hi_int = float(math.floor(hi))
        floor_val = hi_int - 1.0
        ceil_val = hi_int
    if ceil_val <= floor_val:
        return None
    left_valid = floor_val >= lo and floor_val < hi
    right_valid = ceil_val > lo and ceil_val <= hi
    if not (left_valid or right_valid):
        return None
    return floor_val, ceil_val


def _select_branch_variable(
    raw_sol: np.ndarray,
    rounded_sol: np.ndarray,
    integ: np.ndarray,
    cur_lb: np.ndarray,
    cur_ub: np.ndarray,
    a_ub: Optional[np.ndarray],
    b_ub: Optional[np.ndarray],
    a_eq: Optional[np.ndarray],
    b_eq: Optional[np.ndarray],
) -> Optional[int]:
    """Select the strictly fractional integer variable driving the largest constraint violation."""
    candidates: List[int] = []
    for i in range(raw_sol.shape[0]):
        if integ[i] <= 0:
            continue
        if _branch_split_values(float(raw_sol[i]), float(cur_lb[i]), float(cur_ub[i])) is not None:
            candidates.append(i)

    if not candidates:
        return None

    violated_ub_rows: List[int] = []
    if a_ub is not None and b_ub is not None:
        with np.errstate(over="ignore", invalid="ignore"):
            lhs = a_ub @ rounded_sol
            row_dots = np.abs(a_ub) @ np.abs(rounded_sol)
        if np.all(np.isfinite(lhs)) and np.all(np.isfinite(row_dots)):
            for r in range(b_ub.shape[0]):
                tol = _row_feasibility_tol(float(b_ub[r]), float(row_dots[r]))
                if float(lhs[r]) > float(b_ub[r]) + tol:
                    violated_ub_rows.append(r)

    violated_eq_rows: List[int] = []
    if a_eq is not None and b_eq is not None:
        with np.errstate(over="ignore", invalid="ignore"):
            lhs = a_eq @ rounded_sol
            row_dots = np.abs(a_eq) @ np.abs(rounded_sol)
        if np.all(np.isfinite(lhs)) and np.all(np.isfinite(row_dots)):
            for r in range(b_eq.shape[0]):
                tol = _row_feasibility_tol(float(b_eq[r]), float(row_dots[r]))
                if abs(float(lhs[r] - b_eq[r])) > tol:
                    violated_eq_rows.append(r)

    best_idx = candidates[0]
    best_score: Tuple[float, float, int] = (-1.0, -1.0, -best_idx)
    for i in candidates:
        delta = abs(float(raw_sol[i]) - float(rounded_sol[i]))
        max_contrib = 0.0
        if a_ub is not None and violated_ub_rows:
            for r in violated_ub_rows:
                contrib = abs(float(a_ub[r, i])) * delta
                if math.isfinite(contrib) and contrib > max_contrib:
                    max_contrib = contrib
        if a_eq is not None and violated_eq_rows:
            for r in violated_eq_rows:
                contrib = abs(float(a_eq[r, i])) * delta
                if math.isfinite(contrib) and contrib > max_contrib:
                    max_contrib = contrib
        score = (max_contrib, delta, -i)
        if score > best_score:
            best_score = score
            best_idx = i

    return best_idx


def _push_branch_children(
    heap: List[Tuple[float, int, np.ndarray, np.ndarray]],
    seq_counter: List[int],
    branch_idx: int,
    raw_val: float,
    cur_lb: np.ndarray,
    cur_ub: np.ndarray,
    child_bound: float,
) -> int:
    lo = float(cur_lb[branch_idx])
    hi = float(cur_ub[branch_idx])
    split = _branch_split_values(raw_val, lo, hi)
    if split is None:
        return 0
    floor_val, ceil_val = split
    pushed = 0
    if floor_val >= lo and floor_val < hi:
        left_ub = cur_ub.copy()
        left_ub[branch_idx] = floor_val
        seq_counter[0] += 1
        heapq.heappush(heap, (child_bound, seq_counter[0], cur_lb.copy(), left_ub))
        pushed += 1
    if ceil_val > lo and ceil_val <= hi:
        right_lb = cur_lb.copy()
        right_lb[branch_idx] = ceil_val
        seq_counter[0] += 1
        heapq.heappush(heap, (child_bound, seq_counter[0], right_lb, cur_ub.copy()))
        pushed += 1
    return pushed


def _objective_term_scale(c: np.ndarray, sol: np.ndarray) -> float:
    with np.errstate(over="ignore", invalid="ignore"):
        scale = float(np.abs(c) @ np.abs(sol))
    return max(1.0, scale) if math.isfinite(scale) else 1.0


def _gap_within_tolerance(
    gap: Optional[float],
    mip_rel_gap: float,
    primal_obj: Optional[float] = None,
    dual_bound: Optional[float] = None,
    obj_scale: float = 1.0,
) -> bool:
    if gap is not None and gap <= mip_rel_gap + MIP_GAP_NUMERICAL_TOL:
        return True
    if (
        primal_obj is not None
        and dual_bound is not None
        and math.isfinite(primal_obj)
        and math.isfinite(dual_bound)
    ):
        abs_gap = max(0.0, primal_obj - dual_bound)
        scale = max(1.0, obj_scale) if math.isfinite(obj_scale) else 1.0
        abs_tol = MIP_ABS_GAP_TOL + MIP_ABS_GAP_REL_TERM_TOL * scale
        if abs_gap <= abs_tol:
            return True
    return False


def _resolve_milp_solution(
    mapped_status: OptimizeStatus,
    res: object,
    raw_sol: np.ndarray,
    c: np.ndarray,
    integ: np.ndarray,
    lb: np.ndarray,
    ub: np.ndarray,
    a_ub: Optional[np.ndarray],
    b_ub: Optional[np.ndarray],
    a_eq: Optional[np.ndarray],
    b_eq: Optional[np.ndarray],
    mip_rel_gap: float,
    deadline: float,
    message: str,
) -> Tuple[OptimizeStatus, Optional[np.ndarray], Optional[float], str]:
    """Verify rounded MILP solution; on tolerance violations, branch to prove optimality.

    For ``iteration_limit`` incumbents, verifies feasibility of the rounded vector (or its
    continuous refit) and returns ``status='iteration_limit'`` with the verified solution and
    recomputed ``mip_gap`` rather than discarding the solver's incumbent.
    """
    rounded = _round_integer_vars(raw_sol, integ)
    root_dual = _extract_mip_dual_bound(res)
    raw_gap = _extract_mip_gap(res)

    is_feasible, reason = _check_solution_feasibility(rounded, lb, ub, a_ub, b_ub, a_eq, b_eq)
    if is_feasible:
        primal_obj = float(c @ rounded)
        obj_scale = _objective_term_scale(c, rounded)
        recomputed_gap = _compute_mip_gap(primal_obj, root_dual) if root_dual is not None else raw_gap
        if mapped_status == "iteration_limit":
            return "iteration_limit", rounded, recomputed_gap, message
        if root_dual is None or _gap_within_tolerance(
            recomputed_gap, mip_rel_gap, primal_obj, root_dual, obj_scale
        ):
            return "optimal", rounded, recomputed_gap, message
        reason = (
            f"rounded integer objective ({primal_obj:.6g}) exceeded dual bound "
            f"({root_dual:.6g}) by gap {recomputed_gap:.6g} > {mip_rel_gap:.6g}"
        )

    failure_prefix = (
        "Rounded integer solution failed optimality gap verification"
        if is_feasible
        else "Rounded integer solution violated constraints"
    )

    if mapped_status == "iteration_limit":
        refit_sol = _try_refit_fixed_integers(rounded, c, integ, lb, ub, a_ub, b_ub, a_eq, b_eq, deadline)
        if refit_sol is not None:
            refit_obj = float(c @ refit_sol)
            refit_gap = _compute_mip_gap(refit_obj, root_dual)
            return (
                "iteration_limit",
                refit_sol,
                refit_gap,
                f"{message} (incumbent repaired with fixed integers and verified feasible).",
            )
        return (
            "iteration_limit",
            None,
            raw_gap,
            (
                f"{message} (incumbent failed constraint verification after integer rounding: {reason})."
            ),
        )

    # Optimal status whose rounded solution violated constraints or exceeded mip_rel_gap:
    # keep any verified incumbent strictly as a candidate (never assumed optimal),
    # then run best-first branch-and-bound on the affected strictly fractional integer variables.
    best_sol: Optional[np.ndarray] = None
    best_obj: float = math.inf
    if is_feasible:
        feasible_obj = float(c @ rounded)
        if math.isfinite(feasible_obj):
            best_sol = rounded
            best_obj = feasible_obj
    else:
        refit_seed = _try_refit_fixed_integers(
            rounded, c, integ, lb, ub, a_ub, b_ub, a_eq, b_eq, deadline
        )
        if refit_seed is not None:
            refit_obj = float(c @ refit_seed)
            if math.isfinite(refit_obj):
                best_sol = refit_seed
                best_obj = refit_obj

    # Select and branch on the exact un-propagated bounds (lb, ub) so bound propagation
    # never hides a fractional big-M variable (e.g., when propagation fixes y to a singleton)
    # and the branch-and-bound tree always forms an exact, lossless partition of (lb, ub).
    # Each popped child still applies _propagate_bounds(cur_lb, cur_ub, ...) first with a
    # fallback to exact (cur_lb, cur_ub) and presolve=False confirmation.
    branch_idx = _select_branch_variable(raw_sol, rounded, integ, lb, ub, a_ub, b_ub, a_eq, b_eq)
    if branch_idx is None:
        if best_sol is not None:
            refit_gap = _compute_mip_gap(best_obj, root_dual)
            best_scale = _objective_term_scale(c, best_sol)
            if _gap_within_tolerance(refit_gap, mip_rel_gap, best_obj, root_dual, best_scale):
                return "optimal", best_sol, refit_gap, message
            feasible_clause = (
                "solution is feasible"
                if is_feasible
                else "continuous refit is feasible"
            )
            return (
                "error",
                best_sol,
                refit_gap,
                (
                    f"{failure_prefix} ({reason}); "
                    f"{feasible_clause} but optimality could not be proven within "
                    f"mip_rel_gap={mip_rel_gap} (achieved gap={refit_gap})."
                ),
            )
        return (
            "error",
            None,
            raw_gap,
            (
                f"{failure_prefix} ({reason}); "
                "this is typically caused by HiGHS integrality tolerance interacting with "
                "large coefficient scaling (e.g., big-M linking constants). "
                "Tighten variable bounds or rescale constraints."
            ),
        )

    constraints = _build_linear_constraints(a_ub, b_ub, a_eq, b_eq)
    has_large_coeff_ratio = _has_large_coeff_ratio_risk(a_ub, a_eq, b_ub, b_eq)
    heap: List[Tuple[float, int, np.ndarray, np.ndarray]] = []
    seq_counter = [0]
    root_bound = root_dual if root_dual is not None else -math.inf
    has_unknown_dual = root_dual is None
    pruned_dual_bound = math.inf
    # Tracks whether every terminal leaf of the exact branch partition was proven infeasible.
    # Internal nodes that exhaustively split into children preserve this invariant; only
    # non-infeasible leaves (feasible points, solver errors, or unresolved leaves) clear it.
    all_leaves_infeasible = best_sol is None
    saw_solver_error = False

    pushed_root = _push_branch_children(
        heap, seq_counter, branch_idx, float(raw_sol[branch_idx]), lb, ub, root_bound
    )
    if pushed_root == 0:
        all_leaves_infeasible = False

    while heap:
        node_lb, _, cur_lb, cur_ub = heapq.heappop(heap)
        if best_sol is not None and not has_unknown_dual:
            active_lb = min(pruned_dual_bound, node_lb)
            gap = _compute_mip_gap(best_obj, active_lb)
            best_scale = _objective_term_scale(c, best_sol)
            if _gap_within_tolerance(gap, mip_rel_gap, best_obj, active_lb, best_scale):
                return (
                    "optimal",
                    best_sol,
                    gap,
                    "Optimization terminated successfully (verified optimal after branching).",
                )

        rem = _remaining_time(deadline)
        if rem is None:
            remaining_lb = min(pruned_dual_bound, node_lb)
            final_gap = (
                None
                if (best_sol is None or has_unknown_dual or not math.isfinite(remaining_lb))
                else _compute_mip_gap(best_obj, remaining_lb)
            )
            return (
                "iteration_limit",
                best_sol,
                final_gap,
                "Time limit reached while resolving integer tolerance violation by branching.",
            )

        child_lb, child_ub = _propagate_bounds(cur_lb, cur_ub, integ, a_ub, b_ub, a_eq, b_eq)
        used_child_prop = not (np.array_equal(child_lb, cur_lb) and np.array_equal(child_ub, cur_ub))
        eff_child_lb, eff_child_ub = child_lb, child_ub
        child_res = milp(
            c=c,
            integrality=integ,
            bounds=Bounds(eff_child_lb, eff_child_ub),
            constraints=constraints,
            options={"mip_rel_gap": mip_rel_gap, "time_limit": rem},
        )
        child_status = int(child_res.status)
        if child_status in (2, 4) and used_child_prop:
            rem_fb = _remaining_time(deadline)
            if rem_fb is None:
                remaining_lb = min(pruned_dual_bound, node_lb)
                final_gap = (
                    None
                    if (best_sol is None or has_unknown_dual or not math.isfinite(remaining_lb))
                    else _compute_mip_gap(best_obj, remaining_lb)
                )
                return (
                    "iteration_limit",
                    best_sol,
                    final_gap,
                    "Time limit reached while resolving integer tolerance violation by branching.",
                )
            eff_child_lb, eff_child_ub = cur_lb, cur_ub
            child_res = milp(
                c=c,
                integrality=integ,
                bounds=Bounds(eff_child_lb, eff_child_ub),
                constraints=constraints,
                options={"mip_rel_gap": mip_rel_gap, "time_limit": rem_fb},
            )
            child_status = int(child_res.status)
        child_solved_nopre = False
        if child_status in (2, 4):
            # Confirm child infeasibility/unknown with presolve disabled under a hard deadline;
            # HiGHS presolve can falsely declare feasible big-M children infeasible.
            rem_confirm = _remaining_time(deadline)
            if rem_confirm is None:
                remaining_lb = min(pruned_dual_bound, node_lb)
                final_gap = (
                    None
                    if (best_sol is None or has_unknown_dual or not math.isfinite(remaining_lb))
                    else _compute_mip_gap(best_obj, remaining_lb)
                )
                return (
                    "iteration_limit",
                    best_sol,
                    final_gap,
                    "Time limit reached while resolving integer tolerance violation by branching.",
                )
            eff_child_lb, eff_child_ub = cur_lb, cur_ub
            child_res = _run_milp_presolve_disabled(
                c=c,
                integ=integ,
                lb=eff_child_lb,
                ub=eff_child_ub,
                a_ub=a_ub,
                b_ub=b_ub,
                a_eq=a_eq,
                b_eq=b_eq,
                timeout=rem_confirm,
                mip_rel_gap=mip_rel_gap,
            )
            child_status = int(child_res.status)
            child_solved_nopre = True
        if child_status == 2:
            continue

        if (
            (bool(child_res.success) or child_status == 0)
            and not child_solved_nopre
            and has_large_coeff_ratio
        ):
            xc_status, xc_res, _xc_msg = _crosscheck_presolve_disabled(
                child_res,
                c,
                integ,
                eff_child_lb,
                eff_child_ub,
                a_ub,
                b_ub,
                a_eq,
                b_eq,
                mip_rel_gap,
                deadline,
                "",
                orig_lb=cur_lb,
                orig_ub=cur_ub,
            )
            if xc_status == "iteration_limit":
                child_status = 1
                child_res = xc_res if xc_res is not None else child_res
            elif xc_status == "infeasible":
                continue
            elif xc_status == "optimal" and xc_res is not None:
                child_res = xc_res
            else:
                has_unknown_dual = True
                saw_solver_error = True
                all_leaves_infeasible = False
                continue

        child_dual = _extract_mip_dual_bound(child_res)
        child_x = getattr(child_res, "x", None)

        if child_status == 1:
            if child_x is not None:
                c_raw_x = np.asarray(child_x, dtype=np.float64)
                if np.all(np.isfinite(c_raw_x)):
                    c_rounded = _round_integer_vars(c_raw_x, integ)
                    ok_inc, _ = _check_solution_feasibility(c_rounded, lb, ub, a_ub, b_ub, a_eq, b_eq)
                    if ok_inc:
                        c_obj = float(c @ c_rounded)
                        if math.isfinite(c_obj) and c_obj < best_obj:
                            best_sol = c_rounded
                            best_obj = c_obj
            remaining_candidates = [pruned_dual_bound]
            if heap:
                remaining_candidates.append(heap[0][0])
            if child_dual is not None:
                remaining_candidates.append(child_dual)
            elif math.isfinite(node_lb):
                remaining_candidates.append(node_lb)
            else:
                has_unknown_dual = True
            remaining_lb = min(remaining_candidates)
            final_gap = (
                None
                if (best_sol is None or has_unknown_dual or not math.isfinite(remaining_lb))
                else _compute_mip_gap(best_obj, remaining_lb)
            )
            return (
                "iteration_limit",
                best_sol,
                final_gap,
                "Time limit reached while resolving integer tolerance violation by branching.",
            )

        if not (bool(child_res.success) or child_status == 0) or child_x is None:
            has_unknown_dual = True
            saw_solver_error = True
            all_leaves_infeasible = False
            continue

        c_raw_x = np.asarray(child_x, dtype=np.float64)
        if not np.all(np.isfinite(c_raw_x)):
            has_unknown_dual = True
            saw_solver_error = True
            all_leaves_infeasible = False
            continue

        c_rounded = _round_integer_vars(c_raw_x, integ)
        c_ok, _ = _check_solution_feasibility(c_rounded, lb, ub, a_ub, b_ub, a_eq, b_eq)
        if c_ok:
            all_leaves_infeasible = False
            c_obj = float(c @ c_rounded)
            c_scale = _objective_term_scale(c, c_rounded)
            if math.isfinite(c_obj) and c_obj < best_obj:
                best_sol = c_rounded
                best_obj = c_obj
            if child_dual is None:
                has_unknown_dual = True
                continue
            c_gap = _compute_mip_gap(c_obj, child_dual)
            if _gap_within_tolerance(c_gap, mip_rel_gap, c_obj, child_dual, c_scale):
                pruned_dual_bound = min(pruned_dual_bound, child_dual)
                continue

        # Select and push children using exact (cur_lb, cur_ub) so propagation never hides
        # fractional big-M variables or drops feasible integer regions from the partition.
        next_branch = _select_branch_variable(
            c_raw_x, c_rounded, integ, cur_lb, cur_ub, a_ub, b_ub, a_eq, b_eq
        )
        if next_branch is not None:
            bound_for_children = child_dual if child_dual is not None else node_lb
            if not math.isfinite(bound_for_children):
                has_unknown_dual = True
            pushed = _push_branch_children(
                heap,
                seq_counter,
                next_branch,
                float(c_raw_x[next_branch]),
                cur_lb,
                cur_ub,
                bound_for_children,
            )
            if pushed == 0:
                all_leaves_infeasible = False
        else:
            c_refit = _try_refit_fixed_integers(
                c_rounded, c, integ, eff_child_lb, eff_child_ub, a_ub, b_ub, a_eq, b_eq, deadline
            )
            if c_refit is None and not (
                np.array_equal(eff_child_lb, cur_lb) and np.array_equal(eff_child_ub, cur_ub)
            ):
                c_refit = _try_refit_fixed_integers(
                    c_rounded, c, integ, cur_lb, cur_ub, a_ub, b_ub, a_eq, b_eq, deadline
                )
            if c_refit is not None:
                all_leaves_infeasible = False
                c_refit_obj = float(c @ c_refit)
                if math.isfinite(c_refit_obj) and c_refit_obj < best_obj:
                    best_sol = c_refit
                    best_obj = c_refit_obj
            elif not c_ok:
                # If every integer variable is fixed on (cur_lb, cur_ub), this leaf is a pure
                # continuous LP: check whether that LP is provably infeasible before leaving
                # the leaf unresolved.
                int_mask = integ > 0
                all_ints_fixed = bool(
                    np.all(np.isfinite(cur_lb[int_mask]))
                    and np.all(cur_lb[int_mask] == cur_ub[int_mask])
                )
                leaf_infeasible = False
                if all_ints_fixed:
                    leaf_lp_status, leaf_lp_res, _ = _solve_lp_with_disambiguation(
                        c, a_ub, b_ub, a_eq, b_eq, cur_lb, cur_ub, deadline
                    )
                    if leaf_lp_status == "iteration_limit":
                        remaining_candidates = [pruned_dual_bound]
                        if heap:
                            remaining_candidates.append(heap[0][0])
                        if child_dual is not None:
                            remaining_candidates.append(child_dual)
                        elif math.isfinite(node_lb):
                            remaining_candidates.append(node_lb)
                        else:
                            has_unknown_dual = True
                        remaining_lb = min(remaining_candidates)
                        final_gap = (
                            None
                            if (best_sol is None or has_unknown_dual or not math.isfinite(remaining_lb))
                            else _compute_mip_gap(best_obj, remaining_lb)
                        )
                        return (
                            "iteration_limit",
                            best_sol,
                            final_gap,
                            "Time limit reached while resolving integer tolerance violation by branching.",
                        )
                    if leaf_lp_status == "infeasible":
                        leaf_infeasible = True
                    elif leaf_lp_status == "optimal" and leaf_lp_res is not None:
                        leaf_x = getattr(leaf_lp_res, "x", None)
                        if leaf_x is not None:
                            leaf_arr = np.asarray(leaf_x, dtype=np.float64)
                            if np.all(np.isfinite(leaf_arr)):
                                leaf_rounded = _round_integer_vars(leaf_arr, integ)
                                leaf_ok, _ = _check_solution_feasibility(
                                    leaf_rounded, lb, ub, a_ub, b_ub, a_eq, b_eq
                                )
                                if leaf_ok:
                                    all_leaves_infeasible = False
                                    leaf_obj = float(c @ leaf_rounded)
                                    if math.isfinite(leaf_obj) and leaf_obj < best_obj:
                                        best_sol = leaf_rounded
                                        best_obj = leaf_obj
                if leaf_infeasible:
                    continue
                all_leaves_infeasible = False
            if child_dual is None:
                has_unknown_dual = True
            else:
                pruned_dual_bound = min(pruned_dual_bound, child_dual)

    if best_sol is None:
        if all_leaves_infeasible and not saw_solver_error:
            return "infeasible", None, None, "Problem is infeasible after integer branching."
        return (
            "error",
            None,
            raw_gap,
            (
                f"{failure_prefix} ({reason}) and branching could "
                "not find a verified integer-feasible solution; this is typically caused by HiGHS "
                "integrality tolerance interacting with large coefficient scaling (e.g., big-M "
                "linking constants). Tighten variable bounds or rescale constraints."
            ),
        )

    final_gap = (
        None
        if (has_unknown_dual or not math.isfinite(pruned_dual_bound))
        else _compute_mip_gap(best_obj, pruned_dual_bound)
    )
    best_scale = _objective_term_scale(c, best_sol)
    if not has_unknown_dual and math.isfinite(pruned_dual_bound) and _gap_within_tolerance(
        final_gap, mip_rel_gap, best_obj, pruned_dual_bound, best_scale
    ):
        return (
            "optimal",
            best_sol,
            final_gap,
            "Optimization terminated successfully (verified optimal after branching).",
        )

    return (
        "error",
        best_sol,
        final_gap,
        (
            f"{failure_prefix} ({reason}); branching found a "
            "verified feasible solution but could not prove optimality within "
            f"mip_rel_gap={mip_rel_gap} (achieved gap={final_gap}). This is typically caused by "
            "HiGHS integrality tolerance interacting with large coefficient scaling."
        ),
    )


def _build_feasible_response(
    status: OptimizeStatus,
    sol_arr: np.ndarray,
    c_raw: np.ndarray,
    names: List[str],
    a_ub: Optional[np.ndarray],
    b_ub: Optional[np.ndarray],
    a_eq: Optional[np.ndarray],
    b_eq: Optional[np.ndarray],
    mip_gap: Optional[float],
    message: str,
) -> OptimizeResponse:
    sol_list = [float(v) for v in sol_arr.tolist()]
    with np.errstate(over="ignore", invalid="ignore"):
        obj_val = float(c_raw @ sol_arr)
    if not math.isfinite(obj_val):
        raise RequestRefused("Optimization produced a non-finite objective value.")

    ub_slacks: List[float] = []
    if a_ub is not None and b_ub is not None:
        with np.errstate(over="ignore", invalid="ignore"):
            raw_slacks = b_ub - a_ub @ sol_arr
        if not np.all(np.isfinite(raw_slacks)):
            raise RequestRefused("Optimization produced non-finite constraint slacks.")
        ub_slacks = [float(v) for v in raw_slacks.tolist()]
    eq_residuals: List[float] = []
    if a_eq is not None and b_eq is not None:
        with np.errstate(over="ignore", invalid="ignore"):
            raw_residuals = a_eq @ sol_arr - b_eq
        if not np.all(np.isfinite(raw_residuals)):
            raise RequestRefused("Optimization produced non-finite equality residuals.")
        eq_residuals = [float(v) for v in raw_residuals.tolist()]

    return OptimizeResponse(
        status=status,
        feasible=True,
        objective_value=obj_val,
        solution=sol_list,
        solution_by_name={name: val for name, val in zip(names, sol_list)},
        constraint_slacks=ConstraintSlacks(ub_slacks=ub_slacks, eq_residuals=eq_residuals),
        mip_gap=mip_gap,
        message=message,
    )


def optimize_portfolio(req: OptimizeRequest) -> OptimizeResponse:
    """Solve a linear or mixed-integer linear optimization problem with HiGHS."""
    n_vars = len(req.objective)
    if n_vars == 0:
        raise RequestRefused("objective must contain at least one coefficient.")

    mip_rel_gap = float(req.mip_rel_gap)
    if not math.isfinite(mip_rel_gap) or mip_rel_gap < 0.0:
        raise RequestRefused("mip_rel_gap must be a finite non-negative number.")

    effective_time_limit = (
        DEFAULT_TIME_LIMIT_SECONDS if req.time_limit is None else float(req.time_limit)
    )
    if not math.isfinite(effective_time_limit) or effective_time_limit <= 0.0:
        raise RequestRefused("time_limit must be a finite positive number.")

    c_raw = _assert_finite_vector(req.objective, "objective")
    names = req.variable_names if req.variable_names is not None else [f"x{i}" for i in range(n_vars)]
    if len(names) != n_vars:
        raise RequestRefused(
            f"variable_names length ({len(names)}) must match objective length ({n_vars})."
        )
    if len(set(names)) != len(names):
        raise RequestRefused("variable_names must be unique.")

    lb, ub, integ = _validate_and_resolve_bounds(req, n_vars)
    a_ub, b_ub, a_eq, b_eq = _validate_constraints(req, n_vars)

    sign = -1.0 if req.sense == "maximize" else 1.0
    c = sign * c_raw
    deadline = time.monotonic() + effective_time_limit

    has_integer = bool(np.any(integ > 0))
    if has_integer:
        mapped_status, res, message = _solve_milp_with_disambiguation(
            c, integ, lb, ub, a_ub, b_ub, a_eq, b_eq, mip_rel_gap, deadline
        )
    else:
        mapped_status, res, message = _solve_lp_with_disambiguation(
            c, a_ub, b_ub, a_eq, b_eq, lb, ub, deadline
        )

    mip_gap = _extract_mip_gap(res) if res is not None else None
    res_x = getattr(res, "x", None) if res is not None else None

    if mapped_status not in ("optimal", "iteration_limit") or res_x is None:
        return OptimizeResponse(
            status=mapped_status,
            feasible=False,
            objective_value=None,
            solution=None,
            solution_by_name=None,
            constraint_slacks=None,
            mip_gap=mip_gap,
            message=message,
        )

    raw_sol = np.asarray(res_x, dtype=np.float64)
    if not np.all(np.isfinite(raw_sol)):
        if mapped_status == "iteration_limit":
            return OptimizeResponse(
                status="iteration_limit",
                feasible=False,
                objective_value=None,
                solution=None,
                solution_by_name=None,
                constraint_slacks=None,
                mip_gap=mip_gap,
                message=f"{message} (incumbent contained non-finite values).",
            )
        raise RequestRefused("Optimization produced non-finite solution values.")

    if has_integer:
        final_status, verified_sol, final_gap, final_msg = _resolve_milp_solution(
            mapped_status,
            res,
            raw_sol,
            c,
            integ,
            lb,
            ub,
            a_ub,
            b_ub,
            a_eq,
            b_eq,
            mip_rel_gap,
            deadline,
            message,
        )
        if verified_sol is None:
            return OptimizeResponse(
                status=final_status,
                feasible=False,
                objective_value=None,
                solution=None,
                solution_by_name=None,
                constraint_slacks=None,
                mip_gap=final_gap,
                message=final_msg,
            )
        return _build_feasible_response(
            final_status,
            verified_sol,
            c_raw,
            names,
            a_ub,
            b_ub,
            a_eq,
            b_eq,
            final_gap,
            final_msg,
        )

    lp_ok, lp_reason = _check_solution_feasibility(raw_sol, lb, ub, a_ub, b_ub, a_eq, b_eq)
    if not lp_ok:
        if mapped_status == "iteration_limit":
            return OptimizeResponse(
                status="iteration_limit",
                feasible=False,
                objective_value=None,
                solution=None,
                solution_by_name=None,
                constraint_slacks=None,
                mip_gap=mip_gap,
                message=f"{message} (iterate failed constraint verification: {lp_reason}).",
            )
        return OptimizeResponse(
            status="error",
            feasible=False,
            objective_value=None,
            solution=None,
            solution_by_name=None,
            constraint_slacks=None,
            mip_gap=mip_gap,
            message=(
                f"Solution violated constraints ({lp_reason}); "
                "check constraint coefficient scaling."
            ),
        )

    return _build_feasible_response(
        mapped_status,
        raw_sol,
        c_raw,
        names,
        a_ub,
        b_ub,
        a_eq,
        b_eq,
        mip_gap,
        str(getattr(res, "message", "Optimization terminated successfully.")),
    )
