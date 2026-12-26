"""Calibration measurement and calibration maps.

  calibration_fit  slope and intercept of y ~ a + b * logit(p) and calibration-in-the-large (y ~ offset(logit p)),
                   by Newton-Raphson on the Bernoulli likelihood (a logistic GLM; no statsmodels dependency)
  reliability      10 equal-count bins: mean predicted vs observed rate
  Calibrator       Platt (logistic on logit p) or isotonic, one-vs-rest + renormalised for multiclass; fit on
                   predictions for rows the predicting model never trained on (out-of-fold), applied to the
                   finalist refit only when a 2-fold cross-fit of the map lowers the primary score

This module imports nothing from `scores` (which imports `calibration_fit` from here), so there is no cycle.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import List, Literal, Optional, Sequence, Union

import numpy as np
import numpy.typing as npt
from scipy.special import expit
from sklearn.base import BaseEstimator
from sklearn.isotonic import IsotonicRegression
from sklearn.linear_model import LogisticRegression

from .array_types import FArr
from .trainer_schemas import validate_quantiles

# A family whose holdout calibration slope lies outside this range is hidden.
SLOPE_RANGE = (0.8, 1.2)
COVERAGE_RANGE = (0.80, 0.95)
QUANTILE_TOLERANCE = 1e-9  # Absolute grid tolerance shared with TaskTypeRules.


def coverage_hides_family(coverage: float, n: int) -> bool:
    """Hold when the 95% Wilson interval misses the accepted range or the evidence is invalid.

    Keep the arithmetic identical to TrainerContract.CoverageHidesFamily in Core.
    """
    if not 0 <= coverage <= 1 or not math.isfinite(n) or n <= 0 or int(n) != n:
        return True
    z = 1.959963984540054
    z2 = z * z
    denominator = 1 + z2 / n
    center = (coverage + z2 / (2 * n)) / denominator
    half = z * math.sqrt((coverage * (1 - coverage) + z2 / (4 * n)) / n) / denominator
    return bool(center + half < COVERAGE_RANGE[0] or center - half > COVERAGE_RANGE[1])


def conformal_index(n: int, nominal_coverage: float) -> int:
    """Zero-based conformal rank. With n errors the maximum can only support coverage n/(n+1)."""
    if n < 1 or not 0 < nominal_coverage < 1:
        raise ValueError("conformal calibration needs errors and coverage in (0, 1)")
    return min(n, math.ceil((n + 1) * nominal_coverage)) - 1


def conformal_quantile(errors: FArr, nominal_coverage: float) -> float:
    """Finite-sample conformal order statistic, capped at the largest available error."""
    if not np.all(np.isfinite(errors)):
        raise ValueError("conformal calibration needs finite errors")
    return float(np.sort(errors)[conformal_index(len(errors), nominal_coverage)])


def cqr_indices(quantiles: Sequence[float], nominal_coverage: float) -> tuple[int, int]:
    """CQR must adjust two explicitly fitted columns for the requested central band."""
    lower, upper = (1 - nominal_coverage) / 2, (1 + nominal_coverage) / 2
    lo = next((i for i, q in enumerate(quantiles) if abs(q - lower) <= QUANTILE_TOLERANCE), None)
    if lo is not None:
        for hi in range(lo + 1, len(quantiles)):
            if abs(quantiles[hi] - upper) <= QUANTILE_TOLERANCE:
                return lo, hi
    raise ValueError(f"CQR at coverage {nominal_coverage:g} requires quantiles {lower:g} and {upper:g} in the task grid")


class ConformalQuantileCalibrator(BaseEstimator):  # type: ignore[misc]
    """Calibrate a central pair on out-of-fold predictions. Negative offsets shrink wide bands."""

    def __init__(self, quantiles: Sequence[float], nominal_coverage: float = 0.80, nonneg: bool = False) -> None:
        self.quantiles = quantiles
        self.nominal_coverage = nominal_coverage
        self.nonneg = nonneg

    def fit(self, Q_oof: FArr, y_oof: FArr) -> "ConformalQuantileCalibrator":
        grid = validate_quantiles(list(self.quantiles))
        q = np.asarray(Q_oof, dtype=np.float64)
        y = np.asarray(y_oof, dtype=np.float64)
        if y.ndim != 1 or q.shape != (len(y), len(grid)) or not np.all(np.isfinite(q)):
            raise ValueError("CQR needs a finite prediction matrix with one row per target and column per quantile")
        lo, hi = cqr_indices(grid, self.nominal_coverage)
        self.offset_ = conformal_quantile(np.maximum(q[:, lo] - y, y - q[:, hi]), self.nominal_coverage)
        self.lo_idx_, self.hi_idx_, self.nonneg_ = lo, hi, self.nonneg
        return self

    def apply(self, Q: FArr) -> FArr:
        q = np.array(Q, dtype=np.float64, copy=True)
        if q.ndim != 2 or q.shape[1] != len(self.quantiles):
            raise ValueError("CQR prediction matrix must match the calibrated quantile grid")
        # Move any more extreme tails with the calibrated endpoints to preserve their ordering.
        q[:, :self.lo_idx_ + 1] -= self.offset_
        q[:, self.hi_idx_:] += self.offset_
        q.sort(axis=1)
        return np.maximum(q, 0.0) if self.nonneg_ else q


def logit(p: FArr, eps: float = 1e-6) -> FArr:
    q = np.clip(np.asarray(p, dtype=np.float64), eps, 1 - eps)
    return np.asarray(np.log(q / (1 - q)), dtype=np.float64)


# Coefficients beyond this magnitude mean the likelihood has no finite maximum (separated classes): the fit diverges.
_DIVERGED = 1e3
_CONVERGED_STEP = 1e-10


def _newton_logistic(X: FArr, y: FArr, offset: FArr, iters: int = 100) -> Optional[FArr]:
    """Maximum-likelihood coefficients of a logistic GLM with an offset (a 1e-12 ridge keeps the Hessian solvable);
    None when the fit is undefined: not converged within `iters`, coefficients diverging or non-finite, or a
    singular Hessian."""
    beta = np.zeros(X.shape[1], dtype=np.float64)
    for _ in range(iters):
        mu = expit(X @ beta + offset)
        w = mu * (1 - mu)
        grad = X.T @ (y - mu)
        hess = X.T @ (X * w[:, None])
        try:
            step = np.linalg.solve(hess + 1e-12 * np.eye(X.shape[1]), grad)
        except np.linalg.LinAlgError:
            return None
        beta = beta + step
        if not bool(np.all(np.isfinite(beta))) or float(np.max(np.abs(beta))) > _DIVERGED:
            return None
        if float(np.max(np.abs(step))) < _CONVERGED_STEP:
            return beta
    return None


@dataclass(frozen=True)
class CalibrationFit:
    """Calibration slope and intercept (y ~ a + b * logit p) and calibration-in-the-large (y ~ offset(logit p))."""

    slope: float
    intercept: float
    citl: float


def calibration_fit(y: FArr, p: FArr) -> CalibrationFit:
    """The calibration GLM fit of binary outcomes on predicted probabilities (1-D P(classOrder[1])).

    Every member is NaN when `y` holds one class (no fit exists). Each fit is NaN on its own when it has no finite
    maximum-likelihood solution (Newton does not converge, or the coefficients diverge, as on perfectly separated
    classes); slope and intercept are NaN when the predictions are constant (the slope is undefined).

    Raises:
        ValueError: When `p` is not 1-D (calibration slope is defined for binary probabilities only).
    """
    yy = np.asarray(y, dtype=np.float64)
    if np.asarray(p).ndim != 1:
        raise ValueError("calibration fit needs 1-D binary probabilities")
    nan = float("nan")
    if len(np.unique(yy)) < 2:
        return CalibrationFit(nan, nan, nan)
    lp = logit(p)
    c = _newton_logistic(np.ones((len(yy), 1), dtype=np.float64), yy, lp)
    citl = nan if c is None else float(c[0])
    if float(np.ptp(lp)) < 1e-8:
        return CalibrationFit(nan, nan, citl)
    b = _newton_logistic(np.column_stack([np.ones(len(yy)), lp]), yy, np.zeros(len(yy), dtype=np.float64))
    if b is None:
        return CalibrationFit(nan, nan, citl)
    return CalibrationFit(float(b[1]), float(b[0]), citl)


@dataclass(frozen=True)
class ReliabilityBin:
    """One equal-count bin of a reliability table."""

    bin_lower: float
    bin_upper: float
    mean_predicted: float
    observed_rate: float
    n: int


def reliability(y: FArr, p: FArr, bins: int = 10) -> List[ReliabilityBin]:
    """Equal-count bins of the predictions (stable sort order): mean predicted vs observed rate per bin."""
    yy = np.asarray(y, dtype=np.float64)
    pp = np.asarray(p, dtype=np.float64)
    order = np.argsort(pp, kind="mergesort")
    out: List[ReliabilityBin] = []
    for chunk in np.array_split(order, bins):
        if len(chunk) == 0:
            continue
        out.append(ReliabilityBin(float(pp[chunk].min()), float(pp[chunk].max()), float(pp[chunk].mean()),
                                  float(yy[chunk].mean()), int(len(chunk))))
    return out


def slope_hides_family(slope: float) -> bool:
    """A family whose holdout calibration slope is undefined or lies outside 0.8-1.2 is hidden."""
    return math.isnan(slope) or slope < SLOPE_RANGE[0] or slope > SLOPE_RANGE[1]


CalMethod = Literal["platt", "isotonic"]
CalMap = Union[LogisticRegression, IsotonicRegression]


# sklearn ships no type stubs, so BaseEstimator is `Any` to mypy and subclassing it is reported.
class Calibrator(BaseEstimator):  # type: ignore[misc]
    """A fitted calibration map. `apply` maps raw probabilities (1-D binary or (n, K)) to calibrated ones."""

    def __init__(self, method: CalMethod = "platt") -> None:
        self.method = method

    def fit(self, y: npt.NDArray[np.generic], p: FArr) -> "Calibrator":
        """Fit one map per class column (the positive class only for 1-D binary probabilities)."""
        P = p.reshape(-1, 1) if p.ndim == 1 else p
        yi = np.asarray(y, dtype=np.int64)
        cols = [1] if p.ndim == 1 else list(range(P.shape[1]))
        maps: List[CalMap] = []
        for j, k in enumerate(cols):
            yk = (yi == k).astype(np.int64)
            pk = P[:, j]
            if self.method == "platt":
                maps.append(LogisticRegression(C=1e6, max_iter=5000).fit(logit(pk).reshape(-1, 1), yk))
            else:
                maps.append(IsotonicRegression(out_of_bounds="clip", y_min=0.0, y_max=1.0).fit(pk, yk))
        self.maps_: List[CalMap] = maps
        self.multiclass_: bool = p.ndim != 1
        return self

    def apply(self, p: FArr) -> FArr:
        """Calibrated probabilities: clipped to [1e-6, 1 - 1e-6] for binary, renormalised rows for multiclass."""
        P = p.reshape(-1, 1) if p.ndim == 1 else p
        outs: List[FArr] = []
        for j, m in enumerate(self.maps_):
            pk = P[:, j]
            if isinstance(m, LogisticRegression):
                outs.append(np.asarray(m.predict_proba(logit(pk).reshape(-1, 1))[:, 1], dtype=np.float64))
            else:
                outs.append(np.asarray(m.predict(pk), dtype=np.float64))
        if not self.multiclass_:
            return np.clip(outs[0], 1e-6, 1 - 1e-6)
        Q = np.clip(np.column_stack(outs), 1e-6, None)
        return np.asarray(Q / Q.sum(axis=1, keepdims=True), dtype=np.float64)


def choose_method(kind: Literal["platt", "isotonic", "auto"], n_rows: int, threshold_rows: int) -> CalMethod:
    """`auto` picks Platt below `threshold_rows` rows (isotonic overfits small sets), isotonic at or above it."""
    if kind == "auto":
        return "platt" if n_rows < threshold_rows else "isotonic"
    return kind
