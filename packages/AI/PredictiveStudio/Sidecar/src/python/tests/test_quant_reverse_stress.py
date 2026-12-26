"""Analytic, grid and HTTP checks for minimum-distance weekly cash breaches."""

from __future__ import annotations

import json
import math

import numpy as np
import pytest
from fastapi.testclient import TestClient
from scipy.stats import chi2, norm

from app.main import app

client = TestClient(app)
URL = "/quant/reverse-stress"


def _driver(name, impacts, **overrides):
    return dict(name=name, weekly_cash_impact=impacts, std=1, min_delta=-10, max_delta=10) | overrides


def _post(cash, drivers, **kwargs):
    body = dict(base_weekly_cash=cash, cash_floor=0, drivers=drivers) | kwargs
    # httpx's JSON serializer can reject non-finite values before the server sees them.
    return client.post(URL, content=json.dumps(body), headers={"content-type": "application/json"})


def _solve(*args, **kwargs):
    response = _post(*args, **kwargs)
    assert response.status_code == 200, response.text
    return response.json()


def test_unconstrained_correlated_affine_kkt_and_statistics():
    means = np.array([0.5, -1])
    scales = np.array([2, 0.75])
    corr = [[1, -0.6], [-0.6, 1]]
    cov = np.diag(scales) @ corr @ np.diag(scales)
    a = np.array([3, -2])
    gap = 15
    drivers = [
        _driver("inflows", [3], mean=means[0], std=scales[0]),
        _driver("outflows", [-2], mean=means[1], std=scales[1]),
    ]
    sol = _solve([110], drivers, cash_floor=100, target_breach_amount=5, correlation_matrix=corr)
    expected = means - gap * (cov @ a) / (a @ cov @ a)
    sigma = gap / math.sqrt(a @ cov @ a)
    assert sol["status"] == "optimal" and sol["feasible"]
    assert sol["shock_vector"] == pytest.approx(expected, abs=1e-12)
    assert sol["shock_by_name"] == pytest.approx(dict(zip(["inflows", "outflows"], expected)))
    assert sol["mahalanobis_sigma"] == pytest.approx(sigma, abs=1e-12)
    assert sol["chi2_tail_probability"] == pytest.approx(chi2.sf(sigma**2, df=2))
    assert sol["normal_1d_tail_probability"] == pytest.approx(norm.sf(sigma))
    assert sol["breach_cash"] == pytest.approx(95)
    assert sol["breach_shortfall"] == pytest.approx(5)
    impacts = sol["driver_contributions"]
    assert [d["cash_impact_at_breach_week"] for d in impacts] == pytest.approx((expected - means) * a)
    assert sum(d["share_of_total_impact"] for d in impacts) == pytest.approx(1)
    assert [p["break_delta"] for p in sol["single_driver_break_points"]] == pytest.approx([-4.5, 6.5])
    independent = _solve([110], drivers, cash_floor=100, target_breach_amount=5)
    assert sigma < independent["mahalanobis_sigma"]


def test_box_constrained_minimum_matches_grid_without_a_feasible_single_driver():
    drivers = [_driver("a", [3], min_delta=-1), _driver("b", [1], min_delta=-3)]
    sol = _solve([5], drivers, correlation_matrix=[[1, 0.2], [0.2, 1]])
    assert sol["shock_vector"] == pytest.approx([-1, -2])
    x, y = np.ogrid[-1:0:201j, -3:0:601j]
    distance = np.sqrt((x**2 - 0.4 * x * y + y**2) / 0.96)
    assert sol["mahalanobis_sigma"] == pytest.approx(distance[5 + 3*x + y <= 0].min(), abs=1e-7)
    assert not any(s["feasible"] for s in sol["single_driver_break_points"])


def test_convex_quadratic_symmetric_joint_solution_and_exact_1d_roots():
    # gap + 3z + z²/2 = 0 for a single driver. With two drivers the
    # minimum has equal z and each must cover half the cash gap.
    drivers = [_driver(name, [3], quadratic_cash_impact=[1]) for name in ("a", "b")]
    sol = _solve([4], drivers)
    z = -3 + math.sqrt(5)
    assert sol["shock_vector"] == pytest.approx([z, z], abs=1e-7)
    assert sol["mahalanobis_sigma"] == pytest.approx(math.sqrt(2) * abs(z))
    assert sol["weekly_cash_at_shock"] == pytest.approx([0], abs=1e-7)
    assert [p["z_score"] for p in sol["single_driver_break_points"]] == pytest.approx([-2, -2])


def test_nonconvex_concave_term_disconnected_regions_can_favor_positive_shock():
    # x² + y >= 5. The local negative-x solution is clipped at x=-1.
    # On the positive branch, minimize x² + (5-x²)² at x²=4.5.
    drivers = [
        _driver("a", [0], quadratic_cash_impact=[-2], min_delta=-1, max_delta=4),
        _driver("b", [-1], min_delta=0, max_delta=3),
    ]
    sol = _solve([5], drivers)
    assert sol["shock_vector"] == pytest.approx([math.sqrt(4.5), 0.5], abs=1e-6)
    assert sol["single_driver_break_points"][0]["break_delta"] == pytest.approx(math.sqrt(5))


def test_nonconvex_global_search_escapes_symmetric_stationary_point():
    # No single driver can break the floor. A solver initialized at the
    # deepest trough (-2, -2) can stay on the same-sign stationary point.
    # R's largest eigenvalue (1.8) has opposite-sign eigenvector [1,-1].
    drivers = [_driver(name, [0], quadratic_cash_impact=[-2], min_delta=-2, max_delta=1.5)
               for name in ("x", "y")]
    sol = _solve([4.25], drivers, correlation_matrix=[[1, -0.8], [-0.8, 1]])
    x, y = sol["shock_vector"]
    assert x == pytest.approx(-y, abs=1e-6)
    assert sol["mahalanobis_sigma"] == pytest.approx(math.sqrt(4.25 / 1.8), abs=1e-7)
    assert not any(point["feasible"] for point in sol["single_driver_break_points"])


def test_cash_unit_scaling_preserves_optimum_and_absolute_feasibility():
    # The normalized problem in z units is the same as the symmetric convex
    # test above, but inputs are rates and cash is in dollars.
    drivers = [_driver(name, [3e9], quadratic_cash_impact=[1e11], std=0.01,
                       min_delta=-0.1, max_delta=0.1) for name in ("x", "y")]
    sol = _solve([40_000_000], drivers)
    assert sol["shock_vector"] == pytest.approx([0.01 * (-3 + math.sqrt(5))] * 2, abs=1e-8)
    assert abs(sol["breach_cash"]) <= 1e-6


def test_tangency_survives_standardization_roundoff():
    # 81 + 9*x + x²/4 = (9+x/2)², with exactly one feasible delta.
    driver = _driver("a", [9], std=0.1, min_delta=-20, quadratic_cash_impact=[0.5])
    sol = _solve([81], [driver])
    assert sol["status"] == "optimal"
    assert sol["shock_vector"] == pytest.approx([-18])
    assert sol["single_driver_break_points"][0]["break_delta"] == pytest.approx(-18)


def test_tangency_can_leave_a_correlated_driver_free():
    # The first driver must hit its vertex. The second minimizes the
    # conditional distance despite having zero direct cash impact.
    drivers = [_driver("a", [2], quadratic_cash_impact=[2]), _driver("b", [0])]
    sol = _solve([1], drivers, correlation_matrix=[[1, 0.4], [0.4, 1]])
    assert sol["shock_vector"] == pytest.approx([-1, -0.4])
    assert sol["mahalanobis_sigma"] == pytest.approx(1)


def test_already_breached_returns_means_and_earliest_deepest_week():
    sol = _solve([12, 6, 6], [_driver("a", [1, 3, 2], mean=2)], cash_floor=10, target_breach_amount=4)
    assert sol["status"] == "already_breached" and sol["feasible"]
    assert sol["breach_week_index"] == 1
    assert sol["mahalanobis_sigma"] == 0
    assert sol["chi2_tail_probability"] == 1 and sol["normal_1d_tail_probability"] == 0.5
    assert sol["shock_vector"] == [2]
    assert sol["weekly_cash_at_shock"] == [12, 6, 6]
    assert sol["driver_contributions"][0]["share_of_total_impact"] == 0
    assert sol["single_driver_break_points"][0]["break_delta"] == 2


def test_infeasible_reports_actual_deepest_trough_including_interior_quadratic_vertex():
    drivers = [
        _driver("a", [2, 1], quadratic_cash_impact=[2, 1]),
        _driver("b", [-2, 0], max_delta=2),
    ]
    sol = _solve([10, 7], drivers)
    assert sol["status"] == "infeasible_within_bounds" and not sol["feasible"]
    assert sol["breach_week_index"] is None and sol["mahalanobis_sigma"] is None
    assert sol["shock_vector"] == [-1, 2]
    assert sol["weekly_cash_at_shock"] == [5, 6.5]
    for point in sol["single_driver_break_points"]:
        assert not point["feasible"] and point["break_delta"] is None


def test_global_week_uses_impact_and_per_week_target_then_earliest_tie():
    sol = _solve([101, 130, 120], [_driver("a", [1, 10, 5])], cash_floor=50,
                 floor_by_week=[100, 112, 112], target_breach_amount=2)
    # Required shocks are -3, -2, -2 despite week zero starting closest to its floor.
    assert sol["breach_week_index"] == 1
    assert sol["shock_vector"] == [-2] and sol["breach_cash"] == 110
    assert sol["weekly_cash_at_shock"] == [99, 110, 110]
    assert sol["single_driver_break_points"][0]["breach_week_index"] == 1


@pytest.mark.parametrize("matrix", [
    [[1, -0.9, -0.9], [-0.9, 1, -0.9], [-0.9, -0.9, 1]],  # Indefinite despite valid individual correlations.
    [[1, 1], [1, 1]], [[1, 0.1], [0.2, 1]],
    [[1.000001, 0], [0, 1]], [[1, math.nan], [math.nan, 1]], [[1], [0, 1]],
])
def test_bad_correlation_refused_with_400(matrix):
    drivers = [_driver(str(i), [1]) for i in range(len(matrix))]
    resp = _post([10], drivers, correlation_matrix=matrix)
    assert resp.status_code == 400 and "correlation_matrix" in resp.json()["detail"]


@pytest.mark.parametrize("changes", [
    dict(std=0), dict(mean=math.nan), dict(min_delta=20), dict(name=" "),
    dict(weekly_cash_impact=[]), dict(quadratic_cash_impact=[math.inf]),
])
def test_bad_driver_refused_with_400(changes):
    assert _post([1], [_driver("a", [1]) | changes]).status_code == 400


def test_invalid_requests_are_refused_before_checking_for_baseline_breach():
    drivers = [_driver("a", [1])]
    for changes in [dict(floor_by_week=[]), dict(cash_floor=math.nan), dict(target_breach_amount=-1)]:
        assert _post([-1], drivers, **changes).status_code == 400
    assert _post([math.nan], drivers).status_code == 400
    assert _post([-1], drivers * 2).status_code == 400
    assert _post([-1], drivers, typo=1).status_code == 422
    assert _post([-1], [drivers[0] | dict(typo=1)]).status_code == 422
