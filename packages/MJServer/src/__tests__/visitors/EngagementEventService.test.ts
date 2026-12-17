import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express, { type Application } from 'express';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    EntityInfo,
    InMemoryLocalStorageProvider,
    LocalCacheManager,
    UserInfo,
    type IMetadataProvider,
    type IRunViewProvider,
    type PostCommitTask,
    type PostCommitToken,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import { MJGlobal, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { BaseWorkHandler, WorkQueueEngine } from '@memberjunction/work-queue-engine';
import type { WorkContext, WorkJson, WorkMessage } from '@memberjunction/work-queue-core';
import { BotEventClassifier, ClassifyEngagementEvent } from '../../visitors/BotEventClassifier.js';
import { CoreVisitorService, HashVisitorKey } from '../../visitors/CoreVisitorService.js';
import {
    BoundEventOccurredAt,
    BuildRetroactiveAttributionSQL,
    ConfigureEngagementWorkQueue,
    DEFAULT_OCCURRED_AT_MAX_FUTURE_MS,
    DEFAULT_OCCURRED_AT_MAX_PAST_MS,
    ENGAGEMENT_INGEST_HANDLER_KEY,
    EngagementEventService,
    EngagementIngestWorkHandler,
    ExtractReferrerHost,
    SanitizePageURL,
    type EngagementBatchProcessResult,
    type EngagementIngestWorkPayload,
    type NormalizedEngagementEventItem,
    type RetroactiveAttributionSQLOptions,
} from '../../visitors/EngagementEventService.js';
import {
    CreateEngagementBeaconRouter,
    type PublicEdgePolicyRecord,
} from '../../visitors/EngagementBeaconRouter.js';

interface MemoryRow {
    ID: string;
    [key: string]: unknown;
}

class MemoryEntityProxy {
    public LatestResult: { CompleteMessage: string } = { CompleteMessage: '' };

    public constructor(
        private readonly entityName: string,
        private readonly tables: Map<string, MemoryRow[]>,
        private readonly state: MemoryRow,
        private readonly failEntityName?: string,
    ) {}

    public NewRecord(): void {
        if (!this.state.ID) {
            this.state.ID = crypto.randomUUID();
        }
    }

    public async Save(): Promise<boolean> {
        if (this.failEntityName === this.entityName) {
            this.LatestResult = { CompleteMessage: `Simulated persistence error for ${this.entityName}` };
            return false;
        }
        const rows = this.tables.get(this.entityName) ?? [];
        if (!this.state.ID) {
            this.state.ID = crypto.randomUUID();
        }
        const idx = rows.findIndex((r) => UUIDsEqual(r.ID, this.state.ID));
        if (idx >= 0) {
            rows[idx] = { ...this.state };
        } else {
            rows.push({ ...this.state });
        }
        this.tables.set(this.entityName, rows);
        return true;
    }

    public CreateProxy(): Record<string, unknown> {
        const host: Record<string, unknown> = {
            LatestResult: this.LatestResult,
            NewRecord: () => this.NewRecord(),
            Save: async () => {
                const ok = await this.Save();
                host.LatestResult = this.LatestResult;
                return ok;
            },
        };
        return new Proxy(host, {
            get: (target, prop: string) => {
                if (prop in target) {
                    return target[prop];
                }
                if (prop.endsWith('Object')) {
                    const base = prop.slice(0, -6);
                    const raw = this.state[base];
                    return typeof raw === 'string' && raw.trim() ? JSON.parse(raw) : raw ?? null;
                }
                return this.state[prop] ?? null;
            },
            set: (target, prop: string, value: unknown) => {
                if (prop in target) {
                    target[prop] = value;
                    return true;
                }
                this.state[prop] = value;
                return true;
            },
        });
    }
}

function evaluateClause(row: MemoryRow, clause: string): boolean {
    const trimmed = clause.trim();
    if (!trimmed) {
        return true;
    }
    if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
        const inner = trimmed.slice(1, -1).trim();
        const orSplit = inner.split(/\s+OR\s+/i);
        if (orSplit.length > 1) {
            return orSplit.some((branch) => evaluateFilter(row, branch));
        }
        return evaluateFilter(row, inner);
    }
    const isNullMatch = trimmed.match(/^([A-Za-z0-9_]+)\s+IS\s+NULL$/i);
    if (isNullMatch) {
        return row[isNullMatch[1]] == null;
    }
    const inMatch = trimmed.match(/^([A-Za-z0-9_]+)\s+IN\s*\(([^)]+)\)$/i);
    if (inMatch) {
        const vals = inMatch[2]
            .split(',')
            .map((v) => v.trim().replace(/^'|'$/g, '').replace(/''/g, "'").toLowerCase());
        return vals.includes(String(row[inMatch[1]] ?? '').toLowerCase());
    }
    const eqStr = trimmed.match(/^([A-Za-z0-9_]+)\s*=\s*'((?:''|[^'])*)'$/i);
    if (eqStr) {
        return String(row[eqStr[1]] ?? '').toLowerCase() === eqStr[2].replace(/''/g, "'").toLowerCase();
    }
    const eqNum = trimmed.match(/^([A-Za-z0-9_]+)\s*=\s*(\d+)$/i);
    if (eqNum) {
        const raw = row[eqNum[1]];
        const actual = typeof raw === 'boolean' ? (raw ? 1 : 0) : Number(raw ?? 0);
        return actual === Number(eqNum[2]);
    }
    return true;
}

function evaluateFilter(row: MemoryRow, filter: string | undefined): boolean {
    if (!filter || !filter.trim()) {
        return true;
    }
    // Split top-level AND clauses while keeping parenthesized expressions intact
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

function createEventTestHarness(failEntityName?: string): {
    Provider: IMetadataProvider & IRunViewProvider;
    Tables: Map<string, MemoryRow[]>;
    User: UserInfo;
} {
    const tables = new Map<string, MemoryRow[]>([
        ['MJ: Visitors', []],
        ['MJ: Engagement Events', []],
        ['MJ: Jurisdictions', [
            { ID: '10000000-0000-0000-0000-000000000001', Code: 'DE', Name: 'Germany', Type: 'Country', Status: 'Active' },
            { ID: '10000000-0000-0000-0000-000000000002', Code: 'US', Name: 'United States', Type: 'Country', Status: 'Active' },
        ]],
    ]);

    const entities: EntityInfo[] = [
        new EntityInfo({ ID: '30000000-0000-0000-0000-000000000001', Name: 'MJ: Visitors', EntityFields: [] }),
        new EntityInfo({ ID: '30000000-0000-0000-0000-000000000002', Name: 'MJ: Engagement Events', EntityFields: [] }),
    ];

    const provider = {
        Entities: entities,
        EntityByName(name: string): EntityInfo | undefined {
            return entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase());
        },
        async GetEntityObject<T>(entityName: string): Promise<T> {
            return new MemoryEntityProxy(entityName, tables, { ID: '' }, failEntityName).CreateProxy() as T;
        },
        async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
            const rows = (tables.get(params.EntityName) ?? []).filter((r) => evaluateFilter(r, params.ExtraFilter));
            const sliced = params.MaxRows ? rows.slice(0, params.MaxRows) : rows;
            const results =
                params.ResultType === 'entity_object'
                    ? sliced.map((r) => new MemoryEntityProxy(params.EntityName, tables, { ...r }, failEntityName).CreateProxy() as T)
                    : sliced.map((r) => ({ ...r }) as T);
            return {
                Success: true,
                Results: results,
                UserViewRunID: '',
                RowCount: results.length,
                TotalRowCount: results.length,
                ExecutionTime: 1,
                ErrorMessage: '',
            };
        },
        async RunViews<T>(paramsList: RunViewParams[]): Promise<RunViewResult<T>[]> {
            return Promise.all(paramsList.map((p) => this.RunView<T>(p)));
        },
    } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider & IRunViewProvider;

    const user = { ID: '90000000-0000-0000-0000-000000000001', Name: 'System', Email: 'system@memberjunction.org' } as UserInfo;
    return { Provider: provider, Tables: tables, User: user };
}

describe('BotEventClassifier — bots, link scanners, headless crawlers, and human browsers', () => {
    it('classifies real human browsers with IsMachineEvent = false', () => {
        const humanAgents = [
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
        ];
        for (const ua of humanAgents) {
            const res = BotEventClassifier.Classify({ UserAgent: ua });
            expect(res.IsMachineEvent).toBe(false);
            expect(res.Category).toBe('Human');
        }
    });

    it('flags crawlers, email link scanners, headless browsers, HTTP libraries, prefetch headers, and missing UA with IsMachineEvent = true', () => {
        expect(ClassifyEngagementEvent({ UserAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' })).toMatchObject({
            IsMachineEvent: true,
            Category: 'Crawler',
        });
        expect(ClassifyEngagementEvent({ UserAgent: 'Mozilla/5.0 AppleWebKit/537.36 (compatible; GPTBot/1.2)' })).toMatchObject({
            IsMachineEvent: true,
            Category: 'Crawler',
        });
        expect(ClassifyEngagementEvent({ UserAgent: 'Barracuda Sentinel Link Scanner' })).toMatchObject({
            IsMachineEvent: true,
            Category: 'LinkScanner',
        });
        expect(ClassifyEngagementEvent({ UserAgent: 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)' })).toMatchObject({
            IsMachineEvent: true,
            Category: 'LinkScanner',
        });
        expect(ClassifyEngagementEvent({ UserAgent: 'Mozilla/5.0 HeadlessChrome/131.0.0.0 Safari/537.36' })).toMatchObject({
            IsMachineEvent: true,
            Category: 'HeadlessBrowser',
        });
        expect(ClassifyEngagementEvent({ UserAgent: 'curl/8.7.1' })).toMatchObject({
            IsMachineEvent: true,
            Category: 'HttpClient',
        });
        expect(ClassifyEngagementEvent({ UserAgent: 'Mozilla/5.0 Chrome/131.0', IsWebDriver: true })).toMatchObject({
            IsMachineEvent: true,
            Category: 'HeadlessBrowser',
        });
        expect(ClassifyEngagementEvent({ UserAgent: 'Mozilla/5.0 Chrome/131.0', PurposeHeader: 'prefetch' })).toMatchObject({
            IsMachineEvent: true,
            Category: 'Prefetch',
        });
        expect(ClassifyEngagementEvent({ UserAgent: '' })).toMatchObject({
            IsMachineEvent: true,
            Category: 'MissingUserAgent',
        });
    });
});

describe('EngagementEventService & engagement.ingest WorkQueue handler', () => {
    beforeEach(() => {
        EngagementEventService.Instance.ResetBufferForTesting();
    });

    it('registers EngagementIngestWorkHandler under engagement.ingest in ClassFactory', () => {
        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseWorkHandler, ENGAGEMENT_INGEST_HANDLER_KEY);
        expect(reg).toBeDefined();
        expect(reg?.SubClass).toBe(EngagementIngestWorkHandler);
    });

    it('buffers high-throughput events, hashes mj_vid before queueing, classifies bots, and flushes via engagement.ingest publisher', async () => {
        const publishedBatches: EngagementIngestWorkPayload[] = [];
        EngagementEventService.Instance.Configure({
            FlushIntervalMs: 60_000,
            MaxBatchSize: 2,
            MaxBufferedEvents: 100,
            PublishBatch: async (payload) => {
                publishedBatches.push(payload);
            },
        });

        const rawKey = 'raw_cookie_never_in_queue_secret';
        const batchRes = EngagementEventService.Instance.EnqueueBatch([
            {
                EventType: 'Page View',
                Channel: 'Web',
                RawVisitorKey: rawKey,
                PageURL: 'https://user:pass@example.com/pricing?utm_source=google#secret-frag',
                ReferrerHost: 'https://www.google.com/search?q=mj',
                UTMSource: 'google',
                BotSignals: { UserAgent: 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36' },
            },
            {
                EventType: 'Page CTA',
                Channel: 'Web',
                RawVisitorKey: rawKey,
                PageURL: 'https://example.com/pricing',
                BotSignals: { UserAgent: 'Proofpoint URL Defense' },
            },
            {
                EventType: 'Form Start',
                Channel: 'Web',
                RawVisitorKey: rawKey,
                BotSignals: { UserAgent: 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36' },
            },
        ]);

        expect(batchRes.AcceptedCount).toBe(3);
        expect(batchRes.RejectedCount).toBe(0);
        expect(batchRes.MachineEventCount).toBe(1);

        await EngagementEventService.Instance.Flush();

        expect(publishedBatches.length).toBeGreaterThanOrEqual(2);
        const allQueuedEvents = publishedBatches.flatMap((b) => b.Events);
        expect(allQueuedEvents).toHaveLength(3);

        // Raw cookie secret MUST NOT appear anywhere in WorkQueue payloads
        expect(JSON.stringify(publishedBatches)).not.toContain(rawKey);
        expect(allQueuedEvents[0].VisitorKeyHash).toBe(HashVisitorKey(rawKey));
        expect(allQueuedEvents[0].IsMachineEvent).toBe(false);
        expect(allQueuedEvents[0].PageURL).toBe('https://example.com/pricing?utm_source=google');
        expect(allQueuedEvents[0].ReferrerHost).toBe('www.google.com');
        expect(allQueuedEvents[1].IsMachineEvent).toBe(true);

        expect(SanitizePageURL('javascript:alert(1)')).toBeNull();
        expect(ExtractReferrerHost('https://News.YCombinator.com/item?id=1')).toBe('news.ycombinator.com');
    });

    it('processes engagement.ingest WorkQueue batches, enforces consent/erasure, and attributes pre-signup events retroactively via COALESCE(e.PrincipalRecordID, v.PrincipalRecordID)', async () => {
        const harness = createEventTestHarness();
        const published: EngagementIngestWorkPayload[] = [];
        EngagementEventService.Instance.Configure({
            FlushIntervalMs: 60_000,
            MaxBatchSize: 10,
            AutoCreateVisitors: true,
            PublishBatch: async (payload) => {
                published.push(payload);
            },
        });

        const rawKey = 'pre-signup-visitor-cookie';
        EngagementEventService.Instance.EnqueueBatch([
            {
                EventType: 'Page View',
                Channel: 'Web',
                RawVisitorKey: rawKey,
                PageURL: 'https://example.com/features',
                UTMSource: 'google',
                UTMCampaign: 'q4-launch',
                JurisdictionCode: 'US',
                OccurredAt: '2026-12-10T10:00:00.000Z',
                BotSignals: { UserAgent: 'Mozilla/5.0 Chrome/131.0 Safari/537.36' },
            },
            {
                EventType: 'Page CTA',
                Channel: 'Web',
                RawVisitorKey: rawKey,
                PageURL: 'https://example.com/features',
                JurisdictionCode: 'US',
                OccurredAt: '2026-12-10T10:05:00.000Z',
                BotSignals: { UserAgent: 'Googlebot/2.1' },
            },
            {
                EventType: 'Page View',
                Channel: 'Web',
                RawVisitorKey: 'eu-no-consent-cookie',
                JurisdictionCode: 'DE',
                OccurredAt: '2026-12-10T10:06:00.000Z',
                BotSignals: { UserAgent: 'Mozilla/5.0 Chrome/131.0 Safari/537.36' },
            },
        ]);
        await EngagementEventService.Instance.Flush();
        expect(published).toHaveLength(1);

        // Execute the real EngagementIngestWorkHandler against the buffered WorkQueue payload
        const handler = new EngagementIngestWorkHandler();
        handler.BindExecutionContext({ ContextUser: harness.User, Provider: harness.Provider });
        const mockContext: WorkContext = {
            MessageID: 'msg-1',
            DeliveryID: 'del-1',
            SubscriptionName: 'engagement.ingest-worker',
            Attempt: 1,
            Signal: new AbortController().signal,
            Log: {
                Info: vi.fn(),
                Warn: vi.fn(),
                Error: vi.fn(),
            },
        };
        const message: WorkMessage<EngagementIngestWorkPayload & WorkJson> = {
            MessageID: 'msg-1',
            TopicName: 'engagement.ingest',
            Payload: published[0] as EngagementIngestWorkPayload & WorkJson,
            PublishedAt: new Date(),
        };

        const outcome = await handler.Handle(message, mockContext);
        expect(outcome.Kind).toBe('Complete');

        // 2 US events persisted (1 human + 1 bot); 1 DE event without consent skipped with NO Visitor row created
        const storedEvents = harness.Tables.get('MJ: Engagement Events') ?? [];
        expect(storedEvents).toHaveLength(2);
        expect(storedEvents.filter((e) => e.IsMachineEvent === true)).toHaveLength(1);
        expect(storedEvents.every((e) => e.PrincipalRecordID == null)).toBe(true);
        const storedVisitors = harness.Tables.get('MJ: Visitors') ?? [];
        expect(storedVisitors).toHaveLength(1);
        expect(storedVisitors[0].VisitorKeyHash).toBe(HashVisitorKey(rawKey));

        // Now promote visitor to verified principal (simulating form signup / login)
        const principal = {
            EntityID: '30000000-0000-0000-0000-000000000009',
            RecordID: '40000000-0000-0000-0000-000000000099',
        };
        const promoted = await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            { RawVisitorKey: rawKey, Principal: principal, ResolutionSource: 'Form Submit' },
            harness.User,
            harness.Provider,
        );
        expect(promoted.Success).toBe(true);

        // Verify canonical retroactive SQL uses LEFT JOIN Visitor + COALESCE(e.PrincipalRecordID, v.PrincipalRecordID)
        const sqlText = BuildRetroactiveAttributionSQL({
            SchemaName: '__mj',
            PrincipalEntityID: principal.EntityID,
            PrincipalRecordID: principal.RecordID,
        });
        expect(sqlText).toContain('LEFT JOIN __mj.Visitor AS v ON v.ID = e.VisitorID');
        expect(sqlText).toContain('COALESCE(e.PrincipalRecordID, v.PrincipalRecordID)');
        expect(sqlText).toContain('e.IsMachineEvent = 0');

        // QueryRetroactiveAttribution attributes the pre-signup human event retroactively and excludes the bot hit
        const attributed = await EngagementEventService.Instance.QueryRetroactiveAttribution(
            { Principal: principal, ExcludeMachineEvents: true },
            harness.User,
            harness.Provider,
        );
        expect(attributed).toHaveLength(1);
        expect(attributed[0].EventType).toBe('Page View');
        expect(attributed[0].EventPrincipalRecordID).toBeNull();
        expect(attributed[0].EffectivePrincipalRecordID).toBe(principal.RecordID);
        expect(attributed[0].AttributedRetroactively).toBe(true);
        expect(attributed[0].IsMachineEvent).toBe(false);
    });

    it('dead-letters malformed payloads and retries transient persistence failures in EngagementIngestWorkHandler', async () => {
        const harness = createEventTestHarness('MJ: Engagement Events');
        const handler = new EngagementIngestWorkHandler();
        handler.BindExecutionContext({ ContextUser: harness.User, Provider: harness.Provider });
        const mockContext: WorkContext = {
            MessageID: 'msg-err',
            DeliveryID: 'del-err',
            SubscriptionName: 'engagement.ingest-worker',
            Attempt: 1,
            Signal: new AbortController().signal,
            Log: { Info: vi.fn(), Warn: vi.fn(), Error: vi.fn() },
        };

        const badOutcome = await handler.Handle(
            {
                MessageID: 'msg-bad',
                TopicName: 'engagement.ingest',
                Payload: {} as EngagementIngestWorkPayload & WorkJson,
                PublishedAt: new Date(),
            },
            mockContext,
        );
        expect(badOutcome.Kind).toBe('DeadLetter');

        const retryOutcome = await handler.Handle(
            {
                MessageID: 'msg-retry',
                TopicName: 'engagement.ingest',
                Payload: {
                    BatchID: 'b-1',
                    EnqueuedAt: new Date().toISOString(),
                    Events: [
                        {
                            EventType: 'Page View',
                            Channel: 'Web',
                            VisitorID: null,
                            VisitorKeyHash: null,
                            PrincipalEntityID: null,
                            PrincipalRecordID: null,
                            SourceEntityID: null,
                            SourceRecordID: null,
                            SplitTestID: null,
                            SplitTestVariantID: null,
                            CampaignCode: null,
                            UTMSource: null,
                            UTMMedium: null,
                            UTMCampaign: null,
                            UTMTerm: null,
                            UTMContent: null,
                            ClickID: null,
                            ReferrerHost: null,
                            PageURL: 'https://example.com',
                            SessionID: null,
                            IsMachineEvent: false,
                            Properties: null,
                            OccurredAt: new Date().toISOString(),
                            JurisdictionCode: 'US',
                            GlobalPrivacyControl: false,
                        },
                    ],
                } as EngagementIngestWorkPayload & WorkJson,
                PublishedAt: new Date(),
            },
            mockContext,
        );
        expect(retryOutcome.Kind).toBe('Retry');
    });

    it('rejects oversized RawVisitorKey cleanly without throwing and enforces opt-in consent on merged canonical jurisdiction', async () => {
        const oversizedRes = EngagementEventService.Instance.EnqueueEvent({
            EventType: 'Page View',
            Channel: 'Web',
            RawVisitorKey: 'k'.repeat(300),
            BotSignals: { UserAgent: 'Mozilla/5.0 Chrome/131.0' },
        });
        expect(oversizedRes.Accepted).toBe(false);
        expect(oversizedRes.DroppedReason).toBe('invalid_visitor_key');

        const harness = createEventTestHarness();
        // Source visitor has no jurisdiction; canonical target is in DE (opt-in) with Unknown consent
        const source = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'merged-src-no-jur', TrackingConsentState: 'Unknown' },
            harness.User,
            harness.Provider,
        );
        const canonicalDe = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'merged-canonical-de', JurisdictionCode: 'DE', TrackingConsentState: 'Unknown' },
            harness.User,
            harness.Provider,
        );
        const mergeRes = await CoreVisitorService.Instance.MergeVisitorIdentity(
            { SourceVisitorID: source.Visitor.ID, TargetVisitorID: canonicalDe.Visitor.ID },
            harness.User,
            harness.Provider,
        );
        expect(mergeRes.Success).toBe(true);

        // Batch only references source's hash (canonicalDe was not in initial visitorsByHash lookup)
        const batchResult = await EngagementEventService.Instance.ProcessIngestBatch(
            [
                {
                    EventType: 'Page View',
                    Channel: 'Web',
                    VisitorID: null,
                    VisitorKeyHash: source.VisitorKeyHash,
                    PrincipalEntityID: null,
                    PrincipalRecordID: null,
                    SourceEntityID: null,
                    SourceRecordID: null,
                    SplitTestID: null,
                    SplitTestVariantID: null,
                    CampaignCode: null,
                    UTMSource: null,
                    UTMMedium: null,
                    UTMCampaign: null,
                    UTMTerm: null,
                    UTMContent: null,
                    ClickID: null,
                    ReferrerHost: null,
                    PageURL: 'https://example.com/de-merged',
                    SessionID: null,
                    IsMachineEvent: false,
                    Properties: null,
                    OccurredAt: '2026-12-12T12:00:00.000Z',
                    JurisdictionCode: null,
                    GlobalPrivacyControl: false,
                },
            ],
            harness.User,
            harness.Provider,
        );
        expect(batchResult.PersistedCount).toBe(0);
        expect(batchResult.SkippedConsentOrErasedCount).toBe(1);
    });

    it('persists MJ: Engagement Events via dialect-neutral ExecuteSQL when AllowCreateAPI is false (production metadata configuration)', async () => {
        const persistedRows: MemoryRow[] = [];
        const eventsEntityInfo = new EntityInfo({
            ID: '30000000-0000-0000-0000-000000000002',
            Name: 'MJ: Engagement Events',
            SchemaName: '__mj',
            BaseTable: 'EngagementEvent',
            AllowCreateAPI: false,
            EntityFields: [],
        });
        const tables = new Map<string, MemoryRow[]>([
            ['MJ: Visitors', []],
            ['MJ: Engagement Events', persistedRows],
            ['MJ: Jurisdictions', []],
        ]);
        const user = { ID: '90000000-0000-0000-0000-000000000001', Name: 'System', Email: 'system@memberjunction.org' } as UserInfo;
        const executeSQL = vi.fn(async (sql: string, params?: unknown[]) => {
            expect(sql).toContain('INSERT INTO [__mj].[EngagementEvent]');
            expect(sql).toContain('@p0');
            expect(params).toBeDefined();
            const id = String(params?.[0] ?? crypto.randomUUID());
            persistedRows.push({
                ID: id,
                EventType: String(params?.[4] ?? 'Page View'),
                Channel: String(params?.[5] ?? 'Web'),
                PageURL: params?.[18] ?? null,
                IsMachineEvent: Boolean(params?.[20]),
            });
            return [];
        });

        const serverProvider = {
            Entities: [eventsEntityInfo],
            ConfigData: { MJCoreSchemaName: '__mj' },
            QuoteSchemaAndView: (schema: string, table: string) => `[${schema}].[${table}]`,
            QuoteIdentifier: (col: string) => `[${col}]`,
            BuildParameterPlaceholder: (idx: number) => `@p${idx}`,
            ExecuteSQL: executeSQL,
            EntityByName(name: string): EntityInfo | undefined {
                return name.trim().toLowerCase() === 'mj: engagement events' ? eventsEntityInfo : undefined;
            },
            async GetEntityObject<T>(entityName: string): Promise<T> {
                const state: MemoryRow = { ID: '' };
                const host: Record<string, unknown> = {
                    EntityInfo: eventsEntityInfo,
                    LatestResult: { CompleteMessage: '' },
                    NewRecord: () => {
                        if (!state.ID) state.ID = crypto.randomUUID();
                    },
                    Validate: () => ({ Success: true, Errors: [] }),
                    Save: async () => {
                        host.LatestResult = { CompleteMessage: `Create API is disabled for ${entityName}` };
                        return false;
                    },
                };
                return new Proxy(host, {
                    get: (target, prop: string) => (prop in target ? target[prop] : state[prop] ?? null),
                    set: (target, prop: string, value: unknown) => {
                        if (prop in target) target[prop] = value;
                        else state[prop] = value;
                        return true;
                    },
                }) as T;
            },
            async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                const rows = (tables.get(params.EntityName) ?? []).filter((r) => evaluateFilter(r, params.ExtraFilter));
                return {
                    Success: true,
                    Results: rows.map((r) => ({ ...r }) as T),
                    UserViewRunID: '',
                    RowCount: rows.length,
                    TotalRowCount: rows.length,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                };
            },
            async RunViews<T>(paramsList: RunViewParams[]): Promise<RunViewResult<T>[]> {
                return Promise.all(paramsList.map((p) => this.RunView<T>(p)));
            },
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider & IRunViewProvider;

        const result = await EngagementEventService.Instance.ProcessIngestBatch(
            [
                {
                    EventType: 'Page View',
                    Channel: 'Web',
                    VisitorID: null,
                    VisitorKeyHash: null,
                    PrincipalEntityID: null,
                    PrincipalRecordID: null,
                    SourceEntityID: null,
                    SourceRecordID: null,
                    SplitTestID: null,
                    SplitTestVariantID: null,
                    CampaignCode: null,
                    UTMSource: null,
                    UTMMedium: null,
                    UTMCampaign: null,
                    UTMTerm: null,
                    UTMContent: null,
                    ClickID: null,
                    ReferrerHost: null,
                    PageURL: 'https://example.com/telemetry',
                    SessionID: null,
                    IsMachineEvent: false,
                    Properties: null,
                    OccurredAt: '2026-12-12T12:00:00.000Z',
                    JurisdictionCode: 'US',
                    GlobalPrivacyControl: false,
                },
            ],
            user,
            serverProvider,
        );

        expect(result.ErrorCount).toBe(0);
        expect(result.PersistedCount).toBe(1);
        expect(result.PersistedEventIDs).toHaveLength(1);
        expect(executeSQL).toHaveBeenCalledTimes(1);
        expect(persistedRows).toHaveLength(1);

        // Verify PostgreSQL dialect quoting & $1 placeholders work identically
        const pgExecuteSQL = vi.fn(async (sql: string, params?: unknown[]) => {
            expect(sql).toContain('INSERT INTO "__mj"."EngagementEvent" ("ID",');
            expect(sql).toContain('$1');
            expect(params).toBeDefined();
            return [];
        });
        const pgProvider = {
            ...serverProvider,
            QuoteSchemaAndView: (schema: string, table: string) => `"${schema}"."${table}"`,
            QuoteIdentifier: (col: string) => `"${col}"`,
            BuildParameterPlaceholder: (idx: number) => `$${idx + 1}`,
            ExecuteSQL: pgExecuteSQL,
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider & IRunViewProvider;

        const pgResult = await EngagementEventService.Instance.ProcessIngestBatch(
            [
                {
                    EventType: 'Page CTA',
                    Channel: 'Web',
                    VisitorID: null,
                    VisitorKeyHash: null,
                    PrincipalEntityID: null,
                    PrincipalRecordID: null,
                    SourceEntityID: null,
                    SourceRecordID: null,
                    SplitTestID: null,
                    SplitTestVariantID: null,
                    CampaignCode: null,
                    UTMSource: null,
                    UTMMedium: null,
                    UTMCampaign: null,
                    UTMTerm: null,
                    UTMContent: null,
                    ClickID: null,
                    ReferrerHost: null,
                    PageURL: 'https://example.com/pg-telemetry',
                    SessionID: null,
                    IsMachineEvent: false,
                    Properties: null,
                    OccurredAt: '2026-12-12T12:05:00.000Z',
                    JurisdictionCode: 'US',
                    GlobalPrivacyControl: false,
                },
            ],
            user,
            pgProvider,
        );
        expect(pgResult.ErrorCount).toBe(0);
        expect(pgResult.PersistedCount).toBe(1);
        expect(pgExecuteSQL).toHaveBeenCalledTimes(1);
    });

    it('retrying a partially failed batch must not duplicate already-persisted events', async () => {
        const makeNormalized = (
            overrides: Partial<NormalizedEngagementEventItem> = {},
        ): NormalizedEngagementEventItem => ({
            EventType: 'Page View',
            Channel: 'Web',
            VisitorID: null,
            VisitorKeyHash: null,
            PrincipalEntityID: null,
            PrincipalRecordID: null,
            SourceEntityID: null,
            SourceRecordID: null,
            SplitTestID: null,
            SplitTestVariantID: null,
            CampaignCode: null,
            UTMSource: null,
            UTMMedium: null,
            UTMCampaign: null,
            UTMTerm: null,
            UTMContent: null,
            ClickID: null,
            ReferrerHost: null,
            PageURL: null,
            SessionID: null,
            IsMachineEvent: false,
            Properties: null,
            OccurredAt: new Date().toISOString(),
            JurisdictionCode: 'US',
            GlobalPrivacyControl: false,
            ...overrides,
        });

        const inserted: string[] = [];
        const provider = {
            Entities: [],
            EntityByName: () => undefined,
            async GetEntityObject<T>(): Promise<T> {
                const entity: Record<string, unknown> = {
                    ID: '',
                    SplitTestID: null,
                    EntityInfo: { AllowCreateAPI: true },
                    LatestResult: { CompleteMessage: 'uniqueidentifier conversion failed' },
                    NewRecord(): void {},
                    async Save(): Promise<boolean> {
                        if (entity.SplitTestID === 'not-a-uuid') {
                            return false;
                        }
                        const id = typeof entity.ID === 'string' && entity.ID.trim()
                            ? entity.ID
                            : crypto.randomUUID();
                        entity.ID = id;
                        inserted.push(id);
                        return true;
                    },
                };
                return entity as T;
            },
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const handler = new EngagementIngestWorkHandler();
        handler.BindExecutionContext({
            ContextUser: { ID: '90000000-0000-0000-0000-000000000001', Name: 'System', Email: 'system@memberjunction.org' } as UserInfo,
            Provider: provider,
        });
        const msg: WorkMessage<EngagementIngestWorkPayload & WorkJson> = {
            MessageID: 'm',
            TopicName: 'engagement.ingest',
            PublishedAt: new Date(),
            Payload: {
                BatchID: 'b1',
                EnqueuedAt: new Date().toISOString(),
                Events: [makeNormalized(), makeNormalized({ SplitTestID: 'not-a-uuid' })],
            } as EngagementIngestWorkPayload & WorkJson,
        };
        const ctx: WorkContext = {
            MessageID: 'm',
            DeliveryID: 'd1',
            SubscriptionName: 'engagement.ingest-worker',
            Attempt: 1,
            Signal: new AbortController().signal,
            Log: { Info: () => undefined, Warn: () => undefined, Error: () => undefined },
        };

        await handler.Handle(msg, ctx);
        await handler.Handle(msg, { ...ctx, Attempt: 2 });
        expect(inserted.length).toBe(1);
    });

    it('sanitizes invalid UUID fields to null in normalizeEvent and assigns a deterministic EventID', () => {
        const validUuid = '11111111-2222-3333-4444-555555555555';
        const badResult = EngagementEventService.Instance.EnqueueEvent({
            EventType: 'Split Test Expose',
            Channel: 'Web',
            VisitorID: 'not-a-uuid',
            SplitTestID: 'bad-split-test',
            SplitTestVariantID: 'bad-variant',
            SourceEntityID: 'bad-entity-id',
            SourceRecordID: 'rec-1',
            PrincipalEntityID: 'bad-principal-entity',
            PrincipalRecordID: 'user-1',
            BotSignals: { UserAgent: 'Mozilla/5.0 Chrome/131.0' },
        });
        expect(badResult.Accepted).toBe(true);
        expect(badResult.NormalizedEvent?.EventID).toMatch(
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
        );
        expect(badResult.NormalizedEvent?.VisitorID).toBeNull();
        expect(badResult.NormalizedEvent?.SplitTestID).toBeNull();
        expect(badResult.NormalizedEvent?.SplitTestVariantID).toBeNull();
        expect(badResult.NormalizedEvent?.SourceEntityID).toBeNull();
        expect(badResult.NormalizedEvent?.SourceRecordID).toBeNull();
        expect(badResult.NormalizedEvent?.PrincipalEntityID).toBeNull();
        expect(badResult.NormalizedEvent?.PrincipalRecordID).toBeNull();

        const validResult = EngagementEventService.Instance.EnqueueEvent({
            EventType: 'Split Test Expose',
            Channel: 'Web',
            VisitorID: validUuid,
            SplitTestID: validUuid,
            SplitTestVariantID: validUuid,
            SourceEntityID: validUuid,
            SourceRecordID: 'page-42',
            BotSignals: { UserAgent: 'Mozilla/5.0 Chrome/131.0' },
        });
        expect(validResult.Accepted).toBe(true);
        expect(validResult.NormalizedEvent?.VisitorID).toBe(validUuid);
        expect(validResult.NormalizedEvent?.SplitTestID).toBe(validUuid);
        expect(validResult.NormalizedEvent?.SplitTestVariantID).toBe(validUuid);
        expect(validResult.NormalizedEvent?.SourceEntityID).toBe(validUuid);
        expect(validResult.NormalizedEvent?.SourceRecordID).toBe('page-42');
    });

    it('handles cross-replica duplicate-key inserts idempotently and retries only transient failures without duplicating saved events', async () => {
        const persistedById = new UUIDMap<string>();
        let transientFailureRemaining = 1;
        const eventsEntityInfo = new EntityInfo({
            ID: '30000000-0000-0000-0000-000000000002',
            Name: 'MJ: Engagement Events',
            SchemaName: '__mj',
            BaseTable: 'EngagementEvent',
            AllowCreateAPI: false,
            EntityFields: [],
        });
        const directProvider = {
            Entities: [eventsEntityInfo],
            ConfigData: { MJCoreSchemaName: '__mj' },
            QuoteSchemaAndView: (schema: string, table: string) => `"${schema}"."${table}"`,
            QuoteIdentifier: (col: string) => `"${col}"`,
            BuildParameterPlaceholder: (idx: number) => `$${idx + 1}`,
            EntityByName: (name: string) =>
                name.trim().toLowerCase() === 'mj: engagement events' ? eventsEntityInfo : undefined,
            async GetEntityObject<T>(): Promise<T> {
                const state: Record<string, unknown> = { ID: '' };
                const host: Record<string, unknown> = {
                    EntityInfo: eventsEntityInfo,
                    LatestResult: { CompleteMessage: '' },
                    NewRecord: () => undefined,
                    Validate: () => ({ Success: true, Errors: [] }),
                    Save: async () => false,
                };
                return new Proxy(host, {
                    get: (target, prop: string) => (prop in target ? target[prop] : state[prop] ?? null),
                    set: (target, prop: string, value: unknown) => {
                        if (prop in target) target[prop] = value;
                        else state[prop] = value;
                        return true;
                    },
                }) as T;
            },
            async ExecuteSQL(_sql: string, params?: unknown[]): Promise<Record<string, unknown>[]> {
                const id = String(params?.[0] ?? '');
                const pageUrl = String(params?.[18] ?? '');
                if (pageUrl.includes('flaky') && transientFailureRemaining > 0) {
                    transientFailureRemaining--;
                    throw new Error('ETIMEDOUT transient connection reset');
                }
                if (persistedById.Has(id)) {
                    const dupErr = Object.assign(
                        new Error('duplicate key value violates unique constraint "PK_EngagementEvent"'),
                        { code: '23505' },
                    );
                    throw dupErr;
                }
                persistedById.Set(id, pageUrl);
                return [];
            },
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const eventAId = crypto.randomUUID();
        const eventBId = crypto.randomUUID();
        const payload: EngagementIngestWorkPayload = {
            BatchID: 'b-cross-replica',
            EnqueuedAt: new Date().toISOString(),
            Events: [
                {
                    EventID: eventAId,
                    EventType: 'Page View',
                    Channel: 'Web',
                    VisitorID: null,
                    VisitorKeyHash: null,
                    PrincipalEntityID: null,
                    PrincipalRecordID: null,
                    SourceEntityID: null,
                    SourceRecordID: null,
                    SplitTestID: null,
                    SplitTestVariantID: null,
                    CampaignCode: null,
                    UTMSource: null,
                    UTMMedium: null,
                    UTMCampaign: null,
                    UTMTerm: null,
                    UTMContent: null,
                    ClickID: null,
                    ReferrerHost: null,
                    PageURL: 'https://example.com/ok',
                    SessionID: null,
                    IsMachineEvent: false,
                    Properties: null,
                    OccurredAt: new Date().toISOString(),
                    JurisdictionCode: 'US',
                    GlobalPrivacyControl: false,
                },
                {
                    EventID: eventBId,
                    EventType: 'Page View',
                    Channel: 'Web',
                    VisitorID: null,
                    VisitorKeyHash: null,
                    PrincipalEntityID: null,
                    PrincipalRecordID: null,
                    SourceEntityID: null,
                    SourceRecordID: null,
                    SplitTestID: null,
                    SplitTestVariantID: null,
                    CampaignCode: null,
                    UTMSource: null,
                    UTMMedium: null,
                    UTMCampaign: null,
                    UTMTerm: null,
                    UTMContent: null,
                    ClickID: null,
                    ReferrerHost: null,
                    PageURL: 'https://example.com/flaky',
                    SessionID: null,
                    IsMachineEvent: false,
                    Properties: null,
                    OccurredAt: new Date().toISOString(),
                    JurisdictionCode: 'US',
                    GlobalPrivacyControl: false,
                },
            ],
        };
        const user = { ID: '90000000-0000-0000-0000-000000000001', Name: 'System', Email: 'system@memberjunction.org' } as UserInfo;
        const msg: WorkMessage<EngagementIngestWorkPayload & WorkJson> = {
            MessageID: 'msg-x-replica',
            TopicName: 'engagement.ingest',
            PublishedAt: new Date(),
            Payload: payload as EngagementIngestWorkPayload & WorkJson,
        };
        const ctx: WorkContext = {
            MessageID: 'msg-x-replica',
            DeliveryID: 'del-1',
            SubscriptionName: 'engagement.ingest-worker',
            Attempt: 1,
            Signal: new AbortController().signal,
            Log: { Info: vi.fn(), Warn: vi.fn(), Error: vi.fn() },
        };

        // Replica 1: Event A persists, Event B transiently fails -> Outcome.Retry
        const replica1 = new EngagementIngestWorkHandler();
        replica1.BindExecutionContext({ ContextUser: user, Provider: directProvider });
        const attempt1 = await replica1.Handle(msg, ctx);
        expect(attempt1.Kind).toBe('Retry');
        expect(persistedById.Size).toBe(1);

        // Replica 2 (fresh instance, no in-memory state): Event A hits PK 23505 -> idempotent skip; Event B persists -> Complete
        const replica2 = new EngagementIngestWorkHandler();
        replica2.BindExecutionContext({ ContextUser: user, Provider: directProvider });
        const attempt2 = await replica2.Handle(msg, { ...ctx, Attempt: 2 });
        expect(attempt2.Kind).toBe('Complete');
        expect(persistedById.Size).toBe(2);
        expect(persistedById.Has(eventAId)).toBe(true);
        expect(persistedById.Has(eventBId)).toBe(true);
    });

    it('produces identical FirstTouchAttribution and LastTouchAttribution snapshots regardless of event arrival order (metamorphic)', async () => {
        const makeBatchForVisitor = (visitorKeyHash: string): NormalizedEngagementEventItem[] => [
            {
                EventID: crypto.randomUUID(),
                EventType: 'Page View',
                Channel: 'Web',
                VisitorID: null,
                VisitorKeyHash: visitorKeyHash,
                PrincipalEntityID: null,
                PrincipalRecordID: null,
                SourceEntityID: null,
                SourceRecordID: null,
                SplitTestID: null,
                SplitTestVariantID: null,
                CampaignCode: 'cmp-first',
                UTMSource: 'google',
                UTMMedium: 'cpc',
                UTMCampaign: 'first-touch',
                UTMTerm: null,
                UTMContent: null,
                ClickID: null,
                ReferrerHost: 'google.com',
                PageURL: 'https://example.com/landing',
                SessionID: 'sess-1',
                IsMachineEvent: false,
                Properties: null,
                OccurredAt: '2026-12-15T08:00:00.000Z',
                JurisdictionCode: 'US',
                GlobalPrivacyControl: false,
            },
            {
                EventID: crypto.randomUUID(),
                EventType: 'Page CTA',
                Channel: 'Web',
                VisitorID: null,
                VisitorKeyHash: visitorKeyHash,
                PrincipalEntityID: null,
                PrincipalRecordID: null,
                SourceEntityID: null,
                SourceRecordID: null,
                SplitTestID: null,
                SplitTestVariantID: null,
                CampaignCode: 'cmp-mid',
                UTMSource: 'blog',
                UTMMedium: 'organic',
                UTMCampaign: 'middle-touch',
                UTMTerm: null,
                UTMContent: null,
                ClickID: null,
                ReferrerHost: 'blog.example.com',
                PageURL: 'https://example.com/pricing',
                SessionID: 'sess-2',
                IsMachineEvent: false,
                Properties: null,
                OccurredAt: '2026-12-15T09:00:00.000Z',
                JurisdictionCode: 'US',
                GlobalPrivacyControl: false,
            },
            {
                EventID: crypto.randomUUID(),
                EventType: 'Form Submit',
                Channel: 'Web',
                VisitorID: null,
                VisitorKeyHash: visitorKeyHash,
                PrincipalEntityID: null,
                PrincipalRecordID: null,
                SourceEntityID: null,
                SourceRecordID: null,
                SplitTestID: null,
                SplitTestVariantID: null,
                CampaignCode: 'cmp-last',
                UTMSource: 'newsletter',
                UTMMedium: 'email',
                UTMCampaign: 'last-touch',
                UTMTerm: null,
                UTMContent: null,
                ClickID: null,
                ReferrerHost: 'mail.example.com',
                PageURL: 'https://example.com/signup',
                SessionID: 'sess-3',
                IsMachineEvent: false,
                Properties: null,
                OccurredAt: '2026-12-15T10:00:00.000Z',
                JurisdictionCode: 'US',
                GlobalPrivacyControl: false,
            },
        ];

        const forwardHarness = createEventTestHarness();
        const forwardHash = HashVisitorKey('metamorphic-forward-cookie');
        const forwardEvents = makeBatchForVisitor(forwardHash);
        await EngagementEventService.Instance.ProcessIngestBatch(
            forwardEvents,
            forwardHarness.User,
            forwardHarness.Provider,
        );

        const reversedHarness = createEventTestHarness();
        const reversedHash = HashVisitorKey('metamorphic-reversed-cookie');
        const reversedEvents = [...makeBatchForVisitor(reversedHash)].reverse();
        await EngagementEventService.Instance.ProcessIngestBatch(
            reversedEvents,
            reversedHarness.User,
            reversedHarness.Provider,
        );

        const forwardVisitor = await CoreVisitorService.Instance.FindVisitorByHash(
            forwardHash,
            forwardHarness.User,
            forwardHarness.Provider,
        );
        const reversedVisitor = await CoreVisitorService.Instance.FindVisitorByHash(
            reversedHash,
            reversedHarness.User,
            reversedHarness.Provider,
        );

        expect(forwardVisitor?.FirstTouchAttributionObject).toEqual(reversedVisitor?.FirstTouchAttributionObject);
        expect(forwardVisitor?.LastTouchAttributionObject).toEqual(reversedVisitor?.LastTouchAttributionObject);
        expect(forwardVisitor?.FirstTouchAttributionObject?.UTMCampaign).toBe('first-touch');
        expect(forwardVisitor?.LastTouchAttributionObject?.UTMCampaign).toBe('last-touch');
        expect(new Date(forwardVisitor!.FirstSeenAt).toISOString()).toBe('2026-12-15T08:00:00.000Z');
        expect(new Date(reversedVisitor!.FirstSeenAt).toISOString()).toBe('2026-12-15T08:00:00.000Z');
        expect(new Date(forwardVisitor!.LastSeenAt).toISOString()).toBe('2026-12-15T10:00:00.000Z');
        expect(new Date(reversedVisitor!.LastSeenAt).toISOString()).toBe('2026-12-15T10:00:00.000Z');
    });

    it('bounds client-supplied OccurredAt timestamps to [now - 24h, now + 5min] and falls back to server receipt time otherwise', () => {
        const nowMs = Date.parse('2026-12-15T12:00:00.000Z');
        const nowIso = new Date(nowMs).toISOString();
        const validPast = new Date(nowMs - 2 * 60 * 60 * 1000).toISOString();
        const validNearFuture = new Date(nowMs + 2 * 60 * 1000).toISOString();
        const tooOld = new Date(nowMs - DEFAULT_OCCURRED_AT_MAX_PAST_MS - 60_000).toISOString();
        const tooFuture = new Date(nowMs + DEFAULT_OCCURRED_AT_MAX_FUTURE_MS + 60_000).toISOString();

        expect(BoundEventOccurredAt(validPast, nowMs)).toBe(validPast);
        expect(BoundEventOccurredAt(validNearFuture, nowMs)).toBe(validNearFuture);
        expect(BoundEventOccurredAt(tooOld, nowMs)).toBe(nowIso);
        expect(BoundEventOccurredAt(tooFuture, nowMs)).toBe(nowIso);
        expect(BoundEventOccurredAt('not-a-timestamp', nowMs)).toBe(nowIso);
        expect(BoundEventOccurredAt(undefined, nowMs)).toBe(nowIso);

        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date(nowMs));
            const ancient = EngagementEventService.Instance.EnqueueEvent({
                EventType: 'Page View',
                Channel: 'Web',
                OccurredAt: '2020-01-01T00:00:00.000Z',
                BotSignals: { UserAgent: 'Mozilla/5.0 Chrome/131.0' },
            });
            expect(ancient.NormalizedEvent?.OccurredAt).toBe(nowIso);

            const farFuture = EngagementEventService.Instance.EnqueueEvent({
                EventType: 'Page View',
                Channel: 'Web',
                OccurredAt: '2099-01-01T00:00:00.000Z',
                BotSignals: { UserAgent: 'Mozilla/5.0 Chrome/131.0' },
            });
            expect(farFuture.NormalizedEvent?.OccurredAt).toBe(nowIso);

            const inWindow = EngagementEventService.Instance.EnqueueEvent({
                EventType: 'Page View',
                Channel: 'Web',
                OccurredAt: validPast,
                BotSignals: { UserAgent: 'Mozilla/5.0 Chrome/131.0' },
            });
            expect(inWindow.NormalizedEvent?.OccurredAt).toBe(validPast);
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not create Visitor rows for unknown opt-in-jurisdiction or GlobalPrivacyControl events during batch processing', async () => {
        const harness = createEventTestHarness();
        const deHash = HashVisitorKey('unknown-de-no-consent-cookie');
        const gpcHash = HashVisitorKey('unknown-us-gpc-cookie');
        const result = await EngagementEventService.Instance.ProcessIngestBatch(
            [
                {
                    EventID: crypto.randomUUID(),
                    EventType: 'Page View',
                    Channel: 'Web',
                    VisitorID: null,
                    VisitorKeyHash: deHash,
                    PrincipalEntityID: null,
                    PrincipalRecordID: null,
                    SourceEntityID: null,
                    SourceRecordID: null,
                    SplitTestID: null,
                    SplitTestVariantID: null,
                    CampaignCode: null,
                    UTMSource: null,
                    UTMMedium: null,
                    UTMCampaign: null,
                    UTMTerm: null,
                    UTMContent: null,
                    ClickID: null,
                    ReferrerHost: null,
                    PageURL: 'https://example.com/de',
                    SessionID: null,
                    IsMachineEvent: false,
                    Properties: null,
                    OccurredAt: new Date().toISOString(),
                    JurisdictionCode: 'DE',
                    GlobalPrivacyControl: false,
                },
                {
                    EventID: crypto.randomUUID(),
                    EventType: 'Page View',
                    Channel: 'Web',
                    VisitorID: null,
                    VisitorKeyHash: gpcHash,
                    PrincipalEntityID: null,
                    PrincipalRecordID: null,
                    SourceEntityID: null,
                    SourceRecordID: null,
                    SplitTestID: null,
                    SplitTestVariantID: null,
                    CampaignCode: null,
                    UTMSource: null,
                    UTMMedium: null,
                    UTMCampaign: null,
                    UTMTerm: null,
                    UTMContent: null,
                    ClickID: null,
                    ReferrerHost: null,
                    PageURL: 'https://example.com/us-gpc',
                    SessionID: null,
                    IsMachineEvent: false,
                    Properties: null,
                    OccurredAt: new Date().toISOString(),
                    JurisdictionCode: 'US',
                    GlobalPrivacyControl: true,
                },
            ],
            harness.User,
            harness.Provider,
        );

        expect(result.PersistedCount).toBe(0);
        expect(result.SkippedConsentOrErasedCount).toBe(2);
        expect(harness.Tables.get('MJ: Visitors') ?? []).toHaveLength(0);
        expect(harness.Tables.get('MJ: Engagement Events') ?? []).toHaveLength(0);
    });

    it('never auto-creates an MJ: Visitors row for IsMachineEvent = true bot hits while still creating one for human hits', async () => {
        EngagementEventService.Instance.Configure({ AutoCreateVisitors: true });
        const harness = createEventTestHarness();
        const botHash = HashVisitorKey('crawler-minted-cookie');
        const humanHash = HashVisitorKey('human-browser-cookie');
        const makeEvent = (visitorKeyHash: string, isMachineEvent: boolean): NormalizedEngagementEventItem => ({
            EventID: crypto.randomUUID(),
            EventType: 'Page View',
            Channel: 'Web',
            VisitorID: null,
            VisitorKeyHash: visitorKeyHash,
            PrincipalEntityID: null,
            PrincipalRecordID: null,
            SourceEntityID: null,
            SourceRecordID: null,
            SplitTestID: null,
            SplitTestVariantID: null,
            CampaignCode: null,
            UTMSource: null,
            UTMMedium: null,
            UTMCampaign: null,
            UTMTerm: null,
            UTMContent: null,
            ClickID: null,
            ReferrerHost: null,
            PageURL: isMachineEvent ? 'https://example.com/crawled' : 'https://example.com/human',
            SessionID: null,
            IsMachineEvent: isMachineEvent,
            Properties: null,
            OccurredAt: new Date().toISOString(),
            JurisdictionCode: 'US',
            GlobalPrivacyControl: false,
        });
        const createSpy = vi.spyOn(CoreVisitorService.Instance, 'GetOrCreateVisitor');
        try {
            await EngagementEventService.Instance.ProcessIngestBatch(
                [makeEvent(botHash, true), makeEvent(humanHash, false)],
                harness.User,
                harness.Provider,
            );

            const visitors = harness.Tables.get('MJ: Visitors') ?? [];
            expect(visitors).toHaveLength(1);
            expect(visitors[0].VisitorKeyHash).toBe(humanHash);
            expect(visitors.some((v) => v.VisitorKeyHash === botHash)).toBe(false);
            expect(createSpy).toHaveBeenCalledTimes(1);
            expect(createSpy.mock.calls[0][0].VisitorKeyHash).toBe(humanHash);
        } finally {
            createSpy.mockRestore();
        }
    });

    it('does not call WorkQueueEngine.Publish on Flush when ConfigureEngagementWorkQueue(false) disables the work queue', async () => {
        const publishSpy = vi.spyOn(WorkQueueEngine.Instance, 'Publish').mockResolvedValue([]);
        try {
            ConfigureEngagementWorkQueue(false, { FlushIntervalMs: 60_000, MaxBatchSize: 10 });
            const enqueued = EngagementEventService.Instance.EnqueueEvent({
                EventType: 'Page View',
                Channel: 'Web',
                PageURL: 'https://example.com/no-queue',
                BotSignals: { UserAgent: 'Mozilla/5.0 Chrome/131.0' },
            });
            expect(enqueued.Accepted).toBe(true);
            expect(EngagementEventService.Instance.PendingCount).toBe(1);

            await EngagementEventService.Instance.Flush();

            expect(EngagementEventService.Instance.PendingCount).toBe(0);
            expect(publishSpy).not.toHaveBeenCalled();
        } finally {
            publishSpy.mockRestore();
        }
    });
});

/** Open (any-origin, no honeypot) endpoint policy for router → worker tests. */
function openEndpoint(PublicKey: string): PublicEdgePolicyRecord {
    return {
        ID: 'ep-1',
        PublicKey,
        Status: 'Active',
        AllowAnyOrigin: true,
        AllowedOrigins: null,
        AllowedFrameDomains: null,
        RequireTurnstile: false,
        Configuration: null,
    };
}

async function withTestServer<T>(app: Application, fn: (baseUrl: string) => Promise<T>): Promise<T> {
    const server = app.listen(0, '127.0.0.1');
    try {
        await new Promise<void>((resolve) => server.once('listening', () => resolve()));
        const { port } = server.address() as AddressInfo;
        return await fn(`http://127.0.0.1:${port}`);
    } finally {
        server.close();
    }
}

describe('router → worker unknown-jurisdiction propagation (H1)', () => {
    const HUMAN_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';

    beforeEach(() => {
        EngagementEventService.Instance.ResetBufferForTesting();
    });

    /** Posts one human page view (no trusted country header) through the real router, then runs the worker. */
    async function ingestThroughRouter(
        harness: ReturnType<typeof createEventTestHarness>,
        options: { Path: 'events' | 'beacon'; VisitorKey?: string; RequireOptInWhenUnknown: boolean },
    ): Promise<{ Published: NormalizedEngagementEventItem[]; Result: EngagementBatchProcessResult }> {
        const published: NormalizedEngagementEventItem[] = [];
        EngagementEventService.Instance.Configure({
            AutoCreateVisitors: true,
            FlushIntervalMs: 60_000,
            PublishBatch: async (batch) => {
                published.push(...batch.Events);
            },
        });
        const app = express();
        app.use(CreateEngagementBeaconRouter({
            ResolveProvider: () => harness.Provider,
            ResolveContextUser: () => harness.User,
            ResolveEndpoint: async (PublicKey) => openEndpoint(PublicKey),
            RequireOptInWhenJurisdictionUnknown: options.RequireOptInWhenUnknown,
        }));
        const body = { EventType: 'Page View', PageURL: 'https://marketing.example.com/', ...(options.VisitorKey ? { VisitorKey: options.VisitorKey } : {}) };
        await withTestServer(app, async (baseUrl) => {
            const res = await fetch(`${baseUrl}/${options.Path}?publicKey=pk_live_marketing_pages`, {
                method: 'POST',
                body: JSON.stringify(body),
                headers: {
                    // navigator.sendBeacon() posts text/plain; /events posts JSON.
                    'content-type': options.Path === 'beacon' ? 'text/plain' : 'application/json',
                    'user-agent': HUMAN_UA,
                    origin: 'https://marketing.example.com',
                },
            });
            expect(res.status).toBe(202);
        });
        await EngagementEventService.Instance.Flush();
        const result = await EngagementEventService.Instance.ProcessIngestBatch(published, harness.User, harness.Provider);
        return { Published: published, Result: result };
    }

    it.each([
        { Path: 'events' as const, Keyed: true },
        { Path: 'events' as const, Keyed: false },
        { Path: 'beacon' as const, Keyed: true },
        { Path: 'beacon' as const, Keyed: false },
    ])('drops /$Path (keyed=$Keyed) events with an unknown edge country when RequireOptInWhenJurisdictionUnknown is true', async ({ Path, Keyed }) => {
        const harness = createEventTestHarness();
        const { Published, Result } = await ingestThroughRouter(harness, {
            Path,
            VisitorKey: Keyed ? `h1-${Path}-keyed` : undefined,
            RequireOptInWhenUnknown: true,
        });

        expect(Published).toHaveLength(1);
        expect(Published[0].RequireOptIn).toBe(true);
        expect(Published[0].VisitorKeyHash).toBe(Keyed ? HashVisitorKey(`h1-${Path}-keyed`) : null);
        expect(Result.PersistedCount).toBe(0);
        expect(Result.SkippedConsentOrErasedCount).toBe(1);
        expect(harness.Tables.get('MJ: Visitors') ?? []).toHaveLength(0);
        expect(harness.Tables.get('MJ: Engagement Events') ?? []).toHaveLength(0);
    });

    it.each([
        { Path: 'events' as const, Keyed: true },
        { Path: 'events' as const, Keyed: false },
        { Path: 'beacon' as const, Keyed: true },
        { Path: 'beacon' as const, Keyed: false },
    ])('persists /$Path (keyed=$Keyed) events with an unknown edge country when RequireOptInWhenJurisdictionUnknown is false', async ({ Path, Keyed }) => {
        const harness = createEventTestHarness();
        const { Published, Result } = await ingestThroughRouter(harness, {
            Path,
            VisitorKey: Keyed ? `h1-${Path}-keyed` : undefined,
            RequireOptInWhenUnknown: false,
        });

        expect(Published).toHaveLength(1);
        expect(Published[0].RequireOptIn).toBe(false);
        // A keyless human request is minted a key when the jurisdiction policy permits it.
        expect(Published[0].VisitorKeyHash).not.toBeNull();
        expect(Result.PersistedCount).toBe(1);
        expect(harness.Tables.get('MJ: Visitors') ?? []).toHaveLength(1);
    });

    it('preserves an explicit Granted grant but blocks a persisted Unknown visitor on the canonical-visitor path', async () => {
        const harness = createEventTestHarness();
        const seenAt = new Date().toISOString();
        const seed = (rawKey: string, consent: 'Granted' | 'Unknown', id: string) => ({
            ID: id,
            VisitorKeyHash: HashVisitorKey(rawKey),
            MergedIntoVisitorID: null,
            IdentityConfidence: 'Anonymous',
            TrackingConsentState: consent,
            // Persisted US jurisdiction must not relax the unknown-edge requirement either.
            JurisdictionID: '10000000-0000-0000-0000-000000000002',
            IsErased: false,
            Configuration: null,
            FirstSeenAt: seenAt,
            LastSeenAt: seenAt,
        });
        harness.Tables.get('MJ: Visitors')?.push(
            seed('h1-granted', 'Granted', '40000000-0000-0000-0000-000000000001'),
            seed('h1-unknown', 'Unknown', '40000000-0000-0000-0000-000000000002'),
        );

        const granted = await ingestThroughRouter(harness, { Path: 'events', VisitorKey: 'h1-granted', RequireOptInWhenUnknown: true });
        expect(granted.Result.PersistedCount).toBe(1);

        const unknown = await ingestThroughRouter(harness, { Path: 'events', VisitorKey: 'h1-unknown', RequireOptInWhenUnknown: true });
        expect(unknown.Result.PersistedCount).toBe(0);
        expect(unknown.Result.SkippedConsentOrErasedCount).toBe(1);
    });

    it('defaults RequireOptIn to false for internal callers that omit it', () => {
        const enqueued = EngagementEventService.Instance.EnqueueEvent({
            EventType: 'Page View',
            BotSignals: { UserAgent: HUMAN_UA },
        });
        expect(enqueued.NormalizedEvent?.RequireOptIn).toBe(false);
        EngagementEventService.Instance.ResetBufferForTesting();
    });
});

describe('deferred ingestion consent & erasure (cross-model review regression, H1–H3)', () => {
    it('enforces consent and erasure through deferred ingestion', async () => {
        const { Provider, User, Tables } = createEventTestHarness();
        const service = EngagementEventService.Instance;
        const events: NormalizedEngagementEventItem[] = [];

        service.ResetBufferForTesting();
        service.Configure({
            AutoCreateVisitors: true,
            PublishBatch: async batch => {
                events.push(...batch.Events);
            },
        });

        const app = express();
        app.use(CreateEngagementBeaconRouter({
            ResolveProvider: () => Provider,
            ResolveContextUser: () => User,
            ResolveEndpoint: async PublicKey => ({
                ID: 'ep-1',
                PublicKey,
                Status: 'Active',
                AllowAnyOrigin: true,
                AllowedOrigins: null,
                AllowedFrameDomains: null,
                RequireTurnstile: false,
                Configuration: null,
            }),
        }));

        const server = app.listen(0, '127.0.0.1');
        try {
            await new Promise<void>(resolve =>
                server.once('listening', resolve)
            );
            const address = server.address();
            if (!address || typeof address === 'string') {
                throw Error('Missing test server port');
            }

            const post = (path: string, body: object, country = '') =>
                fetch(`http://127.0.0.1:${address.port}/${path}?publicKey=pk_live_marketing_pages`, {
                    method: 'POST',
                    body: JSON.stringify(body),
                    headers: {
                        'content-type': 'application/json',
                        'user-agent': 'Mozilla/5.0 Chrome/131.0',
                        origin: 'https://marketing.example.com',
                        'cf-ipcountry': country,
                    },
                });

            const page = { EventType: 'Page View' };

            await post('events', { ...page, VisitorKey: 'a' });
            await post('beacon', page);

            const consent = await post('consent', {
                VisitorKey: 'b',
                TrackingConsentState: 'Unknown',
                JurisdictionCode: 'US',
            });

            expect.soft(await consent.json()).toMatchObject({
                trackingAllowed: false,
            });

            await post('events', { ...page, VisitorKey: 'c' }, 'US');
            expect((await post('forget', { VisitorKey: 'c' })).status)
                .toBe(200);

            await service.Flush();
            const result = await service.ProcessIngestBatch(
                events, User, Provider,
            );

            expect.soft(result.PersistedCount).toBe(0);
            expect(Tables.get('MJ: Visitors')?.some(visitor =>
                visitor.VisitorKeyHash === HashVisitorKey('c') &&
                !visitor.IsErased
            )).toBe(false);
        } finally {
            server.close();
            service.ResetBufferForTesting();
        }
    });
});

describe('in-flight worker racing /forget (H3 TOCTOU)', () => {
    const RACE_KEY = 'in-flight-forget-race-key';

    function buildPiiEvent(overrides: Partial<NormalizedEngagementEventItem> = {}): NormalizedEngagementEventItem {
        return {
            EventID: crypto.randomUUID(),
            EventType: 'Page View',
            Channel: 'Web',
            VisitorID: null,
            VisitorKeyHash: HashVisitorKey(RACE_KEY),
            PrincipalEntityID: null,
            PrincipalRecordID: null,
            SourceEntityID: null,
            SourceRecordID: null,
            SplitTestID: null,
            SplitTestVariantID: null,
            CampaignCode: null,
            UTMSource: null,
            UTMMedium: null,
            UTMCampaign: null,
            UTMTerm: null,
            UTMContent: null,
            ClickID: null,
            ReferrerHost: null,
            PageURL: null,
            SessionID: 'sess-pii-123',
            IsMachineEvent: false,
            Properties: JSON.stringify({ email: 'ada@example.com' }),
            OccurredAt: new Date().toISOString(),
            JurisdictionCode: 'US',
            GlobalPrivacyControl: false,
            RequireOptIn: false,
            ...overrides,
        };
    }

    async function seedGrantedVisitor(harness: ReturnType<typeof createEventTestHarness>): Promise<string> {
        const created = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: RACE_KEY, JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
            harness.User,
            harness.Provider,
        );
        expect(created.ConsentDecision.TrackingAllowed).toBe(true);
        return created.Visitor.ID;
    }

    function expectNoPiiBearingEventSurvives(harness: ReturnType<typeof createEventTestHarness>): void {
        for (const row of harness.Tables.get('MJ: Engagement Events') ?? []) {
            expect(row.SessionID ?? null).toBeNull();
            expect(row.Properties ?? null).toBeNull();
            expect(row.ClickID ?? null).toBeNull();
            expect(String(row.PageURL ?? '')).not.toContain('?');
        }
    }

    it('skips the event when /forget commits after the batch preload resolved the visitor (fresh BypassCache pre-insert check)', async () => {
        const harness = createEventTestHarness();
        await seedGrantedVisitor(harness);
        const service = CoreVisitorService.Instance;
        const realPreload = service.FindVisitorsByHashes.bind(service);
        const preload = vi.spyOn(service, 'FindVisitorsByHashes').mockImplementation(async (hashes, user, provider) => {
            const staleMap = await realPreload(hashes, user, provider);
            // `/forget` commits right after the worker loaded (non-erased) visitor state.
            const forgot = await service.ForgetVisitor({ RawVisitorKey: RACE_KEY }, harness.User, harness.Provider);
            expect(forgot.Success).toBe(true);
            return staleMap;
        });
        const findByHash = vi.spyOn(service, 'FindVisitorByHash');
        try {
            const result = await EngagementEventService.Instance.ProcessIngestBatch([buildPiiEvent()], harness.User, harness.Provider);
            expect(result.PersistedCount).toBe(0);
            expect(result.SkippedConsentOrErasedCount).toBe(1);
            expect(harness.Tables.get('MJ: Engagement Events') ?? []).toHaveLength(0);
            expect(findByHash).toHaveBeenCalledWith(
                HashVisitorKey(RACE_KEY),
                harness.User,
                harness.Provider,
                expect.objectContaining({ BypassCache: true }),
            );
        } finally {
            preload.mockRestore();
            findByHash.mockRestore();
        }
    });

    it('anonymizes the just-inserted event when /forget commits during the INSERT itself (post-insert re-check)', async () => {
        const harness = createEventTestHarness();
        const visitorID = await seedGrantedVisitor(harness);
        let forgetCommitted = false;
        const racingProvider = {
            ...harness.Provider,
            async GetEntityObject<T>(entityName: string, user?: UserInfo): Promise<T> {
                const entity = await harness.Provider.GetEntityObject<T>(entityName, user);
                if (entityName !== 'MJ: Engagement Events') {
                    return entity;
                }
                const host = entity as T & { Save: () => Promise<boolean> };
                const realSave = host.Save;
                host.Save = async () => {
                    // `/forget` commits after the pre-insert check but before this INSERT is visible, so its own
                    // event anonymization pass cannot see the row we are about to write.
                    const forgot = await CoreVisitorService.Instance.ForgetVisitor(
                        { RawVisitorKey: RACE_KEY },
                        harness.User,
                        harness.Provider,
                    );
                    forgetCommitted = forgot.Success;
                    return realSave();
                };
                return host;
            },
        } as IMetadataProvider & IRunViewProvider;

        const event = buildPiiEvent({ PageURL: 'https://marketing.example.com/pricing?email=ada@example.com', ClickID: 'gclid-pii' });
        const result = await EngagementEventService.Instance.ProcessIngestBatch([event], harness.User, racingProvider);

        expect(forgetCommitted).toBe(true);
        expect(result.PersistedCount).toBe(0);
        expect(result.SkippedConsentOrErasedCount).toBe(1);
        const rows = harness.Tables.get('MJ: Engagement Events') ?? [];
        expect(rows).toHaveLength(1);
        expect(UUIDsEqual(String(rows[0].VisitorID), visitorID)).toBe(true);
        expect(rows[0].PageURL).toBe('https://marketing.example.com/pricing');
        expectNoPiiBearingEventSurvives(harness);
    });

    it('fails closed (retryable, nothing persisted) when the batch visitor preload RunView fails', async () => {
        const harness = createEventTestHarness();
        await seedGrantedVisitor(harness);
        const failingProvider = {
            ...harness.Provider,
            async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                if (params.EntityName === 'MJ: Visitors') {
                    return { Success: false, Results: [], UserViewRunID: '', RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: 'db unavailable' };
                }
                return harness.Provider.RunView<T>(params);
            },
        } as IMetadataProvider & IRunViewProvider;

        await expect(
            EngagementEventService.Instance.ProcessIngestBatch([buildPiiEvent()], harness.User, failingProvider),
        ).rejects.toThrow(/batch visitor lookup failed: db unavailable/);
        expect(harness.Tables.get('MJ: Engagement Events') ?? []).toHaveLength(0);
    });

    it('fails closed when the visitor jurisdiction lookup fails instead of silently dropping the opt-in requirement', async () => {
        const harness = createEventTestHarness();
        await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: RACE_KEY, JurisdictionCode: 'DE', TrackingConsentState: 'Unknown' },
            harness.User,
            harness.Provider,
        );
        const failingProvider = {
            ...harness.Provider,
            async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                if (params.EntityName === 'MJ: Jurisdictions') {
                    return { Success: false, Results: [], UserViewRunID: '', RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: 'jurisdiction table locked' };
                }
                return harness.Provider.RunView<T>(params);
            },
        } as IMetadataProvider & IRunViewProvider;

        await expect(
            EngagementEventService.Instance.ProcessIngestBatch(
                [buildPiiEvent({ JurisdictionCode: null })],
                harness.User,
                failingProvider,
            ),
        ).rejects.toThrow(/jurisdiction lookup failed: jurisdiction table locked/);
        expect(harness.Tables.get('MJ: Engagement Events') ?? []).toHaveLength(0);
    });

    it('never restores erased attribution when /forget commits between erasure check and visitor touch save', async () => {
        const harness = createEventTestHarness();
        const visitorID = await seedGrantedVisitor(harness);
        const service = CoreVisitorService.Instance;
        const realApply = service.ApplyTouchAttributionIfNotErased.bind(service);
        const applySpy = vi.spyOn(service, 'ApplyTouchAttributionIfNotErased').mockImplementation(async (...args) => {
            // `/forget` commits right as the worker enters attribution touch update.
            await service.ForgetVisitor({ RawVisitorKey: RACE_KEY }, harness.User, harness.Provider);
            return realApply(...args);
        });
        try {
            const event = buildPiiEvent({ UTMSource: 'rehydrated-source' });
            const result = await EngagementEventService.Instance.ProcessIngestBatch([event], harness.User, harness.Provider);
            expect(result.PersistedCount).toBe(0);
            expect(result.SkippedConsentOrErasedCount).toBe(1);
            const visitorRow = (harness.Tables.get('MJ: Visitors') ?? []).find((r) => UUIDsEqual(r.ID, visitorID));
            expect(visitorRow?.IsErased).toBe(true);
            expect(visitorRow?.FirstTouchAttribution ?? null).toBeNull();
            expect(visitorRow?.LastTouchAttribution ?? null).toBeNull();
            expect(harness.Tables.get('MJ: Engagement Events') ?? []).toHaveLength(0);
        } finally {
            applySpy.mockRestore();
        }
    });

    it('scrubs leftover event PII on retry when post-insert anonymization transiently failed on the first attempt', async () => {
        const harness = createEventTestHarness();
        await seedGrantedVisitor(harness);
        const service = CoreVisitorService.Instance;
        const realAnonymize = service.AnonymizeEngagementEventIDs.bind(service);
        let anonymizeCalls = 0;
        const anonymizeSpy = vi.spyOn(service, 'AnonymizeEngagementEventIDs').mockImplementation(async (ids, user, provider) => {
            anonymizeCalls++;
            if (anonymizeCalls === 1) {
                throw new Error('ETIMEDOUT transient scrub failure');
            }
            return realAnonymize(ids, user, provider);
        });
        const racingProvider = {
            ...harness.Provider,
            async GetEntityObject<T>(entityName: string, user?: UserInfo): Promise<T> {
                const entity = await harness.Provider.GetEntityObject<T>(entityName, user);
                if (entityName !== 'MJ: Engagement Events') {
                    return entity;
                }
                const host = entity as T & { Save: () => Promise<boolean> };
                const realSave = host.Save;
                host.Save = async () => {
                    await service.ForgetVisitor({ RawVisitorKey: RACE_KEY }, harness.User, harness.Provider);
                    return realSave();
                };
                return host;
            },
        } as IMetadataProvider & IRunViewProvider;

        const event = buildPiiEvent({ PageURL: 'https://marketing.example.com/demo?token=secret', ClickID: 'click-pii' });
        try {
            const attempt1 = await EngagementEventService.Instance.ProcessIngestBatch([event], harness.User, racingProvider, {
                BatchID: 'retry-scrub-batch',
            });
            expect(attempt1.TransientErrorCount).toBe(1);
            // Attempt 1 inserted the row before scrub threw; Attempt 2 (even redelivered as Attempt = 1 after a
            // worker restart without IsRetry) sees IsErased=true and still scrubs the leftover PII.
            const attempt2 = await EngagementEventService.Instance.ProcessIngestBatch([event], harness.User, harness.Provider, {
                BatchID: 'retry-scrub-batch',
            });
            expect(attempt2.TransientErrorCount).toBe(0);
            expect(attempt2.SkippedConsentOrErasedCount).toBe(1);
            expectNoPiiBearingEventSurvives(harness);
        } finally {
            anonymizeSpy.mockRestore();
        }
    });

    it('drops and does not attribute event when visitor opts out after batch preload', async () => {
        const harness = createEventTestHarness();
        const visitorID = await seedGrantedVisitor(harness);
        let optedOutAfterPreload = false;
        const preloadRaceProvider = {
            ...harness.Provider,
            async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                const res = await harness.Provider.RunView<T>(params);
                if (
                    !optedOutAfterPreload &&
                    params.EntityName === 'MJ: Visitors' &&
                    typeof params.ExtraFilter === 'string' &&
                    params.ExtraFilter.includes(' IN ')
                ) {
                    optedOutAfterPreload = true;
                    await CoreVisitorService.Instance.UpdateConsentState(
                        { RawVisitorKey: RACE_KEY, TrackingConsentState: 'Denied', GlobalPrivacyControl: true },
                        harness.User,
                        harness.Provider,
                    );
                }
                return res;
            },
        } as IMetadataProvider & IRunViewProvider;

        const event = buildPiiEvent({ RequireOptIn: true, JurisdictionCode: null, UTMSource: 'post-preload-utm' });
        const result = await EngagementEventService.Instance.ProcessIngestBatch([event], harness.User, preloadRaceProvider);
        expect(optedOutAfterPreload).toBe(true);
        expect(result.PersistedCount).toBe(0);
        expect(result.SkippedConsentOrErasedCount).toBe(1);
        const visitorRow = (harness.Tables.get('MJ: Visitors') ?? []).find((r) => UUIDsEqual(r.ID, visitorID));
        expect(visitorRow?.TrackingConsentState).toBe('Denied');
        expect(visitorRow?.FirstTouchAttribution ?? null).toBeNull();
        expect(harness.Tables.get('MJ: Engagement Events') ?? []).toHaveLength(0);
    });

    it('clears VisitorID on post-insert opt-out scrub so QueryRetroactiveAttribution never surfaces skipped events', async () => {
        const harness = createEventTestHarness();
        const visitorID = await seedGrantedVisitor(harness);
        await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            {
                VisitorID: visitorID,
                Principal: { EntityID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', RecordID: 'contact-retro-1' },
                ResolutionSource: 'Login',
            },
            harness.User,
            harness.Provider,
        );
        let optedOutDuringInsert = false;
        const insertRaceProvider = {
            ...harness.Provider,
            async GetEntityObject<T>(entityName: string, user?: UserInfo): Promise<T> {
                const entity = await harness.Provider.GetEntityObject<T>(entityName, user);
                if (entityName !== 'MJ: Engagement Events') {
                    return entity;
                }
                const host = entity as T & { Save: () => Promise<boolean> };
                const realSave = host.Save;
                host.Save = async () => {
                    if (!optedOutDuringInsert) {
                        optedOutDuringInsert = true;
                        await CoreVisitorService.Instance.UpdateConsentState(
                            { RawVisitorKey: RACE_KEY, TrackingConsentState: 'Denied', GlobalPrivacyControl: true },
                            harness.User,
                            harness.Provider,
                        );
                    }
                    return realSave();
                };
                return host;
            },
        } as IMetadataProvider & IRunViewProvider;

        const event = buildPiiEvent({ UTMSource: 'retro-optout-utm' });
        const result = await EngagementEventService.Instance.ProcessIngestBatch([event], harness.User, insertRaceProvider);
        expect(optedOutDuringInsert).toBe(true);
        expect(result.PersistedCount).toBe(0);
        expect(result.SkippedConsentOrErasedCount).toBe(1);

        const retro = await EngagementEventService.Instance.QueryRetroactiveAttribution(
            { Principal: { EntityID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', RecordID: 'contact-retro-1' } },
            harness.User,
            harness.Provider,
        );
        expect(retro).toHaveLength(0);
    });
});

describe('BuildRetroactiveAttributionSQL — PostgreSQL dialect support (TestRatchet)', () => {
    it('emits PostgreSQL boolean literals and double-quoted identifiers when Platform is postgresql', () => {
        const pgOptions: RetroactiveAttributionSQLOptions = {
            SchemaName: '__mj',
            Platform: 'postgresql',
            PrincipalEntityID: '30000000-0000-0000-0000-000000000001',
            PrincipalRecordID: '40000000-0000-0000-0000-000000000001',
            SplitTestID: '50000000-0000-0000-0000-000000000001',
            SinceISO: '2026-12-01T00:00:00.000Z',
        };
        const sql = BuildRetroactiveAttributionSQL(pgOptions);
        expect(sql).toContain('FROM "__mj"."EngagementEvent" AS e');
        expect(sql).toContain('LEFT JOIN "__mj"."Visitor" AS v ON v."ID" = e."VisitorID"');
        expect(sql).toContain('e."IsMachineEvent" = FALSE');
        expect(sql).toContain('COALESCE(v."IsErased", FALSE) = FALSE');
        expect(sql).toContain(`COALESCE(e."PrincipalEntityID", v."PrincipalEntityID") = '30000000-0000-0000-0000-000000000001'`);
        expect(sql).toContain(`LOWER(COALESCE(e."PrincipalRecordID", v."PrincipalRecordID")) = '40000000-0000-0000-0000-000000000001'`);
        expect(sql).toContain('ORDER BY e."OccurredAt" ASC, e."ID" ASC');
        expect(sql).not.toContain('= 0');
    });

    it('infers PostgreSQL dialect from Provider.PlatformKey and preserves SQL Server default output', () => {
        const pgViaProvider = BuildRetroactiveAttributionSQL({
            SchemaName: '__mj',
            Provider: { PlatformKey: 'postgresql' },
        });
        expect(pgViaProvider).toContain('FROM "__mj"."EngagementEvent" AS e');
        expect(pgViaProvider).toContain('e."IsMachineEvent" = FALSE');
        expect(pgViaProvider).toContain('COALESCE(v."IsErased", FALSE) = FALSE');

        const defaultSql = BuildRetroactiveAttributionSQL({
            SchemaName: '__mj',
            PrincipalEntityID: '30000000-0000-0000-0000-000000000001',
            PrincipalRecordID: '40000000-0000-0000-0000-000000000001',
        });
        expect(defaultSql).toContain('FROM __mj.EngagementEvent AS e');
        expect(defaultSql).toContain('LEFT JOIN __mj.Visitor AS v ON v.ID = e.VisitorID');
        expect(defaultSql).toContain('e.IsMachineEvent = 0');
        expect(defaultSql).toContain('COALESCE(v.IsErased, 0) = 0');
    });
});

function splitTopLevelSql(expr: string, keyword: 'AND' | 'OR'): string[] {
    const parts: string[] = [];
    const token = ` ${keyword} `;
    const upper = expr.toUpperCase();
    let depth = 0;
    let start = 0;
    for (let i = 0; i < expr.length; i++) {
        if (expr[i] === '(') depth++;
        else if (expr[i] === ')') depth = Math.max(0, depth - 1);
        else if (depth === 0 && upper.slice(i, i + token.length) === token) {
            parts.push(expr.slice(start, i));
            i += token.length - 1;
            start = i + 1;
        }
    }
    parts.push(expr.slice(start));
    return parts;
}

function matchesCiSql(row: MemoryRow, filter?: string): boolean {
    const trimmed = (filter ?? '').trim();
    if (!trimmed) return true;
    const andParts = splitTopLevelSql(trimmed, 'AND');
    if (andParts.length > 1) return andParts.every((p) => matchesCiSql(row, p));
    const orParts = splitTopLevelSql(trimmed, 'OR');
    if (orParts.length > 1) return orParts.some((p) => matchesCiSql(row, p));
    if (trimmed.startsWith('(') && trimmed.endsWith(')')) return matchesCiSql(row, trimmed.slice(1, -1));
    const isNull = /^([A-Za-z0-9_]+)\s+IS\s+NULL$/i.exec(trimmed);
    if (isNull) return row[isNull[1]] == null;
    const inMatch = /^([A-Za-z0-9_]+)\s+IN\s*\(([^)]+)\)$/i.exec(trimmed);
    if (inMatch) {
        const vals = inMatch[2].split(',').map((v) => v.trim().replace(/^'|'$/g, '').toLowerCase());
        return vals.includes(String(row[inMatch[1]] ?? '').toLowerCase());
    }
    const eqStr = /^([A-Za-z0-9_]+)\s*=\s*'((?:''|[^'])*)'$/i.exec(trimmed);
    if (eqStr) return String(row[eqStr[1]] ?? '').toLowerCase() === eqStr[2].replace(/''/g, "'").toLowerCase();
    const eqNum = /^([A-Za-z0-9_]+)\s*=\s*(\d+)$/i.exec(trimmed);
    if (eqNum) {
        const v = row[eqNum[1]];
        return (typeof v === 'boolean' ? (v ? 1 : 0) : Number(v ?? 0)) === Number(eqNum[2]);
    }
    return true;
}

describe('Case-sensitive non-UUID PrincipalRecordID isolation under CI SQL collation (TestRatchet)', () => {
    it('does not leak visitors or engagement events across case-distinct PrincipalRecordIDs (Key-Abc vs Key-abc)', async () => {
        const usersEntityId = '30000000-0000-4000-8000-000000000001';
        const tables = new Map<string, MemoryRow[]>([
            ['MJ: Visitors', []],
            ['MJ: Engagement Events', []],
            ['MJ: Jurisdictions', [{ ID: '10000000-0000-4000-8000-000000000002', Code: 'US', Status: 'Active' }]],
        ]);
        const makeProxy = (entityName: string, state: MemoryRow): Record<string, unknown> =>
            new Proxy(
                {
                    LatestResult: { CompleteMessage: '' },
                    NewRecord: () => {
                        if (!state.ID) state.ID = crypto.randomUUID();
                    },
                    Save: async () => {
                        if (!state.ID) state.ID = crypto.randomUUID();
                        const rows = tables.get(entityName) ?? [];
                        const idx = rows.findIndex((r) => UUIDsEqual(r.ID, state.ID));
                        if (idx >= 0) rows[idx] = { ...state };
                        else rows.push({ ...state });
                        tables.set(entityName, rows);
                        return true;
                    },
                },
                {
                    get: (t, p: string) => (p in t ? (t as Record<string, unknown>)[p] : (state[p] ?? null)),
                    set: (t, p: string, v: unknown) => {
                        if (p in t) (t as Record<string, unknown>)[p] = v;
                        else state[p] = v;
                        return true;
                    },
                },
            );
        const provider = {
            Entities: [],
            EntityByName: () => undefined,
            GetEntityObject: async <T>(name: string) => makeProxy(name, { ID: '' }) as unknown as T,
            RunView: async <T>(p: RunViewParams): Promise<RunViewResult<T>> => {
                const matched = (tables.get(p.EntityName) ?? [])
                    .filter((r) => matchesCiSql(r, p.ExtraFilter))
                    .map((r) => makeProxy(p.EntityName, { ...r }) as unknown as T);
                return { Success: true, Results: matched, UserViewRunID: '', RowCount: matched.length, TotalRowCount: matched.length, ExecutionTime: 0, ErrorMessage: '' };
            },
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider;
        const user = new UserInfo(null, { ID: 'u-1', Name: 'Sys', Email: 'sys@example.com', IsActive: true, Type: 'Owner' });

        const alice = await CoreVisitorService.Instance.GetOrCreateVisitor({ RawVisitorKey: 'alice-ci-cookie', JurisdictionCode: 'US', TrackingConsentState: 'Granted' }, user, provider);
        const bob = await CoreVisitorService.Instance.GetOrCreateVisitor({ RawVisitorKey: 'bob-ci-cookie', JurisdictionCode: 'US', TrackingConsentState: 'Granted' }, user, provider);
        await CoreVisitorService.Instance.PromoteVerifiedIdentity({ VisitorID: alice.Visitor.ID, Principal: { EntityID: usersEntityId, RecordID: 'Key-Abc' }, ResolutionSource: 'Login' }, user, provider);
        await CoreVisitorService.Instance.PromoteVerifiedIdentity({ VisitorID: bob.Visitor.ID, Principal: { EntityID: usersEntityId, RecordID: 'Key-abc' }, ResolutionSource: 'Login' }, user, provider);

        tables.get('MJ: Engagement Events')?.push(
            { ID: '40000000-0000-4000-8000-000000000001', VisitorID: alice.Visitor.ID, PrincipalEntityID: null, PrincipalRecordID: null, EventType: 'Page View', Channel: 'Web', IsMachineEvent: false, OccurredAt: new Date('2026-12-15T10:00:00.000Z') },
            { ID: '40000000-0000-4000-8000-000000000002', VisitorID: bob.Visitor.ID, PrincipalEntityID: null, PrincipalRecordID: null, EventType: 'Page View', Channel: 'Web', IsMachineEvent: false, OccurredAt: new Date('2026-12-15T10:05:00.000Z') },
            { ID: '40000000-0000-4000-8000-000000000003', VisitorID: null, PrincipalEntityID: usersEntityId, PrincipalRecordID: 'Key-abc', EventType: 'Form Submit', Channel: 'Web', IsMachineEvent: false, OccurredAt: new Date('2026-12-15T10:10:00.000Z') },
            { ID: '40000000-0000-4000-8000-000000000004', VisitorID: alice.Visitor.ID, PrincipalEntityID: usersEntityId, PrincipalRecordID: 'Key-abc', EventType: 'Form Submit', Channel: 'Web', IsMachineEvent: false, OccurredAt: new Date('2026-12-15T10:12:00.000Z') },
        );

        const aliceVisitors = await CoreVisitorService.Instance.FindVisitorsForPrincipal({ EntityID: usersEntityId, RecordID: 'Key-Abc' }, user, provider);
        expect(aliceVisitors.map((v) => v.ID)).toEqual([alice.Visitor.ID]);

        const aliceEvents = await EngagementEventService.Instance.QueryRetroactiveAttribution({ Principal: { EntityID: usersEntityId, RecordID: 'Key-Abc' } }, user, provider);
        expect(aliceEvents.map((e) => e.EventID)).toEqual(['40000000-0000-4000-8000-000000000001']);

        // Blank principal or invalid EntityID UUID returns empty arrays without querying invalid SQL
        await expect(CoreVisitorService.Instance.FindVisitorsForPrincipal({ EntityID: '  ', RecordID: 'Key-Abc' }, user, provider)).resolves.toEqual([]);
        await expect(CoreVisitorService.Instance.FindVisitorsForPrincipal({ EntityID: usersEntityId, RecordID: '   ' }, user, provider)).resolves.toEqual([]);
        await expect(EngagementEventService.Instance.QueryRetroactiveAttribution({ Principal: { EntityID: 'not-a-uuid', RecordID: 'Key-Abc' } }, user, provider)).resolves.toEqual([]);
        await expect(EngagementEventService.Instance.QueryRetroactiveAttribution({ Principal: { EntityID: usersEntityId, RecordID: '   ' } }, user, provider)).resolves.toEqual([]);
    });
});

describe('Direct SQL EngagementEvent insert cache invalidation (TestRatchet)', () => {
    interface DirectInsertCacheProvider extends IMetadataProvider, IRunViewProvider {
        PlatformKey: string;
        ConfigData: { MJCoreSchemaName: string };
        QuoteIdentifier(col: string): string;
        QuoteSchemaAndView(schema: string, table: string): string;
        BuildParameterPlaceholder(idx: number): string;
        InvalidateRunViewDedupCache(entityNames?: readonly string[]): void;
        CapturePostCommitToken(): PostCommitToken;
        RunAfterCommit(task: PostCommitTask, description?: string, token?: PostCommitToken): void;
        ExecuteSQL<T = Record<string, unknown>>(
            sql: string,
            params?: unknown[],
            options?: { isMutation?: boolean },
            contextUser?: UserInfo,
        ): Promise<T[]>;
    }

    it('invalidates LocalCacheManager, RunView dedup cache, and schedules post-commit invalidation after direct EngagementEvent SQL inserts', async () => {
        await LocalCacheManager.Instance.Initialize(new InMemoryLocalStorageProvider(), {
            enabled: true,
            maxSizeBytes: 16 * 1024 * 1024,
        });
        await LocalCacheManager.Instance.ClearAll();

        const eventsEntity = new EntityInfo({
            ID: crypto.randomUUID(),
            Name: 'MJ: Engagement Events',
            SchemaName: '__mj',
            BaseTable: 'EngagementEvent',
            AllowCreateAPI: false,
            AllowCaching: true,
            Status: 'Active',
            EntityFields: [{ ID: 'e-pk', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' }],
        });
        const dedupCalls: Array<readonly string[] | undefined> = [];
        const postCommitTasks: Array<{ Task: PostCommitTask; Token?: PostCommitToken }> = [];
        let activeEpoch: number | null = 99;
        const insertedIds: string[] = [];

        let provider!: DirectInsertCacheProvider;
        const partial: Partial<DirectInsertCacheProvider> = {
            PlatformKey: 'sqlserver',
            ConfigData: { MJCoreSchemaName: '__mj' },
            Entities: [eventsEntity],
            EntityByName: (name: string) => (name.trim().toLowerCase() === 'mj: engagement events' ? eventsEntity : undefined),
            QuoteIdentifier: (col: string) => `[${col}]`,
            QuoteSchemaAndView: (schema: string, table: string) => `[${schema}].[${table}]`,
            BuildParameterPlaceholder: (idx: number) => `@p${idx}`,
            InvalidateRunViewDedupCache: (names?: readonly string[]) => {
                dedupCalls.push(names);
            },
            CapturePostCommitToken: (): PostCommitToken =>
                activeEpoch != null ? { Epoch: activeEpoch, FrameIds: [1] } : { Epoch: null, FrameIds: [] },
            RunAfterCommit: (task: PostCommitTask, _desc?: string, token?: PostCommitToken) => {
                postCommitTasks.push({ Task: task, Token: token });
            },
            GetEntityObject: async <T,>(): Promise<T> => {
                const state: Record<string, unknown> = { EntityInfo: eventsEntity };
                const host: Record<string, unknown> = {
                    EntityInfo: eventsEntity,
                    LatestResult: { CompleteMessage: '' },
                    NewRecord: () => undefined,
                    Validate: () => ({ Success: true, Errors: [] }),
                    Save: async () => true,
                };
                return new Proxy(host, {
                    get: (t, p: string) => (p in t ? t[p] : (state[p] ?? null)),
                    set: (t, p: string, v: unknown) => {
                        if (p in t) t[p] = v;
                        else state[p] = v;
                        return true;
                    },
                }) as T;
            },
            ExecuteSQL: async <T = Record<string, unknown>>(_sql: string, params: unknown[] = []): Promise<T[]> => {
                insertedIds.push(String(params[0]));
                return [] as T[];
            },
            RunView: async <T,>(): Promise<RunViewResult<T>> => ({
                Success: true,
                Results: [],
                TotalRowCount: 0,
                RowCount: 0,
                UserViewObject: null,
                ExecutionTime: 0,
                ErrorMessage: '',
            }),
        };
        provider = partial as DirectInsertCacheProvider;

        const viewParams: RunViewParams = {
            EntityName: 'MJ: Engagement Events',
            ExtraFilter: "EventType = 'Page View'",
            ResultType: 'simple',
        };
        const fp = LocalCacheManager.Instance.GenerateRunViewFingerprint(viewParams, 'mem://eng-insert-repro');
        await LocalCacheManager.Instance.SetRunViewResult(fp, viewParams, [], '', undefined, 0, provider);
        expect(await LocalCacheManager.Instance.GetRunViewResult(fp)).not.toBeNull();

        const user = new UserInfo(null, { ID: crypto.randomUUID(), Name: 'Sys', Email: 'sys@example.com', IsActive: true });
        const batchResult = await EngagementEventService.Instance.ProcessIngestBatch(
            [
                {
                    EventID: crypto.randomUUID(),
                    EventType: 'Page View',
                    Channel: 'Web',
                    VisitorID: null,
                    VisitorKeyHash: null,
                    PrincipalEntityID: null,
                    PrincipalRecordID: null,
                    SourceEntityID: null,
                    SourceRecordID: null,
                    SplitTestID: null,
                    SplitTestVariantID: null,
                    CampaignCode: null,
                    UTMSource: null,
                    UTMMedium: null,
                    UTMCampaign: null,
                    UTMTerm: null,
                    UTMContent: null,
                    ClickID: null,
                    ReferrerHost: null,
                    PageURL: 'https://northstar.example/home',
                    SessionID: null,
                    IsMachineEvent: false,
                    Properties: null,
                    OccurredAt: new Date().toISOString(),
                    JurisdictionCode: 'US',
                    GlobalPrivacyControl: false,
                },
            ],
            user,
            provider,
        );

        expect(batchResult.PersistedCount).toBe(1);
        expect(insertedIds).toHaveLength(1);
        expect(dedupCalls.some((c) => c?.includes('MJ: Engagement Events'))).toBe(true);
        expect(await LocalCacheManager.Instance.GetRunViewResult(fp)).toBeNull();
        expect(postCommitTasks).toHaveLength(1);
        expect(postCommitTasks[0].Token?.Epoch).toBe(99);

        // Re-warm before outer commit -> post-commit task clears it again
        await LocalCacheManager.Instance.SetRunViewResult(fp, viewParams, [], '', undefined, 0, provider);
        await postCommitTasks[0].Task();
        expect(await LocalCacheManager.Instance.GetRunViewResult(fp)).toBeNull();
    });
});

describe('EngagementEventService.Flush() microtask drain safety (TestRatchet)', () => {
    it('drains events enqueued in the microtask between drain() completion and Flush() settlement without stranding PendingCount', async () => {
        const service = EngagementEventService.Instance;
        service.ResetBufferForTesting();
        let resolveFirstPublish!: () => void;
        const published: EngagementIngestWorkPayload[] = [];
        service.Configure({
            MaxBatchSize: 2,
            FlushIntervalMs: 20,
            PublishBatch: (payload) => {
                published.push(payload);
                if (published.length === 1) {
                    return new Promise<void>((resolve) => {
                        resolveFirstPublish = resolve;
                    });
                }
                return Promise.resolve();
            },
        });

        service.EnqueueEvent({ EventType: 'Page View' });
        const firstFlush = service.Flush();
        await Promise.resolve();
        resolveFirstPublish();

        let secondFlush!: Promise<void>;
        Promise.resolve().then(() => {
            service.EnqueueEvent({ EventType: 'Page View' });
            service.EnqueueEvent({ EventType: 'Page CTA' });
            secondFlush = service.Flush();
        });

        await firstFlush;
        await secondFlush;
        expect(service.PendingCount).toBe(0);
        expect(published).toHaveLength(2);
        expect(published[1]?.Events).toHaveLength(2);
    });

    it('drains below-threshold events enqueued during Shutdown() and recovers cleanly when PublishBatch throws synchronously', async () => {
        const service = EngagementEventService.Instance;
        service.ResetBufferForTesting();
        let resolveFirstPublish!: () => void;
        const published: EngagementIngestWorkPayload[] = [];
        service.Configure({
            MaxBatchSize: 5,
            FlushIntervalMs: 60_000,
            PublishBatch: (payload) => {
                published.push(payload);
                if (published.length === 1) {
                    return new Promise<void>((resolve) => {
                        resolveFirstPublish = resolve;
                    });
                }
                return Promise.resolve();
            },
        });

        service.EnqueueEvent({ EventType: 'Page View' });
        const shutdownPromise = service.Shutdown();
        await Promise.resolve();
        resolveFirstPublish();

        Promise.resolve().then(() => {
            service.EnqueueEvent({ EventType: 'Page CTA' });
        });

        await shutdownPromise;
        expect(service.PendingCount).toBe(0);
        expect(published).toHaveLength(2);
        expect(published[1]?.Events).toHaveLength(1);

        // Synchronous throw in PublishBatch must not leave draining stuck or hang subsequent Flush() calls
        let calls = 0;
        service.Configure({
            MaxBatchSize: 2,
            FlushIntervalMs: 60_000,
            PublishBatch: () => {
                calls++;
                if (calls === 1) {
                    throw new Error('sync publish boom');
                }
                return Promise.resolve();
            },
        });
        service.EnqueueEvent({ EventType: 'Page View' });
        await service.Flush();
        expect(service.PendingCount).toBe(0);
        service.EnqueueEvent({ EventType: 'Page CTA' });
        await service.Flush();
        expect(service.PendingCount).toBe(0);
        expect(calls).toBe(2);
    });
});

describe('TestRatchet: ADV-1 cross-dialect UUID PrincipalRecordID casing parity', () => {
    it('canonicalizes and matches single-UUID PrincipalRecordID values case-insensitively across SQL Server and PostgreSQL while keeping non-UUID keys case-sensitive', async () => {
        const usersEntityId = '30000000-0000-4000-8000-000000000001';
        const nonUuidEntityId = '30000000-0000-4000-8000-000000000002';
        const compositeEntityId = '30000000-0000-4000-8000-000000000003';
        const conversationsEntityId = '30000000-0000-4000-8000-000000000004';
        const upperUserId = 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE';
        const lowerUserId = upperUserId.toLowerCase();
        const entities = [
            new EntityInfo({
                ID: usersEntityId,
                Name: 'MJ: Users',
                Status: 'Active',
                EntityFields: [{ ID: 'u-pk', EntityID: usersEntityId, Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' }],
            }),
            new EntityInfo({
                ID: nonUuidEntityId,
                Name: 'External Contacts',
                Status: 'Active',
                EntityFields: [{ ID: 'ec-pk', EntityID: nonUuidEntityId, Name: 'Code', IsPrimaryKey: true, Type: 'nvarchar' }],
            }),
            new EntityInfo({
                ID: compositeEntityId,
                Name: 'Order Lines',
                Status: 'Active',
                EntityFields: [
                    { ID: 'ol-pk1', EntityID: compositeEntityId, Name: 'OrderID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
                    { ID: 'ol-pk2', EntityID: compositeEntityId, Name: 'LineNo', IsPrimaryKey: true, Type: 'int' },
                ],
            }),
            new EntityInfo({
                ID: conversationsEntityId,
                Name: 'MJ: Conversations',
                Status: 'Active',
                EntityFields: [{ ID: 'c-pk', EntityID: conversationsEntityId, Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' }],
            }),
        ];
        const tables: Record<string, Array<Record<string, unknown>>> = {
            'MJ: Users': [{ ID: upperUserId, Email: 'alice@example.com' }],
            'MJ: Visitors': [],
            'MJ: Engagement Events': [],
            'MJ: Conversations': [],
            'MJ: AI Agent Notes': [],
        };
        const wrap = (table: string, initial: Record<string, unknown>): Record<string, unknown> => {
            const state = { ...initial };
            return new Proxy(
                {
                    LatestResult: { CompleteMessage: '' },
                    NewRecord: () => {
                        state.ID = crypto.randomUUID();
                    },
                    Save: async () => {
                        const list = tables[table];
                        const idx = list.findIndex((r) => UUIDsEqual(String(r.ID), String(state.ID)));
                        if (idx >= 0) list[idx] = { ...state };
                        else list.push({ ...state });
                        return true;
                    },
                },
                {
                    get: (t, p: string) => (p in t ? (t as Record<string, unknown>)[p] : (state[p] ?? null)),
                    set: (t, p: string, v: unknown) => {
                        if (p in t) (t as Record<string, unknown>)[p] = v;
                        else state[p] = v;
                        return true;
                    },
                },
            );
        };
        const provider = {
            Entities: entities,
            PlatformKey: 'postgresql',
            EntityByName: (n: string) => entities.find((e) => e.Name.toLowerCase() === n.trim().toLowerCase()),
            EntityByID: (id: string) => entities.find((e) => UUIDsEqual(e.ID, id)),
            GetEntityObject: async <T>(n: string) => wrap(n, {}) as T,
            RunView: async <T>(params: { EntityName: string; ExtraFilter?: string; ResultType?: string }) => {
                const list = tables[params.EntityName] ?? [];
                const f = params.ExtraFilter ?? '';
                const rows = list.filter((r) => {
                    if (!f || params.EntityName === 'MJ: Users') return true;
                    if (f.startsWith('VisitorKeyHash =')) return f.includes(String(r.VisitorKeyHash));
                    if (f.startsWith('ID =')) return f.toLowerCase().includes(String(r.ID).toLowerCase());
                    if (f.startsWith('MergedIntoVisitorID')) return Boolean(r.MergedIntoVisitorID) && f.toLowerCase().includes(String(r.MergedIntoVisitorID).toLowerCase());
                    if (f.includes('PrincipalEntityID')) {
                        const matchesExactVarChar = r.PrincipalRecordID ? f.includes(`'${String(r.PrincipalRecordID)}'`) : false;
                        const matchesVis = r.VisitorID ? f.toLowerCase().includes(String(r.VisitorID).toLowerCase()) : false;
                        return matchesExactVarChar || matchesVis;
                    }
                    if (params.EntityName === 'MJ: Conversations') {
                        return r.VisitorKey ? f.includes(`'${String(r.VisitorKey)}'`) : false;
                    }
                    if (params.EntityName === 'MJ: AI Agent Notes') {
                        return r.PrimaryScopeRecordID ? f.includes(`'${String(r.PrimaryScopeRecordID)}'`) : false;
                    }
                    return true;
                });
                return {
                    Success: true,
                    Results: (params.ResultType === 'entity_object' ? rows.map((r) => wrap(params.EntityName, r)) : rows) as T[],
                    RowCount: rows.length,
                    TotalRowCount: rows.length,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                };
            },
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider;
        const sysUser = new UserInfo(null, { ID: upperUserId, Name: 'Sys', Email: 'sys@example.com', IsActive: true });

        // 1. ResolveIdentityByEmail canonicalizes single-UUID PK from SQL Server uppercase to lowercase
        const resolved = await CoreVisitorService.Instance.ResolveIdentityByEmail('alice@example.com', sysUser, provider);
        expect(resolved).toBeDefined();
        expect(resolved?.RecordID).toBe(lowerUserId);

        const v1 = await CoreVisitorService.Instance.GetOrCreateVisitor({ RawVisitorKey: 'uuid-case-k1' }, sysUser, provider);
        await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            { VisitorID: v1.Visitor.ID, Principal: resolved!, ResolutionSource: 'Login' },
            sysUser,
            provider,
        );
        tables['MJ: Engagement Events'].push({
            ID: crypto.randomUUID(),
            VisitorID: v1.Visitor.ID,
            PrincipalEntityID: null,
            PrincipalRecordID: null,
            EventType: 'Page View',
            Channel: 'Web',
            IsMachineEvent: false,
            OccurredAt: new Date(),
        });

        // 2. Re-promoting with opposite-case UUID succeeds (no false conflicting_verified_principal)
        const repromote = await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            { VisitorID: v1.Visitor.ID, Principal: { EntityID: usersEntityId, RecordID: upperUserId }, ResolutionSource: 'Login' },
            sysUser,
            provider,
        );
        expect(repromote.Success).toBe(true);

        // 3. Cross-device merge with opposite-case UUID merges cleanly into canonical visitor
        const v2 = await CoreVisitorService.Instance.GetOrCreateVisitor({ RawVisitorKey: 'uuid-case-k2' }, sysUser, provider);
        const promotedV2 = await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            { VisitorID: v2.Visitor.ID, Principal: { EntityID: usersEntityId, RecordID: upperUserId }, ResolutionSource: 'Login' },
            sysUser,
            provider,
        );
        expect(promotedV2.Success).toBe(true);
        expect(UUIDsEqual(promotedV2.CanonicalVisitor?.ID, v1.Visitor.ID)).toBe(true);

        // 4. QueryRetroactiveAttribution with uppercase UUID finds visitor & event on case-sensitive PostgreSQL
        const attributed = await EngagementEventService.Instance.QueryRetroactiveAttribution(
            { Principal: { EntityID: usersEntityId, RecordID: upperUserId } },
            sysUser,
            provider,
        );
        expect(attributed).toHaveLength(1);
        expect(attributed[0].EffectivePrincipalRecordID).toBe(lowerUserId);

        // 5. Widget conversation already linked with uppercase UUID still re-keys AI Agent Notes when merged with lowercase UUID
        const convoId = crypto.randomUUID().toUpperCase();
        const appId = crypto.randomUUID();
        const widgetCookie = 'uuid-case-widget-k3';
        tables['MJ: Conversations'].push({
            ID: convoId,
            ApplicationID: appId,
            VisitorKey: HashVisitorKey(widgetCookie),
            LinkedEntityID: usersEntityId,
            LinkedRecordID: upperUserId,
        });
        tables['MJ: AI Agent Notes'].push({
            ID: crypto.randomUUID(),
            PrimaryScopeEntityID: conversationsEntityId,
            PrimaryScopeRecordID: convoId.toLowerCase(),
        });
        await CoreVisitorService.Instance.MergeWidgetVisitorIdentity(
            {
                RawVisitorKey: widgetCookie,
                ApplicationID: appId,
                Principal: { EntityID: usersEntityId, RecordID: lowerUserId },
            },
            sysUser,
            provider,
        );
        expect(tables['MJ: AI Agent Notes'][0].PrimaryScopeEntityID).toBe(usersEntityId);
        expect(tables['MJ: AI Agent Notes'][0].PrimaryScopeRecordID).toBe(lowerUserId);

        // 6. BuildRetroactiveAttributionSQL emits case-insensitive UUID match on PG while preserving strict case for non-UUID / composite PKs
        const pgUuidSql = BuildRetroactiveAttributionSQL({
            Platform: 'postgresql',
            Provider: provider,
            PrincipalEntityID: usersEntityId,
            PrincipalRecordID: upperUserId,
        });
        expect(pgUuidSql).toContain(`LOWER(COALESCE(e."PrincipalRecordID", v."PrincipalRecordID")) = '${lowerUserId}'`);

        const pgNonUuidSql = BuildRetroactiveAttributionSQL({
            Platform: 'postgresql',
            Provider: provider,
            PrincipalEntityID: nonUuidEntityId,
            PrincipalRecordID: upperUserId,
        });
        expect(pgNonUuidSql).toContain(`COALESCE(e."PrincipalRecordID", v."PrincipalRecordID") = '${upperUserId}'`);
        expect(pgNonUuidSql).not.toContain('LOWER(');

        const pgCompositeSql = BuildRetroactiveAttributionSQL({
            Platform: 'postgresql',
            Provider: provider,
            PrincipalEntityID: compositeEntityId,
            PrincipalRecordID: upperUserId,
        });
        expect(pgCompositeSql).toContain(`COALESCE(e."PrincipalRecordID", v."PrincipalRecordID") = '${upperUserId}'`);
        expect(pgCompositeSql).not.toContain('LOWER(');

        // 7. Non-UUID PK entity with UUID-shaped string stays strictly case-sensitive on promotion
        const vNonUuid = await CoreVisitorService.Instance.GetOrCreateVisitor({ RawVisitorKey: 'non-uuid-case-k4' }, sysUser, provider);
        await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            { VisitorID: vNonUuid.Visitor.ID, Principal: { EntityID: nonUuidEntityId, RecordID: upperUserId }, ResolutionSource: 'Login' },
            sysUser,
            provider,
        );
        const nonUuidConflict = await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            { VisitorID: vNonUuid.Visitor.ID, Principal: { EntityID: nonUuidEntityId, RecordID: lowerUserId }, ResolutionSource: 'Login' },
            sysUser,
            provider,
        );
        expect(nonUuidConflict.Success).toBe(false);
        expect(nonUuidConflict.Reason).toBe('conflicting_verified_principal');

        // 8. EngagementEventService.EnqueueEvent canonicalizes single-UUID PrincipalRecordID via resolvePair
        const svc = EngagementEventService.Instance;
        svc.ResetBufferForTesting();
        const enq = svc.EnqueueEvent({
            EventType: 'Page View',
            PrincipalEntityID: usersEntityId,
            PrincipalRecordID: upperUserId,
        });
        expect(enq.Accepted).toBe(true);
        expect(enq.NormalizedEvent?.PrincipalRecordID).toBe(lowerUserId);
        svc.ResetBufferForTesting();
    });
});

describe('TestRatchet: ADV-4 SanitizePageURL and ForgetVisitor strip URL fragments and reject protocol-relative credentials', () => {
    it('strips #fragment secrets from relative URLs, rejects protocol-relative //user:pass@host URLs, and strips #fragments during ForgetVisitor erasure across entity and SQL providers', async () => {
        expect(SanitizePageURL('/magic-link/redeem#access_token=SECRET_JWT')).toBe('/magic-link/redeem');
        expect(SanitizePageURL('/pricing?utm_source=google#secret=123')).toBe('/pricing?utm_source=google');
        expect(SanitizePageURL('//admin:hunter2@evil.example/path#secret')).toBeNull();
        expect(SanitizePageURL('/\\admin:hunter2@evil.example/path#secret')).toBeNull();

        const visitorId = crypto.randomUUID();
        const rawKey = 'adv4-forget-fragment-key';
        const visitors: Array<Record<string, unknown>> = [
            {
                ID: visitorId,
                VisitorKeyHash: HashVisitorKey(rawKey),
                IdentityConfidence: 'Anonymous',
                TrackingConsentState: 'Granted',
                IsErased: false,
            },
        ];
        const events: Array<Record<string, unknown>> = [
            {
                ID: crypto.randomUUID(),
                VisitorID: visitorId,
                PageURL: '/checkout/confirm#email=alice@example.com',
                Properties: null,
                SessionID: null,
                ClickID: null,
            },
            {
                ID: crypto.randomUUID(),
                VisitorID: visitorId,
                PageURL: '/checkout/order?token=secret#frag=1',
                Properties: null,
                SessionID: null,
                ClickID: null,
            },
            {
                ID: crypto.randomUUID(),
                VisitorID: visitorId,
                PageURL: '/checkout/hashfirst#frag=1?token=secret',
                Properties: null,
                SessionID: null,
                ClickID: null,
            },
        ];
        const wrap = (list: Array<Record<string, unknown>>, initial: Record<string, unknown>): Record<string, unknown> => {
            const state = { ...initial };
            return new Proxy(
                {
                    LatestResult: { CompleteMessage: '' },
                    NewRecord: () => {
                        state.ID = crypto.randomUUID();
                    },
                    Save: async () => {
                        const idx = list.findIndex((r) => UUIDsEqual(String(r.ID), String(state.ID)));
                        if (idx >= 0) list[idx] = { ...state };
                        else list.push({ ...state });
                        return true;
                    },
                },
                {
                    get: (t, p: string) => (p in t ? (t as Record<string, unknown>)[p] : (state[p] ?? null)),
                    set: (_t, p: string, v: unknown) => {
                        state[p] = v;
                        return true;
                    },
                },
            );
        };
        const provider = {
            Entities: [new EntityInfo({ ID: crypto.randomUUID(), Name: 'MJ: Visitors', Status: 'Active', EntityFields: [] })],
            EntityByName: () => undefined,
            GetEntityObject: async <T>() => wrap(visitors, {}) as T,
            RunView: async <T>(params: { EntityName: string }) => {
                const list = params.EntityName === 'MJ: Visitors' ? visitors : events;
                return {
                    Success: true,
                    Results: list.map((r) => wrap(list, r)) as T[],
                    RowCount: list.length,
                    TotalRowCount: list.length,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                };
            },
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider;
        const user = new UserInfo(null, { ID: crypto.randomUUID(), Name: 'Sys', Email: 'sys@example.com', IsActive: true });

        const res = await CoreVisitorService.Instance.ForgetVisitor({ VisitorID: visitorId }, user, provider);
        expect(res.Success).toBe(true);
        expect(events[0].PageURL).toBe('/checkout/confirm');
        expect(events[1].PageURL).toBe('/checkout/order');
        expect(events[2].PageURL).toBe('/checkout/hashfirst');

        // Verify direct-SQL anonymization truncates at earliest of '?' or '#' on both PostgreSQL and SQL Server
        const pgSqls: string[] = [];
        const ssSqls: string[] = [];
        const makeSqlProvider = (platform: 'postgresql' | 'sqlserver', sink: string[]): IMetadataProvider =>
            ({
                PlatformKey: platform,
                ConfigData: { MJCoreSchemaName: '__mj' },
                Entities: [
                    new EntityInfo({ ID: crypto.randomUUID(), Name: 'MJ: Visitors', SchemaName: '__mj', BaseTable: 'Visitor', Status: 'Active', EntityFields: [] }),
                    new EntityInfo({ ID: crypto.randomUUID(), Name: 'MJ: Engagement Events', SchemaName: '__mj', BaseTable: 'EngagementEvent', Status: 'Active', EntityFields: [] }),
                ],
                EntityByName: (name: string) =>
                    name === 'MJ: Engagement Events'
                        ? new EntityInfo({ ID: crypto.randomUUID(), Name: 'MJ: Engagement Events', SchemaName: '__mj', BaseTable: 'EngagementEvent', Status: 'Active', EntityFields: [] })
                        : undefined,
                QuoteIdentifier: (c: string) => (platform === 'postgresql' ? `"${c}"` : `[${c}]`),
                QuoteSchemaAndView: (s: string, t: string) => (platform === 'postgresql' ? `"${s}"."${t}"` : `[${s}].[${t}]`),
                BuildParameterPlaceholder: (i: number) => (platform === 'postgresql' ? `$${i + 1}` : `@p${i}`),
                ExecuteSQL: async (sql: string) => {
                    sink.push(sql);
                    return [{ UpdatedCount: 1 }];
                },
            }) as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider;

        await CoreVisitorService.Instance.AnonymizeEngagementEventIDs(
            [crypto.randomUUID()],
            user,
            makeSqlProvider('postgresql', pgSqls),
        );
        await CoreVisitorService.Instance.AnonymizeEngagementEventIDs(
            [crypto.randomUUID()],
            user,
            makeSqlProvider('sqlserver', ssSqls),
        );
        expect(pgSqls[0]).toContain('POSITION(CHR(63) IN "PageURL")');
        expect(pgSqls[0]).toContain('POSITION(CHR(35) IN "PageURL")');
        expect(pgSqls[0]).not.toContain('?');
        expect(ssSqls[0]).toContain('CHARINDEX(CHAR(63), [PageURL])');
        expect(ssSqls[0]).toContain('CHARINDEX(CHAR(35), [PageURL])');
        expect(ssSqls[0]).not.toContain('?');
    });
});
