"""Minimum Mahalanobis shock that breaches a weekly cash floor.

The breach event is a union of weekly constraints. Solve each week separately in
standard deviations (diagonal preconditioning), then take the least-cost week.
Cash is separable, so its exact minimum on a box also certifies infeasibility.
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass
from typing import Dict, List, Literal, Optional

import numpy as np
from pydantic import BaseModel, ConfigDict
from scipy.linalg import cho_solve
from scipy.optimize import minimize
from scipy.stats import chi2, norm

from .array_types import FArr
from .failures import RequestRefused

# Leave ample room for HTTP cleanup within the managed client's 300-second
# timeout even for a pathological nonconvex search, as in /quant/optimize.
SOLVE_SECONDS = 30.0
CASH_TOL = 1e-6  # Absolute cash-unit tolerance for a returned breach.
CORRELATION_TOL = 1e-12  # Allow only rounding noise in a supplied correlation matrix.


class ReverseStressDriver(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    mean: float = 0.0
    std: float
    min_delta: float
    max_delta: float
    weekly_cash_impact: List[float]
    quadratic_cash_impact: Optional[List[float]] = None


class ReverseStressRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    base_weekly_cash: List[float]
    cash_floor: float
    floor_by_week: Optional[List[float]] = None
    drivers: List[ReverseStressDriver]
    correlation_matrix: Optional[List[List[float]]] = None
    target_breach_amount: float = 0.0


class ReverseStressDriverContribution(BaseModel):
    name: str
    delta: float
    z_score: float
    cash_impact_at_breach_week: float
    share_of_total_impact: float


class SingleDriverBreakPoint(BaseModel):
    name: str
    feasible: bool
    break_delta: Optional[float]
    z_score: Optional[float]
    breach_week_index: Optional[int]


StressStatus = Literal["optimal", "already_breached", "infeasible_within_bounds"]


class ReverseStressResponse(BaseModel):
    status: StressStatus
    feasible: bool
    mahalanobis_sigma: Optional[float]
    chi2_tail_probability: Optional[float]
    normal_1d_tail_probability: Optional[float]
    breach_week_index: Optional[int]
    breach_cash: Optional[float]
    breach_shortfall: Optional[float]
    shock_vector: Optional[List[float]]
    shock_by_name: Optional[Dict[str, float]]
    driver_contributions: List[ReverseStressDriverContribution]
    weekly_cash_at_shock: Optional[List[float]]
    single_driver_break_points: List[SingleDriverBreakPoint]
    message: str


def _vector(values: List[float], length: int, name: str) -> FArr:
    vector = np.asarray(values, dtype=float)
    if len(vector) != length or not np.isfinite(vector).all():
        raise RequestRefused(f"{name} must contain {length} finite numbers.")
    return vector


def _correlation(req: ReverseStressRequest) -> FArr:
    n = len(req.drivers)
    rows = req.correlation_matrix
    if rows is None:
        return np.eye(n)
    if len(rows) != n or any(len(row) != n for row in rows):
        raise RequestRefused(f"correlation_matrix must have shape {n} x {n}.")
    matrix = np.array(rows, dtype=float)
    if not np.isfinite(matrix).all():
        raise RequestRefused("correlation_matrix must contain only finite numbers.")
    if not np.allclose(matrix, matrix.T, rtol=0, atol=CORRELATION_TOL):
        raise RequestRefused("correlation_matrix must be symmetric.")
    if not np.allclose(matrix.diagonal(), 1, rtol=0, atol=CORRELATION_TOL):
        raise RequestRefused("correlation_matrix must have a unit diagonal.")
    matrix = (matrix + matrix.T) / 2
    np.fill_diagonal(matrix, 1)
    return matrix


@dataclass(frozen=True)
class _Problem:
    base: FArr
    floor: FArr
    gap: FArr
    mean: FArr
    std: FArr
    lo: FArr
    hi: FArr
    linear: FArr
    quadratic: FArr
    correlation: FArr
    precision: FArr

    def cost(self, z: FArr) -> float:
        return float(0.5 * z @ self.precision @ z)

    def impacts(self, z: FArr) -> FArr:
        return z * (self.linear + 0.5 * self.quadratic * z)


def _prepare(req: ReverseStressRequest) -> _Problem:
    weeks, size = len(req.base_weekly_cash), len(req.drivers)
    if not weeks or not size:
        raise RequestRefused("base_weekly_cash and drivers must both be non-empty.")
    if not math.isfinite(req.cash_floor):
        raise RequestRefused("cash_floor must be finite.")
    if not math.isfinite(req.target_breach_amount) or req.target_breach_amount < 0:
        raise RequestRefused("target_breach_amount must be finite and non-negative.")
    base = _vector(req.base_weekly_cash, weeks, "base_weekly_cash")
    floors = req.floor_by_week if req.floor_by_week is not None else [req.cash_floor] * weeks
    floor = _vector(floors, weeks, "floor_by_week")
    if len({d.name.strip() for d in req.drivers if d.name.strip()}) != size:
        raise RequestRefused("Driver names must be non-empty and unique.")

    mean = _vector([d.mean for d in req.drivers], size, "mean")
    std = _vector([d.std for d in req.drivers], size, "std")
    lower = _vector([d.min_delta for d in req.drivers], size, "min_delta")
    upper = _vector([d.max_delta for d in req.drivers], size, "max_delta")
    if np.any(std <= 0) or np.any(lower > upper):
        raise RequestRefused("Each driver requires std > 0 and min_delta <= max_delta.")
    linear = np.empty((weeks, size))
    quadratic = np.zeros_like(linear)
    for j, driver in enumerate(req.drivers):
        linear[:, j] = _vector(driver.weekly_cash_impact, weeks, f"{driver.name}.weekly_cash_impact")
        if driver.quadratic_cash_impact is not None:
            quadratic[:, j] = _vector(driver.quadratic_cash_impact, weeks, f"{driver.name}.quadratic_cash_impact")

    # Σ = diag(std) R diag(std). Work in z = (delta - mean) / std, so the
    # exact precision in z is R^-1, even for vastly different driver units.
    corr = _correlation(req)
    try:
        chol = np.linalg.cholesky(corr)
        if np.linalg.matrix_rank(corr) < size:
            raise np.linalg.LinAlgError("Numerically singular correlation matrix.")
        precision = cho_solve((chol, True), np.eye(size))
    except np.linalg.LinAlgError as exc:
        raise RequestRefused("correlation_matrix must be positive definite and nonsingular.") from exc
    return _Problem(base, floor, base - (floor - req.target_breach_amount), mean, std,
                    (lower - mean) / std, (upper - mean) / std, linear * std,
                    quadratic * std * std, corr, (precision + precision.T) / 2)


def reverse_stress(req: ReverseStressRequest) -> ReverseStressResponse:
    """Find the minimum standardized shock reaching at least one week's target."""
    with np.errstate(over="raise", divide="raise", invalid="raise"):
        try:
            return _solve(req, _prepare(req))
        except (FloatingPointError, OverflowError) as exc:
            raise RequestRefused("Reverse stress inputs exceed numerical range. Rescale cash or driver units.") from exc


def _cash_roundoff(gap: float) -> float:
    # At a tangency, changing units (delta -> z) and evaluating the quadratic
    # can put its minimum just above zero. Limit forgiveness to rounding noise.
    return min(CASH_TOL, 16 * math.ulp(gap))


def _single_break(gap: float, a: float, q: float, lo: float, hi: float) -> Optional[float]:
    """Nearest point to zero in [lo, hi] with gap + a*z + q*z²/2 <= 0."""
    nearest = min(max(0.0, lo), hi)
    tolerance = _cash_roundoff(gap)
    if gap + nearest * (a + 0.5 * q * nearest) <= tolerance:
        return nearest
    if q == 0:
        if a == 0:
            return None
        roots = [-gap / a]
    else:
        # Evaluate the larger root numerator first, then use the product of
        # roots. This preserves the near-zero root even when |a| is large.
        disc = a * a - 2 * q * gap
        if abs(disc) <= 16 * math.ulp(a * a):
            vertex = -a / q
            if lo <= vertex <= hi and gap + vertex * (a + 0.5 * q * vertex) <= tolerance:
                return vertex
        if disc < 0:
            return None
        numerator = -a - math.copysign(math.sqrt(disc), a)
        roots = [numerator / q, 2 * gap / numerator] if numerator else [0.0]
    # Check endpoints too: an exact boundary root can round one ulp outside.
    roots.extend(z for z in (lo, hi) if gap + z * (a + 0.5 * q * z) <= tolerance)
    return min((z for z in roots if lo <= z <= hi), key=abs, default=None)


def _break_points(req: ReverseStressRequest, p: _Problem) -> tuple[List[SingleDriverBreakPoint], FArr]:
    roots = np.full(p.linear.shape, np.nan)
    points = []
    for j, driver in enumerate(req.drivers):
        best = week = None
        for w, gap in enumerate(p.gap):
            z = _single_break(gap, p.linear[w, j], p.quadratic[w, j], p.lo[j], p.hi[j])
            if z is not None:
                roots[w, j] = z
                if best is None or abs(z) < abs(best):
                    best, week = z, w
        points.append(SingleDriverBreakPoint(
            name=driver.name, feasible=best is not None, z_score=best, breach_week_index=week,
            break_delta=None if best is None else driver.mean + driver.std * best,
        ))
    return points, roots


def _box_minimum(a: FArr, q: FArr, lo: FArr, hi: FArr) -> FArr:
    """Minimize separable quadratics exactly, including concave and flat terms."""
    # The sign of f(hi)-f(lo) is the sign of the derivative at the midpoint.
    slope = a + 0.5 * q * (lo + hi)
    end = np.where(slope < 0, hi, lo)
    vertex = np.divide(-a, q, out=np.zeros_like(a), where=q > 0)
    return np.where((q > 0) | ((q == 0) & (a == 0)), np.clip(vertex, lo, hi), end)


@dataclass(frozen=True)
class _Week:
    gap: float
    a: FArr
    q: FArr

    def residual(self, z: FArr) -> float:
        return float(self.gap + z @ (self.a + 0.5 * self.q * z))

    def minimum_residual(self, z: FArr) -> float:
        residual = self.residual(z)
        return 0.0 if abs(residual) <= _cash_roundoff(self.gap) else residual

    def gradient(self, z: FArr) -> FArr:
        return self.a + self.q * z


def _lower_bound(p: _Problem, week: _Week, z: FArr, multiplier: float, lo: FArr, hi: FArr) -> float:
    """Certify a global cost bound, independent of SLSQP convergence or local optimality.

    For feasible x, cost(x) >= L(x) = cost(x) + multiplier * residual(x).
    Expand this quadratic exactly at z, then minorize its Hessian by a
    diagonal matrix. The remaining minimum separates into 1D quadratics.
    """
    gradient = p.precision @ z + multiplier * week.gradient(z)
    curvature = multiplier * week.q
    # A PSD Lagrangian at a KKT point certifies global optimality even for
    # concave cash. For indefinite L keep negative curvature on its own axes.
    eigen_min = np.linalg.eigvalsh(p.precision + np.diag(curvature))[0]
    if eigen_min >= 0:
        diagonal = np.full_like(z, eigen_min)
    else:
        diagonal = np.linalg.eigvalsh(p.precision)[0] + curvature
    step = _box_minimum(gradient, diagonal, lo - z, hi - z)
    return float(p.cost(z) + multiplier * week.residual(z) + step @ (gradient + 0.5 * diagonal * step))


def _local_solve(p: _Problem, week: _Week, lo: FArr, hi: FArr, start: FArr) -> tuple[FArr, float]:
    """SLSQP provides primal candidates and nonnegative dual multipliers."""
    scale = week.gap  # Start at residual one independent of cash units.
    result = minimize(
        p.cost, start, method="SLSQP", jac=lambda z: p.precision @ z,
        bounds=list(zip(lo, hi)),
        constraints={
            "type": "ineq",
            "fun": lambda z: -week.residual(z) / scale,
            "jac": lambda z: -week.gradient(z) / scale,
        },
        options={"ftol": 1e-12, "maxiter": 500},
    )
    # Bounds are enforced exactly. Only a verified primal and dual bound can
    # terminate the search, even when the solver reports success.
    z = np.clip(result.x, lo, hi)
    multiplier = max(0.0, float(result.multipliers[0]) / scale)
    return z, multiplier


def _repair_cash(week: _Week, z: FArr, minimum: FArr, lo: FArr, hi: FArr) -> FArr:
    """Move a slightly infeasible solution onto the cash boundary analytically.

    SLSQP operates on relative errors. At treasury scale these can translate
    to absolute cash errors above 1e-6. Intersect the quadratic with a segment
    toward a descent corner, or toward the known minimum inside this box.
    """
    residual = week.residual(z)
    if residual <= 0:
        return z
    gradient = week.gradient(z)
    corner = np.where(gradient < 0, hi, lo)
    for target in (corner, minimum):
        direction = target - z
        a = gradient @ direction
        q = week.q @ (direction * direction)
        # A small inward cushion allows the returned delta to survive unit conversion.
        cushion = min(0.25 * CASH_TOL, 1e-13 * week.gap)
        step = _single_break(residual + cushion, a, q, 0, 1)
        if step is not None:
            return np.clip(z + step * direction, lo, hi)
    return minimum


def _solve_week(p: _Problem, week: _Week, roots: FArr, trough: FArr, deadline: float) -> FArr:
    direction = p.correlation @ week.a
    variance = float(week.a @ direction)
    kkt = -week.gap * direction / variance if variance > 0 else np.zeros_like(direction)
    if not week.q.any() and variance > 0 and np.all((kkt >= p.lo) & (kkt <= p.hi)):
        if week.residual(kkt) <= CASH_TOL:
            return kkt
    if len(roots) == 1 and np.isfinite(roots[0]):
        return roots.copy()

    starts = [np.clip(kkt, p.lo, p.hi)]
    for j in np.flatnonzero(np.isfinite(roots)):
        point = np.zeros_like(kkt)
        point[j] = roots[j]
        if np.all((point >= p.lo) & (point <= p.hi)):
            starts.append(point)

    # For convex cash one box ordinarily suffices. With negative quadratic
    # terms, branch only while a valid bound still permits a better solution.
    incumbent = trough
    boxes = [(p.lo, p.hi)]
    while boxes:
        if time.monotonic() > deadline:
            raise RequestRefused("Search time exceeded before certifying global optimality.")
        lo, hi = boxes.pop()
        minimum = _box_minimum(week.a, week.q, lo, hi)
        residual = week.minimum_residual(minimum)
        if residual > 0:
            continue
        if p.cost(minimum) < p.cost(incumbent):
            incumbent = minimum
        if residual == 0:
            # A tangency forces every nonconstant term to its minimizing
            # value. A concave tie admits either endpoint, never the interior.
            ties = (week.q < 0) & (hi > lo) & (week.a + 0.5 * week.q * (lo + hi) == 0)
            if ties.any():
                j = int(np.flatnonzero(ties)[0])
                left, right = hi.copy(), lo.copy()
                left[j], right[j] = lo[j], hi[j]
                boxes.extend([(lo, left), (right, hi)])
                continue
            flat = (week.a == 0) & (week.q == 0)
            lo, hi = np.where(flat, lo, minimum), np.where(flat, hi, minimum)
        if np.array_equal(lo, hi):
            continue
        lower = 0.0
        for start in [minimum, *starts]:
            z, multiplier = _local_solve(p, week, lo, hi, start)
            if not np.isfinite(z).all() or not math.isfinite(multiplier):
                continue
            candidate = _repair_cash(week, z, minimum, lo, hi)
            if week.residual(candidate) <= min(CASH_TOL, 1e-10 * week.gap) and p.cost(candidate) < p.cost(incumbent):
                incumbent = candidate
            lower = max(lower, _lower_bound(p, week, z, multiplier, lo, hi))
        starts.clear()
        best = p.cost(incumbent)
        if best - lower <= 1e-9 * max(1.0, best):
            continue

        # Every feasible improvement has |z_j| <= sigma by Cauchy-Schwarz
        # with R_jj = 1. Split the greatest remaining concave cash variation.
        radius = math.sqrt(2 * best)
        lo, hi = np.maximum(lo, -radius), np.minimum(hi, radius)
        if np.any(lo > hi):
            continue
        variation = np.maximum(-week.q, 0) * (hi - lo) ** 2
        j = int(np.argmax(variation))
        mid = 0.5 * (hi[j] + lo[j])
        if variation[j] == 0 or not lo[j] < mid < hi[j]:
            raise RequestRefused("Could not certify reverse stress optimality at the requested precision.")
        left, right = hi.copy(), lo.copy()
        left[j] = right[j] = mid
        boxes.extend([(lo, left), (right, hi)])
    return incumbent


def _solve(req: ReverseStressRequest, p: _Problem) -> ReverseStressResponse:
    deadline = time.monotonic() + SOLVE_SECONDS
    points, roots = _break_points(req, p)
    w = int(np.argmin(p.gap))
    if p.gap[w] <= 0:
        return _response(req, p, points, w, np.zeros_like(p.mean), "already_breached")

    troughs = _box_minimum(p.linear, p.quadratic, p.lo, p.hi)
    best, best_cost, best_week = None, math.inf, 0
    for w, gap in enumerate(p.gap):
        week = _Week(gap, p.linear[w], p.quadratic[w])
        if week.minimum_residual(troughs[w]) > 0:
            continue
        z = _solve_week(p, week, roots[w], troughs[w], deadline)
        cost = p.cost(z)
        if cost < best_cost:  # Strict improvement preserves the earliest week on ties.
            best, best_cost, best_week = z, cost, w
    if best is None:
        w = int(np.argmin(p.base + p.impacts(troughs).sum(axis=1)))
        return _response(req, p, points, w, troughs[w], "infeasible_within_bounds")
    return _response(req, p, points, best_week, best, "optimal")


def _response(req: ReverseStressRequest, p: _Problem, points: List[SingleDriverBreakPoint],
              w: int, z: FArr, status: StressStatus) -> ReverseStressResponse:
    feasible = status != "infeasible_within_bounds"
    delta = p.mean + p.std * z
    if status != "already_breached":
        delta = np.clip(delta, [d.min_delta for d in req.drivers], [d.max_delta for d in req.drivers])
        z = (delta - p.mean) / p.std
    impacts = p.impacts(z)
    weekly = p.base + impacts.sum(axis=1)
    total = float(impacts[w].sum())
    sigma = math.sqrt(2 * p.cost(z))
    if feasible and weekly[w] - (p.floor[w] - req.target_breach_amount) > CASH_TOL:
        raise RequestRefused("The reported shock cannot reproduce the breach to the required precision.")
    if status == "optimal":
        message = f"Minimum Mahalanobis shock breaches the target in week index {w}."
    elif status == "already_breached":
        message = f"Baseline cash already breaches the target in week index {w}."
    else:
        message = (f"No breach within bounds. The reported shock reaches the lowest attainable "
                   f"cash of {weekly[w]} in week index {w}.")
    return ReverseStressResponse(
        status=status, feasible=feasible,
        mahalanobis_sigma=sigma if feasible else None,
        chi2_tail_probability=chi2.sf(sigma * sigma, df=len(delta)) if feasible else None,
        normal_1d_tail_probability=norm.sf(sigma) if feasible else None,
        breach_week_index=w if feasible else None,
        breach_cash=weekly[w] if feasible else None,
        breach_shortfall=p.floor[w] - weekly[w] if feasible else None,
        shock_vector=delta.tolist(),
        shock_by_name={d.name: delta[j] for j, d in enumerate(req.drivers)},
        driver_contributions=[ReverseStressDriverContribution(
            name=d.name, delta=delta[j], z_score=z[j], cash_impact_at_breach_week=impacts[w, j],
            share_of_total_impact=impacts[w, j] / total if total != 0 else 0.0,
        ) for j, d in enumerate(req.drivers)] if feasible else [],
        weekly_cash_at_shock=weekly.tolist(),
        single_driver_break_points=points, message=message,
    )
