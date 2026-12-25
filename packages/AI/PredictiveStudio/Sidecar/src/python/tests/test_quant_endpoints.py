"""Tests for ``POST /quant/optimize`` and ``POST /quant/sobol``."""

from __future__ import annotations

import numpy as np
from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


class TestQuantOptimize:
    def test_continuous_lp_maximize_and_slacks(self) -> None:
        res = client.post(
            "/quant/optimize",
            json={
                "sense": "maximize",
                "objective": [3.0, 5.0],
                "variable_names": ["alpha", "beta"],
                "bounds": [[0, None], [0, None]],
                "A_ub": [[1.0, 0.0], [0.0, 2.0], [3.0, 2.0]],
                "b_ub": [4.0, 12.0, 18.0],
            },
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["status"] == "optimal"
        assert body["feasible"] is True
        assert abs(body["objective_value"] - 36.0) < 1e-8
        assert abs(body["solution_by_name"]["alpha"] - 2.0) < 1e-8
        assert abs(body["solution_by_name"]["beta"] - 6.0) < 1e-8
        assert abs(body["constraint_slacks"]["ub_slacks"][0] - 2.0) < 1e-8
        assert abs(body["constraint_slacks"]["ub_slacks"][1] - 0.0) < 1e-8
        assert abs(body["constraint_slacks"]["ub_slacks"][2] - 0.0) < 1e-8

    def test_milp_binary_knapsack_budget_allocation(self) -> None:
        # Select highest-NPV projects within budget 10
        res = client.post(
            "/quant/optimize",
            json={
                "sense": "maximize",
                "objective": [40.0, 30.0, 50.0, 10.0],
                "variable_names": ["p1", "p2", "p3", "p4"],
                "integrality": ["binary", "binary", "binary", "binary"],
                "A_ub": [[4.0, 3.0, 6.0, 2.0]],
                "b_ub": [10.0],
            },
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["status"] == "optimal"
        assert body["feasible"] is True
        assert body["objective_value"] == 90.0
        assert body["solution"] == [1.0, 0.0, 1.0, 0.0]

    def test_infeasible_problem_reports_infeasible(self) -> None:
        res = client.post(
            "/quant/optimize",
            json={
                "sense": "minimize",
                "objective": [1.0, 1.0],
                "bounds": [[0, 1], [0, 1]],
                "A_eq": [[1.0, 1.0]],
                "b_eq": [5.0],
            },
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["status"] == "infeasible"
        assert body["feasible"] is False
        assert body["solution"] is None

    def test_equality_constraint_and_integer_integrality(self) -> None:
        res = client.post(
            "/quant/optimize",
            json={
                "sense": "minimize",
                "objective": [2.0, 3.0],
                "integrality": ["integer", "integer"],
                "bounds": [[0, 10], [0, 10]],
                "A_eq": [[1.0, 1.0]],
                "b_eq": [5.0],
            },
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["status"] == "optimal"
        assert body["objective_value"] == 10.0
        assert body["solution"] == [5.0, 0.0]
        assert abs(body["constraint_slacks"]["eq_residuals"][0]) < 1e-8

    def test_rejects_malformed_dimensions_and_non_finite_with_400(self) -> None:
        bad_cols = client.post(
            "/quant/optimize",
            json={
                "sense": "maximize",
                "objective": [1.0, 2.0],
                "A_ub": [[1.0, 2.0, 3.0]],
                "b_ub": [5.0],
            },
        )
        assert bad_cols.status_code == 400

        bad_bounds = client.post(
            "/quant/optimize",
            json={
                "sense": "maximize",
                "objective": [1.0, 2.0],
                "bounds": [[5.0, 1.0], [0.0, 2.0]],
            },
        )
        assert bad_bounds.status_code == 400

        bad_pair = client.post(
            "/quant/optimize",
            json={
                "sense": "maximize",
                "objective": [1.0, 2.0],
                "A_ub": [[1.0, 1.0]],
            },
        )
        assert bad_pair.status_code == 400

        non_finite = client.post(
            "/quant/optimize",
            content=b'{"sense":"maximize","objective":[1.0,NaN]}',
            headers={"content-type": "application/json"},
        )
        assert non_finite.status_code == 400

    def test_explicit_null_lower_bound_allows_negative_optima_lp_and_milp(self) -> None:
        lp_res = client.post(
            "/quant/optimize",
            json={
                "sense": "minimize",
                "objective": [1.0],
                "bounds": [[None, 10.0]],
                "A_ub": [[-1.0]],
                "b_ub": [5.0],
            },
        )
        assert lp_res.status_code == 200, lp_res.text
        lp_body = lp_res.json()
        assert lp_body["status"] == "optimal"
        assert abs(lp_body["solution"][0] - (-5.0)) < 1e-8
        assert abs(lp_body["objective_value"] - (-5.0)) < 1e-8

        milp_res = client.post(
            "/quant/optimize",
            json={
                "sense": "minimize",
                "objective": [1.0],
                "integrality": ["integer"],
                "bounds": [[None, 10.0]],
                "A_ub": [[-1.0]],
                "b_ub": [5.5],
            },
        )
        assert milp_res.status_code == 200, milp_res.text
        milp_body = milp_res.json()
        assert milp_body["status"] == "optimal"
        assert milp_body["solution"][0] == -5.0
        assert milp_body["objective_value"] == -5.0

    def test_unbounded_milp_reports_unbounded_not_error(self) -> None:
        # Regression (F-3): HiGHS returns status 4 ("unbounded or infeasible") for unbounded MILPs.
        res = client.post(
            "/quant/optimize",
            json={
                "sense": "maximize",
                "objective": [1.0],
                "integrality": ["integer"],
            },
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["status"] == "unbounded"
        assert body["feasible"] is False
        assert body["solution"] is None

        constrained = client.post(
            "/quant/optimize",
            json={
                "sense": "maximize",
                "objective": [1.0, 1.0],
                "integrality": ["integer", "continuous"],
                "bounds": [[0, None], [0, None]],
                "A_ub": [[1.0, -1.0]],
                "b_ub": [5.0],
            },
        )
        assert constrained.status_code == 200, constrained.text
        assert constrained.json()["status"] == "unbounded"

        infeas = client.post(
            "/quant/optimize",
            json={
                "sense": "maximize",
                "objective": [1.0],
                "integrality": ["integer"],
                "bounds": [[0, 1]],
                "A_eq": [[1.0]],
                "b_eq": [0.5],
            },
        )
        assert infeas.status_code == 200, infeas.text
        assert infeas.json()["status"] == "infeasible"

    def test_rejects_duplicate_variable_names_and_overflow_objective_with_400(self) -> None:
        # Regression (F-4): duplicate names must not silently drop variables from solution_by_name.
        dup_names = client.post(
            "/quant/optimize",
            json={
                "sense": "maximize",
                "objective": [1.0, 2.0],
                "variable_names": ["a", "a"],
                "bounds": [[0, 1], [0, 1]],
            },
        )
        assert dup_names.status_code == 400

        # Regression (F-4): overflowing objective value returns 400 instead of 500 JSON error.
        overflow = client.post(
            "/quant/optimize",
            json={
                "sense": "maximize",
                "objective": [1e308, 1e308],
                "bounds": [[0, 10], [0, 10]],
            },
        )
        assert overflow.status_code == 400

    def test_milp_defaults_to_zero_relative_gap_for_exact_optimality(self) -> None:
        # Regression (F-1): HiGHS default mip_rel_gap=1e-4 stops early at 532078 [1,0,1,0,1]
        # instead of the true optimum 532098 [0,1,0,1,0].
        payload = {
            "sense": "maximize",
            "objective": [335017, 132043, 63040, 400055, 134021],
            "integrality": ["binary", "binary", "binary", "binary", "binary"],
            "A_ub": [[335, 132, 63, 400, 134]],
            "b_ub": [532],
        }
        exact_res = client.post("/quant/optimize", json=payload)
        assert exact_res.status_code == 200, exact_res.text
        exact_body = exact_res.json()
        assert exact_body["status"] == "optimal"
        assert exact_body["feasible"] is True
        assert exact_body["objective_value"] == 532098
        assert exact_body["solution"] == [0, 1, 0, 1, 0]
        assert exact_body["mip_gap"] == 0.0

        # Explicit non-zero mip_rel_gap is honored and the achieved mip_gap is reported.
        relaxed_res = client.post("/quant/optimize", json={**payload, "mip_rel_gap": 1e-4})
        assert relaxed_res.status_code == 200, relaxed_res.text
        relaxed_body = relaxed_res.json()
        assert relaxed_body["status"] == "optimal"
        assert relaxed_body["mip_gap"] is not None
        assert relaxed_body["mip_gap"] <= 1e-4
        assert relaxed_body["mip_gap"] > 0.0
        assert relaxed_body["objective_value"] == 532078

        # Negative or non-finite mip_rel_gap is rejected with 400.
        neg_gap = client.post("/quant/optimize", json={**payload, "mip_rel_gap": -1e-4})
        assert neg_gap.status_code == 400
        nan_gap = client.post(
            "/quant/optimize",
            content=b'{"sense":"maximize","objective":[1.0],"integrality":["binary"],"mip_rel_gap":NaN}',
            headers={"content-type": "application/json"},
        )
        assert nan_gap.status_code == 400

    def test_cycle10_f1_unbounded_milp_returns_unbounded_quickly_and_validates_time_limit(self) -> None:
        import time

        payload = {
            "objective": [2, -1],
            "A_ub": [[-3, 5], [2, -4], [1, -4], [-4, 1]],
            "b_ub": [9, 5, 1, 5],
            "integrality": ["integer", "integer"],
        }
        t0 = time.monotonic()
        res = client.post("/quant/optimize", json=payload)
        elapsed = time.monotonic() - t0
        assert res.status_code == 200, res.text
        assert elapsed < 3.0, f"Unbounded MILP took {elapsed:.2f}s"
        body = res.json()
        assert body["status"] == "unbounded"
        assert body["feasible"] is False
        assert body["solution"] is None

        # time_limit <= 0 or non-finite is rejected with 400.
        assert client.post("/quant/optimize", json={**payload, "time_limit": 0}).status_code == 400
        assert client.post("/quant/optimize", json={**payload, "time_limit": -1.5}).status_code == 400
        assert (
            client.post(
                "/quant/optimize",
                content=b'{"objective":[1.0],"time_limit":NaN}',
                headers={"content-type": "application/json"},
            ).status_code
            == 400
        )

        # Positive finite time_limit is accepted on normal solves.
        ok = client.post(
            "/quant/optimize",
            json={"sense": "maximize", "objective": [1.0, 2.0], "bounds": [[0, 3], [0, 4]], "time_limit": 5.0},
        )
        assert ok.status_code == 200, ok.text
        assert ok.json()["status"] == "optimal"
        assert abs(ok.json()["objective_value"] - 11.0) < 1e-8

    def test_cycle10_f2_feasible_unbounded_lps_report_unbounded_not_infeasible_or_error(self) -> None:
        # Payload reported as infeasible (HiGHS Status 8) before zero-objective + presolve=False disambiguation.
        f2_res = client.post(
            "/quant/optimize",
            json={
                "sense": "maximize",
                "objective": [5, 5, 5],
                "A_ub": [[2, 3, -5], [1, -1, -4], [4, -2, 1], [5, -4, -2]],
                "b_ub": [7, 10, 8, 0],
            },
        )
        assert f2_res.status_code == 200, f2_res.text
        f2_body = f2_res.json()
        assert f2_body["status"] == "unbounded"
        assert f2_body["feasible"] is False
        assert f2_body["solution"] is None

        # LP relaxation of F-1 payload (HiGHS Status 15 / scipy status 4 even with presolve=False).
        f1_lp_res = client.post(
            "/quant/optimize",
            json={
                "objective": [2, -1],
                "A_ub": [[-3, 5], [2, -4], [1, -4], [-4, 1]],
                "b_ub": [9, 5, 1, 5],
            },
        )
        assert f1_lp_res.status_code == 200, f1_lp_res.text
        f1_lp_body = f1_lp_res.json()
        assert f1_lp_body["status"] == "unbounded"
        assert f1_lp_body["feasible"] is False
        assert f1_lp_body["solution"] is None

    def test_cycle10_f3_big_m_rounding_never_returns_infeasible_optimal(self) -> None:
        obj = [2.0, 3.0, 20.0, 15.0]
        res = client.post(
            "/quant/optimize",
            json={
                "sense": "minimize",
                "objective": obj,
                "integrality": ["continuous", "continuous", "binary", "binary"],
                "A_ub": [[1, 0, -1e8, 0], [0, 1, 0, -1e8], [-1, -1, 0, 0]],
                "b_ub": [0, 0, -25],
            },
        )
        assert res.status_code == 200, res.text
        body = res.json()
        if body["status"] == "optimal":
            assert body["feasible"] is True
            for slack in body["constraint_slacks"]["ub_slacks"]:
                assert slack >= -1e-5, f"Violated inequality slack: {slack}"
            expected_obj = float(np.dot(obj, body["solution"]))
            assert abs(body["objective_value"] - expected_obj) <= 1e-8 * max(1.0, abs(expected_obj))
        else:
            assert body["status"] == "error"
            assert body["feasible"] is False
            assert body["solution"] is None
            assert "integrality tolerance" in body["message"].lower()
            assert "scaling" in body["message"].lower()

        # Deterministic sweep of randomized big-M fixed-charge problems:
        # no optimal response may ever violate constraints or misreport objective_value.
        rng = np.random.default_rng(20261225)
        for _ in range(25):
            n_fac = 5
            var_cost = rng.uniform(1.0, 10.0, size=n_fac).tolist()
            fixed_cost = rng.uniform(10.0, 100.0, size=n_fac).tolist()
            demand = float(rng.uniform(10.0, 50.0))
            big_m = 1e8
            a_ub = []
            b_ub = []
            for j in range(n_fac):
                row = [0.0] * (2 * n_fac)
                row[j] = 1.0
                row[n_fac + j] = -big_m
                a_ub.append(row)
                b_ub.append(0.0)
            a_ub.append([-1.0] * n_fac + [0.0] * n_fac)
            b_ub.append(-demand)

            c_vec = var_cost + fixed_cost
            sweep_res = client.post(
                "/quant/optimize",
                json={
                    "sense": "minimize",
                    "objective": c_vec,
                    "integrality": ["continuous"] * n_fac + ["binary"] * n_fac,
                    "A_ub": a_ub,
                    "b_ub": b_ub,
                },
            )
            assert sweep_res.status_code == 200, sweep_res.text
            s_body = sweep_res.json()
            if s_body["status"] == "optimal":
                assert s_body["feasible"] is True
                for slack in s_body["constraint_slacks"]["ub_slacks"]:
                    assert slack >= -1e-4, f"Violated inequality slack in sweep: {slack}"
                recomp = float(np.dot(c_vec, s_body["solution"]))
                assert abs(s_body["objective_value"] - recomp) <= 1e-8 * max(1.0, abs(recomp))
            else:
                assert s_body["status"] == "error"
                assert s_body["feasible"] is False

    def test_cycle10_f3_objective_matches_rounded_solution_vector(self) -> None:
        # Normal MILP returns exact c @ solution consistent with returned vector.
        obj = [3.0, 5.0]
        res = client.post(
            "/quant/optimize",
            json={
                "sense": "maximize",
                "objective": obj,
                "integrality": ["integer", "integer"],
                "bounds": [[0, 10], [0, 10]],
                "A_ub": [[1.0, 1.0]],
                "b_ub": [7.0],
            },
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["status"] == "optimal"
        assert body["objective_value"] == float(np.dot(obj, body["solution"]))


class TestQuantSobol:
    def test_sobol_is_deterministic_for_seed_and_reports_discrepancy(self) -> None:
        payload = {"dimension": 4, "num_samples": 128, "scramble": True, "seed": 2026}
        r1 = client.post("/quant/sobol", json=payload)
        r2 = client.post("/quant/sobol", json=payload)
        assert r1.status_code == 200, r1.text
        b1 = r1.json()
        b2 = r2.json()
        assert b1["samples"] == b2["samples"]
        assert b1["dimension"] == 4
        assert b1["num_samples"] == 128
        assert b1["is_power_of_two"] is True
        assert b1["warning"] is None
        assert b1["discrepancy"] is not None and b1["discrepancy"] > 0.0

    def test_non_power_of_two_sets_flag_and_warning(self) -> None:
        res = client.post(
            "/quant/sobol",
            json={"dimension": 2, "num_samples": 100, "scramble": True, "seed": 7},
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["is_power_of_two"] is False
        assert body["warning"] is not None
        assert len(body["samples"]) == 100

    def test_correlated_normal_and_mixed_marginals_match_targets(self) -> None:
        target_corr = 0.75
        res = client.post(
            "/quant/sobol",
            json={
                "dimension": 4,
                "num_samples": 1024,
                "scramble": True,
                "seed": 1234,
                "correlation_matrix": [
                    [1.0, target_corr, 0.0, 0.0],
                    [target_corr, 1.0, 0.0, 0.0],
                    [0.0, 0.0, 1.0, 0.0],
                    [0.0, 0.0, 0.0, 1.0],
                ],
                "marginals": [
                    {"kind": "normal", "mean": 100.0, "std": 15.0},
                    {"kind": "normal", "mean": 50.0, "std": 10.0},
                    {"kind": "uniform", "low": 10.0, "high": 20.0},
                    {"kind": "triangular", "low": 0.0, "mode": 5.0, "high": 10.0},
                ],
            },
        )
        assert res.status_code == 200, res.text
        arr = np.asarray(res.json()["samples"], dtype=np.float64)
        assert arr.shape == (1024, 4)

        emp_corr = float(np.corrcoef(arr[:, 0], arr[:, 1])[0, 1])
        assert abs(emp_corr - target_corr) < 0.05
        assert abs(float(np.mean(arr[:, 0])) - 100.0) < 1.0
        assert abs(float(np.std(arr[:, 0])) - 15.0) < 1.0
        assert abs(float(np.mean(arr[:, 2])) - 15.0) < 0.2
        assert np.all((arr[:, 2] >= 10.0) & (arr[:, 2] <= 20.0))
        assert abs(float(np.mean(arr[:, 3])) - 5.0) < 0.2
        assert np.all((arr[:, 3] >= 0.0) & (arr[:, 3] <= 10.0))

    def test_large_sample_skips_discrepancy(self) -> None:
        res = client.post(
            "/quant/sobol",
            json={"dimension": 2, "num_samples": 8192, "scramble": True, "seed": 99},
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["discrepancy"] is None
        assert len(body["samples"]) == 8192

    def test_rejects_non_psd_matrix_and_mismatched_marginals_with_400(self) -> None:
        non_psd = client.post(
            "/quant/sobol",
            json={
                "dimension": 2,
                "num_samples": 16,
                "correlation_matrix": [[1.0, 1.5], [1.5, 1.0]],
            },
        )
        assert non_psd.status_code == 400

        bad_marginals = client.post(
            "/quant/sobol",
            json={
                "dimension": 2,
                "num_samples": 16,
                "marginals": [{"kind": "normal", "mean": 0.0, "std": 1.0}],
            },
        )
        assert bad_marginals.status_code == 400

        non_unit_diag = client.post(
            "/quant/sobol",
            json={
                "dimension": 2,
                "num_samples": 16,
                "correlation_matrix": [[4.0, 0.0], [0.0, 1.0]],
            },
        )
        assert non_unit_diag.status_code == 400

    def test_lognormal_marginal_matches_target_moments(self) -> None:
        mu = 1.5
        sigma = 0.4
        res = client.post(
            "/quant/sobol",
            json={
                "dimension": 1,
                "num_samples": 2048,
                "scramble": True,
                "seed": 42,
                "marginals": [{"kind": "lognormal", "mu": mu, "sigma": sigma}],
            },
        )
        assert res.status_code == 200, res.text
        arr = np.asarray(res.json()["samples"], dtype=np.float64)[:, 0]
        assert np.all(arr > 0.0)
        logs = np.log(arr)
        assert abs(float(np.mean(logs)) - mu) < 0.03
        assert abs(float(np.std(logs)) - sigma) < 0.03
        expected_mean = float(np.exp(mu + 0.5 * sigma * sigma))
        assert abs(float(np.mean(arr)) - expected_mean) / expected_mean < 0.05

    def test_unscrambled_sobol_skips_origin_for_inverse_cdf_transforms(self) -> None:
        # Regression (F-2): small unscrambled sample must not map (0, 0) to ~-7 sigma outliers.
        small = client.post(
            "/quant/sobol",
            json={
                "dimension": 2,
                "num_samples": 4,
                "scramble": False,
                "marginals": [
                    {"kind": "normal", "mean": 100.0, "std": 15.0},
                    {"kind": "normal", "mean": 100.0, "std": 15.0},
                ],
            },
        )
        assert small.status_code == 200, small.text
        small_arr = np.asarray(small.json()["samples"], dtype=np.float64)
        assert small_arr.shape == (4, 2)
        assert np.allclose(small_arr[0], [100.0, 100.0])
        assert np.all(np.abs(small_arr - 100.0) < 3.0 * 15.0)

        # Larger unscrambled normal sample must have no extreme tail artifact and match target moments.
        large = client.post(
            "/quant/sobol",
            json={
                "dimension": 2,
                "num_samples": 1024,
                "scramble": False,
                "marginals": [
                    {"kind": "normal", "mean": 100.0, "std": 15.0},
                    {"kind": "normal", "mean": 100.0, "std": 15.0},
                ],
            },
        )
        assert large.status_code == 200, large.text
        large_arr = np.asarray(large.json()["samples"], dtype=np.float64)
        assert np.all(np.abs(large_arr - 100.0) < 4.0 * 15.0)
        assert np.all(np.abs(np.mean(large_arr, axis=0) - 100.0) < 0.5)
        assert np.all(np.abs(np.std(large_arr, axis=0) - 15.0) < 0.5)

        # Unscrambled correlated uniform draws (correlation_matrix without marginals) also skip the origin.
        corr_u = client.post(
            "/quant/sobol",
            json={
                "dimension": 2,
                "num_samples": 16,
                "scramble": False,
                "correlation_matrix": [[1.0, 0.6], [0.6, 1.0]],
            },
        )
        assert corr_u.status_code == 200, corr_u.text
        corr_u_arr = np.asarray(corr_u.json()["samples"], dtype=np.float64)
        assert np.all((corr_u_arr > 1e-4) & (corr_u_arr < 1.0 - 1e-4))

        # Raw unscrambled unit-cube Sobol draws without transforms still start at the canonical origin.
        raw = client.post(
            "/quant/sobol",
            json={"dimension": 2, "num_samples": 4, "scramble": False},
        )
        assert raw.status_code == 200, raw.text
        assert raw.json()["samples"][0] == [0.0, 0.0]

    def test_rejects_negative_seed_and_overflowing_lognormal_with_400(self) -> None:
        # Regression (F-4): negative seed and overflowing lognormal return 400 instead of 500.
        neg_seed = client.post(
            "/quant/sobol",
            json={"dimension": 2, "num_samples": 8, "seed": -1},
        )
        assert neg_seed.status_code == 400

        overflow = client.post(
            "/quant/sobol",
            json={
                "dimension": 1,
                "num_samples": 8,
                "scramble": True,
                "seed": 42,
                "marginals": [{"kind": "lognormal", "mu": 1000.0, "sigma": 1.0}],
            },
        )
        assert overflow.status_code == 400
