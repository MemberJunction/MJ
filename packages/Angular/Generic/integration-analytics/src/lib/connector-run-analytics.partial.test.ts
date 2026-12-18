import { describe, expect, it } from 'vitest';
import {
  BuildConnectorDriftRows,
  HTTPStatusCounts,
  ParseConnectorRunAnalytics,
} from './connector-run-analytics';

describe('connector-run-analytics partial payload resilience', () => {
  it('normalizes missing Http fields and does not throw in HTTPStatusCounts or BuildConnectorDriftRows', () => {
    const partialJson = JSON.stringify({
      Http: { Calls: 12, RateLimitHits: 1 },
      Objects: [],
      FailureCause: null,
    });

    const parsed = ParseConnectorRunAnalytics(partialJson);
    expect(parsed).not.toBeNull();
    expect(HTTPStatusCounts(parsed!)).toEqual([]);
    expect(BuildConnectorDriftRows(parsed!)).toEqual([]);
    expect(parsed!.Http.StatusCodes).toEqual({});
    expect(parsed!.Http.Retries).toBe(0);
    expect(parsed!.Http.RetryAfterSeen).toBe(0);
    expect(parsed!.Http.AuthFailures).toBe(0);
    expect(parsed!.Http.ResponseTimeP50Ms).toBeNull();
    expect(parsed!.Http.ResponseTimeP95Ms).toBeNull();
  });
});
