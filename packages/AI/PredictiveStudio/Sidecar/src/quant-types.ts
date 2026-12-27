/**
 * Request/response contracts for the Predictive Studio Python sidecar's
 * optimization, reverse stress and Sobol sampling endpoints.
 *
 * Wire field names match the FastAPI Pydantic models (`snake_case`).
 */

/** Optimization direction for linear / mixed-integer linear programs. */
export type QuantOptimizeSense = 'maximize' | 'minimize';

/** Variable integrality flag for `/quant/optimize`. */
export type QuantIntegralityKind = 'continuous' | 'integer' | 'binary';

/** Terminal status reported by SciPy HiGHS via `/quant/optimize`. */
export type QuantOptimizeStatus =
  | 'optimal'
  | 'infeasible'
  | 'unbounded'
  | 'iteration_limit'
  | 'error';

/** Request payload for `POST /quant/optimize`. */
export interface QuantOptimizeRequest {
  sense?: QuantOptimizeSense; // case-violation-ok-legacy-back-compat: sidecar wire name
  objective: number[]; // case-violation-ok-legacy-back-compat: sidecar wire name
  variable_names?: string[]; // case-violation-ok-legacy-back-compat: sidecar wire name
  bounds?: Array<[number | null, number | null]>; // case-violation-ok-legacy-back-compat: sidecar wire name
  integrality?: QuantIntegralityKind[]; // case-violation-ok-legacy-back-compat: sidecar wire name
  A_ub?: number[][]; // case-violation-ok-legacy-back-compat: sidecar wire name
  b_ub?: number[]; // case-violation-ok-legacy-back-compat: sidecar wire name
  A_eq?: number[][]; // case-violation-ok-legacy-back-compat: sidecar wire name
  b_eq?: number[]; // case-violation-ok-legacy-back-compat: sidecar wire name
  /** Relative MIP optimality gap tolerance passed to HiGHS (defaults to `0.0` for proven global optimality). */
  mip_rel_gap?: number; // case-violation-ok-legacy-back-compat: sidecar wire name
  /**
   * Maximum solver wall-clock time in seconds passed to HiGHS (defaults to `30.0` in the sidecar).
   * When a MILP reaches the limit with a verified feasible incumbent, the response returns
   * `status: 'iteration_limit'` and `feasible: true` together with the incumbent solution,
   * objective value, constraint slacks, and achieved `mip_gap`.
   */
  time_limit?: number; // case-violation-ok-legacy-back-compat: sidecar wire name
}

/** Constraint slacks and residuals evaluated at the returned optimum. */
export interface QuantConstraintSlacks {
  ub_slacks: number[]; // case-violation-ok-legacy-back-compat: sidecar wire name
  eq_residuals: number[]; // case-violation-ok-legacy-back-compat: sidecar wire name
}

/** Response payload from `POST /quant/optimize`. */
export interface QuantOptimizeResponse {
  /**
   * Terminal solver status. `'optimal'` is returned only when optimality is proven within
   * `mip_rel_gap` against the dual bound (including after branching when rounding breaks
   * feasibility under big-M scaling). On `'iteration_limit'`, `feasible` is `true` when the
   * solver held a verified feasible incumbent and `false` only when none exists.
   */
  status: QuantOptimizeStatus; // case-violation-ok-legacy-back-compat: sidecar wire name
  /**
   * Whether `solution` is a verified constraint-satisfying point. May be `true` for
   * `'iteration_limit'` (best verified incumbent) or `'error'` (best verified feasible point
   * when optimality could not be proven within `mip_rel_gap`).
   */
  feasible: boolean; // case-violation-ok-legacy-back-compat: sidecar wire name
  objective_value: number | null; // case-violation-ok-legacy-back-compat: sidecar wire name
  solution: number[] | null; // case-violation-ok-legacy-back-compat: sidecar wire name
  solution_by_name: Record<string, number> | null; // case-violation-ok-legacy-back-compat: sidecar wire name
  constraint_slacks: QuantConstraintSlacks | null; // case-violation-ok-legacy-back-compat: sidecar wire name
  /**
   * Achieved relative MIP gap recomputed from the verified primal objective and HiGHS dual bound
   * (`0` at proven optimality, `null` when unavailable).
   */
  mip_gap: number | null; // case-violation-ok-legacy-back-compat: sidecar wire name
  message: string; // case-violation-ok-legacy-back-compat: sidecar wire name
}

/** Per-dimension marginal transform specification for `/quant/sobol`. */
export type QuantSobolMarginal =
  | {
      kind: 'uniform'; // case-violation-ok-legacy-back-compat: sidecar wire name
      low?: number; // case-violation-ok-legacy-back-compat: sidecar wire name
      high?: number; // case-violation-ok-legacy-back-compat: sidecar wire name
    }
  | {
      kind: 'normal'; // case-violation-ok-legacy-back-compat: sidecar wire name
      mean?: number; // case-violation-ok-legacy-back-compat: sidecar wire name
      std?: number; // case-violation-ok-legacy-back-compat: sidecar wire name
    }
  | {
      kind: 'lognormal'; // case-violation-ok-legacy-back-compat: sidecar wire name
      mu?: number; // case-violation-ok-legacy-back-compat: sidecar wire name
      sigma?: number; // case-violation-ok-legacy-back-compat: sidecar wire name
    }
  | {
      kind: 'triangular'; // case-violation-ok-legacy-back-compat: sidecar wire name
      low: number; // case-violation-ok-legacy-back-compat: sidecar wire name
      mode: number; // case-violation-ok-legacy-back-compat: sidecar wire name
      high: number; // case-violation-ok-legacy-back-compat: sidecar wire name
    };

/** Request payload for `POST /quant/sobol`. */
export interface QuantSobolRequest {
  dimension: number; // case-violation-ok-legacy-back-compat: sidecar wire name
  num_samples: number; // case-violation-ok-legacy-back-compat: sidecar wire name
  scramble?: boolean; // case-violation-ok-legacy-back-compat: sidecar wire name
  seed?: number; // case-violation-ok-legacy-back-compat: sidecar wire name
  correlation_matrix?: number[][]; // case-violation-ok-legacy-back-compat: sidecar wire name
  marginals?: QuantSobolMarginal[]; // case-violation-ok-legacy-back-compat: sidecar wire name
}

/** Response payload from `POST /quant/sobol`. */
export interface QuantSobolResponse {
  samples: number[][]; // case-violation-ok-legacy-back-compat: sidecar wire name
  dimension: number; // case-violation-ok-legacy-back-compat: sidecar wire name
  num_samples: number; // case-violation-ok-legacy-back-compat: sidecar wire name
  discrepancy: number | null; // case-violation-ok-legacy-back-compat: sidecar wire name
  scrambled: boolean; // case-violation-ok-legacy-back-compat: sidecar wire name
  seed: number | null; // case-violation-ok-legacy-back-compat: sidecar wire name
  is_power_of_two: boolean; // case-violation-ok-legacy-back-compat: sidecar wire name
  warning: string | null; // case-violation-ok-legacy-back-compat: sidecar wire name
}

/** Cash changes by a linear and optional quadratic term in delta minus mean. */
export interface QuantReverseStressDriver {
  name: string; // case-violation-ok-legacy-back-compat: sidecar wire name
  mean?: number; // case-violation-ok-legacy-back-compat: sidecar wire name
  std: number; // case-violation-ok-legacy-back-compat: sidecar wire name
  min_delta: number; // case-violation-ok-legacy-back-compat: sidecar wire name
  max_delta: number; // case-violation-ok-legacy-back-compat: sidecar wire name
  weekly_cash_impact: number[]; // case-violation-ok-legacy-back-compat: sidecar wire name
  quadratic_cash_impact?: number[] | null; // case-violation-ok-legacy-back-compat: sidecar wire name
}

/** Find the smallest joint shock that takes at least one week to or below its target. */
export interface QuantReverseStressRequest {
  base_weekly_cash: number[]; // case-violation-ok-legacy-back-compat: sidecar wire name
  cash_floor: number; // case-violation-ok-legacy-back-compat: sidecar wire name
  floor_by_week?: number[] | null; // case-violation-ok-legacy-back-compat: sidecar wire name
  drivers: QuantReverseStressDriver[]; // case-violation-ok-legacy-back-compat: sidecar wire name
  correlation_matrix?: number[][] | null; // case-violation-ok-legacy-back-compat: sidecar wire name
  target_breach_amount?: number; // case-violation-ok-legacy-back-compat: sidecar wire name
}

/** Each driver's signed contribution at the selected week. */
export interface QuantReverseStressDriverContribution {
  name: string; // case-violation-ok-legacy-back-compat: sidecar wire name
  delta: number; // case-violation-ok-legacy-back-compat: sidecar wire name
  z_score: number; // case-violation-ok-legacy-back-compat: sidecar wire name
  cash_impact_at_breach_week: number; // case-violation-ok-legacy-back-compat: sidecar wire name
  share_of_total_impact: number; // case-violation-ok-legacy-back-compat: sidecar wire name
}

/** Nearest break with all other drivers held at their means. Week indices are zero-based. */
export interface QuantSingleDriverBreakPoint {
  name: string; // case-violation-ok-legacy-back-compat: sidecar wire name
  feasible: boolean; // case-violation-ok-legacy-back-compat: sidecar wire name
  break_delta: number | null; // case-violation-ok-legacy-back-compat: sidecar wire name
  z_score: number | null; // case-violation-ok-legacy-back-compat: sidecar wire name
  breach_week_index: number | null; // case-violation-ok-legacy-back-compat: sidecar wire name
}

/**
 * Result of `POST /quant/reverse-stress`. For an infeasible breach, the shock and cash path
 * describe the deepest reachable cash trough and the breach and probability fields are null.
 */
export interface QuantReverseStressResponse {
  status: 'optimal' | 'already_breached' | 'infeasible_within_bounds'; // case-violation-ok-legacy-back-compat: sidecar wire name
  feasible: boolean; // case-violation-ok-legacy-back-compat: sidecar wire name
  mahalanobis_sigma: number | null; // case-violation-ok-legacy-back-compat: sidecar wire name
  chi2_tail_probability: number | null; // case-violation-ok-legacy-back-compat: sidecar wire name
  normal_1d_tail_probability: number | null; // case-violation-ok-legacy-back-compat: sidecar wire name
  breach_week_index: number | null; // case-violation-ok-legacy-back-compat: sidecar wire name
  breach_cash: number | null; // case-violation-ok-legacy-back-compat: sidecar wire name
  breach_shortfall: number | null; // case-violation-ok-legacy-back-compat: sidecar wire name
  shock_vector: number[] | null; // case-violation-ok-legacy-back-compat: sidecar wire name
  shock_by_name: Record<string, number> | null; // case-violation-ok-legacy-back-compat: sidecar wire name
  driver_contributions: QuantReverseStressDriverContribution[]; // case-violation-ok-legacy-back-compat: sidecar wire name
  weekly_cash_at_shock: number[] | null; // case-violation-ok-legacy-back-compat: sidecar wire name
  single_driver_break_points: QuantSingleDriverBreakPoint[]; // case-violation-ok-legacy-back-compat: sidecar wire name
  message: string; // case-violation-ok-legacy-back-compat: sidecar wire name
}
