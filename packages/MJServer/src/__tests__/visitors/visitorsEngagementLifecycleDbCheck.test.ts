import crypto from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { Metadata, SetProvider, UserInfo, type EntityInfo, type IMetadataProvider } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';

interface MemoryRow {
    ID: string;
    [key: string]: unknown;
}

interface InMemoryRunViewParams {
    EntityName: string;
    ExtraFilter?: string;
    MaxRows?: number;
    ResultType?: string;
}

interface VisitorsLifecycleCheckModule {
    buildVisitorWorldEntityInfos: () => EntityInfo[];
    runVisitorEngagementLifecycleDbCheck: (providerOverride?: unknown) => Promise<{
        check: string;
        platform: string;
        passed: boolean;
        assertionsPassed: number;
        assertions: string[];
    }>;
    verifySqlLevelEnrichmentConsentRace: (
        provider: unknown,
        visitorsEntity: EntityInfo,
        visitorId: string,
        systemUser: UserInfo,
    ) => Promise<{
        raceInjected: boolean;
        observedUpdatedCount: number;
        observedConditionalSql: string;
        result: { Success: boolean; Reason?: string };
    }>;
}

interface VisitorsWorldModule {
    VISITORS_ENGAGEMENT_WORLD: {
        users: Array<MemoryRow & { Name: string; Email: string }>;
        jurisdictions: MemoryRow[];
        publicEndpoints: MemoryRow[];
        widgetConversations: MemoryRow[];
        widgetNotes: MemoryRow[];
    };
}

function evaluateClause(row: MemoryRow, clause: string): boolean {
    const trimmed = clause.trim();
    if (!trimmed) return true;
    if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
        const inner = trimmed.slice(1, -1).trim();
        const orBranches: string[] = [];
        let depth = 0;
        let start = 0;
        const upper = inner.toUpperCase();
        for (let i = 0; i < inner.length; i++) {
            if (inner[i] === '(') depth++;
            else if (inner[i] === ')') depth = Math.max(0, depth - 1);
            else if (depth === 0 && upper.slice(i, i + 4) === ' OR ') {
                orBranches.push(inner.slice(start, i));
                i += 3;
                start = i + 1;
            }
        }
        orBranches.push(inner.slice(start));
        return orBranches.length > 1
            ? orBranches.some((b) => evaluateFilter(row, b))
            : evaluateFilter(row, inner);
    }
    const isNull = trimmed.match(/^([A-Za-z0-9_]+)\s+IS\s+NULL$/i);
    if (isNull) return row[isNull[1]] == null;
    const inMatch = trimmed.match(/^([A-Za-z0-9_]+)\s+IN\s*\(([^)]+)\)$/i);
    if (inMatch) {
        const vals = inMatch[2]
            .split(',')
            .map((v) => v.trim().replace(/^'|'$/g, '').replace(/''/g, "'").toLowerCase());
        return vals.includes(String(row[inMatch[1]] ?? '').toLowerCase());
    }
    const neq = trimmed.match(/^([A-Za-z0-9_]+)\s*!=\s*'((?:''|[^'])*)'$/i);
    if (neq) return String(row[neq[1]] ?? '').toLowerCase() !== neq[2].replace(/''/g, "'").toLowerCase();
    const eqStr = trimmed.match(/^([A-Za-z0-9_]+)\s*=\s*'((?:''|[^'])*)'$/i);
    if (eqStr) return String(row[eqStr[1]] ?? '').toLowerCase() === eqStr[2].replace(/''/g, "'").toLowerCase();
    const eqNum = trimmed.match(/^([A-Za-z0-9_]+)\s*=\s*(\d+)$/i);
    if (eqNum) {
        const raw = row[eqNum[1]];
        const actual = typeof raw === 'boolean' ? (raw ? 1 : 0) : Number(raw ?? 0);
        return actual === Number(eqNum[2]);
    }
    return true;
}

function evaluateFilter(row: MemoryRow, filter?: string): boolean {
    if (!filter || !filter.trim()) return true;
    const parts: string[] = [];
    let depth = 0;
    let start = 0;
    const upper = filter.toUpperCase();
    for (let i = 0; i < filter.length; i++) {
        if (filter[i] === '(') depth++;
        else if (filter[i] === ')') depth = Math.max(0, depth - 1);
        else if (depth === 0 && upper.slice(i, i + 5) === ' AND ') {
            parts.push(filter.slice(start, i));
            i += 4;
            start = i + 1;
        }
    }
    parts.push(filter.slice(start));
    return parts.every((p) => evaluateClause(row, p));
}

function createInMemoryDbCheckProvider(
    entities: EntityInfo[],
    world: VisitorsWorldModule['VISITORS_ENGAGEMENT_WORLD'],
    platformKey: 'sqlserver' | 'postgresql',
) {
    const formatUuid = (id: string): string => (platformKey === 'sqlserver' ? id.toUpperCase() : id.toLowerCase());
    const tables: Record<string, MemoryRow[]> = {
        'MJ: Users': world.users.map((u) => ({ ...u, ID: formatUuid(u.ID) })),
        'MJ: Jurisdictions': world.jurisdictions.map((j) => ({ ...j, ID: formatUuid(j.ID) })),
        'MJ: Public Endpoints': world.publicEndpoints.map((e) => ({ ...e, ID: formatUuid(e.ID) })),
        'MJ: Conversations': world.widgetConversations.map((c) => ({ ...c, ID: formatUuid(c.ID) })),
        'MJ: AI Agent Notes': world.widgetNotes.map((n) => ({ ...n, ID: formatUuid(n.ID) })),
        'MJ: Visitors': [],
        'MJ: Engagement Events': [],
    };

    const makeEntityProxy = (entityName: string, initial: MemoryRow) => {
        const state: MemoryRow = { ...initial };
        const entity: Record<string, unknown> = {
            LatestResult: { CompleteMessage: '' },
            NewRecord() {
                if (!state.ID) state.ID = formatUuid(crypto.randomUUID());
            },
            async Load(id: string) {
                const found = (tables[entityName] ?? []).find((r) => UUIDsEqual(String(r.ID), String(id)));
                if (!found) return false;
                for (const k of Object.keys(state)) delete state[k];
                Object.assign(state, found);
                return true;
            },
            async Save() {
                const rows = tables[entityName] ?? [];
                if (!state.ID) state.ID = formatUuid(crypto.randomUUID());
                if (entityName === 'MJ: Visitors' && typeof state.VisitorKeyHash === 'string') {
                    const dup = rows.find(
                        (r) =>
                            !UUIDsEqual(String(r.ID), String(state.ID)) &&
                            String(r.VisitorKeyHash ?? '').toLowerCase() === String(state.VisitorKeyHash).toLowerCase(),
                    );
                    if (dup) {
                        entity.LatestResult = { CompleteMessage: 'UQ_Visitor_VisitorKeyHash violation' };
                        return false;
                    }
                }
                const idx = rows.findIndex((r) => UUIDsEqual(String(r.ID), String(state.ID)));
                if (idx >= 0) rows[idx] = { ...state };
                else rows.push({ ...state });
                tables[entityName] = rows;
                return true;
            },
            async Delete() {
                const rows = tables[entityName] ?? [];
                const idx = rows.findIndex((r) => UUIDsEqual(String(r.ID), String(state.ID)));
                if (idx >= 0) rows.splice(idx, 1);
                return true;
            },
        };
        return new Proxy(entity, {
            get(target, prop: string) {
                if (prop in target) return target[prop];
                if (typeof prop === 'string' && prop.endsWith('Object')) {
                    const raw = state[prop.slice(0, -6)];
                    return typeof raw === 'string' && raw.trim() ? JSON.parse(raw) : (raw ?? null);
                }
                return state[prop] ?? null;
            },
            set(target, prop: string, value: unknown) {
                if (prop in target) {
                    target[prop] = value;
                    return true;
                }
                if (typeof prop === 'string' && prop.endsWith('Object')) {
                    state[prop.slice(0, -6)] = value == null ? null : JSON.stringify(value);
                    return true;
                }
                state[prop] = value;
                return true;
            },
        });
    };

    return {
        Entities: entities,
        PlatformKey: platformKey,
        ProviderType: 'Database',
        SupportsEntityTransactions: true,
        CurrentUser: new UserInfo(null, {
            ID: formatUuid(world.users[0].ID),
            Name: world.users[0].Name,
            Email: world.users[0].Email,
            Type: 'Owner',
            IsActive: true,
        }),
        EntityByName(name: string) {
            const norm = name.trim().toLowerCase();
            return entities.find((e) => e.Name.toLowerCase() === norm);
        },
        async BeginEntityTransaction() {
            return { IsNested: false, async Commit() {}, async Rollback() {} };
        },
        async GetEntityObject(entityName: string) {
            return makeEntityProxy(entityName, { ID: '' });
        },
        async RunView(params: InMemoryRunViewParams) {
            const rows = (tables[params.EntityName] ?? []).filter((r) => evaluateFilter(r, params.ExtraFilter));
            const sliced = params.MaxRows ? rows.slice(0, params.MaxRows) : rows;
            const results =
                params.ResultType === 'entity_object'
                    ? sliced.map((r) => makeEntityProxy(params.EntityName, r))
                    : sliced.map((r) => ({ ...r }));
            return {
                Success: true,
                Results: results,
                RowCount: results.length,
                TotalRowCount: results.length,
                ExecutionTime: 1,
                ErrorMessage: '',
            };
        },
        async RunViews(paramsList: InMemoryRunViewParams[]) {
            return Promise.all(paramsList.map((p) => this.RunView(p)));
        },
    };
}

describe('visitors-engagement-lifecycle DB check harness regression (TestRatchet)', () => {
    it('executes runVisitorEngagementLifecycleDbCheck(providerOverride) without crashing on RecordEnrichment result assertions (SQL Server)', async () => {
        // Dynamic import loads the ESM integration check script outside packages/MJServer/src/.
        const checkUrl = new URL(
            '../../../../IntegrationTests/checks/visitors-engagement-lifecycle.check.mjs',
            import.meta.url,
        ).href;
        const worldUrl = new URL(
            '../../../../IntegrationTests/world/visitors-engagement-world.mjs',
            import.meta.url,
        ).href;
        const { buildVisitorWorldEntityInfos, runVisitorEngagementLifecycleDbCheck } = (await import(
            /* @vite-ignore */ checkUrl
        )) as VisitorsLifecycleCheckModule;
        const { VISITORS_ENGAGEMENT_WORLD } = (await import(/* @vite-ignore */ worldUrl)) as VisitorsWorldModule;

        const provider = createInMemoryDbCheckProvider(
            buildVisitorWorldEntityInfos(),
            VISITORS_ENGAGEMENT_WORLD,
            'sqlserver',
        );

        const prevProvider: IMetadataProvider | undefined = Metadata.Provider;
        try {
            const res = await runVisitorEngagementLifecycleDbCheck(provider);
            expect(res.passed).toBe(true);
            expect(res.platform).toBe('sqlserver');
        } finally {
            if (prevProvider) {
                SetProvider(prevProvider);
            }
        }
    });

    it('executes runVisitorEngagementLifecycleDbCheck(providerOverride) cleanly under PostgreSQL UUID casing', async () => {
        // Dynamic import loads the ESM integration check script outside packages/MJServer/src/.
        const checkUrl = new URL(
            '../../../../IntegrationTests/checks/visitors-engagement-lifecycle.check.mjs',
            import.meta.url,
        ).href;
        const worldUrl = new URL(
            '../../../../IntegrationTests/world/visitors-engagement-world.mjs',
            import.meta.url,
        ).href;
        const { buildVisitorWorldEntityInfos, runVisitorEngagementLifecycleDbCheck } = (await import(
            /* @vite-ignore */ checkUrl
        )) as VisitorsLifecycleCheckModule;
        const { VISITORS_ENGAGEMENT_WORLD } = (await import(/* @vite-ignore */ worldUrl)) as VisitorsWorldModule;

        const provider = createInMemoryDbCheckProvider(
            buildVisitorWorldEntityInfos(),
            VISITORS_ENGAGEMENT_WORLD,
            'postgresql',
        );

        const prevProvider: IMetadataProvider | undefined = Metadata.Provider;
        try {
            const res = await runVisitorEngagementLifecycleDbCheck(provider);
            expect(res.passed).toBe(true);
            expect(res.platform).toBe('postgresql');
        } finally {
            if (prevProvider) {
                SetProvider(prevProvider);
            }
        }
    });

    it.each(['sqlserver', 'postgresql'] as const)(
        'verifySqlLevelEnrichmentConsentRace exercises %s conditional UPDATE fail-closed rejection (OPENJSON / jsonb_typeof)',
        async (platformKey) => {
            // Dynamic import loads the ESM integration check script outside packages/MJServer/src/.
            const checkUrl = new URL(
                '../../../../IntegrationTests/checks/visitors-engagement-lifecycle.check.mjs',
                import.meta.url,
            ).href;
            const worldUrl = new URL(
                '../../../../IntegrationTests/world/visitors-engagement-world.mjs',
                import.meta.url,
            ).href;
            const { buildVisitorWorldEntityInfos, verifySqlLevelEnrichmentConsentRace } = (await import(
                /* @vite-ignore */ checkUrl
            )) as VisitorsLifecycleCheckModule;
            const { VISITORS_ENGAGEMENT_WORLD } = (await import(/* @vite-ignore */ worldUrl)) as VisitorsWorldModule;

            const entities = buildVisitorWorldEntityInfos();
            const visitorsEntity = entities.find((e) => e.Name === 'MJ: Visitors');
            expect(visitorsEntity).toBeDefined();

            const baseProvider = createInMemoryDbCheckProvider(entities, VISITORS_ENGAGEMENT_WORLD, platformKey);
            const visitorEntity = await baseProvider.GetEntityObject('MJ: Visitors');
            visitorEntity.NewRecord();
            visitorEntity.VisitorKeyHash = 'a'.repeat(64);
            visitorEntity.TrackingConsentState = 'Granted';
            visitorEntity.IdentityConfidence = 'Anonymous';
            visitorEntity.IsErased = false;
            visitorEntity.Configuration = JSON.stringify({
                ConsentCategories: { enrichment: true, analytics: true },
            });
            expect(await visitorEntity.Save()).toBe(true);
            const visitorId = String(visitorEntity.ID);

            let mutatedConfig: string | null = null;
            const sqlCapableProvider = {
                ...baseProvider,
                QuoteSchemaAndView(schema: string, obj: string) {
                    return platformKey === 'postgresql' ? `"${schema}"."${obj}"` : `[${schema}].[${obj}]`;
                },
                QuoteIdentifier(name: string) {
                    return platformKey === 'postgresql' ? `"${name}"` : `[${name}]`;
                },
                BuildParameterPlaceholder(index: number) {
                    return platformKey === 'postgresql' ? `$${index + 1}` : `@p${index}`;
                },
                async ExecuteSQL(query: string, params: unknown[] = []) {
                    if (query.includes('SET') && query.includes('Configuration') && !query.includes('EnrichmentProfile')) {
                        mutatedConfig = String(params[0] ?? '');
                        const reloaded = await baseProvider.GetEntityObject('MJ: Visitors');
                        if (await reloaded.Load(String(params[1]))) {
                            reloaded.Configuration = mutatedConfig;
                            await reloaded.Save();
                        }
                        return [];
                    }
                    // Simulate SQL Server OPENJSON / PostgreSQL jsonb_typeof fail-closed evaluation:
                    // enrichment must be strict boolean true (or omitted) when ConsentCategories is present.
                    const parsed = mutatedConfig ? (JSON.parse(mutatedConfig) as { ConsentCategories?: Record<string, unknown> }) : null;
                    const enrichmentVal = parsed?.ConsentCategories?.enrichment;
                    const allowed = enrichmentVal === undefined || enrichmentVal === true;
                    return [{ UpdatedCount: allowed ? 1 : 0 }];
                },
            };

            const outcome = await verifySqlLevelEnrichmentConsentRace(
                sqlCapableProvider,
                visitorsEntity!,
                visitorId,
                baseProvider.CurrentUser,
            );
            expect(outcome.raceInjected).toBe(true);
            expect(outcome.observedUpdatedCount).toBe(0);
            expect(outcome.result.Success).toBe(false);
            expect(outcome.result.Reason).toBe('enrichment_opt_out');
            if (platformKey === 'postgresql') {
                expect(outcome.observedConditionalSql).toContain('jsonb_typeof');
            } else {
                expect(outcome.observedConditionalSql).toContain('OPENJSON');
            }
        },
    );
});
