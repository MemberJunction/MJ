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

  it('falls back to shorthand Http.P50Ms and Http.P95Ms while preferring canonical ResponseTimeP50Ms/P95Ms', () => {
    const shorthand = ParseConnectorRunAnalytics(
      JSON.stringify({
        Http: { Calls: 5, P50Ms: 42, P95Ms: 180 },
        Objects: [],
      })
    );
    expect(shorthand?.Http.ResponseTimeP50Ms).toBe(42);
    expect(shorthand?.Http.ResponseTimeP95Ms).toBe(180);

    const canonicalWins = ParseConnectorRunAnalytics(
      JSON.stringify({
        Http: { Calls: 5, P50Ms: 42, P95Ms: 180, ResponseTimeP50Ms: 99, ResponseTimeP95Ms: 900 },
        Objects: [],
      })
    );
    expect(canonicalWins?.Http.ResponseTimeP50Ms).toBe(99);
    expect(canonicalWins?.Http.ResponseTimeP95Ms).toBe(900);
  });
});
