"""Time-ordered evaluation of one series: the rolling-origin design, per-origin baselines and MASE, the Diebold-Mariano
test, residual autocorrelation, and the series models.

  rolling_origins    >= 5 non-overlapping h-period test windows ending at the last period; origin k trains on the
                     periods up to `gap` before its first test period, from period 0 (expanding) or from the last
                     `min_train` periods (sliding)
  SeriesBaseline     naive (last value), seasonal-naive (last season, aligned by season position across any gap) and
                     training-window mean, each from the window it was fitted on only (naive_last / seasonal_naive /
                     series_mean)
  mase_scale         in-sample seasonal-naive MAE of a training window, the MASE denominator (Hyndman & Athanasopoulos,
                     FPP3 5.8)
  backtest           scores a forecaster and the three baselines at every origin, scaled by that origin's own MASE scale
  diebold_mariano    DM test of equal accuracy with HAC variance (h-1 lags) and the Harvey-Leybourne-Newbold correction
  hac_se             Newey-West (Bartlett) standard error of a mean
  acf / ljung_box    residual autocorrelation and the Ljung-Box Q test; panel_acf pools within-entity pairs and
                     box_pierce tests them
  SeriesModel        AR(1) + constant, trend + season OLS, trend + season + AR(1), damped seasonal ETS, and Fourier
                     ridge with AR(1) errors; forecasts never read a target inside a test window

A function that cannot compute on its input raises ValueError naming it. statsmodels is not a sidecar dependency, so
AR(1) + constant is fitted by conditional least squares with a Gaussian sigma^2 * sum phi^(2j) interval, not by an
exact ARIMA likelihood. Seasonal ETS minimises one-step squared errors with deterministic bounded optimisation.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Callable, Dict, List, Literal, Optional, Sequence, Tuple

import numpy as np
import pandas as pd
from scipy import optimize, stats

from .array_types import FArr, IntArr

SeriesAlgo = Literal["ar1_const", "trend_season_ols", "trend_season_ar1", "damped_holt_winters_ets", "fourier_ridge_ar1"]
# Complexity order: the one-standard-error rule prefers earlier entries.
SERIES_ALGOS: Tuple[SeriesAlgo, ...] = ("ar1_const", "trend_season_ols", "trend_season_ar1",
                                      "damped_holt_winters_ets", "fourier_ridge_ar1")
WindowKind = Literal["expanding", "sliding"]
BaselineKind = Literal["naive", "seasonal-naive", "mean"]
# Backtest member name -> the baseline that produces it ("model" is the forecaster under test).
BASELINE_MEMBERS: Tuple[Tuple[str, BaselineKind], ...] = (
    ("mean", "mean"), ("naive", "naive"), ("seasonalNaive", "seasonal-naive"))


def series_algo(key: str) -> Optional[SeriesAlgo]:
    """`key` as a series algorithm, or None when it names some other driver."""
    for algo in SERIES_ALGOS:
        if algo == key:
            return algo
    return None


# ------------------------------------------------------------------ design ------------------------------------------

@dataclass(frozen=True)
class Origin:
    """One rolling origin: its training window (period indices first_train..last_train) and the periods it scores."""

    k: int                 # 1-based origin number
    last_train: int        # index of the last training period (inclusive)
    first_train: int       # index of the first training period; 0 for expanding windows
    test: Tuple[int, ...]  # period indices scored at this origin


def rolling_origins(n_periods: int, origins: int, horizon: int, gap: int, min_train: int,
                    window: WindowKind) -> List[Origin]:
    """`origins` non-overlapping `horizon`-period test windows ending at the last period (first test period =
    n - origins * horizon). Origin k's training window ends `gap` periods before its first test period; every origin
    must keep at least `min_train` training periods."""
    if origins < 5:
        raise ValueError(f"rolling-origin needs at least 5 origins, got {origins}")
    if horizon < 1:
        raise ValueError(f"rolling-origin horizon must be at least 1 period, got {horizon}")
    if gap < 0:
        raise ValueError(f"rolling-origin gap must be at least 0 periods, got {gap}")
    first_test = n_periods - origins * horizon
    out: List[Origin] = []
    for k in range(1, origins + 1):
        start = first_test + (k - 1) * horizon
        last_train = start - 1 - gap
        if last_train + 1 < min_train:
            raise ValueError(f"origin {k} has {max(0, last_train + 1)} training periods, below minTrainPeriods "
                             f"{min_train}")
        first = 0 if window == "expanding" else last_train + 1 - min_train
        out.append(Origin(k, last_train, first, tuple(range(start, start + horizon))))
    return out


# ------------------------------------------------------------------ baselines and scale -----------------------------

def _window(y_train: FArr) -> FArr:
    tr = np.asarray(y_train, dtype=np.float64)
    if len(tr) == 0:
        raise ValueError("the training window is empty")
    return tr


def _steps_after(t: IntArr, last_t: int, what: str) -> IntArr:
    """Each period's step past a window ending at period `last_t` (1 = the next period); earlier periods refused."""
    return _checked_steps(np.asarray(t, dtype=np.int64) - last_t, what, f" (last period {last_t})")


def _checked_steps(steps: IntArr, what: str, where: str = "") -> IntArr:
    s = np.asarray(steps, dtype=np.int64)
    if len(s) > 0 and int(s.min()) < 1:
        raise ValueError(f"{what} forecasts only periods after the training window{where}")
    return s


def naive_last(y_train: FArr, steps: IntArr) -> FArr:
    """The window's last value at every step past the window."""
    s = _checked_steps(steps, "naive")
    return np.full(len(s), float(_window(y_train)[-1]), dtype=np.float64)


def seasonal_naive(y_train: FArr, steps: IntArr, season: int) -> FArr:
    """The window's last full season, read at each step's position in the season: step s past the window takes the
    value s - season * ceil(s / season) periods from the window's end, so a gap between the window and the forecast
    periods keeps the season aligned."""
    s = _checked_steps(steps, "seasonal-naive")
    tr = _window(y_train)
    if len(tr) < season:
        raise ValueError(f"the training window ({len(tr)} periods) is shorter than the seasonal period {season}")
    last = tr[-season:]
    return np.asarray(last[(s - 1) % season], dtype=np.float64)


def series_mean(y_train: FArr, steps: IntArr) -> FArr:
    """The window's mean at every step past the window."""
    s = _checked_steps(steps, "mean")
    return np.full(len(s), float(np.mean(_window(y_train))), dtype=np.float64)


def mase_scale(y_train: FArr, season: int) -> float:
    """In-sample seasonal-naive MAE of the training window only; a window with no seasonal change cannot scale."""
    tr = np.asarray(y_train, dtype=np.float64)
    if len(tr) <= season:
        raise ValueError(f"the training window ({len(tr)} periods) is shorter than the seasonal period {season} + 1")
    scale = float(np.mean(np.abs(tr[season:] - tr[:-season])))
    if not scale > 0:
        raise ValueError("the training window's in-sample seasonal-naive MAE is 0, so MASE is undefined")
    return scale


@dataclass
class SeriesBaseline:
    """Naive, seasonal-naive or training-window-mean forecaster. `fit`/`forecast` take period indices like
    `SeriesModel` so either can stand as a series member. A baseline reads only the window's values; the periods
    place each forecast at its step past the window."""

    kind: BaselineKind
    season: int = 12
    history: FArr = field(default_factory=lambda: np.zeros(0, dtype=np.float64))
    last_t: int = -1

    def fit(self, y: FArr, t: IntArr) -> "SeriesBaseline":
        """Keeps the window's values `y` at periods `t` (in period order) and its last period.

        Raises:
            ValueError: When `y` and `t` differ in length.
        """
        if len(y) != len(t):
            raise ValueError(f"y ({len(y)}) and t ({len(t)}) must have the same length")
        self.history = np.asarray(y, dtype=np.float64)
        self.last_t = int(t[-1]) if len(t) > 0 else -1
        return self

    def forecast(self, t: IntArr) -> FArr:
        """Forecasts for periods t after the window, each at its own step past the window's last period."""
        if len(self.history) == 0:
            raise ValueError(f"the {self.kind} baseline is not fitted")
        steps = _steps_after(t, self.last_t, f"the {self.kind} baseline")
        if self.kind == "naive":
            return naive_last(self.history, steps)
        if self.kind == "seasonal-naive":
            return seasonal_naive(self.history, steps, self.season)
        return series_mean(self.history, steps)


# ------------------------------------------------------------------ backtest ----------------------------------------

OriginForecaster = Callable[[Origin], FArr]


@dataclass(frozen=True)
class OriginScores:
    """One origin's forecasts and errors for the model ("model") and each baseline (BASELINE_MEMBERS names)."""

    origin: Origin
    scale: float                     # the origin's in-sample seasonal-naive MAE
    actual: FArr                     # the test periods' targets
    forecasts: Dict[str, FArr]
    raw_errors: Dict[str, FArr]      # actual - forecast
    scaled_errors: Dict[str, FArr]   # |actual - forecast| / scale

    @property
    def k(self) -> int:
        """The origin's 1-based number."""
        return self.origin.k

    def mase(self, member: str) -> float:
        """The member's MASE at this origin."""
        return float(np.mean(self.scaled_errors[member]))


def backtest(y: FArr, design: Sequence[Origin], season: int, forecaster: OriginForecaster) -> List[OriginScores]:
    """At every origin, forecast the test periods with `forecaster` (which must fit on that origin's window only)
    and with each baseline fitted on the same window, and scale the errors by the window's MASE scale."""
    yy = np.asarray(y, dtype=np.float64)
    out: List[OriginScores] = []
    for o in design:
        t_train = np.arange(o.first_train, o.last_train + 1, dtype=np.int64)
        t_test = np.asarray(o.test, dtype=np.int64)
        y_train = yy[t_train]
        try:
            scale = mase_scale(y_train, season)
            model = np.asarray(forecaster(o), dtype=np.float64)
            if len(model) != len(t_test):
                raise ValueError(f"the forecaster returned {len(model)} values for {len(t_test)} test periods")
            forecasts: Dict[str, FArr] = {"model": model}
            for name, kind in BASELINE_MEMBERS:
                forecasts[name] = SeriesBaseline(kind, season).fit(y_train, t_train).forecast(t_test)
        except ValueError as exc:
            raise ValueError(f"origin {o.k}: {exc}") from exc
        actual = yy[t_test]
        raw = {name: np.asarray(actual - fc, dtype=np.float64) for name, fc in forecasts.items()}
        out.append(OriginScores(o, scale, actual, forecasts, raw,
                                {name: np.asarray(np.abs(e) / scale, dtype=np.float64) for name, e in raw.items()}))
    return out


# ------------------------------------------------------------------ autocorrelation ---------------------------------

def acf(e: FArr, nlags: int) -> FArr:
    """Sample autocorrelation at lags 1..nlags."""
    if nlags < 1:
        raise ValueError(f"acf needs at least 1 lag, got {nlags}")
    v = np.asarray(e, dtype=np.float64)
    if len(v) <= nlags:
        raise ValueError(f"acf has {len(v)} residuals for {nlags} lags")
    x = v - float(np.mean(v))
    den = float(np.sum(x * x))
    if not den > 0:
        raise ValueError("acf is undefined for constant residuals")
    return np.array([float(np.sum(x[k:] * x[: len(x) - k])) / den for k in range(1, nlags + 1)], dtype=np.float64)


def ljung_box(e: FArr, lags: int) -> Tuple[float, float]:
    """Ljung-Box Q over lags 1..lags and its chi-square p-value."""
    n = len(e)
    if n <= lags:
        raise ValueError(f"ljung_box has {n} residuals for {lags} lags")
    r = acf(e, lags)
    q = float(n * (n + 2) * np.sum(r ** 2 / (n - np.arange(1, lags + 1))))
    return q, float(stats.chi2.sf(q, lags))


def panel_acf(resid: FArr, entity: Sequence[str], order: IntArr, nlags: int) -> Tuple[List[float], List[int]]:
    """Pooled within-entity residual autocorrelation at lags 1..nlags (residuals demeaned globally, pairs never cross
    entities), with the number of pairs at each lag."""
    if not len(resid) == len(entity) == len(order):
        raise ValueError(f"resid ({len(resid)}), entity ({len(entity)}) and order ({len(order)}) must have the same "
                         "length")
    d = pd.DataFrame({"e": np.asarray(resid, dtype=np.float64), "g": pd.Series(list(entity)).astype(str).to_numpy(),
                      "o": np.asarray(order)})
    d = d.sort_values(["g", "o"], kind="mergesort")
    d["e"] = d["e"] - d["e"].mean()
    den = float((d["e"] ** 2).mean())
    if not den > 0:
        raise ValueError("panel_acf is undefined for constant residuals")
    rhos: List[float] = []
    ns: List[int] = []
    for k in range(1, nlags + 1):
        lag = d.groupby("g", sort=False)["e"].shift(k)
        m = lag.notna()
        if not bool(m.any()):
            raise ValueError(f"panel_acf lag {k}: no entity has more than {k} periods")
        rhos.append(float((d.loc[m, "e"] * lag[m]).mean() / den))
        ns.append(int(m.sum()))
    return rhos, ns


def box_pierce(rhos: Sequence[float], pairs: Sequence[int]) -> Tuple[float, float]:
    """Pooled Box-Pierce Q over lags 1..len(rhos): the sum of each lag's pair count times its squared
    autocorrelation (the pairs behind each rho of panel_acf, so lags with fewer within-entity pairs weigh less), and
    its chi-square p-value on len(rhos) degrees of freedom."""
    if len(rhos) != len(pairs):
        raise ValueError(f"box_pierce got {len(rhos)} autocorrelations for {len(pairs)} pair count(s)")
    if not rhos:
        raise ValueError("box_pierce needs at least one lag")
    q = float(sum(n * r * r for n, r in zip(pairs, rhos)))
    return q, float(stats.chi2.sf(q, len(rhos)))


def hac_se(d: FArr, lags: int) -> float:
    """Newey-West (Bartlett) standard error of the mean of d with `lags` lags."""
    x = np.asarray(d, dtype=np.float64)
    n = len(x)
    if n == 0:
        raise ValueError("hac_se of an empty series")
    z = x - x.mean()
    var = float(np.sum(z * z)) / n
    for k in range(1, min(lags, n - 1) + 1):
        var += 2 * (1 - k / (lags + 1)) * float(np.sum(z[k:] * z[: n - k])) / n
    return float(math.sqrt(max(var, 0.0) / n))


# ------------------------------------------------------------------ Diebold-Mariano ---------------------------------

@dataclass(frozen=True)
class DMResult:
    """A Diebold-Mariano test of equal accuracy: the corrected statistic, its two-sided p-value, the mean loss
    differential and the number of differentials."""

    statistic: float   # < 0: loss_a is the more accurate; NaN when the differential's HAC variance is not positive
    p_value: float
    mean_diff: float
    n: int


def diebold_mariano(loss_a: FArr, loss_b: FArr, h: int) -> DMResult:
    """DM test of equal accuracy on d = loss_a - loss_b: HAC variance with h-1 lags, the Harvey-Leybourne-Newbold
    small-sample correction, a t(n-1) reference. The statistic and p-value are NaN when the HAC variance of the
    differential is not positive: identical losses, or a differential so negatively autocorrelated that
    gamma_0 + 2 * sum(gamma_k) <= 0."""
    a = np.asarray(loss_a, dtype=np.float64)
    b = np.asarray(loss_b, dtype=np.float64)
    if len(a) != len(b):
        raise ValueError(f"loss_a ({len(a)}) and loss_b ({len(b)}) must have the same length")
    if h < 1:
        raise ValueError(f"diebold_mariano horizon must be at least 1, got {h}")
    d = a - b
    n = len(d)
    if n <= h:
        raise ValueError(f"diebold_mariano has {n} loss differentials for horizon {h}")
    dbar = float(d.mean())
    x = d - dbar
    gamma = [float(np.sum(x[k:] * x[: n - k]) / n) for k in range(h)]
    var = (gamma[0] + 2 * sum(gamma[1:])) / n
    if var <= 0:
        return DMResult(float("nan"), float("nan"), dbar, n)
    dm = dbar / math.sqrt(var)
    corr = math.sqrt((n + 1 - 2 * h + h * (h - 1) / n) / n)
    stat = dm * corr
    return DMResult(float(stat), float(2 * stats.t.sf(abs(stat), n - 1)), dbar, n)


# ------------------------------------------------------------------ series models -----------------------------------

def _season_design(t: IntArr, season: int, phase: int) -> FArr:
    """Intercept, linear trend and season-1 seasonal dummies for periods t."""
    position = (t + phase) % season
    cols = [np.ones(len(t)), t.astype(np.float64)]
    for s in range(1, season):
        cols.append((position == s).astype(np.float64))
    return np.asarray(np.column_stack(cols), dtype=np.float64)


def _fourier_design(t: IntArr, season: int, phase: int) -> FArr:
    """Intercept, linear time and up to three seasonal harmonics, respecting the period's Nyquist limit."""
    angle = (2 * np.pi / season) * ((t + phase) % season)
    cols = [np.ones(len(t)), t.astype(np.float64)]
    for k in range(1, min(3, season // 2) + 1):
        cols.extend((np.sin(k * angle), np.cos(k * angle)))
    return np.asarray(np.column_stack(cols), dtype=np.float64)


@dataclass(frozen=True)
class ETSState:
    """Damped Holt-Winters state. Seasonal indices start at the *next* period after this state."""

    level: float
    trend: float
    seasonal: FArr
    multiplicative: bool

    def forecast(self, steps: IntArr, damping: float) -> FArr:
        """Project the level through every damped step, including any gap before the first requested period."""
        cumulative = damping * (1 - damping ** steps) / (1 - damping)
        projected = self.level + self.trend * cumulative
        s = self.seasonal[(steps - 1) % len(self.seasonal)]
        return np.asarray(projected * s if self.multiplicative else projected + s, dtype=np.float64)

    def additive_variance(self, steps: IntArr, params: FArr, sigma2: float) -> FArr:
        """ETS(A,Ad,A) impulse response. A seasonal shock recurs at multiples of the season length."""
        alpha, beta, gamma, phi = params
        lags = np.arange(1, int(steps.max(initial=0)))
        effects = alpha + beta * np.cumsum(phi ** lags) + gamma * (lags % len(self.seasonal) == 0)
        variance = sigma2 * (1 + np.r_[0., np.cumsum(effects ** 2)])
        return variance[steps - 1]

    def multiplicative_interval(self, steps: IntArr, params: FArr, sigma2: float, level: float) -> Tuple[FArr, FArr]:
        """Simulate ETS(A,Ad,M) innovations through the same state updates as _smooth_ets, including gaps."""
        alpha, beta, gamma, phi = params
        # A fixed seed makes sparse and repeated requests agree. At 90% each tail has about 200 draws.
        paths = 4096
        rng = np.random.default_rng(0)
        levels = np.full(paths, self.level, dtype=np.float64)
        trends = np.full(paths, self.trend, dtype=np.float64)
        seasons = np.repeat(self.seasonal[:, None], paths, axis=1)
        tail = (1 - level) / 2
        horizon = int(steps.max(initial=0))
        bounds = np.empty((2, horizon), dtype=np.float64)
        requested = set(steps)
        for step in range(1, horizon + 1):
            seasonal = seasons[(step - 1) % len(seasons)]
            projected = levels + phi * trends
            innovation = rng.normal(0., math.sqrt(sigma2), paths)
            if step in requested:
                bounds[:, step - 1] = np.quantile(projected * seasonal + innovation, [tail, 1 - tail])
            # A state with zero scale carries no information for the corresponding update.
            change = np.divide(innovation, seasonal, out=np.zeros_like(innovation), where=seasonal != 0)
            levels = projected + alpha * change
            trends = phi * trends + beta * change
            seasonal += gamma * np.divide(innovation, projected, out=np.zeros_like(innovation), where=projected != 0)
        return bounds[0, steps - 1], bounds[1, steps - 1]


def _initial_ets(y: FArr, season: int, multiplicative: bool) -> ETSState:
    """Estimate the trend from the first two seasons when available. Otherwise centre one (possibly partial)
    season on its own mean and leave unobserved positions neutral."""
    first = y[:season]
    centre = float(first.mean())
    trend = float((y[season:2 * season] - first).mean() / season) if len(y) >= 2 * season else 0.0
    level = centre - trend * (len(first) + 1) / 2
    if multiplicative and min(level, level + trend * season) <= 0:
        level, trend = centre, 0.0
    base = level + trend * np.arange(1, len(first) + 1)
    indices = np.full(season, 1.0 if multiplicative else 0.0)
    indices[:len(first)] = first / base if multiplicative else first - base
    return ETSState(level, trend, indices, multiplicative)


def _smooth_ets(y: List[float], initial: ETSState, params: FArr) -> Optional[Tuple[ETSState, FArr]]:
    """One-step innovations and final state for ETS(A,Ad,A) or ETS(A,Ad,M). A non-positive projected level
    invalidates a multiplicative trial because its innovations must be divided by the projected level."""
    alpha, beta, gamma, phi = map(float, params)
    level, trend = initial.level, initial.trend
    indices = initial.seasonal.tolist()
    m = len(indices)
    residuals = np.empty(len(y), dtype=np.float64)
    for i, value in enumerate(y):
        slot = i % m
        s = indices[slot]
        projected = level + phi * trend
        if initial.multiplicative:
            if projected <= 0 or s <= 0:
                return None
            error = value - projected * s
            change = error / s
            indices[slot] += gamma * error / projected
        else:
            error = change = value - (projected + s)
            indices[slot] += gamma * error
        level = projected + alpha * change
        trend = phi * trend + beta * change
        residuals[i] = error
    start = len(y) % m
    seasonal = np.asarray(indices[start:] + indices[:start], dtype=np.float64)
    return ETSState(level, trend, seasonal, initial.multiplicative), residuals


# The smoother estimates alpha, beta, gamma and damping in this order. The starts span slow and rapid adaptation.
_ETS_BOUNDS = ((0.01, 0.95), (0.001, 0.50), (0.01, 0.90), (0.80, 0.98))
_ETS_STARTS = ((0.15, 0.02, 0.1, 0.95), (0.5, 0.1, 0.4, 0.9), (0.8, 0.25, 0.7, 0.98))


def _fit_ets(y: FArr, season: int) -> Tuple[ETSState, FArr, FArr]:
    """Minimise one-step SSE per seasonal form and select by Gaussian AICc. Both forms have the same parameter
    count, so for windows too short for the correction, comparing their uncorrected AIC is equivalent."""
    values = y.tolist()
    n = len(y)
    # Four smoothing parameters, level, trend, season - 1 independent indices and innovation variance.
    k = season + 6
    penalty = 2 * k + (2 * k * (k + 1) / (n - k - 1) if n > k + 1 else 0.0)
    # A finite penalty keeps the solver's numerical derivatives defined for infeasible multiplicative trials.
    invalid_cost = max(1.0, float(y @ y)) / np.finfo(float).eps
    best: Optional[Tuple[ETSState, FArr, FArr]] = None
    best_aicc = math.inf
    for multiplicative in (False, True) if np.all(y > 0) else (False,):
        initial = _initial_ets(y, season, multiplicative)

        def objective(params: FArr) -> float:
            trial = _smooth_ets(values, initial, params)
            if trial is None:
                return float(invalid_cost)
            errors = trial[1]
            return float(errors @ errors)

        for start in _ETS_STARTS:
            result = optimize.minimize(objective, start, method="L-BFGS-B", bounds=_ETS_BOUNDS)
            # L-BFGS-B may stop at a failed line search. Re-evaluate its point and keep a valid start as fallback.
            for params in (np.asarray(start), result.x):
                trial = _smooth_ets(values, initial, params)
                if trial is None:
                    continue
                state, errors = trial
                variance = float(errors @ errors) / n
                aicc = n * math.log(max(variance, np.finfo(float).tiny)) + penalty
                if aicc < best_aicc:
                    best, best_aicc = (state, params, errors), aicc
    if best is None:
        raise ValueError("damped Holt-Winters could not fit a finite state")
    return best


@dataclass
class SeriesModel:
    """One series forecaster fitted on a window of periods t. AR terms use the series' own previous value, which
    beyond the window's last period is the model's own earlier forecast; a gap between the window and the first
    forecast period is recursed through. Forecasts and interval bounds are clipped at 0 when the window is
    non-negative."""

    algo: SeriesAlgo
    season: int = 12
    phase: int = 0          # season position of period index 0 (calendar month - 1 for monthly data)
    nonneg: bool = False
    # Regression coefficients, or the fitted (alpha, beta, gamma, damping) for Holt-Winters.
    beta: FArr = field(default_factory=lambda: np.zeros(0, dtype=np.float64))
    resid: FArr = field(default_factory=lambda: np.zeros(0, dtype=np.float64))
    sigma2: float = 0.0
    phi: Optional[float] = None
    last_y: float = 0.0
    last_t: int = -1
    ets: Optional[ETSState] = None
    last_error: float = 0.0
    conformal_half_widths: Dict[float, FArr] = field(default_factory=dict)
    conformal_gap: int = 0

    def fit(self, y: FArr, t: IntArr) -> "SeriesModel":
        """Fit on the window's values `y` at periods `t` (in period order). Retain innovations for diagnostics.

        Raises:
            ValueError: When `y` and `t` differ in length, or the window has no more periods than coefficients.
        """
        yv = np.asarray(y, dtype=np.float64)
        tv = np.asarray(t, dtype=np.int64)
        if len(yv) != len(tv):
            raise ValueError(f"y ({len(yv)}) and t ({len(tv)}) must have the same length")
        if len(yv) == 0 or self.season < 1:
            raise ValueError("series models require a non-empty training window and a positive season")
        self.conformal_half_widths = {}
        self.conformal_gap = 0
        self.nonneg = bool(np.min(yv) >= 0)
        self.last_y = float(yv[-1])
        self.last_t = int(tv[-1])
        if self.algo == "damped_holt_winters_ets":
            self.ets, self.beta, self.resid = _fit_ets(yv, self.season)
            self.sigma2 = float(np.mean(self.resid ** 2))
            return self
        if self.algo == "fourier_ridge_ar1":
            self._fit_fourier(yv, tv)
            return self
        if self.algo == "ar1_const":
            X = np.column_stack([np.ones(max(0, len(yv) - 1)), yv[:-1]])
            target = yv[1:]
        elif self.algo == "trend_season_ols":
            X = _season_design(tv, self.season, self.phase)
            target = yv
        else:
            X = np.column_stack([_season_design(tv, self.season, self.phase)[1:], yv[:-1]])
            target = yv[1:]
        if len(target) <= X.shape[1]:
            raise ValueError(f"{self.algo} needs more than {X.shape[1] + len(yv) - len(target)} periods, "
                             f"got {len(yv)}")
        beta, *_ = np.linalg.lstsq(X, target, rcond=None)
        self.beta = np.asarray(beta, dtype=np.float64)
        self.resid = np.asarray(target - X @ self.beta, dtype=np.float64)
        self.sigma2 = float(np.sum(self.resid ** 2) / (len(target) - X.shape[1]))
        self.phi = None if self.algo == "trend_season_ols" else float(self.beta[-1])
        return self

    def _fit_fourier(self, y: FArr, t: IntArr) -> None:
        """Unit ridge penalty, except on the intercept. Fit a stationary AR(1) on the regression residuals."""
        design = _fourier_design(t, self.season, self.phase)
        penalty = np.eye(design.shape[1])
        penalty[0, 0] = 0
        self.beta = np.linalg.solve(design.T @ design + penalty, design.T @ y)
        errors = y - design @ self.beta
        self.last_error = float(errors[-1])
        den = float(errors[:-1] @ errors[:-1])
        phi = float(errors[:-1] @ errors[1:]) / den if den > 0 else 0.0
        self.phi = float(np.clip(phi, -0.95, 0.95))
        self.resid = errors.copy()
        self.resid[1:] -= self.phi * errors[:-1]
        self.sigma2 = float(np.mean(self.resid ** 2))

    def forecast(self, t: IntArr) -> FArr:
        """Forecasts for future periods t."""
        out = self._raw_forecast(t)
        return np.maximum(out, 0.0) if self.nonneg else out

    def interval(self, t: IntArr, level: float) -> Tuple[FArr, FArr]:
        """Use calibrated widths when available, otherwise propagate the model's innovations by horizon."""
        mean = self._raw_forecast(t)
        steps = self._steps(t)
        # Older v2 series artifacts predate the width table.
        widths = getattr(self, "conformal_half_widths", {}).get(level)
        if widths is not None:
            offsets = steps - self.conformal_gap - 1
            if np.any((offsets < 0) | (offsets >= len(widths))):
                raise ValueError("requested period is outside the calibrated forecast horizon")
            half = widths[offsets]
            if self.nonneg:
                mean = np.maximum(mean, 0.0)
            lo, hi = mean - half, mean + half
        elif self.ets is not None and self.ets.multiplicative:
            lo, hi = self.ets.multiplicative_interval(steps, self.beta, self.sigma2, level)
        else:
            z = float(stats.norm.ppf((1 + level) / 2))
            if self.ets is not None:
                var = self.ets.additive_variance(steps, self.beta, self.sigma2)
            elif self.phi is None:
                var = np.full(len(steps), self.sigma2)
            else:
                var = (self.sigma2 * np.cumsum(self.phi ** (2 * np.arange(int(steps.max(initial=0))))))[steps - 1]
            half = z * np.sqrt(var)
            lo, hi = mean - half, mean + half
        if self.nonneg:
            lo, hi = np.maximum(lo, 0.0), np.maximum(hi, 0.0)
        return np.asarray(lo, dtype=np.float64), np.asarray(hi, dtype=np.float64)

    def _steps(self, t: IntArr) -> IntArr:
        """Each requested period's step past the window's last period (1 = the next period)."""
        if len(self.beta) == 0:
            raise ValueError(f"the {self.algo} model is not fitted")
        return _steps_after(t, self.last_t, self.algo)

    def _raw_forecast(self, t: IntArr) -> FArr:
        """The unclipped forecast (the interval is centred on it, then clipped)."""
        steps = self._steps(t)
        if self.algo == "damped_holt_winters_ets":
            assert self.ets is not None
            return self.ets.forecast(steps, float(self.beta[3]))
        if self.algo == "fourier_ridge_ar1":
            assert self.phi is not None
            design = _fourier_design(np.asarray(t, dtype=np.int64), self.season, self.phase)
            return np.asarray(design @ self.beta + self.phi ** steps * self.last_error, dtype=np.float64)
        if self.algo == "trend_season_ols":
            return np.asarray(_season_design(np.asarray(t, dtype=np.int64), self.season, self.phase) @ self.beta,
                              dtype=np.float64)
        horizon = int(steps.max(initial=0))
        path_t = np.arange(self.last_t + 1, self.last_t + 1 + horizon, dtype=np.int64)
        X = (_season_design(path_t, self.season, self.phase) if self.algo == "trend_season_ar1"
             else np.ones((horizon, 1)))
        path = np.empty(horizon, dtype=np.float64)
        prev = self.last_y
        for i in range(horizon):
            prev = float(np.concatenate([X[i], [prev]]) @ self.beta)
            path[i] = prev
        return np.asarray(path[steps - 1], dtype=np.float64)
