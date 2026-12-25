import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  QuantOptimizeRequest,
  QuantOptimizeResponse,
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

vi.mock('node:http', () => ({
  default: {
    request: (
      options: { method?: string; path?: string },
      cb: (res: EventEmitter & { statusCode: number }) => void
    ) => new MockClientRequest(options, cb),
  },
}));

import { MLSidecar, SidecarError } from '../ml-sidecar.js';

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
});
