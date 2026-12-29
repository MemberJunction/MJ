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

    def test_cycle12_f1_big_m_with_outsourcing_repro_and_brute_force_sweep(self) -> None:
        # Exact Cycle 11 F-1 repro: facility fixed cost 20 vs outsourcing at 10/unit.
        # True optimum is 70 at [25, 1, 0], NOT 250 at [0, 0, 25].
        repro_res = client.post(
            "/quant/optimize",
            json={
                "sense": "minimize",
                "objective": [2.0, 20.0, 10.0],
                "integrality": ["continuous", "binary", "continuous"],
                "A_ub": [[1.0, -1e8, 0.0], [-1.0, 0.0, -1.0]],
                "b_ub": [0.0, -25.0],
            },
        )
        assert repro_res.status_code == 200, repro_res.text
        repro_body = repro_res.json()
        assert repro_body["status"] == "optimal"
        assert repro_body["feasible"] is True
        assert abs(repro_body["objective_value"] - 70.0) < 1e-6
        assert np.allclose(repro_body["solution"], [25.0, 1.0, 0.0], atol=1e-6)
        assert repro_body["mip_gap"] is not None and repro_body["mip_gap"] <= 1e-8

        def brute_force_facility(
            var_cost: list[float], fixed_cost: list[float], outsource_cost: float, demand: float
        ) -> float:
            n = len(var_cost)
            best = demand * outsource_cost
            for mask in range(1, 1 << n):
                chosen_fixed = sum(fixed_cost[j] for j in range(n) if (mask >> j) & 1)
                best_var = min([outsource_cost] + [var_cost[j] for j in range(n) if (mask >> j) & 1])
                best = min(best, chosen_fixed + demand * best_var)
            return best

        # Randomized 4-facility problems with outsourcing fallback at M=1e7 and M=1e8.
        for big_m in (1e7, 1e8):
            rng = np.random.default_rng(12345 + int(np.log10(big_m)))
            for _ in range(30):
                n_fac = 4
                var_cost = rng.uniform(1.0, 5.0, size=n_fac).tolist()
                fixed_cost = rng.uniform(10.0, 80.0, size=n_fac).tolist()
                outsource_cost = float(rng.uniform(8.0, 15.0))
                demand = float(rng.uniform(15.0, 40.0))
                true_opt = brute_force_facility(var_cost, fixed_cost, outsource_cost, demand)

                a_ub = []
                b_ub = []
                for j in range(n_fac):
                    row = [0.0] * (2 * n_fac + 1)
                    row[j] = 1.0
                    row[n_fac + j] = -big_m
                    a_ub.append(row)
                    b_ub.append(0.0)
                a_ub.append([-1.0] * n_fac + [0.0] * n_fac + [-1.0])
                b_ub.append(-demand)

                c_vec = var_cost + fixed_cost + [outsource_cost]
                res = client.post(
                    "/quant/optimize",
                    json={
                        "sense": "minimize",
                        "objective": c_vec,
                        "integrality": ["continuous"] * n_fac + ["binary"] * n_fac + ["continuous"],
                        "A_ub": a_ub,
                        "b_ub": b_ub,
                    },
                )
                assert res.status_code == 200, res.text
                body = res.json()
                assert body["status"] == "optimal", body
                assert body["feasible"] is True
                assert abs(body["objective_value"] - true_opt) <= 1e-5 * max(1.0, abs(true_opt))
                assert body["mip_gap"] is not None and body["mip_gap"] <= 1e-8
                for slack in body["constraint_slacks"]["ub_slacks"]:
                    assert slack >= -1e-4

        # Maximization variant with big-M linking and fallback option.
        max_res = client.post(
            "/quant/optimize",
            json={
                "sense": "maximize",
                "objective": [-2.0, -20.0, -10.0],
                "integrality": ["continuous", "binary", "continuous"],
                "A_ub": [[1.0, -1e8, 0.0], [-1.0, 0.0, -1.0]],
                "b_ub": [0.0, -25.0],
            },
        )
        assert max_res.status_code == 200, max_res.text
        max_body = max_res.json()
        assert max_body["status"] == "optimal"
        assert abs(max_body["objective_value"] - (-70.0)) < 1e-6
        assert np.allclose(max_body["solution"], [25.0, 1.0, 0.0], atol=1e-6)

    def test_cycle12_f1_refit_with_large_gap_never_reports_optimal(self) -> None:
        import time
        from types import SimpleNamespace
        from app.quant_optimize import _resolve_milp_solution

        # Synthetic rounded-infeasible case with no strictly fractional integer variable
        # (x1 is already exact 0.0, yet x0=25 violates x0 - 1e8*x1 <= 0). Continuous refit
        # produces [0, 0, 25] (obj=250) against dual bound 50 -> must NOT report 'optimal'.
        fake_res = SimpleNamespace(mip_dual_bound=50.0, mip_gap=0.0)
        status, sol, gap, msg = _resolve_milp_solution(
            mapped_status="optimal",
            res=fake_res,
            raw_sol=np.array([25.0, 0.0, 0.0], dtype=np.float64),
            c=np.array([2.0, 20.0, 10.0], dtype=np.float64),
            integ=np.array([0, 1, 0], dtype=np.int64),
            lb=np.array([0.0, 0.0, 0.0], dtype=np.float64),
            ub=np.array([np.inf, 1.0, np.inf], dtype=np.float64),
            a_ub=np.array([[1.0, -1e8, 0.0], [-1.0, 0.0, -1.0]], dtype=np.float64),
            b_ub=np.array([0.0, -25.0], dtype=np.float64),
            a_eq=None,
            b_eq=None,
            mip_rel_gap=0.0,
            deadline=time.monotonic() + 5.0,
            message="mocked",
        )
        assert status == "error"
        assert sol is not None
        assert np.allclose(sol, [0.0, 0.0, 25.0], atol=1e-6)
        assert gap is not None and abs(gap - 0.8) < 1e-6
        assert "mip_rel_gap" in msg

    def test_cycle12_f2_iteration_limit_returns_verified_incumbent(self) -> None:
        # Cycle 11 F-2 repro: 60 binary projects, 5 budget constraints, short time_limit.
        rng = np.random.default_rng(42)
        n_projects = 60
        n_budgets = 5
        costs = rng.integers(1000, 10000, size=(n_budgets, n_projects)).astype(float)
        values = costs.mean(axis=0) + rng.integers(0, 501, size=n_projects).astype(float)
        budgets = 0.5 * costs.sum(axis=1)

        res = client.post(
            "/quant/optimize",
            json={
                "sense": "maximize",
                "objective": values.tolist(),
                "integrality": ["binary"] * n_projects,
                "A_ub": costs.tolist(),
                "b_ub": budgets.tolist(),
                "time_limit": 0.5,
            },
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["status"] == "iteration_limit"
        assert body["feasible"] is True
        assert body["solution"] is not None
        sol = np.asarray(body["solution"], dtype=np.float64)
        assert sol.shape == (n_projects,)
        assert np.all(np.isin(sol, [0.0, 1.0]))
        expected_obj = float(np.dot(values, sol))
        assert abs(body["objective_value"] - expected_obj) <= 1e-8 * max(1.0, abs(expected_obj))
        assert body["constraint_slacks"] is not None
        assert len(body["constraint_slacks"]["ub_slacks"]) == n_budgets
        assert all(s >= -1e-6 for s in body["constraint_slacks"]["ub_slacks"])
        assert body["mip_gap"] is not None and body["mip_gap"] >= 0.0

    def test_cycle12_f2_helper_results_never_returned_as_incumbent(self, monkeypatch) -> None:
        import time
        from types import SimpleNamespace
        from app import quant_optimize as qo

        # Helper 1: LP relaxation hits iteration_limit with an x vector -> must return res=None.
        monkeypatch.setattr(
            qo,
            "_solve_lp_with_disambiguation",
            lambda *args, **kwargs: (
                "iteration_limit",
                SimpleNamespace(status=1, success=False, x=np.array([0.5]), message="lp timeout"),
                "lp timeout",
            ),
        )
        status, res, _ = qo._solve_milp_with_disambiguation(
            c=np.array([-1.0]),
            integ=np.array([1]),
            lb=np.array([0.0]),
            ub=np.array([1.0]),
            a_ub=None,
            b_ub=None,
            a_eq=None,
            b_eq=None,
            mip_rel_gap=0.0,
            deadline=time.monotonic() + 5.0,
        )
        assert status == "iteration_limit"
        assert res is None

        # Helper 2: Zero-objective MILP feasibility check hits iteration_limit with x -> must return res=None.
        monkeypatch.setattr(
            qo,
            "_solve_lp_with_disambiguation",
            lambda *args, **kwargs: ("unbounded", None, "unbounded lp"),
        )
        monkeypatch.setattr(
            qo,
            "milp",
            lambda *args, **kwargs: SimpleNamespace(
                status=1, success=False, x=np.array([0.0]), message="zero-obj timeout"
            ),
        )
        status2, res2, _ = qo._solve_milp_with_disambiguation(
            c=np.array([-1.0]),
            integ=np.array([1]),
            lb=np.array([0.0]),
            ub=np.array([np.inf]),
            a_ub=None,
            b_ub=None,
            a_eq=None,
            b_eq=None,
            mip_rel_gap=0.0,
            deadline=time.monotonic() + 5.0,
        )
        assert status2 == "iteration_limit"
        assert res2 is None

    def test_cycle13_f1_big_m_open_bounds_two_and_three_project_repros(self) -> None:
        # Cycle 12 F-1 2-variable repro: true optimum is 80 at [20, 1], NOT 0 at [0, 0].
        res_2var = client.post(
            "/quant/optimize",
            json={
                "sense": "maximize",
                "objective": [5.0, -20.0],
                "bounds": [[0.0, None], [0.0, 1.0]],
                "integrality": ["continuous", "binary"],
                "A_ub": [[1.0, -1e8], [1.0, 0.0]],
                "b_ub": [0.0, 20.0],
            },
        )
        assert res_2var.status_code == 200, res_2var.text
        body_2var = res_2var.json()
        assert body_2var["status"] == "optimal"
        assert body_2var["feasible"] is True
        assert abs(body_2var["objective_value"] - 80.0) < 1e-6
        assert np.allclose(body_2var["solution"], [20.0, 1.0], atol=1e-6)
        assert body_2var["mip_gap"] == 0.0

        # Cycle 12 F-1 3-project repro: true optimum is 110 at [0, 20, 0, 0, 1, 0], NOT 0.
        res_3proj = client.post(
            "/quant/optimize",
            json={
                "sense": "maximize",
                "objective": [5.0, 7.0, 4.0, -20.0, -30.0, -10.0],
                "bounds": [[0.0, None], [0.0, None], [0.0, None], [0.0, 1.0], [0.0, 1.0], [0.0, 1.0]],
                "integrality": ["continuous", "continuous", "continuous", "binary", "binary", "binary"],
                "A_ub": [
                    [1.0, 0.0, 0.0, -1e8, 0.0, 0.0],
                    [0.0, 1.0, 0.0, 0.0, -1e8, 0.0],
                    [0.0, 0.0, 1.0, 0.0, 0.0, -1e8],
                    [1.0, 1.0, 1.0, 0.0, 0.0, 0.0],
                ],
                "b_ub": [0.0, 0.0, 0.0, 20.0],
            },
        )
        assert res_3proj.status_code == 200, res_3proj.text
        body_3proj = res_3proj.json()
        assert body_3proj["status"] == "optimal"
        assert body_3proj["feasible"] is True
        assert abs(body_3proj["objective_value"] - 110.0) < 1e-6
        assert np.allclose(body_3proj["solution"], [0.0, 20.0, 0.0, 0.0, 1.0, 0.0], atol=1e-6)
        assert body_3proj["mip_gap"] == 0.0

    def test_cycle13_f1_big_m_open_bounds_brute_force_maximize_sweep(self) -> None:
        def brute_force_max(profits: list[float], fixed_costs: list[float], cap: float) -> float:
            n = len(profits)
            best = 0.0
            for mask in range(1, 1 << n):
                fc = sum(fixed_costs[j] for j in range(n) if (mask >> j) & 1)
                best_profit = max(profits[j] for j in range(n) if (mask >> j) & 1)
                best = max(best, cap * best_profit - fc)
            return best

        for big_m in (1e7, 3e7, 1e8, 1e9):
            rng = np.random.default_rng(13000 + int(round(np.log10(big_m) * 100)))
            for _ in range(50):
                n = int(rng.integers(1, 5))
                profits = rng.uniform(1.0, 10.0, size=n).tolist()
                fixed_costs = rng.uniform(5.0, 80.0, size=n).tolist()
                cap = float(rng.uniform(10.0, 40.0))
                true_opt = brute_force_max(profits, fixed_costs, cap)

                a_ub = []
                b_ub = []
                for j in range(n):
                    row = [0.0] * (2 * n)
                    row[j] = 1.0
                    row[n + j] = -big_m
                    a_ub.append(row)
                    b_ub.append(0.0)
                a_ub.append([1.0] * n + [0.0] * n)
                b_ub.append(cap)

                obj = profits + [-fc for fc in fixed_costs]
                bounds = [[0.0, None]] * n + [[0.0, 1.0]] * n
                integrality = ["continuous"] * n + ["binary"] * n

                res = client.post(
                    "/quant/optimize",
                    json={
                        "sense": "maximize",
                        "objective": obj,
                        "bounds": bounds,
                        "integrality": integrality,
                        "A_ub": a_ub,
                        "b_ub": b_ub,
                    },
                )
                assert res.status_code == 200, res.text
                body = res.json()
                assert body["status"] == "optimal", f"M={big_m}, body={body}"
                assert body["feasible"] is True
                assert (
                    abs(body["objective_value"] - true_opt) <= 1e-5 * max(1.0, abs(true_opt))
                ), f"M={big_m}, got={body['objective_value']}, true={true_opt}, sol={body['solution']}"
                assert body["mip_gap"] is not None and body["mip_gap"] <= 1e-8
                for slack in body["constraint_slacks"]["ub_slacks"]:
                    assert slack >= -1e-4

    def test_cycle13_f1_bound_propagation_and_unbounded_crosscheck(self, monkeypatch) -> None:
        import time
        from types import SimpleNamespace
        from app import quant_optimize as qo

        # Multi-hop propagation + integer rounding + equality row.
        lb = np.array([0.0, 0.0, 0.0, 0.0], dtype=np.float64)
        ub = np.array([np.inf, np.inf, np.inf, np.inf], dtype=np.float64)
        integ = np.array([0, 0, 1, 0], dtype=np.int64)
        a_ub = np.array([[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, -1.0], [0.0, 0.0, 2.0, 0.0]])
        b_ub = np.array([20.0, 0.0, 9.0])
        a_eq = np.array([[1.0, 0.0, 0.0, -1.0]])
        b_eq = np.array([0.0])
        prop_lb, prop_ub = qo._propagate_bounds(lb, ub, integ, a_ub, b_ub, a_eq, b_eq)
        assert abs(prop_ub[0] - 20.0) < 1e-9
        assert abs(prop_ub[3] - 20.0) < 1e-9
        assert abs(prop_ub[1] - 20.0) < 1e-9
        assert prop_ub[2] == 4.0
        assert prop_lb[0] == 0.0

        # End-to-end truly unbounded auxiliary variable with big-M linking row.
        open_res = client.post(
            "/quant/optimize",
            json={
                "sense": "maximize",
                "objective": [5.0, -20.0, -10.0],
                "bounds": [[0.0, None], [0.0, 1.0], [0.0, None]],
                "integrality": ["continuous", "binary", "continuous"],
                "A_ub": [[1.0, -1e8, 0.0], [1.0, 0.0, -1.0]],
                "b_ub": [0.0, 20.0],
            },
        )
        assert open_res.status_code == 200, open_res.text
        open_body = open_res.json()
        assert open_body["status"] == "optimal"
        assert open_body["feasible"] is True
        assert abs(open_body["objective_value"] - 80.0) < 1e-6
        assert np.allclose(open_body["solution"], [20.0, 1.0, 0.0], atol=1e-6)

        # Synthetic disagreement where presolve=True falsely claims optimal 0 at [0, 0, 0]
        # while presolve=False returns a contradicting dual bound -50 -> must NEVER return optimal!
        fake_pre = SimpleNamespace(
            status=0,
            success=True,
            x=np.array([0.0, 0.0, 0.0], dtype=np.float64),
            fun=0.0,
            mip_dual_bound=0.0,
            mip_gap=0.0,
            message="presolved false opt",
        )
        fake_nopre = SimpleNamespace(
            status=0,
            success=True,
            x=np.array([0.0, 0.0, 0.0], dtype=np.float64),
            fun=0.0,
            mip_dual_bound=-50.0,
            mip_gap=0.0,
            message="nopre contradicting dual",
        )
        monkeypatch.setattr(qo, "milp", lambda *args, **kwargs: fake_nopre)
        c_vec = np.array([-5.0, 20.0, 10.0], dtype=np.float64)
        a_ub_open = np.array([[1.0, -1e8, 0.0], [1.0, 0.0, -1.0]], dtype=np.float64)
        b_ub_open = np.array([0.0, 20.0], dtype=np.float64)
        xc_status, xc_res, xc_msg = qo._crosscheck_presolve_disabled(
            fake_pre,
            c_vec,
            np.array([0, 1, 0], dtype=np.int64),
            np.array([0.0, 0.0, 0.0], dtype=np.float64),
            np.array([np.inf, 1.0, np.inf], dtype=np.float64),
            a_ub_open,
            b_ub_open,
            None,
            None,
            0.0,
            time.monotonic() + 5.0,
            "mocked",
        )
        assert xc_res is not None
        final_status, final_sol, final_gap, _ = qo._resolve_milp_solution(
            xc_status,
            xc_res,
            np.asarray(xc_res.x, dtype=np.float64),
            c_vec,
            np.array([0, 1, 0], dtype=np.int64),
            np.array([0.0, 0.0, 0.0], dtype=np.float64),
            np.array([np.inf, 1.0, np.inf], dtype=np.float64),
            a_ub_open,
            b_ub_open,
            None,
            None,
            0.0,
            time.monotonic() + 5.0,
            xc_msg,
        )
        assert final_status == "error"
        assert final_sol is not None
        assert final_gap is not None and final_gap > 0.0

    def test_cycle14_f1_big_m_1e6_repro_and_finite_bounds_variant(self) -> None:
        # Cycle 13 F-1 repro: optimal is 58 at [4, 1], never 'unbounded'.
        for x_bounds, y_bounds in (
            ([0.0, None], [0.0, 1.0]),
            ([0.0, 36.0], [1.0, 1.0]),
        ):
            res = client.post(
                "/quant/optimize",
                json={
                    "sense": "maximize",
                    "objective": [2.0, 50.0],
                    "bounds": [x_bounds, y_bounds],
                    "integrality": ["continuous", "binary"],
                    "A_ub": [[1.0, 1e6], [1.0, 0.0], [0.0, -1.0]],
                    "b_ub": [1000004.0, 36.0, -1.0],
                },
            )
            assert res.status_code == 200, res.text
            body = res.json()
            assert body["status"] == "optimal", body
            assert body["feasible"] is True
            assert abs(body["objective_value"] - 58.0) < 1e-6
            assert np.allclose(body["solution"], [4.0, 1.0], atol=1e-6)
            for slack in body["constraint_slacks"]["ub_slacks"]:
                assert slack >= -1e-6

    def test_cycle14_f1_status_4_never_maps_to_unbounded_without_proof(self, monkeypatch) -> None:
        import time
        from types import SimpleNamespace
        from app import quant_optimize as qo

        # Finite-bounded problem where HiGHS returns status 4 even with presolve=False
        # must return 'error', never 'unbounded'.
        monkeypatch.setattr(
            qo,
            "_solve_lp_with_disambiguation",
            lambda *args, **kwargs: ("optimal", SimpleNamespace(status=0, success=True), "ok"),
        )

        def fake_milp(*args, **kwargs):
            c = kwargs.get("c")
            if c is not None and np.all(c == 0.0):
                return SimpleNamespace(status=0, success=True, x=np.array([0.0, 0.0]), message="feasible")
            return SimpleNamespace(status=4, success=False, x=None, message="Solve error")

        monkeypatch.setattr(qo, "milp", fake_milp)
        status, res, _ = qo._solve_milp_with_disambiguation(
            c=np.array([-2.0, -50.0]),
            integ=np.array([0, 1]),
            lb=np.array([0.0, 0.0]),
            ub=np.array([36.0, 1.0]),
            a_ub=np.array([[1.0, 1e6]]),
            b_ub=np.array([1000004.0]),
            a_eq=None,
            b_eq=None,
            mip_rel_gap=0.0,
            deadline=time.monotonic() + 5.0,
        )
        assert status == "error"
        assert res is not None

    def test_cycle14_f1_if_then_sweep_including_1e6(self) -> None:
        # Brute-force sweep of if-then models (x + M*y <= M + limit) including M=1e6 exactly.
        rng = np.random.default_rng(14001)
        for big_m in (1e5, 1e6, 1e7):
            for _ in range(40):
                n_bin = int(rng.integers(1, 4))
                cap = float(rng.integers(20, 60))
                limit = float(rng.integers(1, 15))
                cx = float(rng.integers(1, 10))
                cy = rng.integers(5, 80, size=n_bin).astype(float).tolist()
                force_one = bool(rng.integers(0, 2))

                # If all y_j == 1 (or any y_j == 1 in sum row), x <= limit; else x <= cap.
                a_ub = [[1.0] + [big_m if j == 0 else 0.0 for j in range(n_bin)]]
                b_ub = [big_m + limit]
                a_ub.append([1.0] + [0.0] * n_bin)
                b_ub.append(cap)
                if force_one:
                    for j in range(n_bin):
                        row = [0.0] * (1 + n_bin)
                        row[1 + j] = -1.0
                        a_ub.append(row)
                        b_ub.append(-1.0)

                # Exact optimum by enumerating binary vectors.
                true_opt = -np.inf
                for mask in range(1 << n_bin):
                    bits = [(mask >> j) & 1 for j in range(n_bin)]
                    if force_one and not all(b == 1 for b in bits):
                        continue
                    x_max = limit if bits[0] == 1 else cap
                    val = cx * x_max + sum(cy[j] * bits[j] for j in range(n_bin))
                    true_opt = max(true_opt, val)

                res = client.post(
                    "/quant/optimize",
                    json={
                        "sense": "maximize",
                        "objective": [cx] + cy,
                        "bounds": [[0.0, None]] + [[0.0, 1.0]] * n_bin,
                        "integrality": ["continuous"] + ["binary"] * n_bin,
                        "A_ub": a_ub,
                        "b_ub": b_ub,
                    },
                )
                assert res.status_code == 200, res.text
                body = res.json()
                assert body["status"] == "optimal", f"M={big_m}, body={body}"
                assert body["feasible"] is True
                assert abs(body["objective_value"] - true_opt) <= 1e-5 * max(1.0, abs(true_opt))
                for slack in body["constraint_slacks"]["ub_slacks"]:
                    assert slack >= -1e-5

    def test_cycle14_f2_lot_sizing_repro_sweep_and_break_even(self) -> None:
        # Cycle 13 F-2 exact repro: true optimum 214, residual HiGHS gap ~1.165e-9.
        res = client.post(
            "/quant/optimize",
            json={
                "sense": "minimize",
                "objective": [4.0, 3.0, 0.0, 0.0, 30.0, 27.0],
                "bounds": [[0.0, None]] * 4 + [[0.0, 1.0]] * 2,
                "integrality": ["continuous"] * 4 + ["binary"] * 2,
                "A_ub": [[1.0, 0.0, 0.0, 0.0, -1e4, 0.0], [0.0, 1.0, 0.0, 0.0, 0.0, -1e4]],
                "b_ub": [0.0, 0.0],
                "A_eq": [[1.0, 0.0, -1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 1.0, -1.0, 0.0, 0.0]],
                "b_eq": [25.0, 21.0],
            },
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["status"] == "optimal", body
        assert body["feasible"] is True
        assert abs(body["objective_value"] - 214.0) < 1e-6
        assert all(s >= -1e-6 for s in body["constraint_slacks"]["ub_slacks"])
        assert all(abs(r) <= 1e-6 for r in body["constraint_slacks"]["eq_residuals"])

        # Small-M 2-to-6 period lot-sizing sweep.
        rng = np.random.default_rng(14002)
        for big_m in (200.0, 500.0, 1e3, 1e4):
            for _ in range(30):
                periods = int(rng.integers(2, 7))
                n_vars = 3 * periods
                obj = np.concatenate(
                    [
                        rng.integers(1, 10, periods),
                        rng.integers(0, 4, periods),
                        rng.integers(10, 60, periods),
                    ]
                ).astype(float)
                a_ub = np.zeros((periods, n_vars), dtype=float)
                for t in range(periods):
                    a_ub[t, t] = 1.0
                    a_ub[t, 2 * periods + t] = -big_m
                a_eq = np.zeros((periods, n_vars), dtype=float)
                demands = rng.integers(5, 40, periods).astype(float)
                for t in range(periods):
                    a_eq[t, t] = 1.0
                    a_eq[t, periods + t] = -1.0
                    if t > 0:
                        a_eq[t, periods + t - 1] = 1.0

                s_res = client.post(
                    "/quant/optimize",
                    json={
                        "sense": "minimize",
                        "objective": obj.tolist(),
                        "bounds": [[0.0, None]] * (2 * periods) + [[0.0, 1.0]] * periods,
                        "integrality": ["continuous"] * (2 * periods) + ["binary"] * periods,
                        "A_ub": a_ub.tolist(),
                        "b_ub": [0.0] * periods,
                        "A_eq": a_eq.tolist(),
                        "b_eq": demands.tolist(),
                    },
                )
                assert s_res.status_code == 200, s_res.text
                s_body = s_res.json()
                assert s_body["status"] == "optimal", f"M={big_m}, body={s_body}"
                assert s_body["feasible"] is True
                assert all(s >= -1e-6 for s in s_body["constraint_slacks"]["ub_slacks"])
                assert all(abs(r) <= 1e-6 for r in s_body["constraint_slacks"]["eq_residuals"])

        # Break-even optimum (objective_value == 0.0).
        be_res = client.post(
            "/quant/optimize",
            json={
                "sense": "minimize",
                "objective": [5.0, -5.0],
                "bounds": [[0.0, 10.0], [0.0, 10.0]],
                "integrality": ["continuous", "binary"],
                "A_eq": [[1.0, -1.0]],
                "b_eq": [0.0],
            },
        )
        assert be_res.status_code == 200, be_res.text
        be_body = be_res.json()
        assert be_body["status"] == "optimal", be_body
        assert be_body["feasible"] is True
        assert abs(be_body["objective_value"]) < 1e-6

        # Message accuracy: a feasible solution failing only gap verification must NOT claim constraint violation.
        import time
        from types import SimpleNamespace
        from app import quant_optimize as qo

        assert qo._gap_within_tolerance(1e-3, 0.0, primal_obj=0.0, dual_bound=-1e-7, obj_scale=1.0) is True
        assert qo._gap_within_tolerance(1e-3, 0.0, primal_obj=250.0, dual_bound=50.0, obj_scale=250.0) is False
        gap_status, gap_sol, _, gap_msg = qo._resolve_milp_solution(
            mapped_status="optimal",
            res=SimpleNamespace(mip_dual_bound=50.0, mip_gap=0.0),
            raw_sol=np.array([1.0, 0.0], dtype=np.float64),
            c=np.array([100.0, 0.0], dtype=np.float64),
            integ=np.array([1, 1], dtype=np.int64),
            lb=np.array([0.0, 0.0], dtype=np.float64),
            ub=np.array([1.0, 1.0], dtype=np.float64),
            a_ub=None,
            b_ub=None,
            a_eq=None,
            b_eq=None,
            mip_rel_gap=0.0,
            deadline=time.monotonic() + 5.0,
            message="mocked",
        )
        assert gap_status == "error"
        assert gap_sol is not None
        assert "violated constraints" not in gap_msg.lower()
        assert "optimality gap" in gap_msg.lower()

    def test_cycle14_f3_disjunctive_big_m_5e8_and_1e9(self) -> None:
        # Cycle 13 F-3 repro: rounding y from 0.99999997 to 1 violates row 1 by 32 units.
        # True optimum is -36 at [36, 0, 0].
        for big_m in (5e8, 1e9):
            res = client.post(
                "/quant/optimize",
                json={
                    "sense": "minimize",
                    "objective": [-1.0, -12.0, 3.0],
                    "bounds": [[0.0, None], [0.0, 1.0], [0.0, None]],
                    "integrality": ["continuous", "binary", "continuous"],
                    "A_ub": [[-1.0, -big_m, 0.0], [1.0, big_m, 0.0], [1.0, 0.0, -1.0]],
                    "b_ub": [-12.0, big_m + 4.0, 36.0],
                },
            )
            assert res.status_code == 200, res.text
            body = res.json()
            assert body["status"] == "optimal", f"M={big_m}, body={body}"
            assert body["feasible"] is True
            assert abs(body["objective_value"] - (-36.0)) < 1e-6, f"M={big_m}, body={body}"
            assert np.allclose(body["solution"], [36.0, 0.0, 0.0], atol=1e-6)
            for slack in body["constraint_slacks"]["ub_slacks"]:
                assert slack >= -1e-6, f"M={big_m}, slack={slack}"

    def test_cycle15_f1_big_m_child_infeasibility_repro_and_fuzz(self) -> None:
        # Cycle 14 F-1 repro: HiGHS presolve falsely declares y3=0 child infeasible at M >= 1e7.
        # True optimum is 23.30351859 at [9, 0, 0, 0, 1, 0, 0, 0], never 400.3617.
        obj = [2.4781687325468367, 12.0, 2.843080349868, 0.030140121283700028, 1.0, 400.0, 20.0, 400.0]
        for big_m in (1e6, 1e7, 1e8):
            res = client.post(
                "/quant/optimize",
                json={
                    "sense": "minimize",
                    "objective": obj,
                    "integrality": ["integer"] * 8,
                    "bounds": [[0.0, None]] * 4 + [[0.0, 1.0]] * 4,
                    "A_ub": [
                        [1.0, 0.0, 0.0, 0.0, -big_m, 0.0, 0.0, 0.0],
                        [0.0, 1.0, 0.0, 0.0, 0.0, -big_m, 0.0, 0.0],
                        [0.0, 0.0, 1.0, 0.0, 0.0, 0.0, -big_m, 0.0],
                        [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, -big_m],
                        [0.0, 0.0, 0.0, -1.0, 0.0, 0.0, 0.0, 12.0],
                        [-1.0, -1.0, -1.0, -1.0, 0.0, 0.0, 0.0, 0.0],
                    ],
                    "b_ub": [0.0, 0.0, 0.0, 0.0, 0.0, -9.0],
                },
            )
            assert res.status_code == 200, res.text
            body = res.json()
            assert body["status"] == "optimal", f"M={big_m}, body={body}"
            assert body["feasible"] is True
            assert abs(body["objective_value"] - 23.30351859292153) < 1e-6, f"M={big_m}, body={body}"
            assert body["solution"] == [9.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0]
            assert body["mip_gap"] == 0.0
            for slack in body["constraint_slacks"]["ub_slacks"]:
                assert slack >= -1e-6

        def brute_force_fixed_charge_min(
            var_costs: list[float], fixed_costs: list[float], min_lots: list[int], demand: int
        ) -> float:
            n = len(var_costs)
            best = float("inf")
            for mask in range(1, 1 << n):
                open_idx = [i for i in range(n) if (mask >> i) & 1]
                fc = sum(fixed_costs[i] for i in open_idx)
                base_qty = sum(min_lots[i] for i in open_idx)
                rem = max(0, demand - base_qty)
                best_var = min(var_costs[i] for i in open_idx)
                base_cost = sum(var_costs[i] * min_lots[i] for i in open_idx)
                best = min(best, fc + base_cost + rem * best_var)
            return best

        # Seeded fixed-charge minimization fuzz (minimum-lot rows, demand >= D, M up to 1e8).
        rng = np.random.default_rng(15001)
        m_values = (1e3, 1e5, 1e6, 1e7, 1e8)
        for _ in range(120):
            n = int(rng.integers(2, 5))
            big_m = float(m_values[int(rng.integers(0, len(m_values)))])
            var_costs = np.round(rng.uniform(0.02, 20.0, size=n), 4).tolist()
            fixed_costs = [float(rng.choice([1.0, 5.0, 20.0, 100.0, 400.0])) for _ in range(n)]
            min_lots = [int(rng.choice([0, 0, 2, 5, 12])) for _ in range(n)]
            demand = int(rng.integers(1, 45))
            true_opt = brute_force_fixed_charge_min(var_costs, fixed_costs, min_lots, demand)

            a_ub = []
            b_ub = []
            for i in range(n):
                row = [0.0] * (2 * n)
                row[i] = 1.0
                row[n + i] = -big_m
                a_ub.append(row)
                b_ub.append(0.0)
            for i in range(n):
                if min_lots[i] > 0:
                    row = [0.0] * (2 * n)
                    row[i] = -1.0
                    row[n + i] = float(min_lots[i])
                    a_ub.append(row)
                    b_ub.append(0.0)
            a_ub.append([-1.0] * n + [0.0] * n)
            b_ub.append(-float(demand))

            s_res = client.post(
                "/quant/optimize",
                json={
                    "sense": "minimize",
                    "objective": var_costs + fixed_costs,
                    "integrality": ["integer"] * (2 * n),
                    "bounds": [[0.0, None]] * n + [[0.0, 1.0]] * n,
                    "A_ub": a_ub,
                    "b_ub": b_ub,
                    "time_limit": 5.0,
                },
            )
            assert s_res.status_code == 200, s_res.text
            s_body = s_res.json()
            assert s_body["status"] == "optimal", f"M={big_m}, body={s_body}"
            assert s_body["feasible"] is True
            assert abs(s_body["objective_value"] - true_opt) <= 1e-5 * max(1.0, abs(true_opt)), (
                f"M={big_m}, got={s_body['objective_value']}, true={true_opt}, sol={s_body['solution']}"
            )
            for slack in s_body["constraint_slacks"]["ub_slacks"]:
                assert slack >= -1e-5

    def test_cycle15_f1_child_confirmation_statuses(self, monkeypatch) -> None:
        import time
        from types import SimpleNamespace
        from app import quant_optimize as qo

        # Always report child status=2 with presolve=True so confirmation path runs.
        monkeypatch.setattr(
            qo,
            "milp",
            lambda *args, **kwargs: SimpleNamespace(
                status=2, success=False, x=None, fun=None, mip_dual_bound=None, mip_gap=None, message="pre infeas"
            ),
        )
        c_vec = np.array([1.0, 10.0], dtype=np.float64)
        integ = np.array([1, 1], dtype=np.int64)
        lb = np.array([0.0, 0.0], dtype=np.float64)
        ub = np.array([1.0, 1.0], dtype=np.float64)
        root_res = SimpleNamespace(status=0, success=True, mip_dual_bound=0.0, mip_gap=0.0)
        raw_frac = np.array([0.5, 0.0], dtype=np.float64)
        a_eq = np.array([[1.0, 1.0]], dtype=np.float64)
        b_eq = np.array([1.0], dtype=np.float64)

        # Case 1: presolve=False confirms status=2 -> pruned cleanly -> infeasible.
        monkeypatch.setattr(
            qo,
            "_run_milp_presolve_disabled",
            lambda **kwargs: SimpleNamespace(
                status=2, success=False, x=None, fun=None, mip_dual_bound=None, mip_gap=None, message="confirmed infeas"
            ),
        )
        st1, sol1, _, _ = qo._resolve_milp_solution(
            "optimal", root_res, raw_frac, c_vec, integ, lb, ub, None, None, a_eq, b_eq, 0.0, time.monotonic() + 5.0, ""
        )
        assert st1 == "infeasible"
        assert sol1 is None

        # Case 2: presolve=False times out (status=1) -> iteration_limit with verified incumbent.
        monkeypatch.setattr(
            qo,
            "_run_milp_presolve_disabled",
            lambda **kwargs: SimpleNamespace(
                status=1, success=False, x=None, fun=None, mip_dual_bound=None, mip_gap=None, message="timeout"
            ),
        )
        st2, sol2, gap2, _ = qo._resolve_milp_solution(
            "optimal",
            SimpleNamespace(status=0, success=True, mip_dual_bound=0.0, mip_gap=0.0),
            np.array([0.4, 0.6], dtype=np.float64),
            c_vec,
            integ,
            lb,
            ub,
            None,
            None,
            a_eq,
            b_eq,
            0.0,
            time.monotonic() + 5.0,
            "",
        )
        assert st2 == "iteration_limit"
        assert sol2 is not None
        assert gap2 is not None

        # Case 3: presolve=False errors (status=4) -> never claims 'optimal'.
        monkeypatch.setattr(
            qo,
            "_run_milp_presolve_disabled",
            lambda **kwargs: SimpleNamespace(
                status=4, success=False, x=None, fun=None, mip_dual_bound=None, mip_gap=None, message="solver error"
            ),
        )
        st3, _, _, _ = qo._resolve_milp_solution(
            "optimal",
            SimpleNamespace(status=0, success=True, mip_dual_bound=0.0, mip_gap=0.0),
            np.array([0.4, 0.6], dtype=np.float64),
            c_vec,
            integ,
            lb,
            ub,
            None,
            None,
            a_eq,
            b_eq,
            0.0,
            time.monotonic() + 5.0,
            "",
        )
        assert st3 == "error"

    def test_cycle15_f2_presolve_disabled_hang_enforces_hard_timeout(self, monkeypatch) -> None:
        import time
        from app import quant_optimize as qo

        # Cycle 14 F-2 repro: on some HiGHS builds (e.g. ARM64), presolve=False hangs
        # indefinitely and ignores time_limit; on others (e.g. x86_64), HiGHS solves it
        # optimally. Either way it must terminate near time_limit=2.0 with feasible=True
        # and objective 528934.56.
        f2_payload = {
            "sense": "minimize",
            "objective": [1.06, 16.0, 20.0, 0.01],
            "time_limit": 2.0,
            "integrality": ["integer", "integer", "binary", "binary"],
            "bounds": [[0.0, None], [0.0, None], [0.0, 1.0], [0.0, 1.0]],
            "A_ub": [
                [1.0, 0.0, -1e10, 0.0],
                [0.0, 1.0, 0.0, -1e10],
                [0.0, -1.0, 0.0, 3.0],
                [-1.0, -1.0, 0.0, 0.0],
            ],
            "b_ub": [0.0, 0.0, 0.0, -498976.0],
        }
        t0 = time.monotonic()
        res = client.post("/quant/optimize", json=f2_payload)
        elapsed = time.monotonic() - t0
        assert res.status_code == 200, res.text
        assert elapsed < 3.5, f"presolve=False cross-check hung for {elapsed:.2f}s (time_limit=2.0)"
        body = res.json()
        assert body["status"] in ("iteration_limit", "optimal"), body
        assert body["feasible"] is True
        assert abs(body["objective_value"] - 528934.56) < 1e-6
        assert np.allclose(body["solution"], [498976.0, 0.0, 1.0, 0.0], atol=1e-6)

        # Deterministically simulate a HiGHS presolve=False C++ hang across all platforms
        # and verify hard wall-clock termination returns iteration_limit with the presolved
        # feasible incumbent, kills the hung worker, and lets the pool recover cleanly.
        assert "            res = milp(" in qo._NOPRE_WORKER_SOURCE
        hung_source = qo._NOPRE_WORKER_SOURCE.replace(
            "            res = milp(",
            "            import time as _t; _t.sleep(30.0)\n            res = milp(",
            1,
        )
        qo._shutdown_nopre_workers()
        try:
            with monkeypatch.context() as mp:
                mp.setattr(qo, "_NOPRE_WORKER_SOURCE", hung_source)
                t_hung = time.monotonic()
                res_hung = client.post("/quant/optimize", json={**f2_payload, "time_limit": 1.0})
                elapsed_hung = time.monotonic() - t_hung
            assert res_hung.status_code == 200, res_hung.text
            assert elapsed_hung < 2.5, f"simulated presolve=False hang ran for {elapsed_hung:.2f}s (time_limit=1.0)"
            body_hung = res_hung.json()
            assert body_hung["status"] == "iteration_limit", body_hung
            assert body_hung["feasible"] is True
            assert abs(body_hung["objective_value"] - 528934.56) < 1e-6
            assert np.allclose(body_hung["solution"], [498976.0, 0.0, 1.0, 0.0], atol=1e-6)
        finally:
            qo._shutdown_nopre_workers()

        # Verify worker pool recovers cleanly immediately after killing a hung worker.
        follow_up = client.post(
            "/quant/optimize",
            json={
                "sense": "maximize",
                "objective": [5.0, -20.0],
                "bounds": [[0.0, None], [0.0, 1.0]],
                "integrality": ["continuous", "binary"],
                "A_ub": [[1.0, -1e8], [1.0, 0.0]],
                "b_ub": [0.0, 20.0],
            },
        )
        assert follow_up.status_code == 200, follow_up.text
        fb = follow_up.json()
        assert fb["status"] == "optimal"
        assert abs(fb["objective_value"] - 80.0) < 1e-6

    def test_cycle16_f1_unbounded_big_m_repro_fuzz_and_infeasible(self, monkeypatch) -> None:
        # Cycle 15 F-1 repro: HiGHS presolve falsely declares feasible unbounded big-M MILP infeasible at M >= 1e7.
        for big_m in (1e6, 1e7, 1e8):
            res = client.post(
                "/quant/optimize",
                json={
                    "sense": "minimize",
                    "objective": [6.7859, 9.7942, 400.0, 400.0, -1.0],
                    "integrality": ["integer", "integer", "integer", "integer", "continuous"],
                    "bounds": [[0.0, None], [0.0, None], [0.0, 1.0], [0.0, 1.0], [0.0, None]],
                    "A_ub": [
                        [1.0, 0.0, -big_m, 0.0, 0.0],
                        [-1.0, 0.0, 5.0, 0.0, 0.0],
                        [0.0, 1.0, 0.0, -big_m, 0.0],
                        [0.0, -1.0, 0.0, 2.0, 0.0],
                        [-1.0, -1.0, 0.0, 0.0, 0.0],
                    ],
                    "b_ub": [0.0, 0.0, 0.0, 0.0, -6.0],
                },
            )
            assert res.status_code == 200, res.text
            body = res.json()
            assert body["status"] == "unbounded", f"M={big_m}, body={body}"

        # Capping x4 at 10 confirms [6, 0, 1, 0, 10] is feasible and optimal.
        capped = client.post(
            "/quant/optimize",
            json={
                "sense": "minimize",
                "objective": [6.7859, 9.7942, 400.0, 400.0, -1.0],
                "integrality": ["integer", "integer", "integer", "integer", "continuous"],
                "bounds": [[0.0, None], [0.0, None], [0.0, 1.0], [0.0, 1.0], [0.0, 10.0]],
                "A_ub": [
                    [1.0, 0.0, -1e7, 0.0, 0.0],
                    [-1.0, 0.0, 5.0, 0.0, 0.0],
                    [0.0, 1.0, 0.0, -1e7, 0.0],
                    [0.0, -1.0, 0.0, 2.0, 0.0],
                    [-1.0, -1.0, 0.0, 0.0, 0.0],
                ],
                "b_ub": [0.0, 0.0, 0.0, 0.0, -6.0],
            },
        )
        assert capped.status_code == 200, capped.text
        capped_body = capped.json()
        assert capped_body["status"] == "optimal", capped_body
        assert np.allclose(capped_body["solution"], [6.0, 0.0, 1.0, 0.0, 10.0], atol=1e-6)

        # Seeded fuzz of feasible-and-unbounded big-M MILPs (M in [1e6, 1e9]).
        rng = np.random.default_rng(16001)
        m_values = (1e6, 1e7, 1e8, 1e9)
        for _ in range(120):
            n = int(rng.integers(2, 5))
            big_m = float(m_values[int(rng.integers(0, len(m_values)))])
            var_costs = np.round(rng.uniform(0.05, 20.0, size=n), 4).tolist()
            fixed_costs = [float(rng.choice([10.0, 50.0, 200.0, 400.0])) for _ in range(n)]
            min_lots = [int(rng.choice([2, 3, 5, 8])) for _ in range(n)]
            demand = int(rng.integers(1, sum(min_lots) + 1))

            a_ub = []
            b_ub = []
            for i in range(n):
                up_row = [0.0] * (2 * n + 1)
                up_row[i] = 1.0
                up_row[n + i] = -big_m
                a_ub.append(up_row)
                b_ub.append(0.0)

                lo_row = [0.0] * (2 * n + 1)
                lo_row[i] = -1.0
                lo_row[n + i] = float(min_lots[i])
                a_ub.append(lo_row)
                b_ub.append(0.0)
            a_ub.append([-1.0] * n + [0.0] * n + [0.0])
            b_ub.append(-float(demand))

            s_res = client.post(
                "/quant/optimize",
                json={
                    "sense": "minimize",
                    "objective": var_costs + fixed_costs + [-1.0],
                    "integrality": ["integer"] * (2 * n) + ["continuous"],
                    "bounds": [[0.0, None]] * n + [[0.0, 1.0]] * n + [[0.0, None]],
                    "A_ub": a_ub,
                    "b_ub": b_ub,
                    "time_limit": 5.0,
                },
            )
            assert s_res.status_code == 200, s_res.text
            s_body = s_res.json()
            assert s_body["status"] == "unbounded", f"M={big_m}, n={n}, body={s_body}"

        # Truly infeasible MILP with an unbounded LP relaxation must still return 'infeasible'.
        infeas_res = client.post(
            "/quant/optimize",
            json={
                "sense": "minimize",
                "objective": [1.0, -1.0],
                "integrality": ["integer", "continuous"],
                "bounds": [[0.0, 1.0], [0.0, None]],
                "A_eq": [[2.0, 0.0]],
                "b_eq": [1.0],
            },
        )
        assert infeas_res.status_code == 200, infeas_res.text
        infeas_body = infeas_res.json()
        assert infeas_body["status"] == "infeasible", infeas_body
        assert infeas_body["feasible"] is False

        # Verify every status mapping when presolved zero-objective check returns 2/4 in unbounded branch.
        import time
        from types import SimpleNamespace
        from app import quant_optimize as qo

        monkeypatch.setattr(
            qo,
            "milp",
            lambda *args, **kwargs: SimpleNamespace(
                status=2, success=False, x=None, fun=None, mip_dual_bound=None, mip_gap=None, message="pre infeas"
            ),
        )
        c_vec = np.array([1.0, -1.0], dtype=np.float64)
        integ = np.array([1, 0], dtype=np.int64)
        lb = np.array([0.0, 0.0], dtype=np.float64)
        ub = np.array([1.0, np.inf], dtype=np.float64)
        a_eq = np.array([[2.0, 0.0]], dtype=np.float64)
        b_eq = np.array([1.0], dtype=np.float64)

        for nopre_status, expected in (
            (0, "unbounded"),
            (2, "infeasible"),
            (1, "iteration_limit"),
            (4, "error"),
        ):
            monkeypatch.setattr(
                qo,
                "_run_milp_presolve_disabled",
                lambda status=nopre_status, **kwargs: SimpleNamespace(
                    status=status,
                    success=(status == 0),
                    x=None,
                    fun=None,
                    mip_dual_bound=None,
                    mip_gap=None,
                    message=f"nopre status {status}",
                ),
            )
            got_status, got_res, _ = qo._solve_milp_with_disambiguation(
                c_vec, integ, lb, ub, None, None, a_eq, b_eq, 0.0, time.monotonic() + 5.0
            )
            assert got_status == expected, f"nopre_status={nopre_status}: got={got_status}, expected={expected}"
            assert got_res is None

    def test_cycle16_f2_worker_self_terminates_after_parent_sigkill(self) -> None:
        import os
        import signal
        import subprocess
        import sys
        import time
        from pathlib import Path
        import pytest
        from app import quant_optimize as qo

        if os.name != "posix":
            pytest.skip("POSIX SIGALRM self-termination test")

        # Verify _shutdown_nopre_workers terminates in-use workers as well as pooled ones.
        class _DummyProc:
            def __init__(self) -> None:
                self.killed = False
                self.waited = False
                self.stdin = None
                self.stdout = None

            def poll(self):
                return 0 if self.killed else None

            def kill(self) -> None:
                self.killed = True

            def wait(self, timeout=None) -> int:
                self.waited = True
                return 0

        dummy_active = qo._NopreWorker(_DummyProc())  # type: ignore[arg-type]
        dummy_pooled = qo._NopreWorker(_DummyProc())  # type: ignore[arg-type]
        with qo._NOPRE_POOL_LOCK:
            qo._NOPRE_ACTIVE_WORKERS.add(dummy_active)
            qo._NOPRE_WORKER_POOL.append(dummy_pooled)
        qo._shutdown_nopre_workers()
        assert dummy_active.proc.killed is True  # type: ignore[attr-defined]
        assert dummy_pooled.proc.killed is True  # type: ignore[attr-defined]

        # Spawn a parent process running the hanging Cycle 14 F-2 model, SIGKILL it,
        # and verify the worker PID self-terminates via SIGALRM within limit + grace.
        time_limit = 2.0
        python_root = str(Path(__file__).resolve().parents[1])
        parent_script = f"""
import subprocess, sys
import numpy as np
sys.path.insert(0, {python_root!r})
from app import quant_optimize as qo

assert "            res = milp(" in qo._NOPRE_WORKER_SOURCE
qo._NOPRE_WORKER_SOURCE = qo._NOPRE_WORKER_SOURCE.replace(
    "            res = milp(",
    "            import time as _t; _t.sleep(60.0)\\n            res = milp(",
    1,
)

orig_popen = subprocess.Popen
def tracking_popen(*args, **kwargs):
    proc = orig_popen(*args, **kwargs)
    print(f"WORKER_PID={{proc.pid}}", flush=True)
    return proc
subprocess.Popen = tracking_popen

a_ub = np.array([
    [1.0, 0.0, -1e10, 0.0],
    [0.0, 1.0, 0.0, -1e10],
    [0.0, -1.0, 0.0, 3.0],
    [-1.0, -1.0, 0.0, 0.0],
], dtype=np.float64)
b_ub = np.array([0.0, 0.0, 0.0, -498976.0], dtype=np.float64)
integ = np.array([1, 1, 1, 1], dtype=np.int64)
plb, pub = qo._propagate_bounds(
    np.array([0.0, 0.0, 0.0, 0.0], dtype=np.float64),
    np.array([np.inf, np.inf, 1.0, 1.0], dtype=np.float64),
    integ,
    a_ub,
    b_ub,
    None,
    None,
)
qo._run_milp_presolve_disabled(
    c=np.array([1.06, 16.0, 20.0, 0.01], dtype=np.float64),
    integ=integ,
    lb=plb,
    ub=pub,
    a_ub=a_ub,
    b_ub=b_ub,
    a_eq=None,
    b_eq=None,
    timeout={time_limit!r},
    mip_rel_gap=0.0,
)
"""
        parent = subprocess.Popen(
            [sys.executable, "-c", parent_script],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
        )
        worker_pid = None
        try:
            assert parent.stdout is not None
            line = parent.stdout.readline().strip()
            assert line.startswith("WORKER_PID="), f"unexpected parent output: {line!r}"
            worker_pid = int(line.split("=", 1)[1])

            # Wait briefly so the worker has received the request and entered HiGHS.
            time.sleep(0.5)
            os.kill(worker_pid, 0)  # still alive before SIGKILL

            t_kill = time.monotonic()
            parent.kill()
            parent.wait(timeout=5.0)

            deadline = t_kill + time_limit + qo.WORKER_ALARM_GRACE_SECONDS + 3.0
            worker_gone = False
            while time.monotonic() < deadline:
                try:
                    os.kill(worker_pid, 0)
                except ProcessLookupError:
                    worker_gone = True
                    break
                time.sleep(0.1)
            assert worker_gone, (
                f"Worker PID {worker_pid} outlived SIGKILLed parent beyond "
                f"{time_limit + qo.WORKER_ALARM_GRACE_SECONDS + 3.0:.1f}s"
            )
        finally:
            if parent.poll() is None:
                parent.kill()
                parent.wait(timeout=5.0)
            if worker_pid is not None:
                try:
                    os.kill(worker_pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass

    def test_cycle17_f1_unconfirmed_presolve_never_reports_infeasible_and_large_time_limits_work(
        self, monkeypatch
    ) -> None:
        import errno
        import os
        import subprocess
        import sys
        import threading
        import time
        from types import SimpleNamespace
        from app import quant_optimize as qo

        big_m_payload = {
            "sense": "minimize",
            "objective": [6.7859, 9.7942, 400.0, 400.0],
            "integrality": ["integer", "integer", "integer", "integer"],
            "bounds": [[0.0, None], [0.0, None], [0.0, 1.0], [0.0, 1.0]],
            "A_ub": [
                [1.0, 0.0, -1e7, 0.0],
                [-1.0, 0.0, 5.0, 0.0],
                [0.0, 1.0, 0.0, -1e7],
                [0.0, -1.0, 0.0, 2.0],
                [-1.0, -1.0, 0.0, 0.0],
            ],
            "b_ub": [0.0, 0.0, 0.0, 0.0, -6.0],
        }

        # (a) Large finite time limits must solve cleanly to optimal 440.7154.
        for time_limit in (3e9, 9007199254740991):
            res = client.post("/quant/optimize", json={**big_m_payload, "time_limit": time_limit})
            assert res.status_code == 200, f"time_limit={time_limit}: {res.text}"
            body = res.json()
            assert body["status"] == "optimal", f"time_limit={time_limit}: {body}"
            assert body["feasible"] is True
            assert abs(body["objective_value"] - 440.7154) < 1e-6
            assert np.allclose(body["solution"], [6.0, 0.0, 1.0, 0.0], atol=1e-6)

        # (b) Worker spawn failure (EAGAIN) must return 'error', never 'infeasible'.
        qo._shutdown_nopre_workers()

        def fail_spawn(*args, **kwargs):
            raise OSError(errno.EAGAIN, "Resource temporarily unavailable")

        with monkeypatch.context() as mp:
            mp.setattr(subprocess, "Popen", fail_spawn)
            res = client.post("/quant/optimize", json=big_m_payload)
            assert res.status_code == 200, res.text
            body = res.json()
            assert body["status"] == "error", body
            assert body["feasible"] is False
            assert body["solution"] is None
            assert "confirmation failed" in body["message"].lower()

        # (c) Worker dying before replying must return 'error', never 'infeasible'.
        qo._shutdown_nopre_workers()
        orig_popen = subprocess.Popen

        def dying_worker_popen(*args, **kwargs):
            return orig_popen(
                [sys.executable, "-c", "import os; os._exit(137)"],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                bufsize=0,
            )

        with monkeypatch.context() as mp:
            mp.setattr(subprocess, "Popen", dying_worker_popen)
            res = client.post("/quant/optimize", json=big_m_payload)
            assert res.status_code == 200, res.text
            body = res.json()
            assert body["status"] == "error", body
            assert body["feasible"] is False
            assert body["solution"] is None
            assert "confirmation failed" in body["message"].lower()

        # (d) LP path: unconfirmed status=2 with zero-objective status=4 must return 'error'.
        lp_calls = [0]

        def fake_linprog(*args, **kwargs):
            lp_calls[0] += 1
            if lp_calls[0] == 1:
                return SimpleNamespace(
                    status=2, success=False, x=None, fun=None, message="presolve infeasible"
                )
            return SimpleNamespace(
                status=4, success=False, x=None, fun=None, message="feasibility check failed"
            )

        with monkeypatch.context() as mp:
            mp.setattr(qo, "linprog", fake_linprog)
            lp_status, lp_res, lp_msg = qo._solve_lp_with_disambiguation(
                np.array([1.0], dtype=np.float64),
                None,
                None,
                None,
                None,
                np.array([0.0], dtype=np.float64),
                np.array([1.0], dtype=np.float64),
                time.monotonic() + 5.0,
            )
            assert lp_status == "error"
            assert lp_res is None
            assert "confirmation failed" in lp_msg.lower()

        # (e) Chunked select loop waits across multiple intervals until hard_deadline.
        if os.name == "posix":
            r_fd, w_fd = os.pipe()
            try:
                os.set_blocking(r_fd, False)
                payload = b"ok12"

                def delayed_write() -> None:
                    time.sleep(0.14)
                    os.write(w_fd, payload)

                writer = threading.Thread(target=delayed_write)
                writer.start()
                with monkeypatch.context() as mp:
                    mp.setattr(qo, "MAX_SELECT_TIMEOUT_SECONDS", 0.04)
                    got = qo._read_exact_with_deadline(r_fd, len(payload), time.monotonic() + 1.0)
                writer.join(timeout=2.0)
                assert got == payload
            finally:
                os.close(r_fd)
                os.close(w_fd)

    def test_cycle18_f1_bounded_big_m_repros_and_bruteforce_sweep(self, monkeypatch) -> None:
        import time
        from types import SimpleNamespace
        from app import quant_optimize as qo

        # Helper checks: single nonzero and sub-threshold ratios return False; large ratios
        # in either A_ub or A_eq (or large coefficient vs small nonzero RHS) return True.
        assert qo._row_has_large_coeff_ratio(np.array([1e9, 0.0, 0.0])) is False
        assert qo._row_has_large_coeff_ratio(np.array([1e4, -1e4, 1.0])) is False
        assert qo._row_has_large_coeff_ratio(np.array([1e5, -1e5, 1.0])) is True
        assert qo._row_has_large_coeff_ratio(np.array([1e6, -1e6]), rhs=-1.0) is True
        assert qo._row_has_large_coeff_ratio(np.array([1e6, -1e6]), rhs=0.0) is False
        assert qo._has_large_coeff_ratio_risk(np.array([[1e7, -1e7, 1.0]]), None) is True
        assert qo._has_large_coeff_ratio_risk(None, np.array([[1e7, -1e7, 1.0]])) is True
        assert qo._has_large_coeff_ratio_risk(
            np.array([[1e8, -1e8]]), None, np.array([-2.0]), None
        ) is True
        assert qo._has_large_coeff_ratio_risk(np.array([[10.0, -5.0, 1.0]]), None) is False

        # (a) Minimal reproduction from Cycle 17 F-1: both integer and continuous 3rd variable.
        for third_kind in ("integer", "continuous"):
            res = client.post(
                "/quant/optimize",
                json={
                    "sense": "maximize",
                    "objective": [-3.0, -4.0, 12.0],
                    "integrality": ["binary", "binary", third_kind],
                    "bounds": [[0.0, 1.0], [0.0, 1.0], [0.0, 5.0]],
                    "A_ub": [[1e7, -1e7, 1.0]],
                    "b_ub": [0.0],
                },
            )
            assert res.status_code == 200, f"third_kind={third_kind}: {res.text}"
            body = res.json()
            assert body["status"] == "optimal", f"third_kind={third_kind}: {body}"
            assert body["feasible"] is True
            assert abs(body["objective_value"] - 56.0) < 1e-6, body
            assert np.allclose(body["solution"], [0.0, 1.0, 5.0], atol=1e-6), body
            assert body["mip_gap"] is not None and body["mip_gap"] <= 1e-9, body
            for slack in body["constraint_slacks"]["ub_slacks"]:
                assert slack >= -1e-6

        # (b) Multi-row bounded big-M reproduction: expected 30.8038 at [0, 1, 3].
        res_multi = client.post(
            "/quant/optimize",
            json={
                "sense": "maximize",
                "objective": [-4.8198, -1.0475, 10.6171],
                "integrality": ["integer", "integer", "integer"],
                "bounds": [[0.0, 4.0], [0.0, 4.0], [0.0, 3.0]],
                "A_ub": [[7e7, -8e7, 8.0], [2.0, 4.0, 0.0], [-7.0, -5.0, -5.0]],
                "b_ub": [3.0, 30.0, 1.0],
            },
        )
        assert res_multi.status_code == 200, res_multi.text
        multi_body = res_multi.json()
        assert multi_body["status"] == "optimal", multi_body
        assert multi_body["feasible"] is True
        assert abs(multi_body["objective_value"] - 30.8038) < 1e-6, multi_body
        assert np.allclose(multi_body["solution"], [0.0, 1.0, 3.0], atol=1e-6), multi_body
        assert multi_body["mip_gap"] is not None and multi_body["mip_gap"] <= 1e-9, multi_body
        for slack in multi_body["constraint_slacks"]["ub_slacks"]:
            assert slack >= -1e-6

        # (c) Child nodes inside _resolve_milp_solution also cross-check bounded big-M rows.
        c_vec = np.array([3.0, 4.0, -12.0], dtype=np.float64)
        integ = np.array([1, 1, 1], dtype=np.int64)
        lb = np.array([0.0, 0.0, 0.0], dtype=np.float64)
        ub = np.array([1.0, 1.0, 5.0], dtype=np.float64)
        a_ub = np.array([[1e7, -1e7, 1.0]], dtype=np.float64)
        b_ub = np.array([0.0], dtype=np.float64)
        # Fractional root forces branching on x1 (lb=0 -> ub=0 left child, lb=1 right child).
        root_raw = np.array([0.0, 0.5, 5.0], dtype=np.float64)
        root_res = SimpleNamespace(
            status=0,
            success=True,
            x=root_raw,
            fun=-58.0,
            mip_dual_bound=-58.0,
            mip_gap=0.0,
            message="fractional root",
        )
        nopre_calls = [0]

        def fake_child_milp(*args, **kwargs):
            opts = kwargs.get("options", {})
            bounds = kwargs["bounds"]
            child_lb = np.asarray(bounds.lb, dtype=np.float64)
            child_ub = np.asarray(bounds.ub, dtype=np.float64)
            if opts.get("presolve") is False:
                nopre_calls[0] += 1
                if child_lb[1] >= 1.0:
                    return SimpleNamespace(
                        status=0,
                        success=True,
                        x=np.array([0.0, 1.0, 5.0], dtype=np.float64),
                        fun=-56.0,
                        mip_dual_bound=-56.0,
                        mip_gap=0.0,
                        message="nopre right child optimal",
                    )
                return SimpleNamespace(
                    status=0,
                    success=True,
                    x=np.array([0.0, 0.0, 0.0], dtype=np.float64),
                    fun=0.0,
                    mip_dual_bound=0.0,
                    mip_gap=0.0,
                    message="nopre left child optimal",
                )
            # Presolve=True wrongly fixes every child at [0, 0, 0].
            return SimpleNamespace(
                status=0,
                success=True,
                x=np.array([0.0, float(child_lb[1]), 0.0], dtype=np.float64),
                fun=4.0 * float(child_lb[1]),
                mip_dual_bound=4.0 * float(child_lb[1]),
                mip_gap=0.0,
                message="presolve wrong zero",
            )

        with monkeypatch.context() as mp:
            mp.setattr(qo, "milp", fake_child_milp)
            c_status, c_sol, c_gap, _ = qo._resolve_milp_solution(
                "optimal",
                root_res,
                root_raw,
                c_vec,
                integ,
                lb,
                ub,
                a_ub,
                b_ub,
                None,
                None,
                0.0,
                time.monotonic() + 5.0,
                "root",
            )
            assert nopre_calls[0] >= 2
            assert c_status == "optimal"
            assert c_sol is not None and np.allclose(c_sol, [0.0, 1.0, 5.0], atol=1e-6)
            assert c_gap is not None and c_gap <= 1e-9

        # (d) Seeded brute-force sweep over bounded M*x0 - M*x1 + x2 <= 0 for M in {1e6, 1e7, 1e8}.
        rng = np.random.default_rng(18001)
        for big_m in (1e6, 1e7, 1e8):
            for idx in range(30):
                coeffs = np.round(rng.uniform(-10.0, 15.0, size=3), 4)
                ubs = rng.integers(1, 10, size=3)
                k3 = "continuous" if idx % 3 == 0 else "integer"

                true_opt = -np.inf
                for x0 in range(int(ubs[0]) + 1):
                    for x1 in range(int(ubs[1]) + 1):
                        if k3 == "integer":
                            max_x2 = min(int(ubs[2]), int(np.floor(big_m * (x1 - x0))))
                            if max_x2 < 0:
                                continue
                            x2_val = float(max_x2 if coeffs[2] >= 0.0 else 0)
                        else:
                            max_x2_f = min(float(ubs[2]), big_m * (x1 - x0))
                            if max_x2_f < 0.0:
                                continue
                            x2_val = max_x2_f if coeffs[2] >= 0.0 else 0.0
                        val = float(coeffs[0] * x0 + coeffs[1] * x1 + coeffs[2] * x2_val)
                        if val > true_opt:
                            true_opt = val

                res_f = client.post(
                    "/quant/optimize",
                    json={
                        "sense": "maximize",
                        "objective": coeffs.tolist(),
                        "integrality": ["integer", "integer", k3],
                        "bounds": [
                            [0.0, float(ubs[0])],
                            [0.0, float(ubs[1])],
                            [0.0, float(ubs[2])],
                        ],
                        "A_ub": [[big_m, -big_m, 1.0]],
                        "b_ub": [0.0],
                    },
                )
                assert res_f.status_code == 200, res_f.text
                body_f = res_f.json()
                assert body_f["status"] == "optimal", (
                    f"M={big_m}, coeffs={coeffs}, ubs={ubs}, k3={k3}, body={body_f}"
                )
                assert body_f["feasible"] is True
                assert abs(body_f["objective_value"] - true_opt) <= 1e-5 * max(1.0, abs(true_opt)), (
                    f"M={big_m}, coeffs={coeffs}, ubs={ubs}, k3={k3}: "
                    f"got={body_f['objective_value']}, true={true_opt}, sol={body_f['solution']}"
                )
                assert body_f["mip_gap"] is not None and body_f["mip_gap"] <= 1e-6
                for slack in body_f["constraint_slacks"]["ub_slacks"]:
                    assert slack >= -1e-6

        # (e) Large-coefficient small-RHS row (1e8*x0 - 1e8*x1 <= -2) also triggers cross-check.
        res_rhs = client.post(
            "/quant/optimize",
            json={
                "sense": "maximize",
                "objective": [6.4873, -0.8856],
                "integrality": ["integer", "integer"],
                "bounds": [[0.0, 4.0], [0.0, 5.0]],
                "A_ub": [[1e8, -1e8]],
                "b_ub": [-2.0],
            },
        )
        assert res_rhs.status_code == 200, res_rhs.text
        rhs_body = res_rhs.json()
        assert rhs_body["status"] == "optimal", rhs_body
        assert rhs_body["feasible"] is True
        assert abs(rhs_body["objective_value"] - 21.5212) < 1e-6, rhs_body
        assert np.allclose(rhs_body["solution"], [4.0, 5.0], atol=1e-6), rhs_body

        # (f) Equality big-M model where HiGHS MILP (even presolve=False) misses integral LP optimum.
        res_eq = client.post(
            "/quant/optimize",
            json={
                "sense": "maximize",
                "objective": [-8.0687, 6.2461, 7.0517, 0.0],
                "integrality": ["integer", "integer", "integer", "continuous"],
                "bounds": [[0.0, 3.0], [0.0, 5.0], [0.0, 1.0], [0.0, 5e8]],
                "A_eq": [[1e8, -1e8, 1.0, 1.0]],
                "b_eq": [0.0],
            },
        )
        assert res_eq.status_code == 200, res_eq.text
        eq_body = res_eq.json()
        assert eq_body["status"] == "optimal", eq_body
        assert eq_body["feasible"] is True
        assert abs(eq_body["objective_value"] - 38.2822) < 1e-6, eq_body
        assert np.allclose(eq_body["solution"], [0.0, 5.0, 1.0, 499999999.0], atol=1e-6), eq_body
        assert eq_body["mip_gap"] is not None and eq_body["mip_gap"] <= 1e-9

    def test_cycle18_f1_infeasible_big_m_fixed_charge_milps_return_infeasible(
        self, monkeypatch
    ) -> None:
        """Cycle 18 F-1: provably infeasible big-M fixed-charge MILPs must return 'infeasible'."""
        import time
        from types import SimpleNamespace
        from app import quant_optimize as qo

        # (a) Minimal fixed-charge infeasible repro for M in {1e6, 1e7, 1e8}:
        # x >= 1 forces y = 1, so 5*x + 32*y >= 37 > 32 -> infeasible.
        for big_m in (1e6, 1e7, 1e8):
            res_inf = client.post(
                "/quant/optimize",
                json={
                    "sense": "minimize",
                    "objective": [1.0, 248.0],
                    "bounds": [[0.0, 2000.0], [0.0, 1.0]],
                    "integrality": ["continuous", "binary"],
                    "A_ub": [[1.0, -big_m], [-1.0, 0.0], [5.0, 32.0]],
                    "b_ub": [0.0, -1.0, 32.0],
                },
            )
            assert res_inf.status_code == 200, res_inf.text
            body_inf = res_inf.json()
            assert body_inf["status"] == "infeasible", f"M={big_m}: {body_inf}"
            assert body_inf["feasible"] is False
            assert body_inf["solution"] is None

        # (b) Feasible sibling (b_ub=[0, -1, 37]) must still return 'optimal' at [1, 1].
        for big_m in (1e6, 1e7, 1e8):
            res_feas = client.post(
                "/quant/optimize",
                json={
                    "sense": "minimize",
                    "objective": [1.0, 248.0],
                    "bounds": [[0.0, 2000.0], [0.0, 1.0]],
                    "integrality": ["continuous", "binary"],
                    "A_ub": [[1.0, -big_m], [-1.0, 0.0], [5.0, 32.0]],
                    "b_ub": [0.0, -1.0, 37.0],
                },
            )
            assert res_feas.status_code == 200, res_feas.text
            body_feas = res_feas.json()
            assert body_feas["status"] == "optimal", f"M={big_m}: {body_feas}"
            assert body_feas["feasible"] is True
            assert np.allclose(body_feas["solution"], [1.0, 1.0], atol=1e-6), body_feas
            assert abs(body_feas["objective_value"] - 249.0) < 1e-6, body_feas
            assert body_feas["mip_gap"] is not None and body_feas["mip_gap"] <= 1e-9

        # (c) Three-variable fixed-charge infeasible MILP requiring multi-level branching:
        # internal branch node splits into leaves that are all proven infeasible.
        for big_m in (1e6, 1e7, 1e8):
            res_3v = client.post(
                "/quant/optimize",
                json={
                    "sense": "minimize",
                    "objective": [6.0, -2.0, 9.0, 50.0, 482.0, 44.0],
                    "bounds": [
                        [0.0, 10.0],
                        [0.0, 30.0],
                        [0.0, 30.0],
                        [0.0, 1.0],
                        [0.0, 1.0],
                        [0.0, 1.0],
                    ],
                    "integrality": [
                        "continuous",
                        "continuous",
                        "continuous",
                        "binary",
                        "binary",
                        "binary",
                    ],
                    "A_ub": [
                        [1.0, 0.0, 0.0, -big_m, 0.0, 0.0],
                        [0.0, 1.0, 0.0, 0.0, -big_m, 0.0],
                        [0.0, 0.0, 1.0, 0.0, 0.0, -big_m],
                        [-1.0, -1.0, -1.0, 0.0, 0.0, 0.0],
                        [5.0, 5.0, 4.0, 42.0, 17.0, 41.0],
                    ],
                    "b_ub": [0.0, 0.0, 0.0, -7.0, 51.0],
                },
            )
            assert res_3v.status_code == 200, res_3v.text
            body_3v = res_3v.json()
            assert body_3v["status"] == "infeasible", f"M={big_m}: {body_3v}"
            assert body_3v["feasible"] is False
            assert body_3v["solution"] is None

        # (d) Seeded mixed feasible/infeasible big-M fixed-charge sweep across M in {1e6, 1e7, 1e8}.
        from scipy.optimize import linprog

        rng = np.random.default_rng(18018)
        for big_m in (1e6, 1e7, 1e8):
            for _ in range(20):
                n_bin = int(rng.integers(1, 4))
                c_vec = (
                    rng.integers(-4, 12, size=n_bin).astype(float).tolist()
                    + rng.integers(15, 450, size=n_bin).astype(float).tolist()
                )
                cont_ubs = rng.integers(8, 35, size=n_bin).astype(float).tolist()
                bounds = [[0.0, u] for u in cont_ubs] + [[0.0, 1.0] for _ in range(n_bin)]
                integ_kinds = ["continuous"] * n_bin + ["binary"] * n_bin
                a_rows = []
                b_vals = []
                for idx in range(n_bin):
                    row = [0.0] * (2 * n_bin)
                    row[idx] = 1.0
                    row[n_bin + idx] = -big_m
                    a_rows.append(row)
                    b_vals.append(0.0)
                demand = float(rng.integers(1, 10))
                a_rows.append([-1.0] * n_bin + [0.0] * n_bin)
                b_vals.append(-demand)
                w_x = rng.integers(3, 8, size=n_bin).astype(float).tolist()
                w_y = rng.integers(15, 50, size=n_bin).astype(float).tolist()
                budget = float(rng.integers(18, 60))
                a_rows.append(w_x + w_y)
                b_vals.append(budget)

                true_best = np.inf
                for mask in range(1 << n_bin):
                    bf_bounds = [(0.0, u) for u in cont_ubs] + [
                        (float((mask >> j) & 1), float((mask >> j) & 1)) for j in range(n_bin)
                    ]
                    lp_r = linprog(
                        c_vec,
                        A_ub=a_rows,
                        b_ub=b_vals,
                        bounds=bf_bounds,
                        method="highs",
                        options={"presolve": False},
                    )
                    if lp_r.status == 0 and lp_r.x is not None:
                        val = float(np.asarray(c_vec) @ np.asarray(lp_r.x))
                        if val < true_best:
                            true_best = val
                expected_status = "infeasible" if not np.isfinite(true_best) else "optimal"

                resp = client.post(
                    "/quant/optimize",
                    json={
                        "sense": "minimize",
                        "objective": c_vec,
                        "bounds": bounds,
                        "integrality": integ_kinds,
                        "A_ub": a_rows,
                        "b_ub": b_vals,
                    },
                )
                assert resp.status_code == 200, resp.text
                body = resp.json()
                assert body["status"] == expected_status, (
                    f"M={big_m}, expected={expected_status}, got={body}"
                )
                if expected_status == "optimal":
                    assert body["feasible"] is True
                    assert abs(body["objective_value"] - true_best) <= 1e-5 * max(
                        1.0, abs(true_best)
                    )
                else:
                    assert body["feasible"] is False

        # (e) Unit coverage for _branch_split_values edge cases (interior, out-of-bounds, fixed).
        assert qo._branch_split_values(1e-6, 0.0, 1.0) == (0.0, 1.0)
        assert qo._branch_split_values(-1e-7, 0.0, 1.0) == (0.0, 1.0)
        assert qo._branch_split_values(1.0 + 1e-7, 0.0, 1.0) == (0.0, 1.0)
        assert qo._branch_split_values(1e-6, 0.0, 0.0) is None
        assert qo._branch_split_values(1e-6, 1.0, 1.0) is None
        assert qo._branch_split_values(0.5, 0.2, 0.8) is None
        assert qo._branch_split_values(0.7, 0.5, 1.5) == (0.0, 1.0)
        assert qo._branch_split_values(1.0, 0.0, 2.0) is None

        # (f) _crosscheck_presolve_disabled: when presolve=True returns a tolerance-violating
        # fractional iterate and presolve=False proves status=2 on original bounds, return
        # 'infeasible'; if presolve=True had a verified feasible witness, still return 'error'.
        c_xc = np.array([1.0, 248.0], dtype=np.float64)
        integ_xc = np.array([0, 1], dtype=np.int64)
        orig_lb_xc = np.array([0.0, 0.0], dtype=np.float64)
        orig_ub_xc = np.array([2000.0, 1.0], dtype=np.float64)
        prop_lb_xc = np.array([1.0, 0.0], dtype=np.float64)
        prop_ub_xc = np.array([6.4, 0.0], dtype=np.float64)
        a_xc = np.array([[1.0, -1e6], [-1.0, 0.0], [5.0, 32.0]], dtype=np.float64)
        b_xc = np.array([0.0, -1.0, 32.0], dtype=np.float64)
        fake_frac_pre = SimpleNamespace(
            status=0,
            success=True,
            x=np.array([1.0, 1e-6], dtype=np.float64),
            fun=1.000248,
            mip_dual_bound=1.000248,
            mip_gap=0.0,
            message="fractional big-M artifact",
        )
        fake_inf_nopre = SimpleNamespace(
            status=2,
            success=False,
            x=None,
            fun=None,
            mip_dual_bound=None,
            mip_gap=None,
            message="infeasible",
        )
        seen_bounds: list[tuple[np.ndarray, np.ndarray]] = []

        def fake_nopre_inf(*args, **kwargs):
            bnd = kwargs["bounds"]
            seen_bounds.append((np.asarray(bnd.lb).copy(), np.asarray(bnd.ub).copy()))
            return fake_inf_nopre

        with monkeypatch.context() as mp:
            mp.setattr(qo, "milp", fake_nopre_inf)
            xc_st, xc_r, _ = qo._crosscheck_presolve_disabled(
                fake_frac_pre,
                c_xc,
                integ_xc,
                prop_lb_xc,
                prop_ub_xc,
                a_xc,
                b_xc,
                None,
                None,
                0.0,
                time.monotonic() + 5.0,
                "pre",
                orig_lb=orig_lb_xc,
                orig_ub=orig_ub_xc,
            )
            assert xc_st == "infeasible"
            assert xc_r is None
            assert len(seen_bounds) == 2
            assert np.array_equal(seen_bounds[1][0], orig_lb_xc)
            assert np.array_equal(seen_bounds[1][1], orig_ub_xc)

            # With a genuinely feasible witness (b_ub=[0, -1, 37], x=[1, 1]), a contradicting
            # status=2 from presolve=False MUST still return 'error', never 'infeasible'.
            fake_valid_pre = SimpleNamespace(
                status=0,
                success=True,
                x=np.array([1.0, 1.0], dtype=np.float64),
                fun=249.0,
                mip_dual_bound=249.0,
                mip_gap=0.0,
                message="valid feasible witness",
            )
            xc_err_st, _, _ = qo._crosscheck_presolve_disabled(
                fake_valid_pre,
                c_xc,
                integ_xc,
                orig_lb_xc,
                orig_ub_xc,
                a_xc,
                np.array([0.0, -1.0, 37.0], dtype=np.float64),
                None,
                None,
                0.0,
                time.monotonic() + 5.0,
                "pre",
                orig_lb=orig_lb_xc,
                orig_ub=orig_ub_xc,
            )
            assert xc_err_st == "error"

        # (g) Unresolved non-infeasible leaf in _resolve_milp_solution MUST return 'error',
        # never falsely claim 'infeasible'.
        c_unres = np.array([1.0, 10.0, 10.0], dtype=np.float64)
        integ_unres = np.array([0, 1, 1], dtype=np.int64)
        lb_unres = np.array([0.0, 0.0, 0.0], dtype=np.float64)
        ub_unres = np.array([10.0, 1.0, 1.0], dtype=np.float64)
        a_unres = np.array([[1.0, -1e6, 0.0], [-1.0, 0.0, 0.0]], dtype=np.float64)
        b_unres = np.array([0.0, -1.0], dtype=np.float64)
        root_unres = SimpleNamespace(
            status=0,
            success=True,
            x=np.array([1.0, 1e-6, 0.0], dtype=np.float64),
            fun=1.0,
            mip_dual_bound=1.0,
            mip_gap=0.0,
            message="root",
        )

        def fake_unres_milp(*args, **kwargs):
            bnd = kwargs["bounds"]
            c_lb = np.asarray(bnd.lb, dtype=np.float64)
            if c_lb[1] >= 1.0:
                return SimpleNamespace(
                    status=2, success=False, x=None, fun=None, mip_dual_bound=None, mip_gap=None, message="inf"
                )
            # Integral y1=0, y2=0 (unfixed y2 in [0,1]) with infeasible continuous x=1.0:
            # cannot branch (no fractional int) and cannot declare infeasible (y2=1 unexamined).
            return SimpleNamespace(
                status=0,
                success=True,
                x=np.array([1.0, 0.0, 0.0], dtype=np.float64),
                fun=1.0,
                mip_dual_bound=1.0,
                mip_gap=0.0,
                message="integral infeasible leaf",
            )

        with monkeypatch.context() as mp:
            mp.setattr(qo, "milp", fake_unres_milp)
            u_st, u_sol, _, _ = qo._resolve_milp_solution(
                "optimal",
                root_unres,
                np.asarray(root_unres.x, dtype=np.float64),
                c_unres,
                integ_unres,
                lb_unres,
                ub_unres,
                a_unres,
                b_unres,
                None,
                None,
                0.0,
                time.monotonic() + 5.0,
                "root",
            )
            assert u_st == "error"
            assert u_sol is None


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
