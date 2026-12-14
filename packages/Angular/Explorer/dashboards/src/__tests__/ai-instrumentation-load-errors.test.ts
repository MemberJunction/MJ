/**
 * #7624: a saved query the server refuses must show as a load error, not as a period with zero usage.
 * Before this, AIInstrumentationService logged the refusal to the console and returned [], so every
 * AI Analytics figure read 0 with nothing on screen to say why.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { firstValueFrom } from 'rxjs';
import { filter, take } from 'rxjs/operators';
import { IMetadataProvider, IRunQueryProvider, IRunViewProvider, RunQueryParams, RunQueryResult, RunViewResult } from '@memberjunction/core';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { AIInstrumentationService, AnalyticsLoadError } from '../AI/services/ai-instrumentation.service';

/** The message the server returns when the relation gate refuses a saved query. */
function refusal(queryName: string): string {
  return `Query '${queryName}' does not exist or you do not have permission to run it.`;
}

function refusedResult(params: RunQueryParams): RunQueryResult {
  return {
    QueryID: '',
    QueryName: params.QueryName ?? '',
    Success: false,
    Results: [],
    RowCount: 0,
    TotalRowCount: 0,
    ExecutionTime: 0,
    ErrorMessage: refusal(params.QueryName ?? '')
  };
}

/** The fake provider implements RunQuery, but CreateFakeProvider is typed as IMetadataProvider only. */
function isRunQueryProvider(provider: IMetadataProvider): provider is IMetadataProvider & IRunQueryProvider {
  return 'RunQuery' in provider && typeof provider.RunQuery === 'function';
}

/** The fake provider implements RunViews too, under the same IMetadataProvider typing. */
function isRunViewProvider(provider: IMetadataProvider): provider is IMetadataProvider & IRunViewProvider {
  return 'RunViews' in provider && typeof provider.RunViews === 'function';
}

/** A service over a fake provider whose RunQuery refuses the named queries. */
function serviceRefusing(refused: Set<string>): { service: AIInstrumentationService; refused: Set<string> } {
  const provider = CreateFakeProvider();
  if (!isRunQueryProvider(provider)) {
    throw new Error('CreateFakeProvider no longer implements RunQuery; this test needs it to refuse queries');
  }
  const succeed = provider.RunQuery.bind(provider);
  vi.spyOn(provider, 'RunQuery').mockImplementation((params: RunQueryParams) =>
    refused.has(params.QueryName ?? '') ? Promise.resolve(refusedResult(params)) : succeed(params));
  const service = new AIInstrumentationService();
  service.Provider = provider;
  return { service, refused };
}

function currentErrors(service: AIInstrumentationService): Promise<readonly AnalyticsLoadError[]> {
  return firstValueFrom(service.LoadErrors$.pipe(take(1)));
}

afterEach(() => vi.restoreAllMocks());

describe('AIInstrumentationService load errors (#7624)', () => {
  it('reports a refused usage query instead of returning an empty period silently', async () => {
    const { service } = serviceRefusing(new Set(['AIUsageDaily']));

    const rows = await service.GetUsageDaily(new Date('2026-12-01'), new Date('2026-12-08'));

    expect(rows).toEqual([]);
    expect(await currentErrors(service)).toEqual([{ Source: 'AIUsageDaily', Message: refusal('AIUsageDaily') }]);
  });

  it('clears the error once the same query succeeds', async () => {
    const { service, refused } = serviceRefusing(new Set(['AIUsageByModel']));
    await service.GetUsageByModel(new Date('2026-12-01'), new Date('2026-12-08'));
    expect(await currentErrors(service)).toHaveLength(1);

    refused.clear();
    await service.GetUsageByModel(new Date('2026-12-01'), new Date('2026-12-08'));

    expect(await currentErrors(service)).toEqual([]);
  });

  it('reports the dashboard-wide AIUsageHourly refusal, and clears it on a successful refresh', async () => {
    const { service, refused } = serviceRefusing(new Set(['AIUsageHourly']));
    const failed = firstValueFrom(service.LoadErrors$.pipe(filter(e => e.length > 0)));
    const sub = service.Kpis$.subscribe();

    expect(await failed).toEqual([{ Source: 'AIUsageHourly', Message: refusal('AIUsageHourly') }]);

    refused.clear();
    const cleared = firstValueFrom(service.LoadErrors$.pipe(filter(e => e.length === 0)));
    service.Refresh();
    expect(await cleared).toEqual([]);
    sub.unsubscribe();
  });

  it('does not emit again when the same read fails the same way', async () => {
    const { service } = serviceRefusing(new Set(['AIUsageDaily']));
    const emissions: (readonly AnalyticsLoadError[])[] = [];
    const sub = service.LoadErrors$.subscribe(e => emissions.push(e));

    await service.GetUsageDaily(new Date('2026-12-01'), new Date('2026-12-08'));
    await service.GetUsageDaily(new Date('2026-12-01'), new Date('2026-12-08'));

    // The initial empty list, then one emission for the failure.
    expect(emissions).toHaveLength(2);
    sub.unsubscribe();
  });
});

describe('AIInstrumentationService load errors, review findings (#7624)', () => {
  it('reports a usage query whose request throws, instead of rejecting past the error banner', async () => {
    const { service } = serviceRefusing(new Set());
    const provider = service.Provider;
    if (!provider || !isRunQueryProvider(provider)) throw new Error('the test service has no RunQuery provider');
    vi.spyOn(provider, 'RunQuery').mockRejectedValue(new Error('HTTP 500'));

    const rows = await service.GetUsageDaily(new Date('2026-12-01'), new Date('2026-12-08'));

    expect(rows).toEqual([]);
    expect(await currentErrors(service)).toEqual([{ Source: 'AIUsageDaily', Message: 'HTTP 500' }]);
  });

  it('keeps a failed execution drill-down out of the dashboard error banner', async () => {
    const { service } = serviceRefusing(new Set());
    const provider = service.Provider;
    if (!provider || !isRunViewProvider(provider)) throw new Error('the test service has no RunViews provider');
    const failed: RunViewResult = { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, UserViewRunID: '', ErrorMessage: 'refused' };
    vi.spyOn(provider, 'RunViews').mockResolvedValue([failed, failed]);

    expect(await service.GetExecutionDetails('A0000000-0000-0000-0000-000000000001', 'prompt')).toBeNull();
    expect(await currentErrors(service)).toEqual([]);
  });

  it('forgets a section query\'s error when the user moves to another section, and keeps the dashboard-wide one', async () => {
    const { service } = serviceRefusing(new Set(['AIUsageDaily', 'AIUsageHourly']));
    const failed = firstValueFrom(service.LoadErrors$.pipe(filter(e => e.length > 0)));
    const sub = service.Kpis$.subscribe();
    await failed;
    await service.GetUsageDaily(new Date('2026-12-01'), new Date('2026-12-08'));
    expect((await currentErrors(service)).map(e => e.Source).sort()).toEqual(['AIUsageDaily', 'AIUsageHourly']);

    service.ClearSectionLoadErrors();

    expect(await currentErrors(service)).toEqual([{ Source: 'AIUsageHourly', Message: refusal('AIUsageHourly') }]);
    sub.unsubscribe();
  });
});
