import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import type * as NodeHttp from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  QuantOptimizeRequest,
  QuantOptimizeResponse,
  QuantReverseStressRequest,
  QuantReverseStressResponse,
  QuantSobolRequest,
  QuantSobolResponse,
} from '../quant-types.js';

interface CannedResponse {
  statusCode: number;
  body: string;
}
const responseQueue: CannedResponse[] = [];
const requestLog: Array<{ method?: string; path?: string; body?: string }> = [];

class MockClientRequest extends EventEmitter {
  private writtenBody = '';
  constructor(
    private readonly options: { method?: string; path?: string },
    private readonly onResponse: (res: EventEmitter & { statusCode: number }) => void
  ) {
    super();
  }
  write(data: string) {
    this.writtenBody += data;
  }
  end() {
    requestLog.push({ method: this.options.method, path: this.options.path, body: this.writtenBody });
    const canned = responseQueue.shift();
    queueMicrotask(() => {
      if (!canned) {
        this.emit('error', new Error('no canned response queued'));
        return;
      }
      const res = Object.assign(new EventEmitter(), { statusCode: canned.statusCode });
      this.onResponse(res);
      res.emit('data', Buffer.from(canned.body));
      res.emit('end');
    });
  }
  destroy() {
    /* no-op */
  }
}

vi.mock('node:http', async (importOriginal) => {
  const http = await importOriginal<typeof NodeHttp>();
  return {
    default: {
      request: (
        options: { hostname?: string; method?: string; path?: string },
        cb: (res: EventEmitter & { statusCode?: number }) => void
      ) => options.hostname === '127.0.0.1'
        ? http.request(options, cb) // Managed sidecar on its ephemeral port.
        : new MockClientRequest(options, cb),
    },
  };
});

import { MLSidecar, QuantRequestValidationError, SidecarError } from '../ml-sidecar.js';

const URL_BASE = 'http://localhost:8000';

function queue(statusCode: number, body: unknown) {
  responseQueue.push({ statusCode, body: typeof body === 'string' ? body : JSON.stringify(body) });
}

describe('MLSidecar quant endpoints', () => {
  beforeEach(() => {
    responseQueue.length = 0;
    requestLog.length = 0;
    delete process.env.PREDICTIVE_STUDIO_SIDECAR_URL;
  });

  afterEach(() => vi.restoreAllMocks());

  it('POSTs OptimizePortfolio requests to /quant/optimize and returns typed response', async () => {
    const req: QuantOptimizeRequest = {
      sense: 'maximize',
      objective: [40, 30, 50],
      variable_names: ['p1', 'p2', 'p3'],
      integrality: ['binary', 'binary', 'binary'],
      A_ub: [[4, 3, 6]],
      b_ub: [10],
    };
    const res: QuantOptimizeResponse = {
      status: 'optimal',
      feasible: true,
      objective_value: 90,
      solution: [1, 0, 1],
      solution_by_name: { p1: 1, p2: 0, p3: 1 },
      constraint_slacks: { ub_slacks: [0], eq_residuals: [] },
      mip_gap: 0,
      message: 'Optimization terminated successfully.',
    };
    queue(200, res);

    const sidecar = new MLSidecar({ url: URL_BASE });
    const actual = await sidecar.OptimizePortfolio(req);
    expect(actual).toEqual(res);
    expect(requestLog).toHaveLength(1);
    expect(requestLog[0].method).toBe('POST');
    expect(requestLog[0].path).toBe('/quant/optimize');
    expect(JSON.parse(requestLog[0].body || '{}')).toEqual(req);
  });

  it('POSTs SampleSobolQmc requests to /quant/sobol and propagates 400 SidecarError', async () => {
    const req: QuantSobolRequest = {
      dimension: 2,
      num_samples: 64,
      scramble: true,
      seed: 42,
      marginals: [
        { kind: 'normal', mean: 0, std: 1 },
        { kind: 'uniform', low: 10, high: 20 },
      ],
    };
    const res: QuantSobolResponse = {
      samples: [[0.1, 12.5]],
      dimension: 2,
      num_samples: 64,
      discrepancy: 0.002,
      scrambled: true,
      seed: 42,
      is_power_of_two: true,
      warning: null,
    };
    queue(200, res);

    const sidecar = new MLSidecar({ url: URL_BASE });
    const actual = await sidecar.SampleSobolQmc(req);
    expect(actual).toEqual(res);
    expect(requestLog[0].path).toBe('/quant/sobol');

    queue(400, { detail: 'correlation_matrix must be positive definite' });
    await expect(sidecar.SampleSobolQmc(req)).rejects.toThrow(SidecarError);
  });

  describe('QuantReverseStress', () => {
    const driver = { name: 'collections', mean: 1, std: 2, min_delta: -5, max_delta: 5, weekly_cash_impact: [1, 3] };
    const req: QuantReverseStressRequest = {
      base_weekly_cash: [24, 30],
      cash_floor: 20,
      floor_by_week: [20, 22],
      drivers: [driver],
      correlation_matrix: [[1]],
      target_breach_amount: 1,
    };

    const pythonAvailable = !!process.env.PREDICTIVE_STUDIO_PYTHON?.trim()
      || existsSync(new URL('../../.venv/bin/python', import.meta.url));
    it.runIf(pythonAvailable)('finds the easiest breach and reports refusals through the managed Python sidecar', async () => {
      const sidecar = new MLSidecar();
      try {
        await sidecar.Start();
        expect(sidecar.IsRemote).toBe(false);
        const result: QuantReverseStressResponse = await sidecar.QuantReverseStress(req);
        expect(result).toMatchObject({
          status: 'optimal', feasible: true, breach_week_index: 1, breach_shortfall: 1,
          shock_by_name: { collections: -2 }, mahalanobis_sigma: 1.5, weekly_cash_at_shock: [21, 21],
        });
        expect(result.single_driver_break_points[0].break_delta).toBe(-2);
        await expect(sidecar.QuantReverseStress({ ...req, correlation_matrix: [[0]] }))
          .rejects.toMatchObject({ Status: 400 });
      } finally {
        await sidecar.Stop();
      }
    });

    it('rejects every non-finite field before serialization and identifies its exact location', async () => {
      const sidecar = new MLSidecar({ url: URL_BASE });
      const invalid: Array<[Partial<QuantReverseStressRequest>, string]> = [
        [{ base_weekly_cash: [NaN, 1] }, 'base_weekly_cash[0]'],
        [{ cash_floor: Infinity }, 'cash_floor'],
        [{ floor_by_week: [1, -Infinity] }, 'floor_by_week[1]'],
        [{ target_breach_amount: NaN }, 'target_breach_amount'],
        [{ correlation_matrix: [[NaN]] }, 'correlation_matrix[0][0]'],
        [{ drivers: [{ ...driver, mean: NaN }] }, 'drivers[0].mean'],
        [{ drivers: [{ ...driver, std: Infinity }] }, 'drivers[0].std'],
        [{ drivers: [{ ...driver, min_delta: -Infinity }] }, 'drivers[0].min_delta'],
        [{ drivers: [{ ...driver, max_delta: Infinity }] }, 'drivers[0].max_delta'],
        [{ drivers: [{ ...driver, weekly_cash_impact: [1, NaN] }] }, 'drivers[0].weekly_cash_impact[1]'],
        [{ drivers: [{ ...driver, quadratic_cash_impact: [NaN, 0] }] }, 'drivers[0].quadratic_cash_impact[0]'],
      ];
      for (const [changes, field] of invalid) {
        await expect(sidecar.QuantReverseStress({ ...req, ...changes })).rejects.toMatchObject({
          name: 'QuantRequestValidationError', Field: field,
        });
      }
      expect(requestLog).toHaveLength(0);
    });
  });

  describe('non-finite input validation before JSON serialization (F-1)', () => {
    it('rejects OptimizePortfolio with a NaN upper bound without sending an HTTP request', async () => {
      const sidecar = new MLSidecar({ url: URL_BASE });
      await expect(
        sidecar.OptimizePortfolio({
          sense: 'maximize',
          objective: [0.12, 0.05],
          bounds: [
            [0, Number.NaN],
            [0, null],
          ],
          A_ub: [[1, 1]],
          b_ub: [1000],
        })
      ).rejects.toSatisfy((err: unknown) => {
        return err instanceof QuantRequestValidationError && err.Field === 'bounds[0][1]';
      });
      expect(requestLog).toHaveLength(0);
    });

    it('rejects OptimizePortfolio with a NaN lower bound without sending an HTTP request', async () => {
      const sidecar = new MLSidecar({ url: URL_BASE });
      await expect(
        sidecar.OptimizePortfolio({
          sense: 'maximize',
          objective: [0.12, 0.05],
          bounds: [
            [Number.NaN, 300],
            [0, null],
          ],
          A_ub: [[1, 1]],
          b_ub: [1000],
        })
      ).rejects.toSatisfy((err: unknown) => {
        return err instanceof QuantRequestValidationError && err.Field === 'bounds[0][0]';
      });
      expect(requestLog).toHaveLength(0);
    });

    it('rejects OptimizePortfolio with an Infinity bound without sending an HTTP request', async () => {
      const sidecar = new MLSidecar({ url: URL_BASE });
      await expect(
        sidecar.OptimizePortfolio({
          sense: 'maximize',
          objective: [0.12, 0.05],
          bounds: [
            [0, Number.POSITIVE_INFINITY],
            [Number.NEGATIVE_INFINITY, null],
          ],
        })
      ).rejects.toSatisfy((err: unknown) => {
        return err instanceof QuantRequestValidationError && err.Field === 'bounds[0][1]';
      });
      expect(requestLog).toHaveLength(0);
    });

    it('rejects OptimizePortfolio with non-finite objective, A_ub, b_ub, A_eq, or b_eq without sending an HTTP request', async () => {
      const sidecar = new MLSidecar({ url: URL_BASE });
      await expect(
        sidecar.OptimizePortfolio({ objective: [1, Number.NaN] })
      ).rejects.toThrow(/objective\[1\]/);
      await expect(
        sidecar.OptimizePortfolio({ objective: [1, 2], A_ub: [[1, Number.POSITIVE_INFINITY]], b_ub: [5] })
      ).rejects.toThrow(/A_ub\[0\]\[1\]/);
      await expect(
        sidecar.OptimizePortfolio({ objective: [1, 2], A_ub: [[1, 1]], b_ub: [Number.NaN] })
      ).rejects.toThrow(/b_ub\[0\]/);
      await expect(
        sidecar.OptimizePortfolio({ objective: [1, 2], A_eq: [[Number.NEGATIVE_INFINITY, 1]], b_eq: [5] })
      ).rejects.toThrow(/A_eq\[0\]\[0\]/);
      await expect(
        sidecar.OptimizePortfolio({ objective: [1, 2], A_eq: [[1, 1]], b_eq: [Number.NaN] })
      ).rejects.toThrow(/b_eq\[0\]/);
      await expect(
        sidecar.OptimizePortfolio({ objective: [1, 2], integrality: ['binary', 'binary'], mip_rel_gap: Number.NaN })
      ).rejects.toThrow(/mip_rel_gap/);
      await expect(
        sidecar.OptimizePortfolio({ objective: [1, 2], integrality: ['integer', 'integer'], time_limit: Number.POSITIVE_INFINITY })
      ).rejects.toThrow(/time_limit/);
      expect(requestLog).toHaveLength(0);
    });

    it('rejects SampleSobolQmc with a NaN seed without sending an HTTP request', async () => {
      const sidecar = new MLSidecar({ url: URL_BASE });
      await expect(
        sidecar.SampleSobolQmc({
          dimension: 2,
          num_samples: 64,
          scramble: true,
          seed: Number.NaN,
        })
      ).rejects.toSatisfy((err: unknown) => {
        return err instanceof QuantRequestValidationError && err.Field === 'seed';
      });
      expect(requestLog).toHaveLength(0);
    });

    it('rejects SampleSobolQmc with non-finite dimension, num_samples, correlation_matrix, or marginal parameters', async () => {
      const sidecar = new MLSidecar({ url: URL_BASE });
      await expect(
        sidecar.SampleSobolQmc({ dimension: Number.NaN, num_samples: 16 })
      ).rejects.toThrow(/dimension/);
      await expect(
        sidecar.SampleSobolQmc({ dimension: 2, num_samples: Number.POSITIVE_INFINITY })
      ).rejects.toThrow(/num_samples/);
      await expect(
        sidecar.SampleSobolQmc({
          dimension: 2,
          num_samples: 16,
          correlation_matrix: [
            [1, Number.NaN],
            [Number.NaN, 1],
          ],
        })
      ).rejects.toThrow(/correlation_matrix\[0\]\[1\]/);
      await expect(
        sidecar.SampleSobolQmc({
          dimension: 1,
          num_samples: 16,
          marginals: [{ kind: 'normal', mean: 0, std: Number.POSITIVE_INFINITY }],
        })
      ).rejects.toThrow(/marginals\[0\]\.std/);
      await expect(
        sidecar.SampleSobolQmc({
          dimension: 1,
          num_samples: 16,
          marginals: [{ kind: 'triangular', low: 0, mode: Number.NaN, high: 2 }],
        })
      ).rejects.toThrow(/marginals\[0\]\.mode/);
      expect(requestLog).toHaveLength(0);
    });
  });
});
