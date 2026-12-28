"""Seasonal cash forecasts, horizon-specific coverage and the restricted v2 forecast artifact."""

from __future__ import annotations

import base64
import math

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient
from scipy.stats import norm

from app import artifacts, forecast, temporal as T
from app.array_types import FArr
from app.main import app
from app.trainer_schemas import TrainerCompleted
from tests.tools.trainer_fixture import FileServer, JsonObject, candidates, protocol, request, snapshot_files
from tests.tools.trainer_scaffold import server  # noqa: F401 - shared pytest fixture


def _cash(multiplicative: bool = False) -> FArr:
    t = np.arange(180)
    season = np.sin(2 * np.pi * t / 12) + 0.3 * np.sin(4 * np.pi * t / 12)
    base = 50 + 1.5 * t
    signal = base * (1 + 0.25 * season) if multiplicative else base + 24 * season
    return np.asarray(signal + np.random.default_rng(200).normal(0, 2, len(t)), dtype=np.float64)


@pytest.mark.parametrize("algo,multiplicative", [
    ("damped_holt_winters_ets", False), ("damped_holt_winters_ets", True), ("fourier_ridge_ar1", False),
])
def test_seasonal_cash_beats_seasonal_naive_across_a_gap(algo: T.SeriesAlgo, multiplicative: bool) -> None:
    """The training window ends in the middle of a season and forecast months skip three periods."""
    y = _cash(multiplicative)
    t = np.arange(len(y), dtype=np.int64)
    training, future = t[:149], t[152:]
    model = T.SeriesModel(algo, 12, phase=7).fit(y[training], training)
    fc = model.forecast(future)
    naive = T.SeriesBaseline("seasonal-naive").fit(y[training], training).forecast(future)
    mae = float(np.mean(np.abs(fc - y[future])))
    assert mae < np.mean(np.abs(naive - y[future]))
    assert mae / T.mase_scale(y[training], 12) < 1
    assert np.allclose(fc, model.forecast(t[149:])[3:])
    assert np.array_equal(fc, T.SeriesModel(algo, 12, phase=7).fit(y[training], training).forecast(future))
    if algo == "damped_holt_winters_ets":
        assert model.ets is not None and model.ets.multiplicative == multiplicative
        alpha, beta, gamma, damping = model.beta
        assert 0.01 <= alpha <= 0.95 and 0.001 <= beta <= 0.50
        assert 0.01 <= gamma <= 0.90 and 0.80 <= damping <= 0.98
        steps = future - training[-1]
        damped = np.cumsum(damping ** np.arange(1, int(steps.max()) + 1))[steps - 1]
        projected = model.ets.level + model.ets.trend * damped
        season = model.ets.seasonal[(steps - 1) % 12]
        assert np.allclose(fc, projected * season if multiplicative else projected + season)
    else:
        assert model.phi is not None and abs(model.phi) <= 0.95
        assert len(model.beta) == 8


@pytest.mark.parametrize("n", [1, 6, 12, 17, 23])
def test_ets_short_windows_and_nonpositive_training_values(n: int) -> None:
    t = np.arange(36)
    y = _cash()[:n] - 70
    model = T.SeriesModel("damped_holt_winters_ets").fit(y, t[:n])
    assert model.ets is not None and not model.ets.multiplicative
    assert np.isfinite(model.forecast(t[24:])).all()
    if n == 12:
        assert np.allclose(model.forecast(t[24:]), y)


@pytest.mark.parametrize("multiplicative", [False, True])
def test_ets_intervals_propagate_innovations_and_cover_simulated_paths(multiplicative: bool) -> None:
    """Simulate from known states, independently of the model's interval calculation."""
    alpha, beta, gamma, phi = .35, .08, .21, .93
    seasonal = np.array([1., 1.2, .9, .9]) if multiplicative else np.array([0., 20., -10., -10.])
    state = T.ETSState(100., 1., seasonal.copy(), multiplicative)
    model = T.SeriesModel("damped_holt_winters_ets", season=len(seasonal), last_t=0,
                          beta=np.array([alpha, beta, gamma, phi]), sigma2=4., ets=state)
    steps = np.arange(1, 13)
    lo, hi = model.interval(steps, .90)
    assert hi[-1] - lo[-1] > hi[0] - lo[0]
    # Sparse and out-of-order requests include every intermediate innovation and use a stable seed.
    select = [11, 0, 4, 4]
    np.testing.assert_allclose(model.interval(steps[select], .90), (lo[select], hi[select]))
    np.testing.assert_array_equal(state.seasonal, seasonal)
    if not multiplicative:
        variance = model.sigma2
        for i, step in enumerate(steps):
            assert hi[i] - lo[i] == pytest.approx(2 * norm.ppf(.95) * math.sqrt(variance))
            effect = alpha + beta * sum(phi ** k for k in range(1, step + 1))
            if step % model.season == 0:
                effect += gamma
            variance += model.sigma2 * effect ** 2

    innovations = np.random.default_rng(19).normal(0., 2., (len(steps), 5000))
    level, trend = np.full(5000, state.level), np.full(5000, state.trend)
    seasons = np.tile(seasonal[:, None], (1, 5000))
    for i, error in enumerate(innovations):
        projected = level + phi * trend
        slot = i % model.season
        factor = seasons[slot]
        actual = (projected * factor if multiplicative else projected + factor) + error
        assert np.mean((actual >= lo[i]) & (actual <= hi[i])) == pytest.approx(.90, abs=.025)
        change = error / factor if multiplicative else error
        level = projected + alpha * change
        trend = phi * trend + beta * change
        seasons[slot] += gamma * (error / projected if multiplicative else error)


def test_fourier_ridge_projects_the_last_residual_at_the_actual_step() -> None:
    """Independent normal equations, including the unpenalised intercept, on a sliding window."""
    t = np.arange(15, 105)
    y = _cash()[t]
    model = T.SeriesModel("fourier_ridge_ar1", season=4, phase=1).fit(y, t)
    future = np.array([105, 107, 112])

    def design(periods: np.ndarray) -> np.ndarray:
        angle = (periods + 1) * (2 * np.pi / 4)
        return np.column_stack([np.ones(len(periods)), periods, np.sin(angle), np.cos(angle),
                                np.sin(2 * angle), np.cos(2 * angle)])

    x = design(t)
    beta = np.linalg.solve(x.T @ x + np.diag([0, 1, 1, 1, 1, 1]), x.T @ y)
    errors = y - x @ beta
    phi = np.clip((errors[:-1] @ errors[1:]) / (errors[:-1] @ errors[:-1]), -0.95, 0.95)
    expected = design(future) @ beta + (phi ** (future - t[-1])) * errors[-1]
    assert np.allclose(model.forecast(future), expected)


def _width(errors: FArr, c: float) -> FArr:
    rank = min(len(errors), math.ceil((len(errors) + 1) * c))
    return np.sort(np.abs(errors), axis=0)[rank - 1]


def test_horizon_uses_eighth_of_nine_errors_for_artifact_and_leave_one_out() -> None:
    errors = np.arange(1., 11.)[:, None]
    origins = [T.OriginScores(T.Origin(i + 1, 0, 0, (1,)), 1.0, row, {"model": np.zeros(1)},
                              {"model": row}, {"model": row}) for i, row in enumerate(errors)]
    _, widths = forecast._conformal_horizon_coverage(origins[:9], [.8])
    assert widths[.8].tolist() == [8.]
    reports, _ = forecast._conformal_horizon_coverage(origins, [.8])
    assert reports[0].observed == .8


def test_horizon_coverage_matches_explicit_leave_one_origin_out() -> None:
    """Each step has its own error scale. The unique maximum must miss even at the highest nominal coverage."""
    errors = np.array([[1, 10], [-1, -90], [4, 60], [2, 40], [-8, 50], [3, 60]], dtype=np.float64)
    levels = [0.5, 0.8, 5 / 6]
    origins = [T.OriginScores(T.Origin(i + 1, 0, 0, (1, 2)), 1.0, row, {"model": np.zeros(2)},
                              {"model": row}, {"model": np.abs(row)}) for i, row in enumerate(errors)]
    reports, widths = forecast._conformal_horizon_coverage(origins, levels)
    assert [r.nominal for r in reports] == levels
    for report in reports:
        held_out = np.stack([_width(np.delete(errors, i, axis=0), report.nominal) for i in range(len(errors))])
        assert report.n == errors.size
        assert report.observed == np.mean(np.abs(errors) <= held_out)
        assert np.array_equal(widths[report.nominal], _width(errors, report.nominal))
    assert reports[-1].observed == 5 / 6


def test_trainer_refuses_unsupported_leave_one_out_coverage(server: FileServer) -> None:
    holdout = {"kind": "rolling-origin", "origins": 5, "horizonPeriods": 4,
               "gapPeriods": 2, "window": "expanding", "minTrainPeriods": 24}
    proto = protocol("forecast", holdout=holdout,
                     predictionIntervals={"method": "conformal-horizon", "nominalCoverage": [.8, .99]})
    task: JsonObject = {"kind": "forecast", "valueKind": "continuous"}
    req = request(server, b"{}\n", b"", task, proto, candidates("forecast", [("ets", "damped_holt_winters_ets", {})]))
    response = TestClient(app).post("/trainer", json=req)
    assert response.status_code == 400 and "0.8" in response.text


@pytest.mark.parametrize("algo", ["damped_holt_winters_ets", "fourier_ridge_ar1"])
def test_trainer_conformal_horizon_and_restricted_artifact(server: FileServer, algo: T.SeriesAlgo) -> None:
    y = _cash()
    periods = pd.date_range("2015-01-01", periods=len(y), freq="MS").strftime("%Y-%m-%d")
    frame = pd.DataFrame({"ID": [f"w{i}" for i in range(len(y))], "EntityKey": "cash", "T": periods,
                          "Period": periods, "Target": y})
    origins, horizon, gap = 5, 4, 2
    holdout: JsonObject = {"kind": "rolling-origin", "origins": origins, "horizonPeriods": horizon,
                           "gapPeriods": gap, "window": "expanding", "minTrainPeriods": 24}
    decision: JsonObject = {"action": "plan", "actorRole": "finance", "period": "month", "capacityPerPeriod": None}
    matrix, manifest = snapshot_files(frame, {}, list(frame["ID"].iloc[-origins * horizon:]),
                                      period_col="Period", decision=decision)
    proto = protocol("forecast", holdout=holdout,
                     predictionIntervals={"method": "conformal-horizon", "nominalCoverage": [0.8]})
    task: JsonObject = {"kind": "forecast", "valueKind": "continuous"}
    req = request(server, matrix, manifest, task, proto, candidates("forecast", [(algo, algo, {})]))
    response = TestClient(app).post("/trainer", json=req)
    assert response.status_code == 200, response.text
    result = TrainerCompleted.model_validate(response.json())
    assert result.holdoutAccess.count == 1 and result.finalist == algo
    assert result.holdout.primary.metric == "mase" and result.holdout.primary.value < 1
    report, = result.predictionIntervalCoverage
    assert report.nominal == 0.8 and report.n == origins * horizon and 0.80 <= report.observed <= 0.95

    artifact = next(a for a in result.artifacts if a.candidate == algo)
    raw = base64.b64decode(artifact.bytesBase64)
    loaded, envelope = artifacts.load_v2_shippable(raw)
    assert isinstance(loaded, T.SeriesModel) and envelope.taskKind == "forecast"
    # The row-scoring loader checks the same restricted payload, then refuses a series forecaster by design.
    with pytest.raises(artifacts.SeriesForecasterNotServedError):
        artifacts.load_v2_envelope(raw)
    assert loaded.conformal_gap == gap
    assert loaded.conformal_half_widths[0.8].shape == (horizon,)
    future = len(y) + gap + np.arange(horizon)
    centre = loaded.forecast(future)
    lo, hi = loaded.interval(future, 0.8)
    assert np.allclose(centre - lo, loaded.conformal_half_widths[0.8])
    assert np.allclose(hi - centre, loaded.conformal_half_widths[0.8])
    with pytest.raises(ValueError, match="outside the calibrated"):
        loaded.interval(np.array([len(y)]), 0.8)
