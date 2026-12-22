import { describe, expect, it } from 'vitest';
import {
  BuildConnectorDriftRows,
  CountConnectorRunDrift,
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

  it('reads canonical ResponseTimeP50Ms/P95Ms and aggregates drift counts via CountConnectorRunDrift', () => {
    const parsed = ParseConnectorRunAnalytics(
      JSON.stringify({
        Http: { Calls: 5, ResponseTimeP50Ms: 99, ResponseTimeP95Ms: 900 },
        Objects: [],
        Drift: [
          {
            ObjectID: 'obj-1',
            UndeclaredFieldNames: ['a', 'b', 'c'],
            UndeclaredFieldCount: 3,
            MissingDeclaredFieldIDs: ['field-missing-1'],
          },
        ],
        UndeclaredObjectNames: ['extra_obj'],
        UndeclaredObjectCount: 1,
      })
    );
    expect(parsed?.Http.ResponseTimeP50Ms).toBe(99);
    expect(parsed?.Http.ResponseTimeP95Ms).toBe(900);
    expect(CountConnectorRunDrift(parsed)).toEqual({
      FieldDriftCount: 4,
      UndeclaredObjectCount: 1,
      TotalDriftCount: 5,
    });
    expect(CountConnectorRunDrift(null)).toEqual({
      FieldDriftCount: 0,
      UndeclaredObjectCount: 0,
      TotalDriftCount: 0,
    });
  });
});
