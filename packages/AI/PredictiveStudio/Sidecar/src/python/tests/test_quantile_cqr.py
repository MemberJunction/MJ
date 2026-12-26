"""Quantile proper scores, censoring weights and the train/store/serve contract."""
from __future__ import annotations

import base64
import json
import math

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app import algorithms as A, artifacts, calibration as C, evaluation, scores as S, trainer
from app.main import app
from app.trainer_schemas import CqrCalibration, QuantileTask, TrainerCompleted, TrainerRequest
from tests.tools.trainer_fixture import NUMERIC, FileServer, JsonObject, candidates, protocol, request, snapshot_files
from tests.tools.trainer_scaffold import binary_frame, holdout_2024, server  # noqa: F401

GRID = [0.1, 0.25, 0.5, 0.75, 0.9]
CQR: JsonObject = {"kind": "cqr", "nominalCoverage": 0.80, "fitOn": "disjoint-calibration-fold"}
client = TestClient(app)


def test_check_loss_and_crps_include_both_tails() -> None:
    grid = [0.1, 0.5, 0.9]
    y = np.array([4., 5., 9.])
    q = np.array([[2., 4., 8.], [5., 5., 5.], [6., 6., 6.]])
    # First row's pinball values including endpoints are [0, .2, 0, .4, 0].
    np.testing.assert_allclose(S.row_pinball_loss(y, q, grid), [0.2, 0., 1.5])
    np.testing.assert_allclose(S.row_crps(y, q, grid), [0.3, 0., 3.])
    assert S.primary_score("crps", None, grid).aggregate(y, q) == pytest.approx(1.1)
    assert S.primary_score("pinball-loss", None, grid).aggregate(y, q) == pytest.approx(1.7 / 3)
    assert S.row_crps(y, q, grid)[1] == 0
    with pytest.raises(ValueError, match="quantiles"):
        S.primary_score("crps", None)


def test_secondary_diagnostics_and_calibration_boundaries() -> None:
    q = np.array([[2., 4., 8.], [5., 5. - 1e-13, 5.], [6., 8., 7.]])
    y = np.array([2., 5., 9.])
    assert S.quantile_coverage(y, q[:, 0], q[:, -1]) == 2 / 3
    assert S.quantile_crossing_rate(q) == 1 / 3
    # Equal-count bins of sizes 3 and 2, with different absolute errors.
    assert S.ece_score(np.array([0., 1., 0., 0., 1.]), np.array([.1, .8, .2, .7, .3]), bins=2) == pytest.approx(.18)
    for coverage in [0.73, 0.79, 0.80, 0.86, 0.95, 0.96, 0.99]:
        assert not C.coverage_hides_family(coverage, 100)
    for coverage in [0.60, 0.72, 1.0, float("nan"), -0.1, 1.1]:
        assert C.coverage_hides_family(coverage, 100)
    assert C.coverage_hides_family(0.73, 1000)
    assert C.coverage_hides_family(0.99, 1000)
    assert C.coverage_hides_family(0.80, 0)


@pytest.mark.parametrize("n", [100, 300, 1000])
def test_wilson_gate_tolerates_sampling_noise(n: int) -> None:
    rng = np.random.default_rng(42)
    calibrated = rng.binomial(n, .80, size=500) / n
    assert np.mean([C.coverage_hides_family(p, n) for p in calibrated]) < .05
    if n == 300:
        narrow = rng.binomial(n, .60, size=500) / n
        assert np.mean([C.coverage_hides_family(p, n) for p in narrow]) > .99


def test_ipcw_is_order_invariant_and_handles_tied_censoring_and_survival_floor() -> None:
    # At t=2 one of four remaining subjects is censored, at t=3 one of two.
    times = np.array([4., 2., 1., 2., 3.])
    observed = np.array([1., 0., 1., 1., 0.])
    np.testing.assert_allclose(A.ipcw_weights(times, observed), [8/3, 0, 1, 1, 0])
    np.testing.assert_array_equal(A.ipcw_weights(np.array([2., 2.]), np.array([1., 0.])), [1., 0.])
    np.testing.assert_array_equal(A.ipcw_weights(times, np.ones_like(times)), np.ones_like(times))
    assert A.ipcw_weights(np.arange(50.), np.r_[np.zeros(49), 1.])[-1] == 20
    with pytest.raises(ValueError):
        A.ipcw_weights(times, np.array([1., 0., 1., 2., 0.]))


@pytest.mark.parametrize("grid", [[], [.5], [.9, .1], [.1, .1], [0., .9], [.1, 1.], [.1, math.nan], ["0.1", .9]])
def test_quantile_task_rejects_invalid_grids(grid: list[float]) -> None:
    with pytest.raises(ValidationError):
        QuantileTask.model_validate({"kind": "quantile", "quantiles": grid})


@pytest.mark.parametrize("level", [0, 1, math.nan, math.inf])
def test_invalid_cqr_level(level: float) -> None:
    with pytest.raises(ValidationError):
        CqrCalibration.model_validate({**CQR, "nominalCoverage": level})


@pytest.mark.parametrize("driver", ["quantile_lgbm", "quantile_linear"])
def test_estimators_rearrange_even_on_extrapolation(driver: str) -> None:
    rng = np.random.default_rng(3)
    x = rng.normal(size=(140, 2))
    y = x[:, 0] + rng.normal(size=len(x)) * np.abs(x[:, 1])
    params = {"n_estimators": 12} if driver == "quantile_lgbm" else {}
    est = A.tabular_estimator(driver, "quantile", params, 42, 1, None, GRID)
    q = est.fit(x, y).predict(x * 5)
    assert q.shape == (len(x), len(GRID)) and q.dtype == np.float64
    assert np.all(np.isfinite(q)) and S.quantile_crossing_rate(q) == 0
    assert [getattr(m, "quantile", m.alpha) for m in est.models_] == GRID
    with pytest.raises(A.AlgorithmNotSupportedError):
        A.tabular_estimator(driver, "continuous", params, 42, 1, None)


def test_conformal_uses_eighth_of_nine_errors_and_caps_unavailable_ranks() -> None:
    errors = np.arange(9., 0., -1.)
    assert C.conformal_quantile(errors, .8) == 8.
    assert C.conformal_quantile(errors, .99) == 9.


def test_heteroskedastic_invoice_lag_coverage_and_finite_sample_offset() -> None:
    rng = np.random.default_rng(42)
    x = rng.uniform(0, 1, 16000)
    center, scale = 15 + 30 * x, 1 + 6 * x
    lag = center + scale * rng.normal(size=len(x))
    q = center[:, None] + scale[:, None] * np.array([-1., -.5, 0., .5, 1.])
    n = 4000
    model = C.ConformalQuantileCalibrator(GRID, nonneg=True).fit(q[:n], lag[:n])
    errors = np.maximum(q[:n, 0] - lag[:n], lag[:n] - q[:n, -1])
    rank = math.ceil((n + 1) * .8) - 1
    assert model.offset_ == np.sort(errors)[rank] > 0
    test = model.apply(q[n:])
    assert S.quantile_crossing_rate(test) == 0
    np.testing.assert_array_equal(test[:, 2], center[n:])
    assert 0.80 <= S.quantile_coverage(lag[n:], test[:, 0], test[:, -1]) <= 0.95
    assert np.min(model.apply(q[:2] - 100)) == 0


def test_cqr_shrinks_wide_bands_without_crossing_or_mutating_input() -> None:
    raw = np.array([[-10., -.1, 0., .1, 10.]])
    fit = C.ConformalQuantileCalibrator(GRID).fit(raw, np.array([0.]))
    assert fit.offset_ == -10
    adjusted = fit.apply(raw)
    assert raw[0, 0] == -10 and S.quantile_crossing_rate(adjusted) == 0


def test_cqr_measures_the_fitted_band_on_a_custom_grid(server: FileServer) -> None:
    # The declared central pair is inside two more extreme tails. Only the median is interpolated.
    grid = [.05, .1, .25, .75, .9, .98]
    q = np.array([[-5., 0., 3., 5., 10., 16.], [-4., 1., 3., 7., 12., 18.]])
    np.testing.assert_allclose(S.quantile_at(q, grid, .5), [4., 5.])
    fit = C.ConformalQuantileCalibrator(grid).fit(q, np.array([-1., 13.]))
    assert fit.offset_ == 1 and (fit.lo_idx_, fit.hi_idx_) == (1, 4)
    proto = protocol("quantile", calibration=CQR, predictionIntervals={"method": "cqr", "nominalCoverage": [.8]})
    req = TrainerRequest.model_validate(request(server, b"{}\n", b"", {"kind": "quantile", "quantiles": grid},
                                                proto, candidates("quantile")))
    y = np.array([-1., 14.])
    measured = evaluation.interval_coverage(req, trainer.encode_label(req.task, y), np.array([]), y, fit.apply(q))
    assert measured[0].observed == .5
    assert C.cqr_indices([.05, .1000000005, .5, .8999999995, .95], .8) == (1, 3)
    assert C.cqr_indices(grid, .5) == (2, 3)


@pytest.mark.parametrize("grid", [[.05, .5, .95], [.25, .5, .75], [.1, .5, .95], [.05, .5, .9]])
def test_trainer_refuses_missing_cqr_endpoints_before_loading_snapshot(server: FileServer, grid: list[float]) -> None:
    with pytest.raises(ValueError, match="CQR"):
        C.cqr_indices(grid, .8)
    proto = protocol("quantile", calibration=CQR)
    payload = request(server, b"{}\n", b"", {"kind": "quantile", "quantiles": grid}, proto, candidates("quantile"))
    response = client.post("/trainer", json=payload)
    assert response.status_code == 400 and "CQR" in response.text


@pytest.mark.parametrize("levels", [[.5], [.8, .5]])
def test_trainer_refuses_cqr_levels_other_than_the_fitted_one(server: FileServer, levels: list[float]) -> None:
    proto = protocol("quantile", calibration=CQR, predictionIntervals={"method": "cqr", "nominalCoverage": levels})
    payload = request(server, b"{}\n", b"", {"kind": "quantile", "quantiles": GRID}, proto, candidates("quantile"))
    response = client.post("/trainer", json=payload)
    assert response.status_code == 400 and "nominalCoverage" in response.text


def test_quantile_driver_refuses_task_overrides() -> None:
    with pytest.raises(A.ObjectiveOverrideError, match="alpha"):
        A.tabular_estimator("quantile_lgbm", "quantile", {"alpha": .1}, 42, 1, None, GRID)
    with pytest.raises(A.AlgorithmNotSupportedError):
        A.tabular_estimator("ridge", "quantile", {}, 42, 1, None, GRID)


def _train(server: FileServer, frame: pd.DataFrame, metric: str, cqr: bool, *, linear_only: bool = False) -> TrainerCompleted:
    matrix, manifest = snapshot_files(frame, {"x1": NUMERIC, "x2": NUMERIC}, holdout_2024(frame),
                                      incumbent_col="Estimate")
    proto = protocol("quantile", primaryScore={"family": "quantile", "metric": metric},
                     secondaryMetrics=["p10-p90-coverage", "quantile-crossing-rate", "r2"],
                     baselines=[{"kind": "dummy", "name": "empirical-quantiles"},
                                {"kind": "glm", "family": "quantile", "penalty": "l2"},
                                {"kind": "incumbent-heuristic", "name": "estimate"}],
                     calibration=CQR if cqr else {"kind": "not-applicable", "reason": "regression-task"},
                     predictionIntervals={"method": "cqr" if cqr else "quantile", "nominalCoverage": [.8]},
                     intervals={"level": .95, "method": "bootstrap", "resamples": 100, "pairedTest": "paired-bootstrap"})
    drivers = candidates("quantile", [("linear", "quantile_linear", {})]) if linear_only else candidates("quantile")
    payload = request(server, matrix, manifest, {"kind": "quantile", "quantiles": GRID}, proto, drivers)
    response = client.post("/trainer", json=payload)
    assert response.status_code == 200 and response.json()["status"] == "completed", response.text[:500]
    return TrainerCompleted.model_validate(response.json())


@pytest.mark.parametrize("cqr", [True, False])
def test_served_lag_quantiles_are_nonnegative_even_on_extrapolation(server: FileServer, cqr: bool) -> None:
    frame = binary_frame(n=500).fillna(0.)
    frame["Estimate"] = 20 + 5 * frame.x1
    frame["Target"] = (frame.Estimate + frame.x2).clip(lower=0.)
    result = _train(server, frame, "pinball-loss", cqr, linear_only=True)
    artifact = next(a for a in result.artifacts if a.candidate == result.finalist)
    rows = [{"x1": x, "x2": 0.} for x in (-100., -10., 0., 10.)]
    response = client.post("/predict", json={"artifact_b64": artifact.bytesBase64, "rows": rows})
    assert response.status_code == 200, response.text
    lower = [row["quantiles"]["0.1"] for row in response.json()["predictions"]]
    assert min(lower) == 0. and max(lower) > 0.
    if cqr:
        fitted, _ = artifacts.load_v2_envelope(base64.b64decode(artifact.bytesBase64))
        assert isinstance(fitted.calibrator, C.ConformalQuantileCalibrator) and fitted.calibrator.nonneg_


@pytest.mark.parametrize("metric,cqr", [("pinball-loss", True), ("crps", False)])
def test_trainer_artifact_and_prediction_round_trip(server: FileServer, metric: str, cqr: bool) -> None:
    frame = binary_frame(n=800).fillna(0.)
    x = frame.x1.to_numpy()
    frame["Estimate"] = 20 + 5 * x
    frame["Target"] = frame.Estimate + 3 * frame.x2 + (2 + np.abs(x)) * np.random.default_rng(9).normal(size=len(x))
    result = _train(server, frame, metric, cqr)
    assert result.holdoutAccess.count == 1 and result.holdout.primary.metric == metric
    secondary = {m.metric: m.value for m in result.holdout.secondary}
    assert secondary["quantile-crossing-rate"] == 0
    assert result.calibration is not None
    assert result.calibration.method == ("cqr" if cqr else "not-applicable")
    assert (result.calibration.cqrOffset is not None) == cqr
    assert result.calibration.p10P90Coverage == secondary["p10-p90-coverage"]
    hold = frame["T"].str.startswith("2024")
    y = frame.loc[hold, "Target"].to_numpy()
    dummy = np.tile(np.quantile(frame.loc[~hold, "Target"], GRID), (len(y), 1))
    score = S.primary_score(metric, None, GRID)
    assert result.baselines[0].holdout.value == pytest.approx(score.aggregate(y, dummy))
    assert len(result.baselines) == 3
    artifact = next(a for a in result.artifacts if a.candidate == result.finalist)
    raw = base64.b64decode(artifact.bytesBase64)
    fitted, envelope = artifacts.load_v2_envelope(raw)
    assert envelope.format == "ps-predictor/v2" and envelope.quantiles == GRID
    rows = frame.loc[hold, ["x1", "x2"]]
    q = fitted.predict(rows)
    assert score.aggregate(y, q) == pytest.approx(result.holdout.primary.value)
    measured = S.quantile_coverage(y, q[:, 0], q[:, -1])
    assert result.predictionIntervalCoverage[0].observed == measured == result.calibration.p10P90Coverage
    response = client.post("/predict", json={"artifact_b64": artifact.bytesBase64, "rows": rows.to_dict("records")})
    assert response.status_code == 200, response.text[:500]
    for wire, values in zip(response.json()["predictions"], q, strict=True):
        assert wire["quantiles"] == {f"{tau:g}": v for tau, v in zip(GRID, values)}
        assert wire["score"] == wire["quantiles"]["0.5"]
    tampered = {**json.loads(raw), "quantiles": [.2, .5, .8]}
    with pytest.raises(artifacts.ArtifactRefusedError, match="grid"):
        artifacts.load_v2_envelope(json.dumps(tampered).encode())
    if cqr:
        # Changing every holdout label cannot affect the fitted conformal offset.
        frame.loc[hold, "Target"] += 100
        shifted = _train(server, frame, metric, True)
        assert shifted.calibration is not None and shifted.calibration.cqrOffset == result.calibration.cqrOffset
        assert shifted.calibration.p10P90Coverage == 0
