import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WarningManager } from '@memberjunction/global';
import { BaseEngineRegistry } from '../generic/baseEngineRegistry';
import { TelemetryManager, type TelemetryAnalyzerContext, type TelemetryRunViewParams } from '../generic/telemetryManager';

describe('TelemetryManager advisory analysis', () => {
    const tm = TelemetryManager.Instance;
    const entity = 'MJ: Users';
    const operation = 'ProviderBase.RunView';
    const plugin = 'SnapshotObserver';
    let now: number;

    beforeEach(() => {
        tm.Reset();
        tm.SetEnabled(true);
        now = 1_000;
        vi.spyOn(performance, 'now').mockImplementation(() => now);
        vi.spyOn(Date, 'now').mockImplementation(() => now);
        vi.spyOn(console, 'info').mockImplementation(() => {});
    });

    afterEach(() => {
        tm.UnregisterAnalyzer(plugin);
        tm.Reset();
        vi.restoreAllMocks();
    });

    function read(filter: string, exempt = false): void {
        const id = tm.StartEvent('RunView', operation, { EntityName: entity, ExtraFilter: filter, Exempt: exempt });
        tm.EndEvent(id, { cacheHit: true, resultCount: 100 });
    }

    describe('engine overlap', () => {
        const registry = BaseEngineRegistry.Instance;
        const overlaps = () => tm.GetInsights().filter(insight => insight.analyzerName === 'EngineOverlapAnalyzer');

        beforeEach(() => {
            registry.ClearEntityLoadTracking();
            registry.RecordEntityLoad('UsersEngine', entity);
            registry.RecordEntityLoad('RolesEngine', 'MJ: Roles');
        });

        afterEach(() => {
            vi.unstubAllGlobals();
            registry.ClearEntityLoadTracking();
        });

        it('looks up only the exact requested name, preserves load order and observes a subsequent clear', () => {
            vi.spyOn(WarningManager.Instance, 'RecordRedundantLoadWarning').mockReturnValue(false);
            registry.RecordEntityLoad('DirectoryEngine', entity);
            const fullMap = vi.spyOn(registry, 'GetEntityLoadTrackingMap');
            const byName = vi.spyOn(registry, 'GetEnginesLoadingEntity');

            tm.RecordEvent('RunView', operation, { EntityName: 'mj: users' }, 0);
            tm.RecordEvent('RunView', operation, { EntityName: 'MJ: Users ' }, 0);
            tm.RecordEvent('RunView', operation, { EntityName: entity, _fromEngine: true }, 0);
            tm.RecordEvent('RunView', 'ProviderBase.RunViews', { BatchSize: 1, Entities: [entity] }, 0);
            read('a');
            expect(byName.mock.calls).toEqual([['mj: users'], ['MJ: Users '], [entity]]);
            expect(overlaps()).toHaveLength(1);
            expect(overlaps()[0].message).toContain('UsersEngine, DirectoryEngine');
            expect(overlaps()[0].suggestion).toContain('UsersEngine');

            tm.ClearInsights();
            registry.ClearEntityLoadTracking();
            read('b');
            expect(overlaps()).toEqual([]);
            expect(fullMap).not.toHaveBeenCalled();
        });

        it('skips suppressed engine lookups and checks for a fresh match at the exact boundary', () => {
            tm.UpdateSettings({ analyzers: { enabled: true, dedupeWindowMs: 50 } });
            const byName = vi.spyOn(registry, 'GetEnginesLoadingEntity');
            read('one');
            now += 49;
            read('two');
            expect(byName).toHaveBeenCalledTimes(1);
            expect(overlaps()).toHaveLength(1);
            now++;
            read('three');
            expect(byName).toHaveBeenCalledTimes(2);
            expect(overlaps()).toHaveLength(2);
        });

        it('uses the full map from an older registry and tolerates a missing registry', () => {
            vi.stubGlobal('__MJ_ENGINE_REGISTRY__', { GetEntityLoadTracking: () => registry.GetEntityLoadTrackingMap() });
            read('old');
            expect(overlaps()[0].message).toContain('UsersEngine');
            tm.ClearInsights();
            vi.stubGlobal('__MJ_ENGINE_REGISTRY__', undefined);
            read('absent');
            expect(overlaps()).toEqual([]);
        });

        it('keeps the complete, independently mutable tracking snapshot available to plugins', () => {
            const snapshots: Map<string, string[]>[] = [];
            tm.RegisterAnalyzer({
                name: plugin,
                category: 'test',
                analyze: (_event, context) => {
                    snapshots.push(context.getEngineLoadedEntities());
                    return null;
                },
            });
            read('a');
            snapshots[0].get(entity)?.push('LocalEdit');
            snapshots[0].delete('MJ: Roles');
            read('b');
            expect(snapshots[1]).toEqual(new Map([[entity, ['UsersEngine']], ['MJ: Roles', ['RolesEngine']]]));
            expect(overlaps()).toHaveLength(1);
        });
    });

    function replay(useEagerContext: boolean) {
        tm.Reset();
        tm.UpdateSettings({
            enabled: true,
            analyzers: { enabled: true, dedupeWindowMs: 50 },
            autoTrim: { enabled: true, maxEvents: 12, maxAgeMs: 120 },
        });
        if (useEagerContext) tm.RegisterAnalyzer({ name: plugin, category: 'test', analyze: () => null });

        // Replay the same clock and IDs to compare complete ordered output, including relatedEventIds.
        now = 1_000;
        let serial = 0;
        vi.spyOn(Math, 'random').mockImplementation(() => ++serial / 1_000);
        const phases: string[] = [];
        const unsubscribe = tm.OnEvent((event, phase) => phases.push(phase + event.id));
        try {
            for (let i = 0; i < 100; i++) {
                now += i % 31 === 0 ? 125 : 5;
                if (i === 10 || i === 20) tm.UpdateSettings({ analyzers: { enabled: i === 20, dedupeWindowMs: 50 } });
                if (i % 7 === 0) tm.RecordEvent('RunView', 'ProviderBase.RunViews', { BatchSize: 1, Entities: [entity] }, 10);
                else if (i % 5 === 0) tm.RecordEvent('Custom', 'other', { token: 'redact-me' }, 0);
                else read(String(i % 4), i % 11 === 0);
            }
            return { events: tm.GetEvents(), insights: tm.GetInsights(), patterns: tm.GetPatterns(), phases };
        } finally {
            unsubscribe();
        }
    }

    it('matches full analysis across category changes, trim, disabled intervals and re-enabling', () => {
        const actual = replay(false);
        expect(actual).toEqual(replay(true));
        expect(actual.phases).toHaveLength(200);
        expect(actual.events.some(event => event.category === 'Custom')).toBe(true);
        expect(JSON.stringify(actual)).not.toContain('redact-me');
    });

    it('applies the 1,000-completion limit before filtering exempt and unrelated events', () => {
        read('a');
        read('b');
        for (let i = 0; i < 996; i++) read('ignored', true);
        tm.RecordEvent('Custom', 'other', {}, 0);
        read('c');

        const events = tm.GetEvents();
        const [finding] = tm.GetInsights({ entityName: entity });
        expect(finding.metadata).toEqual({ totalCalls: 3, uniqueVariations: 3 });
        expect(finding.relatedEventIds).toEqual([events[0].id, events[1].id, events[999].id]);

        tm.ClearInsights();
        read('c'); // 'a' just left the window
        expect(tm.GetInsights().some(i => i.analyzerName === 'SameEntityMultipleCallsAnalyzer')).toBe(false);
    });

    it('respects caller changes to recorded parameters, including exemptions', () => {
        const first: TelemetryRunViewParams = { EntityName: entity, ExtraFilter: 'a', Exempt: true };
        tm.RecordEvent('RunView', operation, first, 0);
        read('b');
        first.Exempt = false;
        read('c');
        expect(tm.GetInsights({ entityName: entity })[0].metadata).toEqual({ totalCalls: 3, uniqueVariations: 3 });
    });

    it('skips history during suppression and uses all intervening events at exact expiry', () => {
        tm.UpdateSettings({ analyzers: { enabled: true, dedupeWindowMs: 50 } });
        read('a');
        read('b');
        read('c');
        const first = tm.GetEvents()[0];
        const checkExempt = vi.fn(() => false);
        Object.defineProperty(first.params, 'Exempt', { get: checkExempt });

        now += 49;
        read('d');
        expect(checkExempt).not.toHaveBeenCalled();
        now += 1;
        read('e');
        const findings = tm.GetInsights();
        expect(findings.map(i => i.analyzerName)).toEqual([
            'SameEntityMultipleCallsAnalyzer', 'ParallelizationOpportunityAnalyzer',
            'SameEntityMultipleCallsAnalyzer', 'ParallelizationOpportunityAnalyzer',
        ]);
        expect(findings[2].metadata).toEqual({ totalCalls: 5, uniqueVariations: 5 });
        expect(findings[3].relatedEventIds).toEqual(tm.GetEvents().map(event => event.id));
    });

    it('keeps a lazy built-in window stable during a nested completion at capacity', () => {
        tm.UpdateSettings({ autoTrim: { enabled: true, maxEvents: 2 } });
        read('first');
        const firstAnalyzer = tm.GetAnalyzers()[0];
        const snapshot: string[] = [];
        vi.spyOn(firstAnalyzer, 'analyze').mockImplementationOnce((_event, context) => {
            read('nested', true);
            snapshot.push(...context.recentEvents.map(e => e.id));
            return null;
        });
        const firstId = tm.GetEvents()[0].id;
        read('outer');
        const remaining = tm.GetEvents();
        expect(snapshot).toEqual([firstId, remaining[0].id]);
        expect(remaining.map(event => event.params)).toMatchObject([
            { ExtraFilter: 'outer' }, { ExtraFilter: 'nested' },
        ]);
        read('after');
        expect(tm.GetEvents().map(event => event.params)).toMatchObject([
            { ExtraFilter: 'nested' }, { ExtraFilter: 'after' },
        ]);
    });

    it('preserves a plugin snapshot across nested dispatch, subsequent events, trim and reset', () => {
        const snapshots: TelemetryAnalyzerContext[] = [];
        tm.UpdateSettings({ autoTrim: { enabled: true, maxEvents: 1 } });
        read('a', true);
        tm.RegisterAnalyzer({
            name: plugin,
            category: 'test',
            analyze: (_event, context) => {
                snapshots.push(context);
                if (snapshots.length === 1) read('nested');
                return null;
            },
        });
        read('outer');
        read('last');
        tm.Reset();
        expect(snapshots.map(ctx => ctx.recentEvents.map(event => event.params))).toMatchObject([
            [{ ExtraFilter: 'outer' }],
            [{ ExtraFilter: 'outer' }, { ExtraFilter: 'nested' }],
            [{ ExtraFilter: 'nested' }, { ExtraFilter: 'last' }],
        ]);
        expect(tm.GetStats()).toMatchObject({ totalEvents: 0, totalPatterns: 0, totalInsights: 0, activeEvents: 0 });
    });
});
