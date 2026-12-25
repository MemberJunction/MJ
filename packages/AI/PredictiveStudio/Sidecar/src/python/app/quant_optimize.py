"""Constrained linear and mixed-integer linear optimization endpoint (`POST /quant/optimize`).

Uses ``scipy.optimize.linprog`` (HiGHS) for pure continuous LPs and ``scipy.optimize.milp``
(HiGHS) when any variable carries ``integer`` or ``binary`` integrality. Zero extra dependencies
beyond the already-pinned ``numpy`` and ``scipy`` packages.
"""

from __future__ import annotations

import math
from typing import Dict, List, Literal, Optional, Tuple

import numpy as np
from pydantic import BaseModel, Field
from scipy.optimize import Bounds, LinearConstraint, linprog, milp

from .failures import RequestRefused

Sense = Literal["maximize", "minimize"]
IntegralityKind = Literal["continuous", "integer", "binary"]
OptimizeStatus = Literal["optimal", "infeasible", "unbounded", "iteration_limit", "error"]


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


def optimize_portfolio(req: OptimizeRequest) -> OptimizeResponse:
    """Solve a linear or mixed-integer linear optimization problem with HiGHS."""
    n_vars = len(req.objective)
    if n_vars == 0:
        raise RequestRefused("objective must contain at least one coefficient.")

    mip_rel_gap = float(req.mip_rel_gap)
    if not math.isfinite(mip_rel_gap) or mip_rel_gap < 0.0:
        raise RequestRefused("mip_rel_gap must be a finite non-negative number.")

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

    has_integer = bool(np.any(integ > 0))
    if has_integer:
        constraints: List[LinearConstraint] = []
        if a_ub is not None and b_ub is not None:
            constraints.append(LinearConstraint(a_ub, -np.inf, b_ub))
        if a_eq is not None and b_eq is not None:
            constraints.append(LinearConstraint(a_eq, b_eq, b_eq))
        res = milp(
            c=c,
            integrality=integ,
            bounds=Bounds(lb, ub),
            constraints=constraints if constraints else None,
            options={"mip_rel_gap": mip_rel_gap},
        )
    else:
        scipy_bounds = [
            (None if np.isinf(lo) else float(lo), None if np.isinf(hi) else float(hi))
            for lo, hi in zip(lb, ub)
        ]
        res = linprog(
            c=c,
            A_ub=a_ub,
            b_ub=b_ub,
            A_eq=a_eq,
            b_eq=b_eq,
            bounds=scipy_bounds,
            method="highs",
        )

    mapped_status = _map_scipy_status(int(res.status), bool(res.success))
    message = str(getattr(res, "message", mapped_status))

    # HiGHS reports status 4 ("Primal infeasible or unbounded") for unbounded MILPs;
    # disambiguate with a zero-objective feasibility solve over the same constraints.
    if has_integer and int(res.status) == 4 and "unbounded" in message.lower() and "infeasible" in message.lower():
        feas_res = milp(
            c=np.zeros(n_vars, dtype=np.float64),
            integrality=integ,
            bounds=Bounds(lb, ub),
            constraints=constraints if constraints else None,
        )
        if bool(feas_res.success) or int(feas_res.status) == 0:
            mapped_status = "unbounded"
            message = "Problem is unbounded (confirmed feasible with zero objective)."
        elif int(feas_res.status) == 2:
            mapped_status = "infeasible"
            message = "Problem is infeasible (confirmed infeasible with zero objective)."

    mip_gap = _extract_mip_gap(res)

    if mapped_status != "optimal" or res.x is None or res.fun is None:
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

    sol_arr = np.asarray(res.x, dtype=np.float64)
    if has_integer:
        for i in range(n_vars):
            if integ[i] > 0:
                sol_arr[i] = float(round(sol_arr[i]))
    if not np.all(np.isfinite(sol_arr)):
        raise RequestRefused("Optimization produced non-finite solution values.")
    sol_list = [float(v) for v in sol_arr.tolist()]
    obj_val = float(sign * float(res.fun))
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
        status="optimal",
        feasible=True,
        objective_value=obj_val,
        solution=sol_list,
        solution_by_name={name: val for name, val in zip(names, sol_list)},
        constraint_slacks=ConstraintSlacks(ub_slacks=ub_slacks, eq_residuals=eq_residuals),
        mip_gap=mip_gap,
        message=str(getattr(res, "message", "Optimization terminated successfully.")),
    )
