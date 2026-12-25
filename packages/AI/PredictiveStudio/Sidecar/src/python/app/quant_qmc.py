"""High-dimensional Sobol quasi-Monte Carlo endpoint (`POST /quant/sobol`).

Uses ``scipy.stats.qmc.Sobol`` (already pinned in the sidecar environment) with optional
correlation via Cholesky decomposition on inverse-normal draws and per-dimension marginal
transforms (``uniform``, ``normal``, ``lognormal``, ``triangular``).
"""

from __future__ import annotations

import math
from typing import List, Literal, Optional, Union

import numpy as np
from pydantic import BaseModel, Field
from scipy.stats import norm, qmc, triang

from .failures import RequestRefused

MAX_SOBOL_DIMENSION = 256
MAX_SOBOL_SAMPLES = 65_536
DISCREPANCY_MAX_SAMPLES = 4_096
UNIT_CLIP_EPS = 1e-12
SYMMETRY_TOLERANCE = 1e-9


class UniformMarginal(BaseModel):
    kind: Literal["uniform"]
    low: float = 0.0
    high: float = 1.0


class NormalMarginal(BaseModel):
    kind: Literal["normal"]
    mean: float = 0.0
    std: float = 1.0


class LognormalMarginal(BaseModel):
    kind: Literal["lognormal"]
    mu: float = 0.0
    sigma: float = 1.0


class TriangularMarginal(BaseModel):
    kind: Literal["triangular"]
    low: float
    mode: float
    high: float


MarginalSpec = Union[UniformMarginal, NormalMarginal, LognormalMarginal, TriangularMarginal]


class SobolRequest(BaseModel):
    """``POST /quant/sobol`` request payload."""

    dimension: int = Field(..., ge=1, le=MAX_SOBOL_DIMENSION)
    num_samples: int = Field(..., ge=1, le=MAX_SOBOL_SAMPLES)
    scramble: bool = True
    seed: Optional[int] = None
    correlation_matrix: Optional[List[List[float]]] = None
    marginals: Optional[List[MarginalSpec]] = None


class SobolResponse(BaseModel):
    """``POST /quant/sobol`` response payload."""

    samples: List[List[float]]
    dimension: int
    num_samples: int
    discrepancy: Optional[float]
    scrambled: bool
    seed: Optional[int]
    is_power_of_two: bool
    warning: Optional[str] = None


def _is_power_of_two(n: int) -> bool:
    return n > 0 and (n & (n - 1)) == 0


def _validate_cholesky(corr: List[List[float]], dim: int) -> np.ndarray:
    if len(corr) != dim:
        raise RequestRefused(
            f"correlation_matrix has {len(corr)} rows, expected dimension {dim}."
        )
    for i, row in enumerate(corr):
        if len(row) != dim:
            raise RequestRefused(
                f"correlation_matrix[{i}] has {len(row)} columns, expected dimension {dim}."
            )
        if any(not math.isfinite(float(v)) for v in row):
            raise RequestRefused(f"correlation_matrix[{i}] must contain only finite numbers.")
    mat = np.asarray(corr, dtype=np.float64)
    if not np.allclose(mat, mat.T, atol=SYMMETRY_TOLERANCE):
        raise RequestRefused("correlation_matrix must be symmetric.")
    if not np.allclose(np.diag(mat), 1.0, atol=SYMMETRY_TOLERANCE):
        raise RequestRefused("correlation_matrix diagonal entries must equal 1.")
    if np.any(np.abs(mat) > 1.0 + SYMMETRY_TOLERANCE):
        raise RequestRefused("correlation_matrix entries must lie in [-1, 1].")
    try:
        return np.linalg.cholesky(mat)
    except np.linalg.LinAlgError as exc:
        raise RequestRefused(f"correlation_matrix must be positive definite: {exc}") from exc


def _validate_marginals(marginals: List[MarginalSpec], dim: int) -> None:
    if len(marginals) != dim:
        raise RequestRefused(
            f"marginals length ({len(marginals)}) must match dimension ({dim})."
        )
    for idx, spec in enumerate(marginals):
        if isinstance(spec, UniformMarginal):
            if not (math.isfinite(spec.low) and math.isfinite(spec.high)) or spec.high <= spec.low:
                raise RequestRefused(f"marginals[{idx}] uniform requires finite low < high.")
        elif isinstance(spec, NormalMarginal):
            if not (math.isfinite(spec.mean) and math.isfinite(spec.std)) or spec.std <= 0:
                raise RequestRefused(f"marginals[{idx}] normal requires finite mean and std > 0.")
        elif isinstance(spec, LognormalMarginal):
            if not (math.isfinite(spec.mu) and math.isfinite(spec.sigma)) or spec.sigma <= 0:
                raise RequestRefused(f"marginals[{idx}] lognormal requires finite mu and sigma > 0.")
        elif isinstance(spec, TriangularMarginal):
            if (
                not (math.isfinite(spec.low) and math.isfinite(spec.mode) and math.isfinite(spec.high))
                or not (spec.low <= spec.mode <= spec.high)
                or spec.high <= spec.low
            ):
                raise RequestRefused(
                    f"marginals[{idx}] triangular requires finite low <= mode <= high with low < high."
                )


def _apply_marginal(u_col: np.ndarray, z_col: np.ndarray, spec: MarginalSpec) -> np.ndarray:
    if isinstance(spec, UniformMarginal):
        return spec.low + u_col * (spec.high - spec.low)
    if isinstance(spec, NormalMarginal):
        return spec.mean + spec.std * z_col
    if isinstance(spec, LognormalMarginal):
        with np.errstate(over="ignore", invalid="ignore"):
            return np.exp(spec.mu + spec.sigma * z_col)
    # TriangularMarginal
    span = spec.high - spec.low
    c = (spec.mode - spec.low) / span
    return triang.ppf(u_col, c, loc=spec.low, scale=span)


def sample_sobol_qmc(req: SobolRequest) -> SobolResponse:
    """Generate deterministic Sobol QMC samples with optional correlation and marginals."""
    if req.seed is not None and req.seed < 0:
        raise RequestRefused("seed must be a non-negative integer.")

    if req.correlation_matrix is not None:
        chol = _validate_cholesky(req.correlation_matrix, req.dimension)
    else:
        chol = None

    if req.marginals is not None:
        _validate_marginals(req.marginals, req.dimension)

    needs_inverse_cdf = chol is not None or req.marginals is not None
    pow2 = _is_power_of_two(req.num_samples)
    warning: Optional[str] = None
    sampler = qmc.Sobol(d=req.dimension, scramble=req.scramble, seed=req.seed)
    if not req.scramble and needs_inverse_cdf:
        # Skip the canonical origin (0, ..., 0) so inverse-CDF transforms do not map
        # the clipped origin to an artificial ~-7 sigma outlier in every dimension.
        sampler.fast_forward(1)
        base_unit = sampler.random(n=req.num_samples)
    elif pow2:
        m = int(round(math.log2(req.num_samples)))
        base_unit = sampler.random_base2(m=m)
    else:
        base_unit = sampler.random(n=req.num_samples)

    if not pow2:
        warning = (
            f"num_samples={req.num_samples} is not a power of two; balance properties of "
            "Sobol sequences are optimal when num_samples is 2^m."
        )

    disc: Optional[float] = None
    if req.num_samples <= DISCREPANCY_MAX_SAMPLES:
        disc = float(qmc.discrepancy(base_unit))

    if needs_inverse_cdf:
        clipped_base = np.clip(base_unit, UNIT_CLIP_EPS, 1.0 - UNIT_CLIP_EPS)
        z_draws = norm.ppf(clipped_base)
        if chol is not None:
            z_draws = z_draws @ chol.T
        u_draws = np.clip(norm.cdf(z_draws), UNIT_CLIP_EPS, 1.0 - UNIT_CLIP_EPS)

        if req.marginals is not None:
            out = np.empty_like(u_draws)
            for d_idx, spec in enumerate(req.marginals):
                out[:, d_idx] = _apply_marginal(u_draws[:, d_idx], z_draws[:, d_idx], spec)
        else:
            out = u_draws
    else:
        out = base_unit

    if not np.all(np.isfinite(out)):
        raise RequestRefused("Marginal transform produced non-finite sample values.")

    samples = [[float(v) for v in row] for row in out.tolist()]
    return SobolResponse(
        samples=samples,
        dimension=req.dimension,
        num_samples=req.num_samples,
        discrepancy=disc,
        scrambled=req.scramble,
        seed=req.seed,
        is_power_of_two=pow2,
        warning=warning,
    )
