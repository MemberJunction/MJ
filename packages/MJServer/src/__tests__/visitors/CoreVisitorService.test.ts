import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    EntityInfo,
    InMemoryLocalStorageProvider,
    LocalCacheManager,
    UserInfo,
    type EntityTransactionScope,
    type IMetadataProvider,
    type IRunViewProvider,
    type PostCommitTask,
    type PostCommitToken,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import {
    BuildVisitorSetCookieHeader,
    CoreVisitorService,
    EvaluateVisitorConsent,
    ExtractVisitorKeyFromCookieHeader,
    GenerateVisitorKey,
    HashVisitorKey,
    IsValidVisitorKeyHash,
    VISITOR_COOKIE_NAME,
    type VisitorEnrichmentProfile,
} from '../../visitors/CoreVisitorService.js';
import {
    ForgetVisitor as WidgetForgetVisitor,
    MergeVisitorIdentity as WidgetMergeVisitorIdentity,
    ResolveIdentityByEmail as WidgetResolveIdentityByEmail,
} from '../../realtimeWidget/visitorIdentity.js';
import { UUIDsEqual } from '@memberjunction/global';
import type { MJVisitorEntity } from '@memberjunction/core-entities';

interface MemoryRow {
    ID: string;
    [key: string]: unknown;
}

class InMemoryVisitorEntityProxy {
    public LatestResult: { CompleteMessage: string } = { CompleteMessage: '' };

    public constructor(
        private readonly entityName: string,
        private readonly tables: Map<string, MemoryRow[]>,
        private readonly state: MemoryRow,
    ) {}

    public NewRecord(): void {
        if (!this.state.ID) {
            this.state.ID = crypto.randomUUID();
        }
    }

    public async Save(): Promise<boolean> {
        const rows = this.tables.get(this.entityName) ?? [];
        if (!this.state.ID) {
            this.state.ID = crypto.randomUUID();
        }
        // Enforce unique VisitorKeyHash constraint like SQL Server / PostgreSQL
        if (this.entityName === 'MJ: Visitors' && typeof this.state.VisitorKeyHash === 'string') {
            const duplicate = rows.find(
                (r) =>
                    r.ID.toLowerCase() !== this.state.ID.toLowerCase() &&
                    String(r.VisitorKeyHash ?? '').toLowerCase() === String(this.state.VisitorKeyHash).toLowerCase(),
            );
            if (duplicate) {
                this.LatestResult = { CompleteMessage: 'UQ_Visitor_VisitorKeyHash violation' };
                return false;
            }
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
                    if (typeof raw === 'string' && raw.trim()) {
                        return JSON.parse(raw);
                    }
                    return raw ?? null;
                }
                return this.state[prop] ?? null;
            },
            set: (target, prop: string, value: unknown) => {
                if (prop in target) {
                    target[prop] = value;
                    return true;
                }
                if (prop.endsWith('Object')) {
                    const base = prop.slice(0, -6);
                    this.state[base] = value == null ? null : JSON.stringify(value);
                    return true;
                }
                this.state[prop] = value;
                return true;
            },
        });
    }
}

function matchesSimpleFilter(row: MemoryRow, extraFilter: string | undefined): boolean {
    if (!extraFilter || !extraFilter.trim()) {
        return true;
    }
    const filter = extraFilter.trim();

    // Handle parenthesized OR clause from widget conversation lookup
    const orVisitorKeyMatch = filter.match(
        /^\(VisitorKey\s*=\s*'([^']+)'\s+OR\s+VisitorKey\s*=\s*'([^']+)'\)\s+AND\s+ApplicationID\s*=\s*'([^']+)'$/i,
    );
    if (orVisitorKeyMatch) {
        const [, rawKey, hashKey, appId] = orVisitorKeyMatch;
        const rowKey = String(row.VisitorKey ?? '');
        const rowApp = String(row.ApplicationID ?? '');
        return (rowKey === rawKey || rowKey === hashKey) && rowApp.toLowerCase() === appId.toLowerCase();
    }

    const andParts = filter.split(/\s+AND\s+/i);
    for (const part of andParts) {
        const trimmed = part.trim();
        const isNullMatch = trimmed.match(/^([A-Za-z0-9_]+)\s+IS\s+NULL$/i);
        if (isNullMatch) {
            if (row[isNullMatch[1]] != null) {
                return false;
            }
            continue;
        }
        const inMatch = trimmed.match(/^([A-Za-z0-9_]+)\s+IN\s*\(([^)]+)\)$/i);
        if (inMatch) {
            const field = inMatch[1];
            const values = inMatch[2]
                .split(',')
                .map((v) => v.trim().replace(/^'|'$/g, '').replace(/''/g, "'").toLowerCase());
            const actual = String(row[field] ?? '').toLowerCase();
            if (!values.includes(actual)) {
                return false;
            }
            continue;
        }
        const neqMatch = trimmed.match(/^([A-Za-z0-9_]+)\s*!=\s*'([^']*)'$/i);
        if (neqMatch) {
            const actual = String(row[neqMatch[1]] ?? '');
            if (actual.toLowerCase() === neqMatch[2].replace(/''/g, "'").toLowerCase()) {
                return false;
            }
            continue;
        }
        const eqStrMatch = trimmed.match(/^([A-Za-z0-9_]+)\s*=\s*'((?:''|[^'])*)'$/i);
        if (eqStrMatch) {
            const expected = eqStrMatch[2].replace(/''/g, "'").toLowerCase();
            const actual = String(row[eqStrMatch[1]] ?? '').toLowerCase();
            if (actual !== expected) {
                return false;
            }
            continue;
        }
        const eqNumMatch = trimmed.match(/^([A-Za-z0-9_]+)\s*=\s*(\d+)$/i);
        if (eqNumMatch) {
            const expectedNum = Number(eqNumMatch[2]);
            const rawVal = row[eqNumMatch[1]];
            const actualNum = typeof rawVal === 'boolean' ? (rawVal ? 1 : 0) : Number(rawVal ?? 0);
            if (actualNum !== expectedNum) {
                return false;
            }
            continue;
        }
    }
    return true;
}

interface TestHarness {
    Provider: IMetadataProvider & IRunViewProvider;
    Tables: Map<string, MemoryRow[]>;
    User: UserInfo;
}

function createVisitorTestHarness(): TestHarness {
    const tables = new Map<string, MemoryRow[]>([
        ['MJ: Visitors', []],
        ['MJ: Engagement Events', []],
        ['MJ: Jurisdictions', [
            { ID: '10000000-0000-0000-0000-000000000001', Code: 'DE', Name: 'Germany', Type: 'Country', Status: 'Active' },
            { ID: '10000000-0000-0000-0000-000000000002', Code: 'US', Name: 'United States', Type: 'Country', Status: 'Active' },
            { ID: '10000000-0000-0000-0000-000000000003', Code: 'EU', Name: 'European Union', Type: 'Group', Status: 'Active' },
        ]],
        ['MJ: Conversations', []],
        ['MJ: AI Agent Notes', []],
        ['Users', [
            { ID: '20000000-0000-0000-0000-000000000001', Email: 'ada@example.com', Name: 'Ada Lovelace' },
        ]],
    ]);

    const entities: EntityInfo[] = [
        new EntityInfo({
            ID: '30000000-0000-0000-0000-000000000001',
            Name: 'Users',
            EntityFields: [{ ID: 'f1', EntityID: '30000000-0000-0000-0000-000000000001', Name: 'ID', IsPrimaryKey: true }],
        }),
        new EntityInfo({
            ID: '30000000-0000-0000-0000-000000000002',
            Name: 'MJ: Conversations',
            EntityFields: [{ ID: 'f2', EntityID: '30000000-0000-0000-0000-000000000002', Name: 'ID', IsPrimaryKey: true }],
        }),
        new EntityInfo({
            ID: '30000000-0000-0000-0000-000000000003',
            Name: 'MJ: Visitors',
            EntityFields: [{ ID: 'f3', EntityID: '30000000-0000-0000-0000-000000000003', Name: 'ID', IsPrimaryKey: true }],
        }),
    ];

    const provider = {
        Entities: entities,
        EntityByName(name: string): EntityInfo | undefined {
            const norm = name.trim().toLowerCase();
            return entities.find((e) => e.Name.toLowerCase() === norm);
        },
        async GetEntityObject<T>(entityName: string): Promise<T> {
            const row: MemoryRow = { ID: '' };
            return new InMemoryVisitorEntityProxy(entityName, tables, row).CreateProxy() as T;
        },
        async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
            const rows = (tables.get(params.EntityName) ?? []).filter((r) =>
                matchesSimpleFilter(r, params.ExtraFilter),
            );
            const sliced = params.MaxRows ? rows.slice(0, params.MaxRows) : rows;
            const results =
                params.ResultType === 'entity_object'
                    ? sliced.map((r) => new InMemoryVisitorEntityProxy(params.EntityName, tables, { ...r }).CreateProxy() as T)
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

describe('CoreVisitorService — SHA-256 VisitorKeyHash, consent, enrichment isolation, merge & ForgetVisitor', () => {
    let harness: TestHarness;

    beforeEach(() => {
        harness = createVisitorTestHarness();
    });

    it('hashes mj_vid cookies with SHA-256 into VisitorKeyHash and never persists raw cookie secrets', async () => {
        const rawCookie = 'mj_secret_cookie_token_abc123';
        const expectedHash = crypto.createHash('sha256').update(rawCookie, 'utf8').digest('hex');

        expect(HashVisitorKey(rawCookie)).toBe(expectedHash);
        expect(IsValidVisitorKeyHash(expectedHash)).toBe(true);
        expect(IsValidVisitorKeyHash(rawCookie)).toBe(false);
        expect(() => HashVisitorKey('   ')).toThrow(/non-empty/);

        const created = await CoreVisitorService.Instance.GetOrCreateVisitor(
            {
                RawVisitorKey: rawCookie,
                JurisdictionCode: 'US',
                Attribution: { UTMSource: 'google', UTMCampaign: 'spring-launch', PageURL: 'https://example.com/pricing' },
            },
            harness.User,
            harness.Provider,
        );

        expect(created.Created).toBe(true);
        expect(created.VisitorKeyHash).toBe(expectedHash);
        expect(created.Visitor.VisitorKeyHash).toBe(expectedHash);
        expect(created.Visitor.IdentityConfidence).toBe('Anonymous');

        // Verify raw cookie token never appears anywhere in the persisted Visitor row
        const storedRows = harness.Tables.get('MJ: Visitors') ?? [];
        expect(storedRows).toHaveLength(1);
        expect(JSON.stringify(storedRows[0])).not.toContain(rawCookie);
        expect(storedRows[0].VisitorKeyHash).toBe(expectedHash);
    });

    it('parses and serializes hardened mj_vid cookies cleanly', () => {
        const key = GenerateVisitorKey();
        expect(key.length).toBeGreaterThanOrEqual(24);

        const header = `other=1; ${VISITOR_COOKIE_NAME}=${encodeURIComponent(key)}; theme=dark`;
        expect(ExtractVisitorKeyFromCookieHeader(header)).toBe(key);
        expect(ExtractVisitorKeyFromCookieHeader('foo=bar')).toBeUndefined();

        const setCookie = BuildVisitorSetCookieHeader(key, { Secure: true, SameSite: 'Lax' });
        expect(setCookie).toContain(`${VISITOR_COOKIE_NAME}=${encodeURIComponent(key)}`);
        expect(setCookie).toContain('HttpOnly');
        expect(setCookie).toContain('Secure');
        expect(setCookie).toContain('SameSite=Lax');

        const clearCookie = BuildVisitorSetCookieHeader('', { MaxAgeSeconds: 0 });
        expect(clearCookie).toContain('Max-Age=0');
    });

    it('enforces jurisdiction-aware TrackingConsentState + JurisdictionID + Sec-GPC rules', async () => {
        // Opt-in EU/DE jurisdiction blocks tracking & enrichment until Granted
        const deUnknown = EvaluateVisitorConsent({ TrackingConsentState: 'Unknown', JurisdictionCode: 'DE' });
        expect(deUnknown.TrackingAllowed).toBe(false);
        expect(deUnknown.EnrichmentAllowed).toBe(false);
        expect(deUnknown.Reason).toBe('opt_in_jurisdiction_requires_consent');

        const deGranted = EvaluateVisitorConsent({ TrackingConsentState: 'Granted', JurisdictionCode: 'DE' });
        expect(deGranted.TrackingAllowed).toBe(true);
        expect(deGranted.EnrichmentAllowed).toBe(true);

        // Sec-GPC blocks even in non-opt-in US jurisdiction
        const usGpc = EvaluateVisitorConsent({
            TrackingConsentState: 'Granted',
            JurisdictionCode: 'US',
            GlobalPrivacyControl: true,
        });
        expect(usGpc.TrackingAllowed).toBe(false);
        expect(usGpc.Reason).toBe('global_privacy_control');

        // Visitor created in DE with Unknown consent must NOT store attribution or accept 3P enrichment
        const deVisitor = await CoreVisitorService.Instance.GetOrCreateVisitor(
            {
                RawVisitorKey: 'eu-visitor-key',
                JurisdictionCode: 'DE',
                TrackingConsentState: 'Unknown',
                Attribution: { UTMSource: 'linkedin' },
            },
            harness.User,
            harness.Provider,
        );
        expect(deVisitor.Visitor.JurisdictionID).toBe('10000000-0000-0000-0000-000000000001');
        expect(deVisitor.Visitor.FirstTouchAttribution).toBeNull();

        const blockedEnrich = await CoreVisitorService.Instance.RecordEnrichment(
            {
                VisitorID: deVisitor.Visitor.ID,
                EnrichmentProfile: { Provider: 'AcmeEnrichment', MatchedAt: new Date().toISOString(), Email: 'inferred@corp.de' },
            },
            harness.User,
            harness.Provider,
        );
        expect(blockedEnrich.Success).toBe(false);
        expect(blockedEnrich.Reason).toBe('opt_in_jurisdiction_requires_consent');

        // Grant consent via UpdateConsentState -> enrichment now succeeds
        await CoreVisitorService.Instance.UpdateConsentState(
            { VisitorID: deVisitor.Visitor.ID, TrackingConsentState: 'Granted', JurisdictionCode: 'DE' },
            harness.User,
            harness.Provider,
        );
        const allowedEnrich = await CoreVisitorService.Instance.RecordEnrichment(
            {
                VisitorID: deVisitor.Visitor.ID,
                EnrichmentProfile: { Provider: 'AcmeEnrichment', MatchedAt: new Date().toISOString(), Email: 'inferred@corp.de' },
            },
            harness.User,
            harness.Provider,
        );
        expect(allowedEnrich.Success).toBe(true);
    });

    it('isolates 3P enrichment strictly inside Visitor.EnrichmentProfile without mutating Principal fields', async () => {
        const created = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'enrich-test-key', JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
            harness.User,
            harness.Provider,
        );

        const enrichment: VisitorEnrichmentProfile = {
            Provider: 'NorthstarIntent',
            MatchedAt: '2026-12-14T12:00:00.000Z',
            Confidence: 0.87,
            Email: 'cto@acme.example',
            FullName: 'Jordan Lee',
            CompanyName: 'Acme Corp',
        };
        const result = await CoreVisitorService.Instance.RecordEnrichment(
            { VisitorID: created.Visitor.ID, EnrichmentProfile: enrichment },
            harness.User,
            harness.Provider,
        );

        expect(result.Success).toBe(true);
        expect(result.Visitor?.IdentityConfidence).toBe('Enrichment Inferred');
        expect(result.Visitor?.ResolutionSource).toBe('Enrichment Webhook');
        // Principal fields MUST remain untouched until explicitly verified
        expect(result.Visitor?.PrincipalEntityID).toBeNull();
        expect(result.Visitor?.PrincipalRecordID).toBeNull();
        expect(result.Visitor?.EnrichmentProfileObject?.Email).toBe('cto@acme.example');
        expect(result.Visitor?.EnrichmentProfileObject?.Provider).toBe('NorthstarIntent');
    });

    it('merges visitors via MergeVisitorIdentity setting MergedIntoVisitorID while preserving attribution and blocking cycles', async () => {
        const t1 = new Date('2026-12-01T10:00:00.000Z');
        const t2 = new Date('2026-12-05T15:00:00.000Z');

        const earlyAnon = await CoreVisitorService.Instance.GetOrCreateVisitor(
            {
                RawVisitorKey: 'device-a-cookie',
                JurisdictionCode: 'US',
                SeenAt: t1,
                Attribution: { UTMSource: 'google', UTMCampaign: 'first-touch', PageURL: 'https://example.com/landing' },
            },
            harness.User,
            harness.Provider,
        );
        const laterKnown = await CoreVisitorService.Instance.GetOrCreateVisitor(
            {
                RawVisitorKey: 'device-b-cookie',
                JurisdictionCode: 'US',
                SeenAt: t2,
                Attribution: { UTMSource: 'newsletter', UTMCampaign: 'last-touch', PageURL: 'https://example.com/signup' },
            },
            harness.User,
            harness.Provider,
        );

        // Self-merge must be rejected
        const selfMerge = await CoreVisitorService.Instance.MergeVisitorIdentity(
            { SourceVisitorID: earlyAnon.Visitor.ID, TargetVisitorID: earlyAnon.Visitor.ID },
            harness.User,
            harness.Provider,
        );
        expect(selfMerge.Success).toBe(false);
        expect(selfMerge.Reason).toBe('cannot_merge_visitor_into_itself');

        const merged = await CoreVisitorService.Instance.MergeVisitorIdentity(
            {
                SourceVisitorID: earlyAnon.Visitor.ID,
                TargetVisitorID: laterKnown.Visitor.ID,
                Principal: { EntityID: '30000000-0000-0000-0000-000000000001', RecordID: '20000000-0000-0000-0000-000000000001' },
                IdentityConfidence: 'Verified',
                ResolutionSource: 'Form Submit',
            },
            harness.User,
            harness.Provider,
        );

        expect(merged.Success).toBe(true);
        expect(merged.CanonicalVisitor?.ID).toBe(laterKnown.Visitor.ID);
        expect(merged.CanonicalVisitor?.IdentityConfidence).toBe('Verified');
        expect(merged.CanonicalVisitor?.PrincipalRecordID).toBe('20000000-0000-0000-0000-000000000001');
        // Earliest first-touch from source preserved; latest last-touch from target preserved
        expect(merged.CanonicalVisitor?.FirstTouchAttributionObject?.UTMCampaign).toBe('first-touch');
        expect(merged.CanonicalVisitor?.LastTouchAttributionObject?.UTMCampaign).toBe('last-touch');

        const storedSource = (harness.Tables.get('MJ: Visitors') ?? []).find((r) => UUIDsEqual(r.ID, earlyAnon.Visitor.ID));
        expect(storedSource?.MergedIntoVisitorID).toBe(laterKnown.Visitor.ID);
        // Canonical principal is propagated onto source so 1-hop EngagementEvent LEFT JOIN Visitor
        // queries immediately attribute pre-merge source events via COALESCE(e.PrincipalRecordID, v.PrincipalRecordID)
        expect(storedSource?.PrincipalEntityID).toBe('30000000-0000-0000-0000-000000000001');
        expect(storedSource?.PrincipalRecordID).toBe('20000000-0000-0000-0000-000000000001');
        expect(storedSource?.IdentityConfidence).toBe('Verified');

        // Following the merge chain from source cookie resolves to canonical target
        const resolved = await CoreVisitorService.Instance.FindVisitorByRawKey(
            'device-a-cookie',
            harness.User,
            harness.Provider,
            { FollowMergeChain: true },
        );
        expect(resolved?.ID).toBe(laterKnown.Visitor.ID);

        // Multi-hop merge (device-a -> device-b, now device-b -> device-c) compresses path and propagates principal
        const thirdDevice = await CoreVisitorService.Instance.GetOrCreateVisitor(
            {
                RawVisitorKey: 'device-c-cookie',
                JurisdictionCode: 'US',
                SeenAt: new Date('2026-12-06T12:00:00.000Z'),
            },
            harness.User,
            harness.Provider,
        );
        const secondMerge = await CoreVisitorService.Instance.MergeVisitorIdentity(
            {
                SourceVisitorID: laterKnown.Visitor.ID,
                TargetVisitorID: thirdDevice.Visitor.ID,
                Principal: { EntityID: '30000000-0000-0000-0000-000000000001', RecordID: '20000000-0000-0000-0000-000000000001' },
                IdentityConfidence: 'Verified',
                ResolutionSource: 'Login',
            },
            harness.User,
            harness.Provider,
        );
        expect(secondMerge.Success).toBe(true);
        const repointedFirst = (harness.Tables.get('MJ: Visitors') ?? []).find((r) => UUIDsEqual(r.ID, earlyAnon.Visitor.ID));
        expect(repointedFirst?.MergedIntoVisitorID).toBe(thirdDevice.Visitor.ID);
        expect(repointedFirst?.PrincipalRecordID).toBe('20000000-0000-0000-0000-000000000001');

        // Out-of-order older SeenAt does not move LastSeenAt backward
        const olderVisit = await CoreVisitorService.Instance.GetOrCreateVisitor(
            {
                RawVisitorKey: 'device-c-cookie',
                JurisdictionCode: 'US',
                SeenAt: new Date('2026-12-02T00:00:00.000Z'),
            },
            harness.User,
            harness.Provider,
        );
        expect(new Date(olderVisit.Visitor.LastSeenAt).toISOString()).toBe('2026-12-06T12:00:00.000Z');
    });

    it('erases PII, enrichment, attribution, and principal links via ForgetVisitor setting IsErased = true across merged clusters', async () => {
        const anon = await CoreVisitorService.Instance.GetOrCreateVisitor(
            {
                RawVisitorKey: 'forget-source-cookie',
                JurisdictionCode: 'US',
                Attribution: { UTMSource: 'ads' },
            },
            harness.User,
            harness.Provider,
        );
        const canonical = await CoreVisitorService.Instance.GetOrCreateVisitor(
            {
                RawVisitorKey: 'forget-target-cookie',
                JurisdictionCode: 'US',
                Attribution: { UTMSource: 'organic' },
            },
            harness.User,
            harness.Provider,
        );
        await CoreVisitorService.Instance.RecordEnrichment(
            {
                VisitorID: canonical.Visitor.ID,
                EnrichmentProfile: { Provider: 'ContosoFirmographics', MatchedAt: '2026-12-14T12:00:00.000Z', Email: 'erase-me@corp.example' },
            },
            harness.User,
            harness.Provider,
        );
        await CoreVisitorService.Instance.MergeVisitorIdentity(
            {
                SourceVisitorID: anon.Visitor.ID,
                TargetVisitorID: canonical.Visitor.ID,
                Principal: { EntityID: '30000000-0000-0000-0000-000000000001', RecordID: '20000000-0000-0000-0000-000000000001' },
                IdentityConfidence: 'Verified',
                ResolutionSource: 'Magic Link',
            },
            harness.User,
            harness.Provider,
        );

        // Seed behavioral EngagementEvent rows across both merged visitors + an unrelated visitor
        const unrelatedVisitor = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'unrelated-visitor-cookie', JurisdictionCode: 'US' },
            harness.User,
            harness.Provider,
        );
        harness.Tables.get('MJ: Engagement Events')?.push(
            {
                ID: '80000000-0000-0000-0000-000000000001',
                VisitorID: anon.Visitor.ID,
                PrincipalEntityID: '30000000-0000-0000-0000-000000000001',
                PrincipalRecordID: '20000000-0000-0000-0000-000000000001',
                EventType: 'Page View',
                Channel: 'Web',
                Properties: JSON.stringify({ email: 'erase-me@corp.example' }),
                SessionID: 'sess-secret-1',
                ClickID: 'gclid-12345',
                PageURL: 'https://example.com/pricing?email=erase-me@corp.example&utm_source=ads',
            },
            {
                ID: '80000000-0000-0000-0000-000000000002',
                VisitorID: canonical.Visitor.ID,
                PrincipalEntityID: '30000000-0000-0000-0000-000000000001',
                PrincipalRecordID: '20000000-0000-0000-0000-000000000001',
                EventType: 'Form Submit',
                Channel: 'Web',
                Properties: JSON.stringify({ phone: '555-0100' }),
                SessionID: 'sess-secret-2',
                ClickID: 'fbclid-999',
                PageURL: 'https://example.com/thank-you',
            },
            {
                ID: '80000000-0000-0000-0000-000000000003',
                VisitorID: unrelatedVisitor.Visitor.ID,
                PrincipalEntityID: '30000000-0000-0000-0000-000000000001',
                PrincipalRecordID: '20000000-0000-0000-0000-000000000099',
                EventType: 'Page View',
                Channel: 'Web',
                Properties: JSON.stringify({ keep: true }),
                SessionID: 'sess-other',
                ClickID: 'gclid-other',
                PageURL: 'https://example.com/keep?ref=ok',
            },
        );

        const forgetResult = await CoreVisitorService.Instance.ForgetVisitor(
            { RawVisitorKey: 'forget-source-cookie' },
            harness.User,
            harness.Provider,
        );

        expect(forgetResult.Success).toBe(true);
        expect(forgetResult.Errors).toEqual([]);
        expect(forgetResult.VisitorsErased).toBe(2);
        expect(forgetResult.EventsAnonymized).toBe(2);
        const erasedSet = new Set([anon.Visitor.ID, canonical.Visitor.ID]);
        const allRows = (harness.Tables.get('MJ: Visitors') ?? []).filter((r) => erasedSet.has(r.ID));
        for (const row of allRows) {
            expect(row.IsErased).toBe(true);
            expect(row.EnrichmentProfile).toBeNull();
            expect(row.FirstTouchAttribution).toBeNull();
            expect(row.LastTouchAttribution).toBeNull();
            expect(row.Configuration).toBeNull();
            expect(row.PrincipalEntityID).toBeNull();
            expect(row.PrincipalRecordID).toBeNull();
            expect(row.IdentityConfidence).toBe('Anonymous');
            expect(row.TrackingConsentState).toBe('Denied');
        }

        // Verify EngagementEvent PII columns are nulled and PageURL query string stripped for erased visitors
        const events = harness.Tables.get('MJ: Engagement Events') ?? [];
        const ev1 = events.find((e) => UUIDsEqual(e.ID, '80000000-0000-0000-0000-000000000001'));
        const ev2 = events.find((e) => UUIDsEqual(e.ID, '80000000-0000-0000-0000-000000000002'));
        const evOther = events.find((e) => UUIDsEqual(e.ID, '80000000-0000-0000-0000-000000000003'));
        expect(ev1?.PrincipalEntityID).toBeNull();
        expect(ev1?.PrincipalRecordID).toBeNull();
        expect(ev1?.Properties).toBeNull();
        expect(ev1?.SessionID).toBeNull();
        expect(ev1?.ClickID).toBeNull();
        expect(ev1?.PageURL).toBe('https://example.com/pricing');
        expect(ev2?.PrincipalEntityID).toBeNull();
        expect(ev2?.PrincipalRecordID).toBeNull();
        expect(ev2?.Properties).toBeNull();
        expect(ev2?.SessionID).toBeNull();
        expect(ev2?.ClickID).toBeNull();
        expect(ev2?.PageURL).toBe('https://example.com/thank-you');
        // Unrelated visitor's event remains completely untouched
        expect(evOther?.SessionID).toBe('sess-other');
        expect(evOther?.ClickID).toBe('gclid-other');
        expect(evOther?.PageURL).toBe('https://example.com/keep?ref=ok');

        // Subsequent enrichment on erased visitor must be rejected
        const afterForget = await CoreVisitorService.Instance.RecordEnrichment(
            {
                RawVisitorKey: 'forget-target-cookie',
                EnrichmentProfile: { Provider: 'NorthstarIntent', MatchedAt: '2026-12-14T13:00:00.000Z', Email: 'resurrect@corp.example' },
            },
            harness.User,
            harness.Provider,
        );
        expect(afterForget.Success).toBe(false);
        expect(afterForget.Reason).toBe('visitor_erased');

        // Merging into or from an erased visitor must also be refused to prevent GDPR re-hydration
        const freshVisitor = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'post-forget-fresh-cookie', JurisdictionCode: 'US' },
            harness.User,
            harness.Provider,
        );
        const mergeIntoErased = await CoreVisitorService.Instance.MergeVisitorIdentity(
            { SourceVisitorID: freshVisitor.Visitor.ID, TargetVisitorID: canonical.Visitor.ID },
            harness.User,
            harness.Provider,
        );
        expect(mergeIntoErased.Success).toBe(false);
        expect(mergeIntoErased.Reason).toBe('visitor_erased');
    });

    it('unifies realtimeWidget/visitorIdentity.ts onto CoreVisitorService SHA-256 VisitorKeyHash identity and GDPR erasure', async () => {
        const appId = '50000000-0000-0000-0000-000000000001';
        const widgetVisitorKey = 'widget_opaque_key_xyz789';
        const convoId = '60000000-0000-0000-0000-000000000001';
        const noteId = '70000000-0000-0000-0000-000000000001';

        harness.Tables.get('MJ: Conversations')?.push({
            ID: convoId,
            VisitorKey: widgetVisitorKey,
            ApplicationID: appId,
            LinkedEntityID: null,
            LinkedRecordID: null,
        });
        harness.Tables.get('MJ: AI Agent Notes')?.push({
            ID: noteId,
            PrimaryScopeEntityID: '30000000-0000-0000-0000-000000000002',
            PrimaryScopeRecordID: convoId,
            SourceConversationID: convoId,
            IsAutoGenerated: true,
            Status: 'Active',
        });

        const resolved = await WidgetResolveIdentityByEmail('ada@example.com', harness.User, harness.Provider);
        expect(resolved).toEqual({
            entityId: '30000000-0000-0000-0000-000000000001',
            recordId: '20000000-0000-0000-0000-000000000001',
        });

        const stamped = await WidgetMergeVisitorIdentity({
            visitorKey: widgetVisitorKey,
            applicationId: appId,
            identity: resolved!,
            contextUser: harness.User,
            provider: harness.Provider,
        });
        expect(stamped).toBe(1);

        // Unified MJ: Visitors row must exist with SHA-256 VisitorKeyHash (never raw key)
        const visitors = harness.Tables.get('MJ: Visitors') ?? [];
        expect(visitors).toHaveLength(1);
        expect(visitors[0].VisitorKeyHash).toBe(HashVisitorKey(widgetVisitorKey));
        expect(visitors[0].IdentityConfidence).toBe('Verified');
        expect(visitors[0].PrincipalRecordID).toBe('20000000-0000-0000-0000-000000000001');

        // Conversation stamped & note re-keyed
        const convos = harness.Tables.get('MJ: Conversations') ?? [];
        expect(convos[0].LinkedRecordID).toBe('20000000-0000-0000-0000-000000000001');
        const notes = harness.Tables.get('MJ: AI Agent Notes') ?? [];
        expect(notes[0].PrimaryScopeRecordID).toBe('20000000-0000-0000-0000-000000000001');

        // Widget ForgetVisitor erases MJ: Visitors, archives note, and clears Conversation.VisitorKey
        const forgotten = await WidgetForgetVisitor({
            visitorKey: widgetVisitorKey,
            applicationId: appId,
            contextUser: harness.User,
            provider: harness.Provider,
        });
        expect(forgotten).toEqual({
            notesArchived: 1,
            conversationsCleared: 1,
            tourRunsCleared: 0,
            tourRunsDeleted: 0,
        });
        expect(visitors[0].IsErased).toBe(true);
        expect(visitors[0].PrincipalRecordID).toBeNull();
        expect(notes[0].Status).toBe('Archived');
        expect(convos[0].VisitorKey).toBeNull();
    });

    it('resolves default email identity against core MJ: Users entity metadata without requiring explicit EntityName', async () => {
        const mjUsersEntityId = '30000000-0000-0000-0000-000000000099';
        const mjUserId = '20000000-0000-0000-0000-000000000099';
        const tables = new Map<string, MemoryRow[]>([
            ['MJ: Users', [{ ID: mjUserId, Email: 'grace@example.com', Name: 'Grace Hopper' }]],
        ]);
        const mjUsersEntity = new EntityInfo({
            ID: mjUsersEntityId,
            Name: 'MJ: Users',
            EntityFields: [{ ID: 'f-mju', EntityID: mjUsersEntityId, Name: 'ID', IsPrimaryKey: true }],
        });
        const v6Provider = {
            Entities: [mjUsersEntity],
            EntityByName(name: string): EntityInfo | undefined {
                return name.trim().toLowerCase() === 'mj: users' ? mjUsersEntity : undefined;
            },
            async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                const rows = (tables.get(params.EntityName) ?? []).filter((r) =>
                    matchesSimpleFilter(r, params.ExtraFilter),
                );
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
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider & IRunViewProvider;

        const resolved = await CoreVisitorService.Instance.ResolveIdentityByEmail(
            'grace@example.com',
            harness.User,
            v6Provider,
        );
        expect(resolved).toEqual({
            EntityID: mjUsersEntityId,
            RecordID: mjUserId,
        });
    });

    it('preserves Denied tracking consent and GlobalPrivacyControl conservatively when merging devices', async () => {
        const grantedTarget = await CoreVisitorService.Instance.GetOrCreateVisitor(
            {
                RawVisitorKey: 'consent-merge-target-granted',
                JurisdictionCode: 'US',
                TrackingConsentState: 'Granted',
                Configuration: { ConsentCategories: { analytics: true, enrichment: true } },
            },
            harness.User,
            harness.Provider,
        );
        const deniedSource = await CoreVisitorService.Instance.GetOrCreateVisitor(
            {
                RawVisitorKey: 'consent-merge-source-denied',
                JurisdictionCode: 'US',
                TrackingConsentState: 'Denied',
                GlobalPrivacyControl: true,
                Configuration: { ConsentCategories: { enrichment: false } },
            },
            harness.User,
            harness.Provider,
        );

        const merged = await CoreVisitorService.Instance.MergeVisitorIdentity(
            {
                SourceVisitorID: deniedSource.Visitor.ID,
                TargetVisitorID: grantedTarget.Visitor.ID,
            },
            harness.User,
            harness.Provider,
        );

        expect(merged.Success).toBe(true);
        expect(merged.CanonicalVisitor?.TrackingConsentState).toBe('Denied');
        expect(merged.CanonicalVisitor?.ConfigurationObject?.GlobalPrivacyControl).toBe(true);
        expect(merged.CanonicalVisitor?.ConfigurationObject?.ConsentCategories?.enrichment).toBe(false);
        expect(merged.CanonicalVisitor?.ConfigurationObject?.ConsentCategories?.analytics).toBe(true);
    });

    it('rejects unsafe SQL identifiers in ResolveIdentityByEmail EmailField without executing RunView', async () => {
        let runViewCalled = false;
        const spyingProvider = {
            ...harness.Provider,
            async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                runViewCalled = true;
                return harness.Provider.RunView<T>(params);
            },
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider & IRunViewProvider;

        const resolved = await CoreVisitorService.Instance.ResolveIdentityByEmail(
            'ada@example.com',
            harness.User,
            spyingProvider,
            { EmailField: "Email = 'x' OR 1=1 --" },
        );

        expect(resolved).toBeUndefined();
        expect(runViewCalled).toBe(false);
    });

    it('preserves existing ConsentCategories when GetOrCreateVisitor receives a partial category update', async () => {
        const created = await CoreVisitorService.Instance.GetOrCreateVisitor(
            {
                RawVisitorKey: 'partial-consent-cookie',
                JurisdictionCode: 'US',
                TrackingConsentState: 'Granted',
                Configuration: { ConsentCategories: { analytics: false, enrichment: true } },
            },
            harness.User,
            harness.Provider,
        );
        expect(created.ConsentDecision.TrackingAllowed).toBe(false);
        expect(created.ConsentDecision.EnrichmentAllowed).toBe(true);

        const updated = await CoreVisitorService.Instance.GetOrCreateVisitor(
            {
                RawVisitorKey: 'partial-consent-cookie',
                JurisdictionCode: 'US',
                TrackingConsentState: 'Granted',
                Configuration: { ConsentCategories: { enrichment: false } },
            },
            harness.User,
            harness.Provider,
        );
        expect(updated.Created).toBe(false);
        expect(updated.Visitor.ConfigurationObject?.ConsentCategories).toEqual({
            analytics: false,
            enrichment: false,
        });
        expect(updated.ConsentDecision.TrackingAllowed).toBe(false);
        expect(updated.ConsentDecision.EnrichmentAllowed).toBe(false);
    });

    it('uses set-based parameterized SQL to anonymize EngagementEvent PII columns on both SQL Server and PostgreSQL', async () => {
        const visitor = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'sql-forget-cookie', JurisdictionCode: 'US' },
            harness.User,
            harness.Provider,
        );

        const ssCalls: Array<{ Sql: string; Params: unknown[] | undefined }> = [];
        const ssProvider = {
            ...harness.Provider,
            PlatformKey: 'sqlserver',
            ConfigData: { MJCoreSchemaName: '__mj' },
            QuoteSchemaAndView: (schema: string, table: string) => `[${schema}].[${table}]`,
            QuoteIdentifier: (col: string) => `[${col}]`,
            BuildParameterPlaceholder: (idx: number) => `@p${idx}`,
            async ExecuteSQL<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
                ssCalls.push({ Sql: sql, Params: params });
                return [{ UpdatedCount: 4 } as T];
            },
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider & IRunViewProvider;

        const ssResult = await CoreVisitorService.Instance.ForgetVisitor(
            { VisitorID: visitor.Visitor.ID },
            harness.User,
            ssProvider,
        );
        expect(ssResult.VisitorsErased).toBe(1);
        expect(ssResult.EventsAnonymized).toBe(4);
        expect(ssCalls).toHaveLength(1);
        expect(ssCalls[0].Sql).toContain('UPDATE [__mj].[EngagementEvent]');
        expect(ssCalls[0].Sql).toContain('[PrincipalEntityID] = NULL');
        expect(ssCalls[0].Sql).toContain('[PrincipalRecordID] = NULL');
        expect(ssCalls[0].Sql).toContain('[Properties] = NULL');
        expect(ssCalls[0].Sql).toContain('[SessionID] = NULL');
        expect(ssCalls[0].Sql).toContain('[ClickID] = NULL');
        expect(ssCalls[0].Sql).toContain('CHARINDEX(CHAR(63), [PageURL])');
        expect(ssCalls[0].Sql).not.toContain('?');
        expect(ssCalls[0].Sql).toContain('WHERE [VisitorID] IN (@p0)');
        expect(ssCalls[0].Sql).toContain('SELECT @@ROWCOUNT AS [UpdatedCount]');
        expect(ssCalls[0].Params).toEqual([visitor.Visitor.ID]);

        const pgCalls: Array<{ Sql: string; Params: unknown[] | undefined }> = [];
        const pgProvider = {
            ...harness.Provider,
            PlatformKey: 'postgresql',
            ConfigData: { MJCoreSchemaName: '__mj' },
            QuoteSchemaAndView: (schema: string, table: string) => `"${schema}"."${table}"`,
            QuoteIdentifier: (col: string) => `"${col}"`,
            BuildParameterPlaceholder: (idx: number) => `$${idx + 1}`,
            async ExecuteSQL<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
                pgCalls.push({ Sql: sql, Params: params });
                return [{ UpdatedCount: 7 } as T];
            },
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider & IRunViewProvider;

        const pgResult = await CoreVisitorService.Instance.ForgetVisitor(
            { VisitorID: visitor.Visitor.ID },
            harness.User,
            pgProvider,
        );
        expect(pgResult.Success).toBe(true);
        expect(pgResult.Errors).toEqual([]);
        expect(pgResult.VisitorsErased).toBe(1);
        expect(pgResult.EventsAnonymized).toBe(7);
        expect(pgCalls).toHaveLength(1);
        expect(pgCalls[0].Sql).toContain('WITH updated AS (UPDATE "__mj"."EngagementEvent"');
        expect(pgCalls[0].Sql).toContain('"PrincipalEntityID" = NULL');
        expect(pgCalls[0].Sql).toContain('"PrincipalRecordID" = NULL');
        expect(pgCalls[0].Sql).toContain('"Properties" = NULL');
        expect(pgCalls[0].Sql).toContain('"SessionID" = NULL');
        expect(pgCalls[0].Sql).toContain('"ClickID" = NULL');
        expect(pgCalls[0].Sql).toContain('POSITION(CHR(63) IN "PageURL")');
        expect(pgCalls[0].Sql).not.toContain('?');
        expect(pgCalls[0].Sql).toContain('WHERE "VisitorID" IN ($1)');
        expect(pgCalls[0].Sql).toContain('SELECT COUNT(*)::int AS "UpdatedCount" FROM updated');
        expect(pgCalls[0].Params).toEqual([visitor.Visitor.ID]);
    });

    it('returns Success=false with Errors and rolls back transaction when ForgetVisitor fails during lookup, save, anonymization, or widget cleanup', async () => {
        // 1. Cluster lookup RunView failure -> Success=false
        const failingLookupProvider = {
            ...harness.Provider,
            async RunView<T>(): Promise<RunViewResult<T>> {
                return {
                    Success: false,
                    Results: [],
                    UserViewRunID: '',
                    RowCount: 0,
                    TotalRowCount: 0,
                    ExecutionTime: 1,
                    ErrorMessage: 'connection reset during cluster lookup',
                };
            },
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider & IRunViewProvider;

        const lookupRes = await CoreVisitorService.Instance.ForgetVisitor(
            { RawVisitorKey: 'lookup-fail-key' },
            harness.User,
            failingLookupProvider,
        );
        expect(lookupRes.Success).toBe(false);
        expect(lookupRes.Errors[0]).toContain('connection reset during cluster lookup');
        expect(lookupRes.VisitorsErased).toBe(0);

        // 2. Visitor Save failure inside transaction -> rolls back and returns Success=false
        const commitSaveFail = vi.fn(async () => undefined);
        const rollbackSaveFail = vi.fn(async () => undefined);
        const failingVisitor = {
            ID: '11111111-1111-4111-8111-111111111111',
            MergedIntoVisitorID: null,
            IsErased: false,
            LatestResult: { CompleteMessage: 'deadlock on visitor row' },
            Save: vi.fn(async () => false),
        };
        const txSaveFailProvider = {
            ...harness.Provider,
            SupportsEntityTransactions: true,
            BeginEntityTransaction: vi.fn(async () => ({
                IsNested: false,
                Commit: commitSaveFail,
                Rollback: rollbackSaveFail,
            })),
            async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                return {
                    Success: true,
                    Results: (params.ExtraFilter?.includes('VisitorKeyHash') ? [failingVisitor] : []) as T[],
                    UserViewRunID: '',
                    RowCount: params.ExtraFilter?.includes('VisitorKeyHash') ? 1 : 0,
                    TotalRowCount: params.ExtraFilter?.includes('VisitorKeyHash') ? 1 : 0,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                };
            },
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider & IRunViewProvider;

        const saveFailRes = await CoreVisitorService.Instance.ForgetVisitor(
            { RawVisitorKey: 'save-fail-key' },
            harness.User,
            txSaveFailProvider,
        );
        expect(saveFailRes.Success).toBe(false);
        expect(saveFailRes.Errors[0]).toContain('deadlock on visitor row');
        expect(saveFailRes.VisitorsErased).toBe(0);
        expect(rollbackSaveFail).toHaveBeenCalledTimes(1);
        expect(commitSaveFail).not.toHaveBeenCalled();

        // 3. Widget conversation cleanup Save failure -> rolls back and returns Success=false
        const commitWidgetFail = vi.fn(async () => undefined);
        const rollbackWidgetFail = vi.fn(async () => undefined);
        const okVisitor = {
            ID: '22222222-2222-4222-8222-222222222222',
            MergedIntoVisitorID: null,
            IsErased: false,
            LatestResult: { CompleteMessage: '' },
            Save: vi.fn(async () => true),
        };
        const failingConvo = {
            ID: '33333333-3333-4333-8333-333333333333',
            VisitorKey: 'widget-fail-key',
            LatestResult: { CompleteMessage: 'conversation write rejected' },
            Save: vi.fn(async () => false),
        };
        const txWidgetFailProvider = {
            ...harness.Provider,
            SupportsEntityTransactions: true,
            BeginEntityTransaction: vi.fn(async () => ({
                IsNested: false,
                Commit: commitWidgetFail,
                Rollback: rollbackWidgetFail,
            })),
            async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                if (params.EntityName === 'MJ: Visitors' && params.ExtraFilter?.includes('VisitorKeyHash')) {
                    return {
                        Success: true,
                        Results: [okVisitor] as T[],
                        UserViewRunID: '',
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    };
                }
                if (params.EntityName === 'MJ: Conversations') {
                    return {
                        Success: true,
                        Results: [failingConvo] as T[],
                        UserViewRunID: '',
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    };
                }
                return {
                    Success: true,
                    Results: [] as T[],
                    UserViewRunID: '',
                    RowCount: 0,
                    TotalRowCount: 0,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                };
            },
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider & IRunViewProvider;

        const widgetFailRes = await CoreVisitorService.Instance.ForgetVisitor(
            { RawVisitorKey: 'widget-fail-key', ApplicationID: '50000000-0000-0000-0000-000000000001' },
            harness.User,
            txWidgetFailProvider,
        );
        expect(widgetFailRes.Success).toBe(false);
        expect(widgetFailRes.Errors[0]).toContain('conversation write rejected');
        expect(rollbackWidgetFail).toHaveBeenCalledTimes(1);
        expect(commitWidgetFail).not.toHaveBeenCalled();
    });

    it('MergeVisitorIdentity rolls back when source save fails after target save', async () => {
        const SOURCE = 'aaaaaaaa-0000-4000-8000-000000000001';
        const TARGET = 'bbbbbbbb-0000-4000-8000-000000000002';
        const rows: Record<string, MemoryRow> = {
            [SOURCE]: {
                ID: SOURCE,
                IdentityConfidence: 'Anonymous',
                TrackingConsentState: 'Unknown',
                IsErased: false,
                MergedIntoVisitorID: null,
            },
            [TARGET]: {
                ID: TARGET,
                IdentityConfidence: 'Anonymous',
                TrackingConsentState: 'Unknown',
                IsErased: false,
                MergedIntoVisitorID: null,
            },
        };
        const makeEntity = (row: MemoryRow) => ({
            ...row,
            LatestResult: { CompleteMessage: 'boom' },
            Save: vi.fn(async () => !UUIDsEqual(row.ID, SOURCE)),
        });
        const scope = { IsNested: false, Commit: vi.fn(async () => {}), Rollback: vi.fn(async () => {}) };
        const runView = async <T>(p: RunViewParams): Promise<RunViewResult<T>> => {
            const m = /^ID = '([^']+)'$/.exec(p.ExtraFilter ?? '');
            const results = (m && rows[m[1]] ? [makeEntity(rows[m[1]])] : []) as T[];
            return {
                Success: true,
                Results: results,
                RowCount: results.length,
                TotalRowCount: results.length,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
        };
        const provider = {
            SupportsEntityTransactions: true,
            BeginEntityTransaction: vi.fn(async () => scope),
            EntityByName: () => undefined,
            RunView: runView,
            RunViews: async <T>(ps: RunViewParams[]): Promise<RunViewResult<T>[]> =>
                Promise.all(ps.map((p) => runView<T>(p))),
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider & IRunViewProvider;

        const res = await CoreVisitorService.Instance.MergeVisitorIdentity(
            { SourceVisitorID: SOURCE, TargetVisitorID: TARGET },
            harness.User,
            provider,
        );
        expect(res.Success).toBe(false);
        expect(res.Reason).toBe('merge_save_failed');
        expect(res.CanonicalVisitor).toBeNull();
        expect(scope.Commit).not.toHaveBeenCalled();
        expect(scope.Rollback).toHaveBeenCalledTimes(1);
    });

    it('MergeVisitorIdentity rolls back when repointing a merged child fails after target and source saves', async () => {
        const CHILD = 'cccccccc-0000-4000-8000-000000000001';
        const SOURCE = 'cccccccc-0000-4000-8000-000000000002';
        const TARGET = 'cccccccc-0000-4000-8000-000000000003';
        const rows: Record<string, MemoryRow> = {
            [CHILD]: {
                ID: CHILD,
                IdentityConfidence: 'Anonymous',
                TrackingConsentState: 'Unknown',
                IsErased: false,
                MergedIntoVisitorID: SOURCE,
            },
            [SOURCE]: {
                ID: SOURCE,
                IdentityConfidence: 'Anonymous',
                TrackingConsentState: 'Unknown',
                IsErased: false,
                MergedIntoVisitorID: null,
            },
            [TARGET]: {
                ID: TARGET,
                IdentityConfidence: 'Anonymous',
                TrackingConsentState: 'Unknown',
                IsErased: false,
                MergedIntoVisitorID: null,
            },
        };
        const makeEntity = (row: MemoryRow) => ({
            ...row,
            LatestResult: { CompleteMessage: 'child repoint conflict' },
            Save: vi.fn(async () => !UUIDsEqual(row.ID, CHILD)),
        });
        const scope = { IsNested: false, Commit: vi.fn(async () => {}), Rollback: vi.fn(async () => {}) };
        const runView = async <T>(p: RunViewParams): Promise<RunViewResult<T>> => {
            const idMatch = /^ID = '([^']+)'$/.exec(p.ExtraFilter ?? '');
            if (idMatch && rows[idMatch[1]]) {
                return {
                    Success: true,
                    Results: [makeEntity(rows[idMatch[1]])] as T[],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            const mergedMatch = /^MergedIntoVisitorID = '([^']+)'$/.exec(p.ExtraFilter ?? '');
            if (mergedMatch) {
                const matched = Object.values(rows)
                    .filter((r) => typeof r.MergedIntoVisitorID === 'string' && UUIDsEqual(r.MergedIntoVisitorID, mergedMatch[1]))
                    .map((r) => makeEntity(r)) as T[];
                return {
                    Success: true,
                    Results: matched,
                    RowCount: matched.length,
                    TotalRowCount: matched.length,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            return {
                Success: true,
                Results: [] as T[],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
        };
        const provider = {
            SupportsEntityTransactions: true,
            BeginEntityTransaction: vi.fn(async () => scope),
            EntityByName: () => undefined,
            RunView: runView,
            RunViews: async <T>(ps: RunViewParams[]): Promise<RunViewResult<T>[]> =>
                Promise.all(ps.map((p) => runView<T>(p))),
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider & IRunViewProvider;

        const res = await CoreVisitorService.Instance.MergeVisitorIdentity(
            { SourceVisitorID: SOURCE, TargetVisitorID: TARGET },
            harness.User,
            provider,
        );
        expect(res.Success).toBe(false);
        expect(res.Reason).toBe('merge_save_failed');
        expect(res.CanonicalVisitor).toBeNull();
        expect(scope.Commit).not.toHaveBeenCalled();
        expect(scope.Rollback).toHaveBeenCalledTimes(1);
    });

    it('restricts JurisdictionID lookups to Status=Active and does not persist inactive jurisdiction IDs', async () => {
        const inactiveId = '10000000-0000-0000-0000-000000000099';
        const activeDeId = '10000000-0000-0000-0000-000000000001';
        harness.Tables.get('MJ: Jurisdictions')?.push({
            ID: inactiveId,
            Code: 'FR',
            Name: 'France (Inactive)',
            Type: 'Country',
            Status: 'Inactive',
        });

        const inactiveMatch = await CoreVisitorService.Instance.FindActiveJurisdiction(
            inactiveId,
            null,
            harness.User,
            harness.Provider,
        );
        expect(inactiveMatch).toBeNull();

        const activeMatch = await CoreVisitorService.Instance.FindActiveJurisdiction(
            activeDeId,
            null,
            harness.User,
            harness.Provider,
        );
        expect(activeMatch?.Code).toBe('DE');

        const created = await CoreVisitorService.Instance.GetOrCreateVisitor(
            {
                RawVisitorKey: 'inactive-jur-cookie',
                JurisdictionID: inactiveId,
                TrackingConsentState: 'Unknown',
            },
            harness.User,
            harness.Provider,
        );
        expect(created.Visitor.JurisdictionID).toBeNull();
    });

    it('clears widget conversations and archives notes across the entire merged cluster on GDPR ForgetVisitor', async () => {
        const appId = '50000000-0000-0000-0000-000000000009';
        const sourceRawKey = 'cluster-widget-source-cookie';
        const targetRawKey = 'cluster-widget-target-cookie';
        const unrelatedRawKey = 'cluster-widget-unrelated-cookie';

        const source = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: sourceRawKey, JurisdictionCode: 'US' },
            harness.User,
            harness.Provider,
        );
        const target = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: targetRawKey, JurisdictionCode: 'US' },
            harness.User,
            harness.Provider,
        );
        const mergeRes = await CoreVisitorService.Instance.MergeVisitorIdentity(
            { SourceVisitorID: source.Visitor.ID, TargetVisitorID: target.Visitor.ID },
            harness.User,
            harness.Provider,
        );
        expect(mergeRes.Success).toBe(true);

        const convoSourceRawId = '60000000-0000-0000-0000-000000000011';
        const convoTargetHashId = '60000000-0000-0000-0000-000000000012';
        const convoUnrelatedId = '60000000-0000-0000-0000-000000000013';
        harness.Tables.get('MJ: Conversations')?.push(
            { ID: convoSourceRawId, VisitorKey: sourceRawKey, ApplicationID: appId },
            { ID: convoTargetHashId, VisitorKey: HashVisitorKey(targetRawKey), ApplicationID: appId },
            { ID: convoUnrelatedId, VisitorKey: HashVisitorKey(unrelatedRawKey), ApplicationID: appId },
        );
        harness.Tables.get('MJ: AI Agent Notes')?.push(
            {
                ID: '70000000-0000-0000-0000-000000000011',
                SourceConversationID: convoSourceRawId,
                IsAutoGenerated: true,
                Status: 'Active',
            },
            {
                ID: '70000000-0000-0000-0000-000000000012',
                SourceConversationID: convoTargetHashId,
                IsAutoGenerated: true,
                Status: 'Active',
            },
            {
                ID: '70000000-0000-0000-0000-000000000013',
                SourceConversationID: convoUnrelatedId,
                IsAutoGenerated: true,
                Status: 'Active',
            },
        );

        // Request GDPR ForgetVisitor using ONLY sourceRawKey -> must clear BOTH source and merged target conversations
        const result = await CoreVisitorService.Instance.ForgetVisitor(
            { RawVisitorKey: sourceRawKey, ApplicationID: appId },
            harness.User,
            harness.Provider,
        );

        expect(result.Success).toBe(true);
        expect(result.VisitorsErased).toBe(2);
        expect(result.ConversationsCleared).toBe(2);
        expect(result.NotesArchived).toBe(2);

        const convos = harness.Tables.get('MJ: Conversations') ?? [];
        expect(convos.find((c) => UUIDsEqual(c.ID, convoSourceRawId))?.VisitorKey).toBeNull();
        expect(convos.find((c) => UUIDsEqual(c.ID, convoTargetHashId))?.VisitorKey).toBeNull();
        expect(convos.find((c) => UUIDsEqual(c.ID, convoUnrelatedId))?.VisitorKey).toBe(HashVisitorKey(unrelatedRawKey));

        const notes = harness.Tables.get('MJ: AI Agent Notes') ?? [];
        expect(notes.find((n) => UUIDsEqual(n.ID, '70000000-0000-0000-0000-000000000011'))?.Status).toBe('Archived');
        expect(notes.find((n) => UUIDsEqual(n.ID, '70000000-0000-0000-0000-000000000012'))?.Status).toBe('Archived');
        expect(notes.find((n) => UUIDsEqual(n.ID, '70000000-0000-0000-0000-000000000013'))?.Status).toBe('Active');
    });
});

describe('CoreVisitorService — durable /forget tombstone for not-yet-persisted keys (H3)', () => {
    it('persists an erased tombstone when no visitor exists yet, so later visitor resolution stays erased', async () => {
        const harness = createVisitorTestHarness();
        const result = await CoreVisitorService.Instance.ForgetVisitor(
            { RawVisitorKey: 'queued-but-never-persisted' },
            harness.User,
            harness.Provider,
        );

        expect(result.Success).toBe(true);
        expect(result.VisitorsErased).toBe(0);
        expect(result.ErasedVisitorIDs).toEqual([]);
        const rows = harness.Tables.get('MJ: Visitors') ?? [];
        expect(rows).toHaveLength(1);
        expect(rows[0].VisitorKeyHash).toBe(HashVisitorKey('queued-but-never-persisted'));
        expect(rows[0].IsErased).toBe(true);
        expect(rows[0].TrackingConsentState).toBe('Denied');
        expect(rows[0].IdentityConfidence).toBe('Anonymous');

        const resolved = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'queued-but-never-persisted', JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
            harness.User,
            harness.Provider,
        );
        expect(resolved.Created).toBe(false);
        expect(resolved.IsErased).toBe(true);
        expect(resolved.ConsentDecision.TrackingAllowed).toBe(false);
        expect(harness.Tables.get('MJ: Visitors')).toHaveLength(1);
    });

    it('never reports an allowed decision when visitor creation races a concurrent erasure tombstone', async () => {
        const harness = createVisitorTestHarness();
        await CoreVisitorService.Instance.ForgetVisitor({ RawVisitorKey: 'race-key' }, harness.User, harness.Provider);
        // Simulate the worker's lookup running BEFORE the tombstone committed: the insert then hits UQ_Visitor_VisitorKeyHash.
        const lookup = vi.spyOn(CoreVisitorService.Instance, 'FindVisitorByHash').mockResolvedValueOnce(null);
        try {
            const raced = await CoreVisitorService.Instance.GetOrCreateVisitor(
                { RawVisitorKey: 'race-key', JurisdictionCode: 'US' },
                harness.User,
                harness.Provider,
            );
            expect(raced.Created).toBe(false);
            expect(raced.IsErased).toBe(true);
            expect(raced.ConsentDecision.TrackingAllowed).toBe(false);
            expect(raced.ConsentDecision.Reason).toBe('visitor_erased');
        } finally {
            lookup.mockRestore();
        }
    });

    it('fails the erasure (so /forget keeps the cookie) when the tombstone cannot be saved', async () => {
        const harness = createVisitorTestHarness();
        const failingProvider = {
            ...harness.Provider,
            RunView: harness.Provider.RunView.bind(harness.Provider),
            RunViews: harness.Provider.RunViews.bind(harness.Provider),
            GetEntityObject: async <T>(): Promise<T> =>
                ({
                    NewRecord: () => undefined,
                    Save: async () => false,
                    LatestResult: { CompleteMessage: 'simulated tombstone failure' },
                }) as Partial<MJVisitorEntity> as T,
        } as IMetadataProvider & IRunViewProvider;

        const result = await CoreVisitorService.Instance.ForgetVisitor(
            { RawVisitorKey: 'tombstone-save-fails' },
            harness.User,
            failingProvider,
        );
        expect(result.Success).toBe(false);
        expect(result.Errors.join(' ')).toContain('simulated tombstone failure');
    });

    it('does not write a tombstone or open a transaction for a provider that cannot create entity objects', async () => {
        const harness = createVisitorTestHarness();
        const begin = vi.fn();
        const readOnlyProvider = {
            RunView: harness.Provider.RunView.bind(harness.Provider),
            RunViews: harness.Provider.RunViews.bind(harness.Provider),
            EntityByName: harness.Provider.EntityByName.bind(harness.Provider),
            BeginEntityTransaction: begin,
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider;

        const result = await CoreVisitorService.Instance.ForgetVisitor(
            { RawVisitorKey: 'no-entity-objects' },
            harness.User,
            readOnlyProvider,
        );
        expect(result.Success).toBe(true);
        expect(begin).not.toHaveBeenCalled();
        expect(harness.Tables.get('MJ: Visitors') ?? []).toHaveLength(0);
    });
});

describe('CoreVisitorService — concurrent GetOrCreateVisitor race adopts the WINNER\'s persisted consent', () => {
    const DE_ID = '10000000-0000-0000-0000-000000000001';

    /** Seeds the row a concurrent request committed, then forces this request's lookup to miss it (lost race). */
    async function raceAgainstPersistedRow(
        harness: TestHarness,
        rawKey: string,
        winner: Partial<MemoryRow>,
        input: Omit<Parameters<CoreVisitorService['GetOrCreateVisitor']>[0], 'RawVisitorKey'>,
    ) {
        harness.Tables.get('MJ: Visitors')?.push({
            ID: crypto.randomUUID(),
            VisitorKeyHash: HashVisitorKey(rawKey),
            IdentityConfidence: 'Anonymous',
            TrackingConsentState: 'Unknown',
            IsErased: false,
            JurisdictionID: null,
            Configuration: null,
            FirstTouchAttribution: null,
            LastTouchAttribution: null,
            ...winner,
        });
        const lookup = vi.spyOn(CoreVisitorService.Instance, 'FindVisitorByHash').mockResolvedValueOnce(null);
        try {
            return await CoreVisitorService.Instance.GetOrCreateVisitor(
                { RawVisitorKey: rawKey, Attribution: { UTMSource: 'google', PageURL: 'https://example.com/?gclid=x' }, ...input },
                harness.User,
                harness.Provider,
            );
        } finally {
            lookup.mockRestore();
        }
    }

    function expectWinnerUntouched(harness: TestHarness): void {
        const rows = harness.Tables.get('MJ: Visitors') ?? [];
        expect(rows).toHaveLength(1);
        expect(rows[0].FirstTouchAttribution ?? null).toBeNull();
        expect(rows[0].LastTouchAttribution ?? null).toBeNull();
    }

    it('never reports TrackingAllowed when the winning row persisted TrackingConsentState = Denied', async () => {
        const harness = createVisitorTestHarness();
        const raced = await raceAgainstPersistedRow(harness, 'race-denied', { TrackingConsentState: 'Denied' }, {
            JurisdictionCode: 'US',
            TrackingConsentState: 'Granted',
        });
        expect(raced.Created).toBe(false);
        expect(raced.ConsentDecision.TrackingAllowed).toBe(false);
        expect(raced.ConsentDecision.Reason).toBe('consent_denied');
        expectWinnerUntouched(harness);
    });

    it('honors the winning row\'s persisted GlobalPrivacyControl even when the losing request sent none', async () => {
        const harness = createVisitorTestHarness();
        const raced = await raceAgainstPersistedRow(
            harness,
            'race-gpc',
            { TrackingConsentState: 'Granted', Configuration: JSON.stringify({ GlobalPrivacyControl: true }) },
            { JurisdictionCode: 'US', TrackingConsentState: 'Granted', GlobalPrivacyControl: false },
        );
        expect(raced.ConsentDecision.TrackingAllowed).toBe(false);
        expect(raced.ConsentDecision.Reason).toBe('global_privacy_control');
        expectWinnerUntouched(harness);
    });

    it('keeps categories the winning row denied denied even when the losing request allows them', async () => {
        const harness = createVisitorTestHarness();
        const raced = await raceAgainstPersistedRow(
            harness,
            'race-categories',
            {
                TrackingConsentState: 'Granted',
                Configuration: JSON.stringify({ ConsentCategories: { analytics: false, enrichment: false } }),
            },
            { JurisdictionCode: 'US', Configuration: { ConsentCategories: { analytics: true, enrichment: true } } },
        );
        expect(raced.ConsentDecision.TrackingAllowed).toBe(false);
        expect(raced.ConsentDecision.EnrichmentAllowed).toBe(false);
        expect(raced.ConsentDecision.Reason).toBe('category_denied');
    });

    it('applies the winning row\'s opt-in (DE) jurisdiction even when the losing request resolved US', async () => {
        const harness = createVisitorTestHarness();
        const raced = await raceAgainstPersistedRow(
            harness,
            'race-jurisdiction',
            { TrackingConsentState: 'Unknown', JurisdictionID: DE_ID },
            { JurisdictionCode: 'US' },
        );
        expect(raced.ConsentDecision.TrackingAllowed).toBe(false);
        expect(raced.ConsentDecision.Reason).toBe('opt_in_jurisdiction_requires_consent');
        expectWinnerUntouched(harness);
    });

    it('still allows tracking when the winning row is permissive (no false negatives)', async () => {
        const harness = createVisitorTestHarness();
        const raced = await raceAgainstPersistedRow(harness, 'race-permissive', { TrackingConsentState: 'Granted' }, {
            JurisdictionCode: 'US',
        });
        expect(raced.ConsentDecision.TrackingAllowed).toBe(true);
        expect(raced.ConsentDecision.Reason).toBe('allowed');
    });
});

describe('CoreVisitorService — fail-closed visitor & jurisdiction lookups', () => {
    function failingRunViewProvider(harness: TestHarness, entityName: string, observed: RunViewParams[] = []) {
        return {
            ...harness.Provider,
            async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                observed.push(params);
                if (params.EntityName === entityName) {
                    return { Success: false, Results: [], UserViewRunID: '', RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: 'connection reset' };
                }
                return harness.Provider.RunView<T>(params);
            },
        } as IMetadataProvider & IRunViewProvider;
    }

    it('FindVisitorsByHashes throws (instead of returning an empty map) when the batch lookup fails', async () => {
        const harness = createVisitorTestHarness();
        await expect(
            CoreVisitorService.Instance.FindVisitorsByHashes(
                [HashVisitorKey('batch-fail')],
                harness.User,
                failingRunViewProvider(harness, 'MJ: Visitors'),
            ),
        ).rejects.toThrow(/batch visitor lookup failed: connection reset/);
    });

    it('FindVisitorsByHashes bypasses the RunView cache so concurrent /forget or /consent updates are never masked', async () => {
        const harness = createVisitorTestHarness();
        const observed: RunViewParams[] = [];
        const provider = failingRunViewProvider(harness, '__none__', observed);
        await CoreVisitorService.Instance.FindVisitorsByHashes([HashVisitorKey('cache-check')], harness.User, provider);
        expect(observed.find((p) => p.EntityName === 'MJ: Visitors')?.BypassCache).toBe(true);
    });

    it('FindVisitorByHash throws on lookup failure rather than reporting "no visitor"', async () => {
        const harness = createVisitorTestHarness();
        await expect(
            CoreVisitorService.Instance.FindVisitorByHash(
                HashVisitorKey('single-fail'),
                harness.User,
                failingRunViewProvider(harness, 'MJ: Visitors'),
            ),
        ).rejects.toThrow(/visitor lookup failed: connection reset/);
    });

    it('a jurisdiction lookup failure fails closed instead of silently relaxing EU opt-in consent', async () => {
        const harness = createVisitorTestHarness();
        const provider = failingRunViewProvider(harness, 'MJ: Jurisdictions');
        await expect(
            CoreVisitorService.Instance.FindActiveJurisdiction(null, 'DE', harness.User, provider),
        ).rejects.toThrow(/jurisdiction lookup failed: connection reset/);
        await expect(
            CoreVisitorService.Instance.GetOrCreateVisitor(
                { RawVisitorKey: 'eu-jurisdiction-fail', JurisdictionCode: 'DE' },
                harness.User,
                provider,
            ),
        ).rejects.toThrow(/jurisdiction lookup failed/);
        expect(harness.Tables.get('MJ: Visitors') ?? []).toHaveLength(0);
    });

    it('still returns null for an inactive / unknown jurisdiction when the lookup itself succeeds', async () => {
        const harness = createVisitorTestHarness();
        await expect(
            CoreVisitorService.Instance.FindActiveJurisdiction(null, 'ZZ', harness.User, harness.Provider),
        ).resolves.toBeNull();
    });

    it('preserves persisted GlobalPrivacyControl=true when a subsequent GetOrCreateVisitor call passes GlobalPrivacyControl=false', async () => {
        const harness = createVisitorTestHarness();
        await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'gpc-sticky-key', JurisdictionCode: 'US', GlobalPrivacyControl: true },
            harness.User,
            harness.Provider,
        );
        const followUp = await CoreVisitorService.Instance.GetOrCreateVisitor(
            {
                RawVisitorKey: 'gpc-sticky-key',
                JurisdictionCode: 'US',
                GlobalPrivacyControl: false,
                Attribution: { UTMSource: 'late-campaign' },
            },
            harness.User,
            harness.Provider,
        );
        expect(followUp.ConsentDecision.TrackingAllowed).toBe(false);
        expect(followUp.ConsentDecision.Reason).toBe('global_privacy_control');
        const row = (harness.Tables.get('MJ: Visitors') ?? []).find(
            (r) => r.VisitorKeyHash === HashVisitorKey('gpc-sticky-key'),
        );
        expect(JSON.parse(String(row?.Configuration ?? '{}'))).toMatchObject({ GlobalPrivacyControl: true });
    });

    it('never overwrites a concurrent GlobalPrivacyControl=true update that lands during GetOrCreateVisitor jurisdiction lookup', async () => {
        const harness = createVisitorTestHarness();
        await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'gpc-concurrent-key', JurisdictionCode: 'US', TrackingConsentState: 'Unknown' },
            harness.User,
            harness.Provider,
        );
        let injectedConcurrentGpc = false;
        const racingProvider = {
            ...harness.Provider,
            async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                if (params.EntityName === 'MJ: Jurisdictions' && !injectedConcurrentGpc) {
                    injectedConcurrentGpc = true;
                    await CoreVisitorService.Instance.GetOrCreateVisitor(
                        { RawVisitorKey: 'gpc-concurrent-key', GlobalPrivacyControl: true },
                        harness.User,
                        harness.Provider,
                    );
                }
                return harness.Provider.RunView<T>(params);
            },
        } as IMetadataProvider & IRunViewProvider;

        const staleResult = await CoreVisitorService.Instance.GetOrCreateVisitor(
            {
                RawVisitorKey: 'gpc-concurrent-key',
                GlobalPrivacyControl: false,
                Configuration: { Locale: 'en-US' },
                Attribution: { UTMSource: 'should-not-track' },
            },
            harness.User,
            racingProvider,
        );
        expect(injectedConcurrentGpc).toBe(true);
        expect(staleResult.ConsentDecision.TrackingAllowed).toBe(false);
        expect(staleResult.ConsentDecision.Reason).toBe('global_privacy_control');
        const row = (harness.Tables.get('MJ: Visitors') ?? []).find(
            (r) => r.VisitorKeyHash === HashVisitorKey('gpc-concurrent-key'),
        );
        expect(JSON.parse(String(row?.Configuration ?? '{}'))).toMatchObject({ GlobalPrivacyControl: true, Locale: 'en-US' });
    });

    it('erasing Visitor B concurrently never triggers erasure of Visitor A during ApplyTouchAttributionIfNotErased', async () => {
        const harness = createVisitorTestHarness();
        const visitorA = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'visitor-a-key', JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
            harness.User,
            harness.Provider,
        );
        await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'visitor-b-key', JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
            harness.User,
            harness.Provider,
        );
        let erasedVisitorB = false;
        const concurrentProvider = {
            ...harness.Provider,
            async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                const res = await harness.Provider.RunView<T>(params);
                if (params.EntityName === 'MJ: Visitors' && res.Results) {
                    for (const item of res.Results) {
                        const host = item as T & { Save: () => Promise<boolean> };
                        const realSave = host.Save;
                        host.Save = async () => {
                            if (!erasedVisitorB) {
                                erasedVisitorB = true;
                                await CoreVisitorService.Instance.ForgetVisitor(
                                    { RawVisitorKey: 'visitor-b-key' },
                                    harness.User,
                                    harness.Provider,
                                );
                            }
                            return realSave();
                        };
                    }
                }
                return res;
            },
        } as IMetadataProvider & IRunViewProvider;

        const ok = await CoreVisitorService.Instance.ApplyTouchAttributionIfNotErased(
            visitorA.Visitor.ID,
            { UTMSource: 'isolated-source' },
            new Date(),
            harness.User,
            concurrentProvider,
        );
        expect(erasedVisitorB).toBe(true);
        expect(ok).toBe(true);
        const rows = harness.Tables.get('MJ: Visitors') ?? [];
        const rowA = rows.find((r) => UUIDsEqual(r.ID, visitorA.Visitor.ID));
        const rowB = rows.find((r) => r.VisitorKeyHash === HashVisitorKey('visitor-b-key'));
        expect(rowA?.IsErased).toBe(false);
        expect(rowA?.FirstTouchAttribution).toContain('isolated-source');
        expect(rowB?.IsErased).toBe(true);
    });

    it('reconciles a concurrent GlobalPrivacyControl=true update that lands while GetOrCreateVisitor Save() is in flight', async () => {
        const harness = createVisitorTestHarness();
        await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'gpc-save-race-key', JurisdictionCode: 'US', TrackingConsentState: 'Unknown' },
            harness.User,
            harness.Provider,
        );
        let firedDuringSave = false;
        const racingProvider = {
            ...harness.Provider,
            async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                const res = await harness.Provider.RunView<T>(params);
                if (params.EntityName === 'MJ: Visitors' && res.Results) {
                    for (const item of res.Results) {
                        const host = item as T & { Save: () => Promise<boolean> };
                        const realSave = host.Save;
                        host.Save = async () => {
                            if (!firedDuringSave) {
                                firedDuringSave = true;
                                await CoreVisitorService.Instance.GetOrCreateVisitor(
                                    { RawVisitorKey: 'gpc-save-race-key', GlobalPrivacyControl: true },
                                    harness.User,
                                    harness.Provider,
                                );
                            }
                            return realSave();
                        };
                    }
                }
                return res;
            },
        } as IMetadataProvider & IRunViewProvider;

        const res = await CoreVisitorService.Instance.GetOrCreateVisitor(
            {
                RawVisitorKey: 'gpc-save-race-key',
                GlobalPrivacyControl: false,
                Configuration: { Locale: 'en-US' },
                Attribution: { UTMSource: 'late-utm' },
            },
            harness.User,
            racingProvider,
        );
        expect(firedDuringSave).toBe(true);
        expect(res.ConsentDecision.TrackingAllowed).toBe(false);
        const row = (harness.Tables.get('MJ: Visitors') ?? []).find(
            (r) => r.VisitorKeyHash === HashVisitorKey('gpc-save-race-key'),
        );
        expect(JSON.parse(String(row?.Configuration ?? '{}'))).toMatchObject({ GlobalPrivacyControl: true });
    });

    it('throws loudly instead of silently leaving PII when compensating re-erasure Save() returns false', async () => {
        const harness = createVisitorTestHarness();
        const created = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'comp-fail-key', JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
            harness.User,
            harness.Provider,
        );
        let erasedDuringTouch = false;
        const failReeraseProvider = {
            ...harness.Provider,
            async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                const res = await harness.Provider.RunView<T>(params);
                if (params.EntityName === 'MJ: Visitors' && res.Results) {
                    for (const item of res.Results) {
                        const host = item as T & { Save: () => Promise<boolean>; LatestResult?: { CompleteMessage?: string } };
                        const realSave = host.Save;
                        let calls = 0;
                        host.Save = async () => {
                            calls++;
                            if (calls === 1 && !erasedDuringTouch) {
                                erasedDuringTouch = true;
                                await CoreVisitorService.Instance.ForgetVisitor(
                                    { RawVisitorKey: 'comp-fail-key' },
                                    harness.User,
                                    harness.Provider,
                                );
                                return realSave();
                            }
                            host.LatestResult = { CompleteMessage: 'compensating save rejected' };
                            return false;
                        };
                    }
                }
                return res;
            },
        } as IMetadataProvider & IRunViewProvider;

        await expect(
            CoreVisitorService.Instance.ApplyTouchAttributionIfNotErased(
                created.Visitor.ID,
                { UTMSource: 'should-fail-loudly' },
                new Date(),
                harness.User,
                failReeraseProvider,
            ),
        ).rejects.toThrow(/Failed re-erasing visitor .* compensating save rejected/);
    });

    it('preserves an opt-out whose Save began before a concurrent visit and commits during the visit Save', async () => {
        const harness = createVisitorTestHarness();
        await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'consent-save-overlap-key', JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
            harness.User,
            harness.Provider,
        );

        let consentSaveEntered!: () => void;
        const waitForConsentSaveEntered = new Promise<void>((resolve) => {
            consentSaveEntered = resolve;
        });
        let releaseConsentSave!: () => void;
        const waitForConsentRelease = new Promise<void>((resolve) => {
            releaseConsentSave = resolve;
        });
        let phase: 'consent' | 'visit' = 'consent';
        let consentPromise: Promise<unknown> | null = null;

        const overlappingProvider = {
            ...harness.Provider,
            async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                const res = await harness.Provider.RunView<T>(params);
                if (params.EntityName === 'MJ: Visitors' && res.Results) {
                    for (const item of res.Results) {
                        const host = item as T & { Save: () => Promise<boolean> };
                        const realSave = host.Save;
                        const capturedPhase = phase;
                        host.Save = async () => {
                            if (capturedPhase === 'consent') {
                                consentSaveEntered();
                                await waitForConsentRelease;
                                return realSave();
                            }
                            releaseConsentSave();
                            await consentPromise;
                            return realSave();
                        };
                    }
                }
                return res;
            },
        } as IMetadataProvider & IRunViewProvider;

        consentPromise = CoreVisitorService.Instance.UpdateConsentState(
            {
                RawVisitorKey: 'consent-save-overlap-key',
                TrackingConsentState: 'Denied',
                GlobalPrivacyControl: true,
            },
            harness.User,
            overlappingProvider,
        );
        await waitForConsentSaveEntered;

        phase = 'visit';
        const visitResult = await CoreVisitorService.Instance.GetOrCreateVisitor(
            {
                RawVisitorKey: 'consent-save-overlap-key',
                Configuration: { Locale: 'en-US' },
                TrackingConsentState: 'Unknown',
                Attribution: { UTMSource: 'should-not-stick' },
            },
            harness.User,
            overlappingProvider,
        );

        expect(visitResult.ConsentDecision.TrackingAllowed).toBe(false);
        const row = (harness.Tables.get('MJ: Visitors') ?? []).find(
            (r) => r.VisitorKeyHash === HashVisitorKey('consent-save-overlap-key'),
        );
        expect(row?.TrackingConsentState).toBe('Denied');
        expect(JSON.parse(String(row?.Configuration ?? '{}'))).toMatchObject({
            Locale: 'en-US',
            GlobalPrivacyControl: true,
        });
        expect(row?.FirstTouchAttribution ?? null).toBeNull();
    });

    it('UpdateConsentState does not revive a visitor erased during jurisdiction lookup', async () => {
        const harness = createVisitorTestHarness();
        await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'consent-jurisdiction-erase-key', JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
            harness.User,
            harness.Provider,
        );
        let erasedDuringJurisdiction = false;
        const raceProvider = {
            ...harness.Provider,
            async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                const res = await harness.Provider.RunView<T>(params);
                if (!erasedDuringJurisdiction && params.EntityName === 'MJ: Jurisdictions') {
                    erasedDuringJurisdiction = true;
                    await CoreVisitorService.Instance.ForgetVisitor(
                        { RawVisitorKey: 'consent-jurisdiction-erase-key' },
                        harness.User,
                        harness.Provider,
                    );
                }
                return res;
            },
        } as IMetadataProvider & IRunViewProvider;

        await CoreVisitorService.Instance.UpdateConsentState(
            {
                RawVisitorKey: 'consent-jurisdiction-erase-key',
                TrackingConsentState: 'Granted',
                JurisdictionCode: 'US',
                ConsentCategories: { analytics: true },
            },
            harness.User,
            raceProvider,
        );
        expect(erasedDuringJurisdiction).toBe(true);
        const row = (harness.Tables.get('MJ: Visitors') ?? []).find(
            (r) => r.VisitorKeyHash === HashVisitorKey('consent-jurisdiction-erase-key'),
        );
        expect(row?.IsErased).toBe(true);
        expect(row?.TrackingConsentState).toBe('Denied');
    });

    it('UpdateConsentState preserves concurrent Denied/GPC opt-out over overlapping Granted update', async () => {
        const harness = createVisitorTestHarness();
        await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'consent-vs-consent-key', JurisdictionCode: 'US', TrackingConsentState: 'Unknown' },
            harness.User,
            harness.Provider,
        );
        let firedOptOutDuringSave = false;
        const raceProvider = {
            ...harness.Provider,
            async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                const res = await harness.Provider.RunView<T>(params);
                if (params.EntityName === 'MJ: Visitors' && res.Results) {
                    for (const item of res.Results) {
                        const host = item as T & { Save: () => Promise<boolean> };
                        const realSave = host.Save;
                        host.Save = async () => {
                            if (!firedOptOutDuringSave) {
                                firedOptOutDuringSave = true;
                                await CoreVisitorService.Instance.UpdateConsentState(
                                    {
                                        RawVisitorKey: 'consent-vs-consent-key',
                                        TrackingConsentState: 'Denied',
                                        GlobalPrivacyControl: true,
                                    },
                                    harness.User,
                                    harness.Provider,
                                );
                            }
                            return realSave();
                        };
                    }
                }
                return res;
            },
        } as IMetadataProvider & IRunViewProvider;

        await CoreVisitorService.Instance.UpdateConsentState(
            { RawVisitorKey: 'consent-vs-consent-key', TrackingConsentState: 'Granted', GlobalPrivacyControl: false },
            harness.User,
            raceProvider,
        );
        expect(firedOptOutDuringSave).toBe(true);
        const row = (harness.Tables.get('MJ: Visitors') ?? []).find(
            (r) => r.VisitorKeyHash === HashVisitorKey('consent-vs-consent-key'),
        );
        expect(row?.TrackingConsentState).toBe('Denied');
        expect(JSON.parse(String(row?.Configuration ?? '{}'))).toMatchObject({ GlobalPrivacyControl: true });
    });

    it('reconcileConcurrentPrivacySignal keeps IsErased=true if ForgetVisitor runs during reconciliation Save()', async () => {
        const harness = createVisitorTestHarness();
        await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'reconcile-erase-key', JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
            harness.User,
            harness.Provider,
        );
        let saveCount = 0;
        const raceProvider = {
            ...harness.Provider,
            async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                const res = await harness.Provider.RunView<T>(params);
                if (params.EntityName === 'MJ: Visitors' && res.Results) {
                    for (const item of res.Results) {
                        const host = item as T & { Save: () => Promise<boolean> };
                        const realSave = host.Save;
                        host.Save = async () => {
                            saveCount++;
                            if (saveCount === 1) {
                                await CoreVisitorService.Instance.UpdateConsentState(
                                    { RawVisitorKey: 'reconcile-erase-key', TrackingConsentState: 'Denied', GlobalPrivacyControl: true },
                                    harness.User,
                                    harness.Provider,
                                );
                            } else if (saveCount === 2) {
                                await CoreVisitorService.Instance.ForgetVisitor(
                                    { RawVisitorKey: 'reconcile-erase-key' },
                                    harness.User,
                                    harness.Provider,
                                );
                            }
                            return realSave();
                        };
                    }
                }
                return res;
            },
        } as IMetadataProvider & IRunViewProvider;

        const res = await CoreVisitorService.Instance.GetOrCreateVisitor(
            {
                RawVisitorKey: 'reconcile-erase-key',
                Configuration: { Locale: 'en-US' },
                Attribution: { UTMSource: 'late-utm' },
            },
            harness.User,
            raceProvider,
        );
        expect(res.IsErased).toBe(true);
        expect(res.ConsentDecision.TrackingAllowed).toBe(false);
        const row = (harness.Tables.get('MJ: Visitors') ?? []).find(
            (r) => r.VisitorKeyHash === HashVisitorKey('reconcile-erase-key'),
        );
        expect(row?.IsErased).toBe(true);
        expect(row?.FirstTouchAttribution ?? null).toBeNull();
    });

    it('blocks touch after analytics opt-out', async () => {
        const { Provider, User } = createVisitorTestHarness();
        const s = CoreVisitorService.Instance;
        const input = {
            RawVisitorKey: 'analytics-optout-touch-key',
            TrackingConsentState: 'Granted',
        } as const;

        const { Visitor } = await s.GetOrCreateVisitor(input, User, Provider);
        await s.UpdateConsentState({ ...input, ConsentCategories: { analytics: false } }, User, Provider);

        expect(
            await s.ApplyTouchAttributionIfNotErased(Visitor.ID, { UTMSource: 'late' }, new Date(), User, Provider),
        ).toBe(false);
    });

    it('shares in-flight privacy protection across distinct CoreVisitorService instances and preserves denied categories', async () => {
        const harness = createVisitorTestHarness();
        const serviceA = new CoreVisitorService();
        const serviceB = new CoreVisitorService();
        await serviceA.GetOrCreateVisitor(
            { RawVisitorKey: 'cross-instance-key', JurisdictionCode: 'US', TrackingConsentState: 'Unknown' },
            harness.User,
            harness.Provider,
        );

        let raced = false;
        const raceProvider = {
            ...harness.Provider,
            async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                const res = await harness.Provider.RunView<T>(params);
                if (params.EntityName === 'MJ: Visitors' && res.Results) {
                    for (const item of res.Results) {
                        const host = item as T & { Save: () => Promise<boolean> };
                        const realSave = host.Save;
                        host.Save = async () => {
                            if (!raced) {
                                raced = true;
                                await serviceB.UpdateConsentState(
                                    {
                                        RawVisitorKey: 'cross-instance-key',
                                        TrackingConsentState: 'Denied',
                                        ConsentCategories: { analytics: false },
                                    },
                                    harness.User,
                                    harness.Provider,
                                );
                            }
                            return realSave();
                        };
                    }
                }
                return res;
            },
        } as IMetadataProvider & IRunViewProvider;

        await serviceA.UpdateConsentState(
            {
                RawVisitorKey: 'cross-instance-key',
                TrackingConsentState: 'Granted',
                ConsentCategories: { analytics: true },
            },
            harness.User,
            raceProvider,
        );
        expect(raced).toBe(true);
        const row = (harness.Tables.get('MJ: Visitors') ?? []).find(
            (r) => r.VisitorKeyHash === HashVisitorKey('cross-instance-key'),
        );
        expect(row?.TrackingConsentState).toBe('Denied');
        expect(JSON.parse(String(row?.Configuration ?? '{}'))).toMatchObject({
            ConsentCategories: { analytics: false },
        });
    });

    it('UpdateConsentState SQL CAS retries cleanly on 0-row miss and merges strict opt-out', async () => {
        const harness = createVisitorTestHarness();
        const { Visitor } = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'sql-cas-key', JurisdictionCode: 'US', TrackingConsentState: 'Unknown' },
            harness.User,
            harness.Provider,
        );
        let sqlCalls = 0;
        const sqlMock = vi.fn(async (sql: string) => {
            if (sql.includes('SET ')) {
                sqlCalls++;
                if (sqlCalls === 1) {
                    // Simulate concurrent process committing Denied + GPC + analytics:false before attempt 1 CAS landed
                    await CoreVisitorService.Instance.UpdateConsentState(
                        {
                            VisitorID: Visitor.ID,
                            TrackingConsentState: 'Denied',
                            GlobalPrivacyControl: true,
                            ConsentCategories: { analytics: false },
                        },
                        harness.User,
                        harness.Provider,
                    );
                    return [{ UpdatedCount: 0 }];
                }
                return [{ UpdatedCount: 1 }];
            }
            return [];
        });
        const sqlProvider = {
            ...harness.Provider,
            PlatformKey: 'mssql',
            QuoteSchemaAndView: (s: string, v: string) => `[${s}].[${v}]`,
            QuoteIdentifier: (c: string) => `[${c}]`,
            BuildParameterPlaceholder: (i: number) => `@p${i}`,
            ExecuteSQL: sqlMock,
        } as IMetadataProvider & IRunViewProvider;

        const updated = await CoreVisitorService.Instance.UpdateConsentState(
            { VisitorID: Visitor.ID, TrackingConsentState: 'Granted', ConsentCategories: { analytics: true } },
            harness.User,
            sqlProvider,
        );
        expect(sqlMock).toHaveBeenCalledTimes(2);
        expect(updated?.TrackingConsentState).toBe('Denied');
        expect(JSON.parse(String(updated?.Configuration ?? '{}'))).toMatchObject({
            GlobalPrivacyControl: true,
            ConsentCategories: { analytics: false },
        });
    });

    it('UpdateConsentState with PreserveConcurrentOptOut preserves concurrent Denied during Save()', async () => {
        const harness = createVisitorTestHarness();
        const { Visitor } = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'preserve-optout-key', JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
            harness.User,
            harness.Provider,
        );
        let raced = false;
        const raceProvider = {
            ...harness.Provider,
            async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                const res = await harness.Provider.RunView<T>(params);
                if (params.EntityName === 'MJ: Visitors' && res.Results) {
                    for (const item of res.Results) {
                        const host = item as T & { Save: () => Promise<boolean> };
                        const realSave = host.Save;
                        host.Save = async () => {
                            if (!raced) {
                                raced = true;
                                await CoreVisitorService.Instance.UpdateConsentState(
                                    { VisitorID: Visitor.ID, TrackingConsentState: 'Denied', GlobalPrivacyControl: true },
                                    harness.User,
                                    harness.Provider,
                                );
                            }
                            return realSave();
                        };
                    }
                }
                return res;
            },
        } as IMetadataProvider & IRunViewProvider;

        const updated = await CoreVisitorService.Instance.UpdateConsentState(
            {
                VisitorID: Visitor.ID,
                TrackingConsentState: 'Granted',
                PreserveConcurrentOptOut: true,
            },
            harness.User,
            raceProvider,
        );
        expect(raced).toBe(true);
        expect(updated?.TrackingConsentState).toBe('Denied');
    });

    it('ApplyTouchAttributionIfNotErased honors opt-in RequireOptIn / DE jurisdiction across Granted -> Unknown transitions', async () => {
        const { Provider, User } = createVisitorTestHarness();
        const s = CoreVisitorService.Instance;
        const { Visitor } = await s.GetOrCreateVisitor(
            { RawVisitorKey: 'optin-downgrade-key', JurisdictionCode: 'DE', TrackingConsentState: 'Granted' },
            User,
            Provider,
        );
        await s.UpdateConsentState(
            { VisitorID: Visitor.ID, TrackingConsentState: 'Unknown' },
            User,
            Provider,
        );

        expect(
            await s.ApplyTouchAttributionIfNotErased(Visitor.ID, { UTMSource: 'blocked-de' }, new Date(), User, Provider, {
                RequireOptIn: true,
            }),
        ).toBe(false);
    });

    it('preserves downgradedDuringLookup Unknown reset even after a config-only SQL CAS miss', async () => {
        const harness = createVisitorTestHarness();
        const { Visitor } = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'visit-cas-downgrade-key', JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
            harness.User,
            harness.Provider,
        );
        let bypassLookupCount = 0;
        let sqlUpdates = 0;
        const raceSqlProvider = {
            ...harness.Provider,
            PlatformKey: 'mssql',
            QuoteSchemaAndView: (s: string, v: string) => `[${s}].[${v}]`,
            QuoteIdentifier: (c: string) => `[${c}]`,
            BuildParameterPlaceholder: (i: number) => `@p${i}`,
            async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                const res = await harness.Provider.RunView<T>(params);
                if (params.EntityName === 'MJ: Visitors' && params.ExtraFilter?.includes("ID = '")) {
                    bypassLookupCount++;
                    if (bypassLookupCount === 1) {
                        // Simulate concurrent Reset -> Unknown arriving between FindVisitorByHash and FindVisitorByID
                        await CoreVisitorService.Instance.UpdateConsentState(
                            { VisitorID: Visitor.ID, TrackingConsentState: 'Unknown' },
                            harness.User,
                            harness.Provider,
                        );
                        return harness.Provider.RunView<T>(params);
                    }
                }
                return res;
            },
            ExecuteSQL: vi.fn(async (sql: string) => {
                if (sql.includes('SET ')) {
                    sqlUpdates++;
                    if (sqlUpdates === 1) {
                        // Simulate a concurrent non-consent Configuration change causing attempt 1 CAS miss
                        const rows = harness.Tables.get('MJ: Visitors') ?? [];
                        const row = rows.find((r) => r.ID === Visitor.ID);
                        if (row) {
                            row.Configuration = JSON.stringify({ CustomNote: 'concurrent-config-change' });
                        }
                        return [{ UpdatedCount: 0 }];
                    }
                    return [{ UpdatedCount: 1 }];
                }
                return [];
            }),
        } as IMetadataProvider & IRunViewProvider;

        const result = await CoreVisitorService.Instance.GetOrCreateVisitor(
            {
                RawVisitorKey: 'visit-cas-downgrade-key',
                JurisdictionCode: 'US',
                TrackingConsentState: 'Granted',
                SeenAt: new Date(Date.now() + 5_000),
                Attribution: { UTMSource: 'cas-downgrade-source' },
            },
            harness.User,
            raceSqlProvider,
        );
        expect(bypassLookupCount).toBe(2);
        expect(sqlUpdates).toBe(2);
        expect(result.Visitor.TrackingConsentState).toBe('Unknown');
    });

    it('reconciles a concurrent ResetToUnknown that arrives DURING compensating Save()', async () => {
        const harness = createVisitorTestHarness();
        const { Visitor } = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'reconcile-during-save-key', JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
            harness.User,
            harness.Provider,
        );
        let saveCount = 0;
        const raceProvider = {
            ...harness.Provider,
            async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                const res = await harness.Provider.RunView<T>(params);
                if (params.EntityName === 'MJ: Visitors' && res.Results) {
                    for (const item of res.Results) {
                        const host = item as T & { Save: () => Promise<boolean> };
                        const realSave = host.Save;
                        host.Save = async () => {
                            saveCount++;
                            if (saveCount === 1) {
                                // Race 1 during outer Save() #1: denied category triggers reconciliation Save() #2
                                await CoreVisitorService.Instance.UpdateConsentState(
                                    { VisitorID: Visitor.ID, ConsentCategories: { enrichment: false } },
                                    harness.User,
                                    harness.Provider,
                                );
                            } else if (saveCount === 2) {
                                // Race 2 during reconciliation Save() #2: concurrent reset to Unknown
                                await CoreVisitorService.Instance.UpdateConsentState(
                                    { VisitorID: Visitor.ID, TrackingConsentState: 'Unknown' },
                                    harness.User,
                                    harness.Provider,
                                );
                            }
                            return realSave();
                        };
                    }
                }
                return res;
            },
        } as IMetadataProvider & IRunViewProvider;

        const updated = await CoreVisitorService.Instance.UpdateConsentState(
            { VisitorID: Visitor.ID, TrackingConsentState: 'Granted' },
            harness.User,
            raceProvider,
        );
        expect(saveCount).toBeGreaterThanOrEqual(3);
        expect(updated?.TrackingConsentState).toBe('Unknown');
    });
});

describe('CoreVisitorService.RecordEnrichment — concurrent ForgetVisitor race & BypassCache (TestRatchet)', () => {
    it('does not revive an erased visitor or persist 3P EnrichmentProfile when ForgetVisitor commits concurrently', async () => {
        const rows: Array<Record<string, unknown>> = [];
        const jurisdictions = [{ ID: '10000000-0000-0000-0000-000000000002', Code: 'US', Status: 'Active' }];
        const user = new UserInfo(null, { ID: 'u-1', Name: 'Sys', Email: 'sys@example.com', IsActive: true, Type: 'Owner' });
        const makeVisitorProxy = (initial: Record<string, unknown>): Record<string, unknown> => {
            const state: Record<string, unknown> = { ...initial };
            return new Proxy(
                {
                    LatestResult: { CompleteMessage: '' },
                    NewRecord: () => {
                        state.ID = state.ID ?? '11111111-1111-4111-8111-111111111111';
                    },
                    Save: async () => {
                        const idx = rows.findIndex((r) => UUIDsEqual(String(r.ID), String(state.ID)));
                        if (idx >= 0) rows[idx] = { ...state };
                        else rows.push({ ...state });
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
        const baseProvider = {
            Entities: [
                new EntityInfo({
                    ID: 'e-vis',
                    Name: 'MJ: Visitors',
                    EntityFields: [{ ID: 'pk', EntityID: 'e-vis', Name: 'ID', IsPrimaryKey: true }],
                }),
            ],
            EntityByName: () => undefined,
            GetEntityObject: async () => makeVisitorProxy({}),
            RunView: async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
                if (params.EntityName === 'MJ: Jurisdictions') {
                    return {
                        Success: true,
                        Results: jurisdictions as unknown as T[],
                        UserViewRunID: '',
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                    };
                }
                if (params.EntityName === 'MJ: Visitors') {
                    const matched = rows
                        .filter((r) => {
                            const f = params.ExtraFilter ?? '';
                            if (f.includes('VisitorKeyHash =')) return f.includes(String(r.VisitorKeyHash));
                            if (f.includes('ID =')) return f.includes(String(r.ID));
                            if (f.includes('MergedIntoVisitorID IN')) return false;
                            return true;
                        })
                        .map((r) => makeVisitorProxy(r) as unknown as T);
                    return {
                        Success: true,
                        Results: matched,
                        UserViewRunID: '',
                        RowCount: matched.length,
                        TotalRowCount: matched.length,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                    };
                }
                return {
                    Success: true,
                    Results: [],
                    UserViewRunID: '',
                    RowCount: 0,
                    TotalRowCount: 0,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                };
            },
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider & IRunViewProvider;

        const created = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'enrich-erase-race-key', JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
            user,
            baseProvider,
        );
        let erasedDuringLookup = false;
        const raceProvider = {
            ...baseProvider,
            RunView: async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
                const res = await baseProvider.RunView<T>(params);
                if (!erasedDuringLookup && params.EntityName === 'MJ: Jurisdictions') {
                    erasedDuringLookup = true;
                    await CoreVisitorService.Instance.ForgetVisitor({ VisitorID: created.Visitor.ID }, user, baseProvider);
                }
                return res;
            },
        } as IMetadataProvider & IRunViewProvider;

        const enrichRes = await CoreVisitorService.Instance.RecordEnrichment(
            {
                VisitorID: created.Visitor.ID,
                EnrichmentProfile: { Provider: 'Acme3P', MatchedAt: '2026-12-15T00:00:00.000Z', Email: 'leaked@example.com' },
            },
            user,
            raceProvider,
        );

        expect(enrichRes.Success).toBe(false);
        const stored = rows.find((r) => r.VisitorKeyHash === HashVisitorKey('enrich-erase-race-key'));
        expect(stored?.IsErased).toBe(true);
        expect(stored?.TrackingConsentState).toBe('Denied');
        expect(stored?.EnrichmentProfile).toBeNull();
    });

    it('reconciles concurrent Denied / GPC / enrichment:false opt-outs during RecordEnrichment Save() and clears EnrichmentProfile', async () => {
        const harness = createVisitorTestHarness();
        const { Visitor } = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'enrich-optout-race-key', JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
            harness.User,
            harness.Provider,
        );
        let optOutTriggered = false;
        const raceProvider = {
            ...harness.Provider,
            async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
                const res = await harness.Provider.RunView<T>(params);
                if (params.EntityName === 'MJ: Visitors' && res.Results) {
                    for (const item of res.Results) {
                        const host = item as T & { Save: () => Promise<boolean> };
                        const realSave = host.Save;
                        host.Save = async () => {
                            if (!optOutTriggered) {
                                optOutTriggered = true;
                                await CoreVisitorService.Instance.UpdateConsentState(
                                    { VisitorID: Visitor.ID, ConsentCategories: { enrichment: false }, GlobalPrivacyControl: true },
                                    harness.User,
                                    harness.Provider,
                                );
                            }
                            return realSave();
                        };
                    }
                }
                return res;
            },
        } as IMetadataProvider & IRunViewProvider;

        const res = await CoreVisitorService.Instance.RecordEnrichment(
            {
                VisitorID: Visitor.ID,
                EnrichmentProfile: { Provider: 'Acme3P', MatchedAt: '2026-12-15T00:00:00.000Z', Email: 'race@example.com' },
            },
            harness.User,
            raceProvider,
        );

        expect(res.Success).toBe(false);
        const stored = harness.Tables.get('MJ: Visitors')?.find((r) => UUIDsEqual(r.ID, Visitor.ID));
        expect(stored?.EnrichmentProfile).toBeNull();
        expect(JSON.parse(String(stored?.Configuration ?? '{}'))).toMatchObject({
            GlobalPrivacyControl: true,
            ConsentCategories: { enrichment: false },
        });
    });

    it('uses conditional SQL UPDATE with IsErased and enrichment consent predicates on SQL providers in RecordEnrichment', async () => {
        const harness = createVisitorTestHarness();
        const { Visitor } = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'enrich-sql-cond-key', JurisdictionCode: 'DE', TrackingConsentState: 'Granted' },
            harness.User,
            harness.Provider,
        );
        const executedSql: string[] = [];
        const sqlProvider = {
            ...harness.Provider,
            PlatformKey: 'postgresql',
            QuoteSchemaAndView: (s: string, o: string) => `"${s}"."${o}"`,
            QuoteIdentifier: (n: string) => `"${n}"`,
            BuildParameterPlaceholder: (i: number) => `$${i + 1}`,
            ExecuteSQL: async (sql: string) => {
                executedSql.push(sql);
                // Simulate concurrent erasure or opt-out: conditional UPDATE matched 0 rows
                return [{ UpdatedCount: 0 }];
            },
        } as IMetadataProvider & IRunViewProvider;

        const res = await CoreVisitorService.Instance.RecordEnrichment(
            {
                VisitorID: Visitor.ID,
                EnrichmentProfile: { Provider: 'Acme3P', MatchedAt: '2026-12-15T00:00:00.000Z', Email: 'sql@example.com' },
            },
            harness.User,
            sqlProvider,
        );

        expect(res.Success).toBe(false);
        expect(executedSql).toHaveLength(1);
        expect(executedSql[0]).toContain('"IsErased" = FALSE');
        expect(executedSql[0]).toContain(`"TrackingConsentState" = 'Granted'`);
        expect(executedSql[0]).toContain(`'enrichment'`);
    });

    it('passes BypassCache: true in visitor lookups used by RecordEnrichment, MergeVisitorIdentity, PromoteVerifiedIdentity, and ForgetVisitor', async () => {
        const harness = createVisitorTestHarness();
        const v1 = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'bypass-cache-v1', JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
            harness.User,
            harness.Provider,
        );
        const v2 = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'bypass-cache-v2', JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
            harness.User,
            harness.Provider,
        );

        const visitorRunViews: RunViewParams[] = [];
        const spyProvider = {
            ...harness.Provider,
            RunView: async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
                if (params.EntityName === 'MJ: Visitors') {
                    visitorRunViews.push({ ...params });
                }
                return harness.Provider.RunView<T>(params);
            },
        } as IMetadataProvider & IRunViewProvider;

        await CoreVisitorService.Instance.RecordEnrichment(
            { VisitorID: v1.Visitor.ID, EnrichmentProfile: { Provider: 'Acme3P', MatchedAt: '2026-12-15T00:00:00.000Z' } },
            harness.User,
            spyProvider,
        );
        await CoreVisitorService.Instance.MergeVisitorIdentity(
            { SourceVisitorID: v2.Visitor.ID, TargetVisitorID: v1.Visitor.ID },
            harness.User,
            spyProvider,
        );
        await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            {
                VisitorID: v1.Visitor.ID,
                Principal: { EntityID: '30000000-0000-0000-0000-000000000001', RecordID: 'rec-bypass-1' },
                ResolutionSource: 'Login',
            },
            harness.User,
            spyProvider,
        );
        await CoreVisitorService.Instance.ForgetVisitor({ VisitorID: v1.Visitor.ID }, harness.User, spyProvider);

        expect(visitorRunViews.length).toBeGreaterThan(0);
        const nonBypassed = visitorRunViews.filter((p) => p.BypassCache !== true);
        expect(nonBypassed).toEqual([]);
    });
});

describe('CoreVisitorService — cross-principal Verified collision guard (TestRatchet)', () => {
    it('refuses to overwrite or merge an already-Verified visitor onto a different principal', async () => {
        const rows: Array<Record<string, unknown>> = [];
        let seq = 0;
        const user = new UserInfo(null, { ID: 'u-1', Name: 'Sys', Email: 'sys@example.com', IsActive: true, Type: 'Owner' });
        const usersEntityId = '30000000-0000-0000-0000-000000000001';
        const makeProxy = (initial: Record<string, unknown>): Record<string, unknown> => {
            const state: Record<string, unknown> = { ...initial };
            return new Proxy(
                {
                    LatestResult: { CompleteMessage: '' },
                    NewRecord: () => {
                        seq++;
                        state.ID = state.ID ?? `00000000-0000-4000-8000-00000000000${seq}`;
                    },
                    Save: async () => {
                        const idx = rows.findIndex((r) => UUIDsEqual(String(r.ID), String(state.ID)));
                        if (idx >= 0) rows[idx] = { ...state };
                        else rows.push({ ...state });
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
            Entities: [
                new EntityInfo({
                    ID: usersEntityId,
                    Name: 'MJ: Users',
                    EntityFields: [{ ID: 'pk', EntityID: usersEntityId, Name: 'ID', IsPrimaryKey: true }],
                }),
            ],
            EntityByName: () => undefined,
            GetEntityObject: async () => makeProxy({}),
            RunView: async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
                const f = params.ExtraFilter ?? '';
                const matched = rows
                    .filter((r) => {
                        if (f.includes('VisitorKeyHash =')) return f.includes(String(r.VisitorKeyHash));
                        if (f.includes('ID =') && !f.includes('PrincipalEntityID')) return f.includes(String(r.ID));
                        if (f.includes('PrincipalEntityID =')) {
                            return (
                                f.includes(`PrincipalRecordID = '${String(r.PrincipalRecordID)}'`) &&
                                r.MergedIntoVisitorID == null &&
                                !r.IsErased
                            );
                        }
                        if (f.includes('MergedIntoVisitorID =')) return f.includes(`'${String(r.MergedIntoVisitorID)}'`);
                        return false;
                    })
                    .map((r) => makeProxy(r) as unknown as T);
                return {
                    Success: true,
                    Results: matched,
                    UserViewRunID: '',
                    RowCount: matched.length,
                    TotalRowCount: matched.length,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                };
            },
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider & IRunViewProvider;

        const alicePrincipal = { EntityID: usersEntityId, RecordID: 'principal-Alice' };
        const bobPrincipal = { EntityID: usersEntityId, RecordID: 'principal-Bob' };

        const aliceVis = await CoreVisitorService.Instance.GetOrCreateVisitor({ RawVisitorKey: 'shared-kiosk-cookie' }, user, provider);
        const bobVis = await CoreVisitorService.Instance.GetOrCreateVisitor({ RawVisitorKey: 'bob-personal-cookie' }, user, provider);

        const alicePromoted = await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            { VisitorID: aliceVis.Visitor.ID, Principal: alicePrincipal, ResolutionSource: 'Login' },
            user,
            provider,
        );
        expect(alicePromoted.Success).toBe(true);

        const bobPromoted = await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            { VisitorID: bobVis.Visitor.ID, Principal: bobPrincipal, ResolutionSource: 'Login' },
            user,
            provider,
        );
        expect(bobPromoted.Success).toBe(true);

        // Second user Bob authenticating on shared device must NOT hijack or merge Alice's Verified visitor
        const collision = await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            { VisitorID: aliceVis.Visitor.ID, Principal: bobPrincipal, ResolutionSource: 'Login' },
            user,
            provider,
        );
        expect(collision.Success).toBe(false);
        expect(collision.Reason).toBe('conflicting_verified_principal');

        const storedAlice = rows.find((r) => UUIDsEqual(String(r.ID), aliceVis.Visitor.ID));
        expect(storedAlice?.PrincipalRecordID).toBe('principal-Alice');
        expect(storedAlice?.MergedIntoVisitorID).toBeNull();
    });

    it('refuses MergeVisitorIdentity on conflicting principals (including case-sensitive RecordIDs) and protects widget conversations bound to another principal', async () => {
        const harness = createVisitorTestHarness();
        const usersEntityId = '30000000-0000-0000-0000-000000000001';
        const aliceVis = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'alice-merge-guard-cookie', JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
            harness.User,
            harness.Provider,
        );
        const bobVis = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'bob-merge-guard-cookie', JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
            harness.User,
            harness.Provider,
        );

        await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            { VisitorID: aliceVis.Visitor.ID, Principal: { EntityID: usersEntityId, RecordID: 'Key-Abc' }, ResolutionSource: 'Login' },
            harness.User,
            harness.Provider,
        );
        await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            { VisitorID: bobVis.Visitor.ID, Principal: { EntityID: usersEntityId, RecordID: 'Key-abc' }, ResolutionSource: 'Login' },
            harness.User,
            harness.Provider,
        );

        // Distinct case-sensitive non-UUID RecordIDs must NOT merge
        const mergeConflict = await CoreVisitorService.Instance.MergeVisitorIdentity(
            { SourceVisitorID: aliceVis.Visitor.ID, TargetVisitorID: bobVis.Visitor.ID },
            harness.User,
            harness.Provider,
        );
        expect(mergeConflict.Success).toBe(false);
        expect(mergeConflict.Reason).toBe('conflicting_verified_principal');
        expect(mergeConflict.CanonicalVisitor).toBeNull();

        // Passing a conflicting input.Principal against a Verified target must also fail closed
        const anonVis = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'anon-vs-verified-cookie', JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
            harness.User,
            harness.Provider,
        );
        const inputPrincipalConflict = await CoreVisitorService.Instance.MergeVisitorIdentity(
            {
                SourceVisitorID: anonVis.Visitor.ID,
                TargetVisitorID: aliceVis.Visitor.ID,
                Principal: { EntityID: usersEntityId, RecordID: 'Key-Other' },
            },
            harness.User,
            harness.Provider,
        );
        expect(inputPrincipalConflict.Success).toBe(false);
        expect(inputPrincipalConflict.Reason).toBe('conflicting_verified_principal');

        // Widget conversation already bound to Alice must NOT be overwritten when Bob merges on the same shared cookie
        const sharedKey = 'shared-widget-kiosk-cookie';
        const appId = '50000000-0000-0000-0000-000000000099';
        const aliceConvoId = '60000000-0000-4000-8000-000000000001';
        const anonConvoId = '60000000-0000-4000-8000-000000000002';
        harness.Tables.get('MJ: Conversations')?.push(
            {
                ID: aliceConvoId,
                ApplicationID: appId,
                VisitorKey: HashVisitorKey(sharedKey),
                LinkedEntityID: usersEntityId,
                LinkedRecordID: 'Key-Abc',
            },
            {
                ID: anonConvoId,
                ApplicationID: appId,
                VisitorKey: HashVisitorKey(sharedKey),
                LinkedEntityID: null,
                LinkedRecordID: null,
            },
        );

        const widgetResult = await CoreVisitorService.Instance.MergeWidgetVisitorIdentity(
            {
                RawVisitorKey: sharedKey,
                ApplicationID: appId,
                Principal: { EntityID: usersEntityId, RecordID: 'Key-Bob' },
            },
            harness.User,
            harness.Provider,
        );
        expect(widgetResult.StampedConversations).toBe(1);
        const convos = harness.Tables.get('MJ: Conversations') ?? [];
        const storedAliceConvo = convos.find((c) => UUIDsEqual(c.ID, aliceConvoId));
        const storedAnonConvo = convos.find((c) => UUIDsEqual(c.ID, anonConvoId));
        expect(storedAliceConvo?.LinkedRecordID).toBe('Key-Abc');
        expect(storedAnonConvo?.LinkedRecordID).toBe('Key-Bob');
    });
});

describe('CoreVisitorService.ForgetVisitor — tombstone UQ_Visitor_VisitorKeyHash race (TestRatchet)', () => {
    it('erases the newly created visitor and events when GetOrCreateVisitor wins UQ_Visitor_VisitorKeyHash during ForgetVisitor tombstone creation, and handles concurrent duplicate ForgetVisitor calls idempotently', async () => {
        const harness = createVisitorTestHarness();
        const { Tables: tables, Provider: provider, User: user } = harness;
        const rawKey = 'buffered-worker-vs-forget-key';
        let injectedWorkerInsert = false;
        const racingProvider = {
            ...provider,
            RunView: async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
                const res = await provider.RunView<T>(params);
                if (
                    !injectedWorkerInsert &&
                    params.EntityName === 'MJ: Visitors' &&
                    (params.ExtraFilter ?? '').includes('VisitorKeyHash =')
                ) {
                    injectedWorkerInsert = true;
                    const created = await CoreVisitorService.Instance.GetOrCreateVisitor(
                        {
                            RawVisitorKey: rawKey,
                            JurisdictionCode: 'US',
                            TrackingConsentState: 'Granted',
                            Attribution: { UTMSource: 'google' },
                        },
                        user,
                        provider,
                    );
                    tables.get('MJ: Engagement Events')?.push({
                        ID: '80000000-0000-4000-8000-000000000099',
                        VisitorID: created.Visitor.ID,
                        Properties: JSON.stringify({ email: 'pii@example.com' }),
                        SessionID: 'sess-1',
                        ClickID: 'gclid-1',
                        PageURL: 'https://example.com/pricing?email=pii@example.com',
                    });
                }
                return res;
            },
        } as IMetadataProvider & IRunViewProvider;

        const forgetRes = await CoreVisitorService.Instance.ForgetVisitor(
            { RawVisitorKey: rawKey },
            user,
            racingProvider,
        );
        expect(forgetRes.Success).toBe(true);
        expect(forgetRes.VisitorsErased).toBe(1);
        expect(forgetRes.EventsAnonymized).toBe(1);
        const visitorRow = (tables.get('MJ: Visitors') ?? []).find(
            (r) => r.VisitorKeyHash === HashVisitorKey(rawKey),
        );
        expect(visitorRow?.IsErased).toBe(true);
        expect(visitorRow?.FirstTouchAttribution).toBeNull();
        const eventRow = (tables.get('MJ: Engagement Events') ?? [])[0];
        expect(eventRow?.Properties).toBeNull();
        expect(eventRow?.PageURL).toBe('https://example.com/pricing');

        const [dup1, dup2] = await Promise.all([
            CoreVisitorService.Instance.ForgetVisitor(
                { RawVisitorKey: 'double-click-forget-key' },
                user,
                provider,
            ),
            CoreVisitorService.Instance.ForgetVisitor(
                { RawVisitorKey: 'double-click-forget-key' },
                user,
                provider,
            ),
        ]);
        expect(dup1.Success).toBe(true);
        expect(dup2.Success).toBe(true);
    });

    it('rolls back the aborted tombstone transaction before reloading on UQ_Visitor_VisitorKeyHash race and commits erasure in a fresh transaction', async () => {
        const harness = createVisitorTestHarness();
        const { Tables: tables, Provider: provider, User: user } = harness;
        const rawKey = 'pg-25p02-tombstone-race-key';
        const timeline: string[] = [];
        let txCounter = 0;
        let injectedConcurrentCreate = false;

        const txProvider = {
            ...provider,
            SupportsEntityTransactions: true,
            BeginEntityTransaction: async () => {
                txCounter++;
                const txId = txCounter;
                timeline.push(`begin:${txId}`);
                return {
                    IsNested: false,
                    Commit: async () => {
                        timeline.push(`commit:${txId}`);
                    },
                    Rollback: async () => {
                        timeline.push(`rollback:${txId}`);
                    },
                };
            },
            RunView: async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
                if (params.EntityName === 'MJ: Visitors' && (params.ExtraFilter ?? '').includes('VisitorKeyHash =')) {
                    timeline.push(injectedConcurrentCreate ? 'reload-visitor' : 'initial-lookup');
                }
                const res = await provider.RunView<T>(params);
                if (
                    !injectedConcurrentCreate &&
                    params.EntityName === 'MJ: Visitors' &&
                    (params.ExtraFilter ?? '').includes('VisitorKeyHash =')
                ) {
                    injectedConcurrentCreate = true;
                    await CoreVisitorService.Instance.GetOrCreateVisitor(
                        { RawVisitorKey: rawKey, JurisdictionCode: 'US', TrackingConsentState: 'Granted' },
                        user,
                        provider,
                    );
                }
                return res;
            },
        } as IMetadataProvider & IRunViewProvider;

        const res = await CoreVisitorService.Instance.ForgetVisitor({ RawVisitorKey: rawKey }, user, txProvider);
        expect(res.Success).toBe(true);
        expect(res.VisitorsErased).toBe(1);
        // Rollback of tx 1 MUST happen strictly before reload-visitor (clearing PG 25P02) and tx 2 must commit cleanly
        expect(timeline).toEqual([
            'initial-lookup',
            'begin:1',
            'rollback:1',
            'reload-visitor',
            'begin:2',
            'commit:2',
        ]);
        const row = (tables.get('MJ: Visitors') ?? []).find((r) => r.VisitorKeyHash === HashVisitorKey(rawKey));
        expect(row?.IsErased).toBe(true);
    });

    it('preserves Success: false on genuine tombstone DB failures when no raced visitor row exists', async () => {
        const harness = createVisitorTestHarness();
        const { Provider: provider, User: user } = harness;
        const failingProvider = {
            ...provider,
            GetEntityObject: async <T>() => {
                const state: Record<string, unknown> = { ID: '' };
                const host: Record<string, unknown> = {
                    LatestResult: { CompleteMessage: 'disk full / storage I/O error' },
                    NewRecord: () => {
                        state.ID = crypto.randomUUID();
                    },
                    Save: async () => false,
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
        } as IMetadataProvider & IRunViewProvider;

        const res = await CoreVisitorService.Instance.ForgetVisitor(
            { RawVisitorKey: 'genuine-db-failure-key' },
            user,
            failingProvider,
        );
        expect(res.Success).toBe(false);
        expect(res.VisitorsErased).toBe(0);
        expect(res.Errors[0]).toContain('disk full');
    });
});

describe('CoreVisitorService — GDPR erasure isolation across identity promotion and merge (TestRatchet)', () => {
    const USERS_ENTITY_ID = '30000000-0000-0000-0000-000000000001';
    const CONVOS_ENTITY_ID = '30000000-0000-0000-0000-000000000002';
    const APP_ID = '50000000-0000-4000-8000-000000000001';

    it('refuses to link widget conversations/notes for an erased visitor and prevents PromoteVerifiedIdentity / MergeVisitorIdentity from re-identifying concurrently erased visitors', async () => {
        const harness = createVisitorTestHarness();
        const { Tables: tables, Provider: provider, User: user } = harness;
        const erasedWidgetKey = 'erased-before-widget-merge';
        const convoId = '60000000-0000-4000-8000-000000000001';
        tables.get('MJ: Conversations')?.push({
            ID: convoId,
            VisitorKey: erasedWidgetKey,
            ApplicationID: APP_ID,
            LinkedEntityID: null,
            LinkedRecordID: null,
        });
        tables.get('MJ: AI Agent Notes')?.push({
            ID: '70000000-0000-4000-8000-000000000001',
            PrimaryScopeEntityID: CONVOS_ENTITY_ID,
            PrimaryScopeRecordID: convoId,
            IsAutoGenerated: true,
            Status: 'Active',
        });

        await CoreVisitorService.Instance.ForgetVisitor({ RawVisitorKey: erasedWidgetKey }, user, provider);
        const widgetMerge = await CoreVisitorService.Instance.MergeWidgetVisitorIdentity(
            {
                RawVisitorKey: erasedWidgetKey,
                ApplicationID: APP_ID,
                Principal: { EntityID: USERS_ENTITY_ID, RecordID: 'user-after-forget' },
            },
            user,
            provider,
        );
        expect(widgetMerge.StampedConversations).toBe(0);
        expect(widgetMerge.CanonicalVisitorID).toBeNull();
        expect(widgetMerge.MergedIntoExistingVisitor).toBe(false);
        expect(tables.get('MJ: Conversations')?.[0]?.LinkedRecordID).toBeNull();
        expect(tables.get('MJ: AI Agent Notes')?.[0]?.PrimaryScopeRecordID).toBe(convoId);

        const targetToPromote = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'promote-race-key' },
            user,
            provider,
        );
        let erasedDuringPromote = false;
        const promoteRaceProvider = {
            ...provider,
            RunView: async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
                const res = await provider.RunView<T>(params);
                if (!erasedDuringPromote && (params.ExtraFilter ?? '').includes('PrincipalEntityID =')) {
                    erasedDuringPromote = true;
                    await CoreVisitorService.Instance.ForgetVisitor(
                        { VisitorID: targetToPromote.Visitor.ID },
                        user,
                        provider,
                    );
                }
                return res;
            },
        } as IMetadataProvider & IRunViewProvider;

        const promoted = await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            {
                VisitorID: targetToPromote.Visitor.ID,
                Principal: { EntityID: USERS_ENTITY_ID, RecordID: 'user-raced' },
                ResolutionSource: 'Login',
            },
            user,
            promoteRaceProvider,
        );
        expect(promoted.Success).toBe(false);
        expect(promoted.Reason).toBe('visitor_erased');
        const promotedRow = tables
            .get('MJ: Visitors')
            ?.find((r) => UUIDsEqual(String(r.ID), targetToPromote.Visitor.ID));
        expect(promotedRow?.IsErased).toBe(true);
        expect(promotedRow?.PrincipalRecordID).toBeNull();

        const mergeSrc = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'merge-src-race', Attribution: { UTMSource: 'ads' } },
            user,
            provider,
        );
        const mergeTgt = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'merge-tgt-race' },
            user,
            provider,
        );
        let erasedDuringMerge = false;
        const mergeRaceProvider = {
            ...provider,
            RunView: async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
                const res = await provider.RunView<T>(params);
                if (!erasedDuringMerge && (params.ExtraFilter ?? '').includes('MergedIntoVisitorID =')) {
                    erasedDuringMerge = true;
                    await CoreVisitorService.Instance.ForgetVisitor(
                        { VisitorID: mergeTgt.Visitor.ID },
                        user,
                        provider,
                    );
                }
                return res;
            },
        } as IMetadataProvider & IRunViewProvider;

        const merged = await CoreVisitorService.Instance.MergeVisitorIdentity(
            {
                SourceVisitorID: mergeSrc.Visitor.ID,
                TargetVisitorID: mergeTgt.Visitor.ID,
                Principal: { EntityID: USERS_ENTITY_ID, RecordID: 'user-merge-raced' },
                IdentityConfidence: 'Verified',
            },
            user,
            mergeRaceProvider,
        );
        expect(merged.Success).toBe(false);
        expect(merged.Reason).toBe('visitor_erased');
        const mergedTgtRow = tables
            .get('MJ: Visitors')
            ?.find((r) => UUIDsEqual(String(r.ID), mergeTgt.Visitor.ID));
        expect(mergedTgtRow?.IsErased).toBe(true);
        expect(mergedTgtRow?.PrincipalRecordID).toBeNull();
        expect(mergedTgtRow?.FirstTouchAttribution).toBeNull();
    });

    it('prevents RecordSelfAssertedIdentity and PromoteVerifiedIdentity from reviving visitors erased mid-Save on entity-only providers', async () => {
        const harness = createVisitorTestHarness();
        const { Tables: tables, Provider: provider, User: user } = harness;

        // 1. RecordSelfAssertedIdentity races ForgetVisitor during Save()
        const selfVis = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'self-assert-save-race' },
            user,
            provider,
        );
        let selfRaceTriggered = false;
        const selfRaceProvider = {
            ...provider,
            RunView: async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
                const res = await provider.RunView<T>(params);
                if (params.EntityName === 'MJ: Visitors' && params.ResultType === 'entity_object') {
                    for (const ent of res.Results as Array<{ Save: () => Promise<boolean> }>) {
                        const origSave = ent.Save.bind(ent);
                        ent.Save = async () => {
                            if (!selfRaceTriggered) {
                                selfRaceTriggered = true;
                                await CoreVisitorService.Instance.ForgetVisitor(
                                    { VisitorID: selfVis.Visitor.ID },
                                    user,
                                    provider,
                                );
                            }
                            return origSave();
                        };
                    }
                }
                return res;
            },
        } as IMetadataProvider & IRunViewProvider;

        const selfRes = await CoreVisitorService.Instance.RecordSelfAssertedIdentity(
            {
                VisitorID: selfVis.Visitor.ID,
                Principal: { EntityID: USERS_ENTITY_ID, RecordID: 'self-user-1' },
                ResolutionSource: 'Form Submit',
            },
            user,
            selfRaceProvider,
        );
        expect(selfRes).toBeNull();
        const storedSelf = tables.get('MJ: Visitors')?.find((r) => UUIDsEqual(String(r.ID), selfVis.Visitor.ID));
        expect(storedSelf?.IsErased).toBe(true);
        expect(storedSelf?.PrincipalRecordID).toBeNull();
        expect(storedSelf?.IdentityConfidence).toBe('Anonymous');

        // 2. PromoteVerifiedIdentity races ForgetVisitor during Save()
        const promoVis = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'promote-save-race' },
            user,
            provider,
        );
        let promoRaceTriggered = false;
        const promoSaveRaceProvider = {
            ...provider,
            RunView: async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
                const res = await provider.RunView<T>(params);
                if (params.EntityName === 'MJ: Visitors' && params.ResultType === 'entity_object') {
                    for (const ent of res.Results as Array<{ Save: () => Promise<boolean> }>) {
                        const origSave = ent.Save.bind(ent);
                        ent.Save = async () => {
                            if (!promoRaceTriggered) {
                                promoRaceTriggered = true;
                                await CoreVisitorService.Instance.ForgetVisitor(
                                    { VisitorID: promoVis.Visitor.ID },
                                    user,
                                    provider,
                                );
                            }
                            return origSave();
                        };
                    }
                }
                return res;
            },
        } as IMetadataProvider & IRunViewProvider;

        const promoRes = await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            {
                VisitorID: promoVis.Visitor.ID,
                Principal: { EntityID: USERS_ENTITY_ID, RecordID: 'promo-user-1' },
                ResolutionSource: 'Login',
            },
            user,
            promoSaveRaceProvider,
        );
        expect(promoRes.Success).toBe(false);
        expect(promoRes.Reason).toBe('visitor_erased');
        const storedPromo = tables.get('MJ: Visitors')?.find((r) => UUIDsEqual(String(r.ID), promoVis.Visitor.ID));
        expect(storedPromo?.IsErased).toBe(true);
        expect(storedPromo?.PrincipalRecordID).toBeNull();
    });

    it('enforces conditional IsErased = FALSE/0 SQL predicates and rolls back MergeVisitorIdentity transaction on concurrent erasure', async () => {
        const harness = createVisitorTestHarness();
        const { Provider: provider, User: user } = harness;

        const vSrc = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'sql-merge-src' },
            user,
            provider,
        );
        const vTgt = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'sql-merge-tgt' },
            user,
            provider,
        );

        const executedSql: string[] = [];
        const scope = {
            IsNested: false,
            Commit: vi.fn(async () => {}),
            Rollback: vi.fn(async () => {}),
        };
        let callIndex = 0;
        const pgSqlProvider = {
            ...provider,
            PlatformKey: 'postgresql',
            SupportsEntityTransactions: true,
            BeginEntityTransaction: vi.fn(async () => scope),
            QuoteSchemaAndView: (s: string, o: string) => `"${s}"."${o}"`,
            QuoteIdentifier: (n: string) => `"${n}"`,
            BuildParameterPlaceholder: (i: number) => `$${i + 1}`,
            ExecuteSQL: async (sql: string) => {
                executedSql.push(sql);
                callIndex++;
                // Target UPDATE succeeds (1 row), source UPDATE sees IsErased = TRUE (0 rows) -> must roll back!
                return [{ UpdatedCount: callIndex === 1 ? 1 : 0 }];
            },
        } as IMetadataProvider & IRunViewProvider;

        const mergeRes = await CoreVisitorService.Instance.MergeVisitorIdentity(
            {
                SourceVisitorID: vSrc.Visitor.ID,
                TargetVisitorID: vTgt.Visitor.ID,
                Principal: { EntityID: USERS_ENTITY_ID, RecordID: 'sql-user-1' },
                IdentityConfidence: 'Verified',
            },
            user,
            pgSqlProvider,
        );
        expect(mergeRes.Success).toBe(false);
        expect(mergeRes.Reason).toBe('visitor_erased');
        expect(scope.Rollback).toHaveBeenCalledTimes(1);
        expect(scope.Commit).not.toHaveBeenCalled();
        expect(executedSql).toHaveLength(2);
        expect(executedSql[0]).toContain('"IsErased" = FALSE');
        expect(executedSql[1]).toContain('"IsErased" = FALSE');

        // Verify PromoteVerifiedIdentity and RecordSelfAssertedIdentity also enforce IsErased = FALSE/0 on SQL providers
        const zeroRowSqlProvider = {
            ...pgSqlProvider,
            ExecuteSQL: async (sql: string) => {
                executedSql.push(sql);
                return [{ UpdatedCount: 0 }];
            },
        } as IMetadataProvider & IRunViewProvider;

        const promoSql = await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            {
                VisitorID: vTgt.Visitor.ID,
                Principal: { EntityID: USERS_ENTITY_ID, RecordID: 'sql-user-2' },
                ResolutionSource: 'Login',
            },
            user,
            zeroRowSqlProvider,
        );
        expect(promoSql.Success).toBe(false);
        expect(promoSql.Reason).toBe('visitor_erased');

        const selfSql = await CoreVisitorService.Instance.RecordSelfAssertedIdentity(
            { VisitorID: vTgt.Visitor.ID, ResolutionSource: 'Form Submit' },
            user,
            zeroRowSqlProvider,
        );
        expect(selfSql).toBeNull();
    });
});

describe('Shared provider transaction isolation in CoreVisitorService / realtimeWidget', () => {
    interface IsolatedReproProvider extends IMetadataProvider, IRunViewProvider {
        SupportsEntityTransactions: boolean;
        CapturePostCommitToken(): PostCommitToken;
        BeginEntityTransaction(): Promise<EntityTransactionScope>;
        CreateIndependentInstance(): Promise<IsolatedReproProvider>;
        ReleaseIndependentInstance(): Promise<void>;
        DetachInvalidationListeners(): void;
    }

    it('does not roll back a committed ForgetVisitor erasure when an overlapping transaction on a shared provider rolls back', async () => {
        const rows = new Map<string, Record<string, unknown>>();
        const vEraseId = crypto.randomUUID();
        const vSourceId = crypto.randomUUID();
        const vTargetId = crypto.randomUUID();
        const eraseRawKey = 'mj_vid_shared_tx_erase_victim';
        rows.set(vEraseId, {
            ID: vEraseId,
            VisitorKeyHash: HashVisitorKey(eraseRawKey),
            IdentityConfidence: 'Anonymous',
            TrackingConsentState: 'Granted',
            EnrichmentProfile: JSON.stringify({ Provider: 'Test', Email: 'pii@example.com' }),
            IsErased: false,
        });
        rows.set(vSourceId, {
            ID: vSourceId,
            VisitorKeyHash: HashVisitorKey('mj_vid_shared_tx_src'),
            IdentityConfidence: 'Anonymous',
            TrackingConsentState: 'Granted',
            IsErased: false,
        });
        rows.set(vTargetId, {
            ID: vTargetId,
            VisitorKeyHash: HashVisitorKey('mj_vid_shared_tx_tgt'),
            IdentityConfidence: 'Anonymous',
            TrackingConsentState: 'Granted',
            IsErased: false,
        });

        let pauseSourceSave!: () => void;
        const sourceSaveEntered = new Promise<void>((r) => {
            pauseSourceSave = r;
        });
        let releaseSourceSave!: () => void;
        const sourceSaveGate = new Promise<void>((r) => {
            releaseSourceSave = r;
        });

        const makeProvider = (): IsolatedReproProvider => {
            const affinity = new AsyncLocalStorage<{ epoch: number }>();
            let epochCounter = 0;
            let activeEpoch: number | null = null;
            const undoFrames: Array<Array<() => void>> = [];

            function buildProxy(state: Record<string, unknown>): Record<string, unknown> {
                const host: Record<string, unknown> = {
                    LatestResult: { CompleteMessage: '' },
                    NewRecord: () => {
                        if (!state.ID) state.ID = crypto.randomUUID();
                    },
                    Save: async () => {
                        if (state.ID === vSourceId) {
                            pauseSourceSave();
                            await sourceSaveGate;
                            return false;
                        }
                        const id = String(state.ID);
                        const prior = rows.has(id) ? { ...rows.get(id)! } : undefined;
                        rows.set(id, { ...state });
                        if (undoFrames.length > 0) {
                            undoFrames[undoFrames.length - 1].push(() => {
                                if (prior) rows.set(id, prior);
                                else rows.delete(id);
                            });
                        }
                        return true;
                    },
                };
                return new Proxy(host, {
                    get: (t, p: string) => (p in t ? t[p] : (state[p] ?? null)),
                    set: (t, p: string, v: unknown) => {
                        if (p in t) t[p] = v;
                        else state[p] = v;
                        return true;
                    },
                });
            }

            const partial: Partial<IsolatedReproProvider> = {
                SupportsEntityTransactions: true,
                EntityByName: (name: string) =>
                    new EntityInfo({ ID: crypto.randomUUID(), Name: name, Status: 'Active', EntityFields: [] }),
                CapturePostCommitToken: (): PostCommitToken => {
                    const store = affinity.getStore();
                    return store && store.epoch === activeEpoch
                        ? { Epoch: activeEpoch, FrameIds: [undoFrames.length] }
                        : { Epoch: null, FrameIds: [] };
                },
                BeginEntityTransaction: async () => {
                    if (undoFrames.length === 0) {
                        activeEpoch = ++epochCounter;
                        affinity.enterWith({ epoch: activeEpoch });
                    }
                    undoFrames.push([]);
                    let settled = false;
                    return {
                        IsNested: undoFrames.length > 1,
                        Commit: async (): Promise<void> => {
                            if (settled) return;
                            settled = true;
                            const frame = undoFrames.pop() ?? [];
                            if (undoFrames.length > 0) {
                                undoFrames[undoFrames.length - 1].push(...frame);
                            } else {
                                activeEpoch = null;
                            }
                        },
                        Rollback: async (): Promise<void> => {
                            if (settled) return;
                            settled = true;
                            const frame = undoFrames.pop() ?? [];
                            for (let i = frame.length - 1; i >= 0; i--) frame[i]();
                            if (undoFrames.length === 0) activeEpoch = null;
                        },
                    };
                },
                CreateIndependentInstance: async () => makeProvider(),
                ReleaseIndependentInstance: async () => undefined,
                DetachInvalidationListeners: () => undefined,
                GetEntityObject: async <T,>(_entityName: string) => {
                    const state: Record<string, unknown> = {};
                    return buildProxy(state) as T;
                },
                RunView: async <T,>(params: RunViewParams): Promise<RunViewResult<T>> => {
                    if (params.EntityName !== 'MJ: Visitors') {
                        return {
                            Success: true,
                            Results: [],
                            TotalRowCount: 0,
                            RowCount: 0,
                            UserViewObject: null,
                            ExecutionTime: 0,
                            ErrorMessage: '',
                        };
                    }
                    const filter = params.ExtraFilter ?? '';
                    const matched = Array.from(rows.values()).filter((r) => {
                        const idMatch = filter.match(/^ID\s*=\s*'([^']+)'$/i);
                        if (idMatch) return UUIDsEqual(String(r.ID), idMatch[1]);
                        const hashMatch = filter.match(/^VisitorKeyHash\s*=\s*'([^']+)'$/i);
                        if (hashMatch) return String(r.VisitorKeyHash).toLowerCase() === hashMatch[1].toLowerCase();
                        if (/^MergedIntoVisitorID\s+IN/i.test(filter)) return false;
                        return false;
                    });
                    return {
                        Success: true,
                        Results: matched.map((r) => buildProxy({ ...r }) as T),
                        TotalRowCount: matched.length,
                        RowCount: matched.length,
                        UserViewObject: null,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                    };
                },
            };

            return partial as IsolatedReproProvider;
        };

        const sharedProvider = makeProvider();
        const user = new UserInfo(null, { ID: crypto.randomUUID(), Name: 'Sys', Email: 'sys@example.com', IsActive: true });
        const appId = crypto.randomUUID();

        const mergePromise = CoreVisitorService.Instance.MergeVisitorIdentity(
            { SourceVisitorID: vSourceId, TargetVisitorID: vTargetId },
            user,
            sharedProvider,
        );
        await sourceSaveEntered;

        await WidgetForgetVisitor({
            visitorKey: eraseRawKey,
            applicationId: appId,
            contextUser: user,
            provider: sharedProvider,
        });

        releaseSourceSave();
        const mergeRes = await mergePromise;
        expect(mergeRes.Success).toBe(false);

        const afterErase = await CoreVisitorService.Instance.FindVisitorByID(vEraseId, user, sharedProvider, {
            BypassCache: true,
        });
        expect(afterErase?.IsErased).toBe(true);
        expect(afterErase?.EnrichmentProfile).toBeNull();
    });

    it('enlists directly via savepoints when caller is already inside an ambient transaction and releases isolated clones in finally', async () => {
        const rows = new Map<string, Record<string, unknown>>();
        const visitorId = crypto.randomUUID();
        const rawKey = 'mj_vid_caller_owned_tx_enlist';
        rows.set(visitorId, {
            ID: visitorId,
            VisitorKeyHash: HashVisitorKey(rawKey),
            IdentityConfidence: 'Anonymous',
            TrackingConsentState: 'Granted',
            EnrichmentProfile: JSON.stringify({ Provider: 'Test', Email: 'outer@example.com' }),
            IsErased: false,
        });

        const affinity = new AsyncLocalStorage<{ epoch: number }>();
        let activeEpoch: number | null = null;
        let epochSeq = 0;
        const undoFrames: Array<Array<() => void>> = [];
        const createIndependentSpy = vi.fn<() => Promise<IsolatedReproProvider>>();
        const releaseSpy = vi.fn<() => Promise<void>>(async () => undefined);
        const detachSpy = vi.fn<() => void>(() => undefined);

        const buildProxy = (state: Record<string, unknown>, targetFrames: Array<Array<() => void>>): Record<string, unknown> => {
            const host: Record<string, unknown> = {
                LatestResult: { CompleteMessage: '' },
                NewRecord: () => {
                    if (!state.ID) state.ID = crypto.randomUUID();
                },
                Save: async () => {
                    const id = String(state.ID);
                    const prior = rows.has(id) ? { ...rows.get(id)! } : undefined;
                    rows.set(id, { ...state });
                    if (targetFrames.length > 0) {
                        targetFrames[targetFrames.length - 1].push(() => {
                            if (prior) rows.set(id, prior);
                            else rows.delete(id);
                        });
                    }
                    return true;
                },
            };
            return new Proxy(host, {
                get: (t, p: string) => (p in t ? t[p] : (state[p] ?? null)),
                set: (t, p: string, v: unknown) => {
                    if (p in t) t[p] = v;
                    else state[p] = v;
                    return true;
                },
            });
        };

        const makeTxProvider = (
            frames: Array<Array<() => void>>,
            als: AsyncLocalStorage<{ epoch: number }>,
            getEpoch: () => number | null,
            setEpoch: (e: number | null) => void,
            isClone: boolean,
        ): IsolatedReproProvider => {
            const partial: Partial<IsolatedReproProvider> = {
                SupportsEntityTransactions: true,
                EntityByName: (name: string) =>
                    new EntityInfo({ ID: crypto.randomUUID(), Name: name, Status: 'Active', EntityFields: [] }),
                CapturePostCommitToken: (): PostCommitToken => {
                    const store = als.getStore();
                    const ep = getEpoch();
                    return store && store.epoch === ep
                        ? { Epoch: ep, FrameIds: [frames.length] }
                        : { Epoch: null, FrameIds: [] };
                },
                BeginEntityTransaction: async (): Promise<EntityTransactionScope> => {
                    if (frames.length === 0) {
                        const next = ++epochSeq;
                        setEpoch(next);
                        als.enterWith({ epoch: next });
                    }
                    frames.push([]);
                    let settled = false;
                    return {
                        IsNested: frames.length > 1,
                        Commit: async (): Promise<void> => {
                            if (settled) return;
                            settled = true;
                            const frame = frames.pop() ?? [];
                            if (frames.length > 0) {
                                frames[frames.length - 1].push(...frame);
                            } else {
                                setEpoch(null);
                            }
                        },
                        Rollback: async (): Promise<void> => {
                            if (settled) return;
                            settled = true;
                            const frame = frames.pop() ?? [];
                            for (let i = frame.length - 1; i >= 0; i--) frame[i]();
                            if (frames.length === 0) setEpoch(null);
                        },
                    };
                },
                CreateIndependentInstance: createIndependentSpy,
                ReleaseIndependentInstance: isClone ? releaseSpy : async () => undefined,
                DetachInvalidationListeners: isClone ? detachSpy : () => undefined,
                GetEntityObject: async <T,>() => buildProxy({}, frames) as T,
                RunView: async <T,>(params: RunViewParams): Promise<RunViewResult<T>> => {
                    if (params.EntityName !== 'MJ: Visitors') {
                        return {
                            Success: true,
                            Results: [],
                            TotalRowCount: 0,
                            RowCount: 0,
                            UserViewObject: null,
                            ExecutionTime: 0,
                            ErrorMessage: '',
                        };
                    }
                    const filter = params.ExtraFilter ?? '';
                    const matched = Array.from(rows.values()).filter((r) => {
                        const idMatch = filter.match(/^ID\s*=\s*'([^']+)'$/i);
                        if (idMatch) return UUIDsEqual(String(r.ID), idMatch[1]);
                        const hashMatch = filter.match(/^VisitorKeyHash\s*=\s*'([^']+)'$/i);
                        if (hashMatch) return String(r.VisitorKeyHash).toLowerCase() === hashMatch[1].toLowerCase();
                        return false;
                    });
                    return {
                        Success: true,
                        Results: matched.map((r) => buildProxy({ ...r }, frames) as T),
                        TotalRowCount: matched.length,
                        RowCount: matched.length,
                        UserViewObject: null,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                    };
                },
            };
            return partial as IsolatedReproProvider;
        };

        createIndependentSpy.mockImplementation(async () => {
            const cloneFrames: Array<Array<() => void>> = [];
            const cloneAls = new AsyncLocalStorage<{ epoch: number }>();
            let cloneEpoch: number | null = null;
            return makeTxProvider(cloneFrames, cloneAls, () => cloneEpoch, (e) => { cloneEpoch = e; }, true);
        });

        const sharedProvider = makeTxProvider(
            undoFrames,
            affinity,
            () => activeEpoch,
            (e) => { activeEpoch = e; },
            false,
        );
        const user = new UserInfo(null, { ID: crypto.randomUUID(), Name: 'Sys', Email: 'sys@example.com', IsActive: true });

        // 1. Inside a caller-owned outer transaction: MUST NOT clone, MUST enlist via savepoint, and rollback rolls back erasure.
        const outerScope = await sharedProvider.BeginEntityTransaction();
        const txForget = await CoreVisitorService.Instance.ForgetVisitor({ VisitorID: visitorId }, user, sharedProvider);
        expect(txForget.Success).toBe(true);
        expect(createIndependentSpy).not.toHaveBeenCalled();
        expect(rows.get(visitorId)?.IsErased).toBe(true);
        await outerScope.Rollback();
        expect(rows.get(visitorId)?.IsErased).toBe(false);

        // 2. Outside an outer transaction: clones once and always calls ReleaseIndependentInstance + DetachInvalidationListeners in finally.
        const standaloneForget = await CoreVisitorService.Instance.ForgetVisitor({ VisitorID: visitorId }, user, sharedProvider);
        expect(standaloneForget.Success).toBe(true);
        expect(createIndependentSpy).toHaveBeenCalledTimes(1);
        expect(releaseSpy).toHaveBeenCalledTimes(1);
        expect(detachSpy).toHaveBeenCalledTimes(1);
        expect(rows.get(visitorId)?.IsErased).toBe(true);
    });

    it('isolates MergeWidgetVisitorIdentity once (without double-cloning nested merges) and releases the clone in finally', async () => {
        const harness = createVisitorTestHarness();
        const { Provider: baseProvider, User: user, Tables: tables } = harness;
        const appId = crypto.randomUUID();
        const usersEntityId = crypto.randomUUID();
        const existingPrincipalVisitor = await CoreVisitorService.Instance.GetOrCreateVisitor(
            { RawVisitorKey: 'widget-existing-principal-key' },
            user,
            baseProvider,
        );
        await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            {
                VisitorID: existingPrincipalVisitor.Visitor.ID,
                Principal: { EntityID: usersEntityId, RecordID: 'widget-isolated-user-1' },
                ResolutionSource: 'Login',
            },
            user,
            baseProvider,
        );
        tables.set('MJ: Conversations', [
            {
                ID: crypto.randomUUID(),
                ApplicationID: appId,
                VisitorKey: 'widget-new-anon-key',
                LinkedEntityID: null,
                LinkedRecordID: null,
            },
        ]);

        const releaseSpy = vi.fn<() => Promise<void>>(async () => undefined);
        const detachSpy = vi.fn<() => void>(() => undefined);
        const createIndependentSpy = vi.fn<() => Promise<IMetadataProvider>>();
        const makeClonableProvider = (): IMetadataProvider => {
            const p = {
                ...baseProvider,
                CapturePostCommitToken: (): PostCommitToken => ({ Epoch: null, FrameIds: [] }),
                CreateIndependentInstance: createIndependentSpy,
                ReleaseIndependentInstance: releaseSpy,
                DetachInvalidationListeners: detachSpy,
            };
            return p as IMetadataProvider;
        };
        createIndependentSpy.mockImplementation(async () => makeClonableProvider());

        const sharedProvider = makeClonableProvider();
        const merged = await CoreVisitorService.Instance.MergeWidgetVisitorIdentity(
            {
                RawVisitorKey: 'widget-new-anon-key',
                ApplicationID: appId,
                Principal: { EntityID: usersEntityId, RecordID: 'widget-isolated-user-1' },
                ResolutionSource: 'Widget Upgrade',
            },
            user,
            sharedProvider,
        );

        expect(merged.StampedConversations).toBe(1);
        expect(merged.MergedIntoExistingVisitor).toBe(true);
        // Cloned ONCE at MergeWidgetVisitorIdentity entry — nested MergeVisitorIdentity reuses the owned isolated instance.
        expect(createIndependentSpy).toHaveBeenCalledTimes(1);
        expect(releaseSpy).toHaveBeenCalledTimes(1);
        expect(detachSpy).toHaveBeenCalledTimes(1);
    });
});

describe('Direct ExecuteSQL cache invalidation for MJ: Visitors and MJ: Engagement Events', () => {
    interface DirectSqlCacheReproProvider extends IMetadataProvider, IRunViewProvider {
        PlatformKey: string;
        ConfigData: { MJCoreSchemaName: string };
        QuoteIdentifier(col: string): string;
        QuoteSchemaAndView(schema: string, table: string): string;
        BuildParameterPlaceholder(idx: number): string;
        InvalidateRunViewDedupCache(entityNames?: readonly string[]): void;
        CapturePostCommitToken?: () => PostCommitToken;
        RunAfterCommit?: (task: PostCommitTask, description?: string, token?: PostCommitToken) => void;
        ExecuteSQL<T = Record<string, unknown>>(
            sql: string,
            params?: unknown[],
            options?: { isMutation?: boolean },
            contextUser?: UserInfo,
        ): Promise<T[]>;
    }

    it('invalidates LocalCacheManager slots after UpdateConsentState and ForgetVisitor direct SQL mutations', async () => {
        await LocalCacheManager.Instance.Initialize(new InMemoryLocalStorageProvider(), {
            enabled: true,
            maxSizeBytes: 16 * 1024 * 1024,
        });
        await LocalCacheManager.Instance.ClearAll();

        const visitorId = crypto.randomUUID();
        const eventId = crypto.randomUUID();
        const rawKey = 'mj_vid_cache_invalidation_probe';
        const visitors = new Map<string, Record<string, unknown>>([
            [
                visitorId,
                {
                    ID: visitorId,
                    VisitorKeyHash: HashVisitorKey(rawKey),
                    IdentityConfidence: 'Anonymous',
                    TrackingConsentState: 'Granted',
                    Configuration: null,
                    EnrichmentProfile: null,
                    IsErased: false,
                },
            ],
        ]);
        const events = new Map<string, Record<string, unknown>>([
            [
                eventId,
                {
                    ID: eventId,
                    VisitorID: visitorId,
                    EventType: 'Page View',
                    Channel: 'Web',
                    PageURL: 'https://www.northstar.example/pricing?email=pii@example.com',
                    Properties: JSON.stringify({ email: 'pii@example.com' }),
                    SessionID: 'sess-pii-1',
                    ClickID: 'gclid-pii-1',
                    PrincipalEntityID: null,
                    PrincipalRecordID: null,
                    IsMachineEvent: false,
                },
            ],
        ]);

        const entities = new Map<string, EntityInfo>([
            [
                'mj: visitors',
                new EntityInfo({
                    ID: crypto.randomUUID(),
                    Name: 'MJ: Visitors',
                    SchemaName: '__mj',
                    BaseTable: 'Visitor',
                    AllowCaching: true,
                    Status: 'Active',
                    EntityFields: [{ ID: 'v-pk', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' }],
                }),
            ],
            [
                'mj: engagement events',
                new EntityInfo({
                    ID: crypto.randomUUID(),
                    Name: 'MJ: Engagement Events',
                    SchemaName: '__mj',
                    BaseTable: 'EngagementEvent',
                    AllowCaching: true,
                    Status: 'Active',
                    EntityFields: [{ ID: 'e-pk', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' }],
                }),
            ],
        ]);

        let provider!: DirectSqlCacheReproProvider;
        const wrapVisitor = (state: Record<string, unknown>): Record<string, unknown> => {
            const host: Record<string, unknown> = {
                LatestResult: { CompleteMessage: '' },
                NewRecord: () => undefined,
                Save: async () => {
                    visitors.set(String(state.ID), { ...state });
                    await LocalCacheManager.Instance.InvalidateEntityCaches('MJ: Visitors', provider);
                    return true;
                },
            };
            return new Proxy(host, {
                get: (t, p: string) => (p in t ? t[p] : (state[p] ?? null)),
                set: (t, p: string, v: unknown) => {
                    if (p in t) t[p] = v;
                    else state[p] = v;
                    return true;
                },
            });
        };

        const partial: Partial<DirectSqlCacheReproProvider> = {
            PlatformKey: 'sqlserver',
            ConfigData: { MJCoreSchemaName: '__mj' },
            Entities: Array.from(entities.values()),
            EntityByName: (name: string) => entities.get(name.trim().toLowerCase()),
            QuoteIdentifier: (col: string) => `[${col}]`,
            QuoteSchemaAndView: (schema: string, table: string) => `[${schema}].[${table}]`,
            BuildParameterPlaceholder: (idx: number) => `@p${idx}`,
            InvalidateRunViewDedupCache: () => undefined,
            GetEntityObject: async <T,>() => wrapVisitor({}) as T,
            ExecuteSQL: async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => {
                if (sql.includes('[Visitor]') && sql.includes('[TrackingConsentState]')) {
                    const row = visitors.get(String(params[3]));
                    if (!row || row.IsErased) return [{ UpdatedCount: 0 } as T];
                    row.TrackingConsentState = params[0];
                    row.JurisdictionID = params[1];
                    row.Configuration = params[2];
                    return [{ UpdatedCount: 1 } as T];
                }
                if (sql.includes('[EngagementEvent]')) {
                    let updated = 0;
                    for (const ev of events.values()) {
                        if (params.map((p) => String(p).toLowerCase()).includes(String(ev.VisitorID).toLowerCase())) {
                            ev.PrincipalEntityID = null;
                            ev.PrincipalRecordID = null;
                            ev.Properties = null;
                            ev.SessionID = null;
                            ev.ClickID = null;
                            if (typeof ev.PageURL === 'string' && ev.PageURL.includes('?')) {
                                ev.PageURL = ev.PageURL.slice(0, ev.PageURL.indexOf('?'));
                            }
                            updated++;
                        }
                    }
                    return [{ UpdatedCount: updated } as T];
                }
                return [{ UpdatedCount: 0 } as T];
            },
            RunView: async <T,>(params: RunViewParams): Promise<RunViewResult<T>> => {
                const fp = LocalCacheManager.Instance.GenerateRunViewFingerprint(params, 'mem://repro');
                if (!params.BypassCache) {
                    const cached = await LocalCacheManager.Instance.GetRunViewResult(fp);
                    if (cached) {
                        const rows = (cached.results as Record<string, unknown>[]).map((r) =>
                            params.ResultType === 'entity_object' && params.EntityName === 'MJ: Visitors'
                                ? wrapVisitor({ ...r })
                                : { ...r },
                        );
                        return {
                            Success: true,
                            Results: rows as T[],
                            TotalRowCount: rows.length,
                            RowCount: rows.length,
                            UserViewObject: null,
                            ExecutionTime: 0,
                            ErrorMessage: '',
                        };
                    }
                }
                const rawRows =
                    params.EntityName === 'MJ: Visitors'
                        ? Array.from(visitors.values())
                              .filter((v) => (params.ExtraFilter ?? '').toLowerCase().includes(String(v.ID).toLowerCase()))
                              .map((v) => ({ ...v }))
                        : params.EntityName === 'MJ: Engagement Events'
                          ? Array.from(events.values())
                                .filter((e) => (params.ExtraFilter ?? '').toLowerCase().includes(String(e.VisitorID).toLowerCase()))
                                .map((e) => ({ ...e }))
                          : [];
                if (!params.BypassCache && params.EntityName) {
                    await LocalCacheManager.Instance.SetRunViewResult(fp, params, rawRows, '', undefined, rawRows.length, provider);
                }
                const out =
                    params.ResultType === 'entity_object' && params.EntityName === 'MJ: Visitors'
                        ? rawRows.map((r) => wrapVisitor({ ...r }))
                        : rawRows;
                return {
                    Success: true,
                    Results: out as T[],
                    TotalRowCount: out.length,
                    RowCount: out.length,
                    UserViewObject: null,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                };
            },
        };
        provider = partial as DirectSqlCacheReproProvider;

        const user = new UserInfo(null, { ID: crypto.randomUUID(), Name: 'Sys', Email: 'sys@example.com', IsActive: true });

        // 1. Warm LocalCacheManager for both MJ: Visitors and MJ: Engagement Events
        const warmedVisitor = await CoreVisitorService.Instance.FindVisitorByID(visitorId, user, provider);
        expect(warmedVisitor?.TrackingConsentState).toBe('Granted');
        const warmedEvents = await provider.RunView<Record<string, unknown>>(
            { EntityName: 'MJ: Engagement Events', ExtraFilter: `VisitorID = '${visitorId}'`, ResultType: 'simple' },
            user,
        );
        expect(warmedEvents.Results[0].Properties).toContain('pii@example.com');

        // 2. Consent opt-out via direct SQL CAS must invalidate MJ: Visitors cache
        await CoreVisitorService.Instance.UpdateConsentState(
            { VisitorID: visitorId, TrackingConsentState: 'Denied' },
            user,
            provider,
        );
        const postOptOutVisitor = await CoreVisitorService.Instance.FindVisitorByID(visitorId, user, provider);
        expect(postOptOutVisitor?.TrackingConsentState).toBe('Denied');

        // 3. ForgetVisitor direct SQL event anonymization must invalidate MJ: Engagement Events cache
        const forgetRes = await CoreVisitorService.Instance.ForgetVisitor({ VisitorID: visitorId }, user, provider);
        expect(forgetRes.Success).toBe(true);
        const postForgetEvents = await provider.RunView<Record<string, unknown>>(
            { EntityName: 'MJ: Engagement Events', ExtraFilter: `VisitorID = '${visitorId}'`, ResultType: 'simple' },
            user,
        );
        expect(postForgetEvents.Results[0].Properties).toBeNull();
        expect(postForgetEvents.Results[0].PageURL).toBe('https://www.northstar.example/pricing');
    });

    it('invalidates RunView dedup cache across all Visitor direct SQL paths and schedules post-commit invalidation inside open transactions', async () => {
        await LocalCacheManager.Instance.Initialize(new InMemoryLocalStorageProvider(), {
            enabled: true,
            maxSizeBytes: 16 * 1024 * 1024,
        });
        await LocalCacheManager.Instance.ClearAll();

        const visitorId = crypto.randomUUID();
        const sourceId = crypto.randomUUID();
        const usersEntityId = crypto.randomUUID();
        const visitorRow: Record<string, unknown> = {
            ID: visitorId,
            VisitorKeyHash: HashVisitorKey('mj_vid_all_sql_paths_tgt'),
            IdentityConfidence: 'Anonymous',
            TrackingConsentState: 'Granted',
            Configuration: null,
            EnrichmentProfile: null,
            FirstSeenAt: new Date('2026-12-10T00:00:00.000Z'),
            LastSeenAt: new Date('2026-12-10T00:00:00.000Z'),
            FirstTouchAttribution: null,
            LastTouchAttribution: null,
            PrincipalEntityID: null,
            PrincipalRecordID: null,
            MergedIntoVisitorID: null,
            IsErased: false,
        };
        const sourceRow: Record<string, unknown> = {
            ID: sourceId,
            VisitorKeyHash: HashVisitorKey('mj_vid_all_sql_paths_src'),
            IdentityConfidence: 'Anonymous',
            TrackingConsentState: 'Granted',
            Configuration: null,
            EnrichmentProfile: null,
            FirstSeenAt: new Date('2026-12-09T00:00:00.000Z'),
            LastSeenAt: new Date('2026-12-09T00:00:00.000Z'),
            FirstTouchAttribution: null,
            LastTouchAttribution: null,
            PrincipalEntityID: null,
            PrincipalRecordID: null,
            MergedIntoVisitorID: null,
            IsErased: false,
        };
        const rowsById = new Map<string, Record<string, unknown>>([
            [visitorId, visitorRow],
            [sourceId, sourceRow],
        ]);
        const visitorsEntity = new EntityInfo({
            ID: crypto.randomUUID(),
            Name: 'MJ: Visitors',
            SchemaName: '__mj',
            BaseTable: 'Visitor',
            AllowCaching: true,
            Status: 'Active',
            EntityFields: [{ ID: 'v-pk', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' }],
        });

        const dedupCalls: Array<readonly string[] | undefined> = [];
        const postCommitTasks: Array<{ Task: PostCommitTask; Token?: PostCommitToken }> = [];
        let activeEpoch: number | null = null;

        const wrapRow = (state: Record<string, unknown>): Record<string, unknown> => {
            const host: Record<string, unknown> = {
                LatestResult: { CompleteMessage: '' },
                NewRecord: () => undefined,
                Save: async () => true,
            };
            return new Proxy(host, {
                get: (t, p: string) => (p in t ? t[p] : (state[p] ?? null)),
                set: (t, p: string, v: unknown) => {
                    if (p in t) t[p] = v;
                    else state[p] = v;
                    return true;
                },
            });
        };

        const partial: Partial<DirectSqlCacheReproProvider> = {
            PlatformKey: 'postgresql',
            ConfigData: { MJCoreSchemaName: '__mj' },
            Entities: [visitorsEntity],
            EntityByName: (name: string) => (name.trim().toLowerCase() === 'mj: visitors' ? visitorsEntity : undefined),
            QuoteIdentifier: (col: string) => `"${col}"`,
            QuoteSchemaAndView: (schema: string, table: string) => `"${schema}"."${table}"`,
            BuildParameterPlaceholder: (idx: number) => `$${idx + 1}`,
            InvalidateRunViewDedupCache: (names?: readonly string[]) => {
                dedupCalls.push(names);
            },
            CapturePostCommitToken: (): PostCommitToken =>
                activeEpoch != null ? { Epoch: activeEpoch, FrameIds: [1] } : { Epoch: null, FrameIds: [] },
            RunAfterCommit: (task: PostCommitTask, _desc?: string, token?: PostCommitToken) => {
                postCommitTasks.push({ Task: task, Token: token });
            },
            GetEntityObject: async <T,>() => wrapRow({}) as T,
            ExecuteSQL: async <T = Record<string, unknown>>(): Promise<T[]> => [{ UpdatedCount: 1 } as T],
            RunView: async <T,>(params: RunViewParams): Promise<RunViewResult<T>> => {
                const filter = params.ExtraFilter ?? '';
                const matched = Array.from(rowsById.values()).filter((r) => {
                    const idMatch = filter.match(/^ID\s*=\s*'([^']+)'$/i);
                    if (idMatch) return UUIDsEqual(String(r.ID), idMatch[1]);
                    const hashMatch = filter.match(/^VisitorKeyHash\s*=\s*'([^']+)'$/i);
                    if (hashMatch) return String(r.VisitorKeyHash).toLowerCase() === hashMatch[1].toLowerCase();
                    return false;
                });
                return {
                    Success: true,
                    Results: matched.map((r) => wrapRow({ ...r }) as T),
                    TotalRowCount: matched.length,
                    RowCount: matched.length,
                    UserViewObject: null,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                };
            },
        };
        const provider = partial as DirectSqlCacheReproProvider;
        const user = new UserInfo(null, { ID: crypto.randomUUID(), Name: 'Sys', Email: 'sys@example.com', IsActive: true });

        // 1. Enrichment conditional SQL -> invalidates MJ: Visitors dedup cache
        await CoreVisitorService.Instance.RecordEnrichment(
            { VisitorID: visitorId, EnrichmentProfile: { Provider: 'Clearbit', CompanyName: 'Northstar' } },
            user,
            provider,
        );
        // 2. Identity promotion conditional SQL -> invalidates MJ: Visitors dedup cache
        await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            { VisitorID: visitorId, Principal: { EntityID: usersEntityId, RecordID: 'u-sql-cache' }, ResolutionSource: 'Login' },
            user,
            provider,
        );
        // 3. Touch attribution conditional SQL -> invalidates MJ: Visitors dedup cache
        await CoreVisitorService.Instance.ApplyTouchAttributionIfNotErased(
            visitorId,
            { CapturedAt: '2026-12-12T00:00:00.000Z', PageURL: 'https://northstar.example/demo' },
            new Date('2026-12-12T00:00:00.000Z'),
            user,
            provider,
        );
        // 4. GetOrCreateVisitor visit CAS SQL -> invalidates MJ: Visitors dedup cache
        await CoreVisitorService.Instance.GetOrCreateVisitor(
            {
                RawVisitorKey: 'mj_vid_all_sql_paths_tgt',
                SeenAt: new Date('2026-12-13T00:00:00.000Z'),
                Attribution: { PageURL: 'https://northstar.example/pricing' },
            },
            user,
            provider,
        );

        expect(dedupCalls.filter((c) => c?.includes('MJ: Visitors')).length).toBeGreaterThanOrEqual(4);
        expect(postCommitTasks).toHaveLength(0);

        // 5. MergeVisitorIdentity inside an open caller-owned transaction -> schedules RunAfterCommit invalidation
        //    so a slot re-warmed before COMMIT is evicted once COMMIT runs.
        activeEpoch = 42;
        const mergeRes = await CoreVisitorService.Instance.MergeVisitorIdentity(
            { SourceVisitorID: sourceId, TargetVisitorID: visitorId },
            user,
            provider,
        );
        expect(mergeRes.Success).toBe(true);
        expect(postCommitTasks.length).toBeGreaterThanOrEqual(2);
        expect(postCommitTasks[0].Token?.Epoch).toBe(42);

        // Simulate a concurrent reader re-warming LocalCacheManager from the pool BEFORE COMMIT
        const viewParams: RunViewParams = {
            EntityName: 'MJ: Visitors',
            ExtraFilter: `ID = '${visitorId}'`,
            ResultType: 'simple',
        };
        const fp = LocalCacheManager.Instance.GenerateRunViewFingerprint(viewParams, 'mem://post-commit-repro');
        await LocalCacheManager.Instance.SetRunViewResult(fp, viewParams, [{ ...visitorRow, IdentityConfidence: 'Anonymous' }], '', undefined, 1, provider);
        expect(await LocalCacheManager.Instance.GetRunViewResult(fp)).not.toBeNull();

        // Execute post-commit hooks -> re-warmed slot must be invalidated!
        for (const entry of postCommitTasks) {
            await entry.Task();
        }
        expect(await LocalCacheManager.Instance.GetRunViewResult(fp)).toBeNull();
    });
});

describe('TestRatchet: ADV-2 anonymous merge before PromoteVerifiedIdentity propagates principal to merged children', () => {
    it('stamps PrincipalEntityID and PrincipalRecordID onto transitive merged child Visitor rows when the canonical visitor is subsequently promoted or merged', async () => {
        const usersEntityId = '30000000-0000-4000-8000-000000000001';
        const visitors: Array<Record<string, unknown>> = [];
        const wrap = (initial: Record<string, unknown>): Record<string, unknown> => {
            const state = { ...initial };
            return new Proxy(
                {
                    LatestResult: { CompleteMessage: '' },
                    NewRecord: () => {
                        state.ID = crypto.randomUUID();
                    },
                    Save: async () => {
                        const idx = visitors.findIndex((r) => UUIDsEqual(String(r.ID), String(state.ID)));
                        if (idx >= 0) visitors[idx] = { ...state };
                        else visitors.push({ ...state });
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
            Entities: [new EntityInfo({ ID: usersEntityId, Name: 'MJ: Users', Status: 'Active', EntityFields: [] })],
            EntityByName: () => undefined,
            GetEntityObject: async <T>() => wrap({}) as T,
            RunView: async <T>(params: { ExtraFilter?: string }) => {
                const f = params.ExtraFilter ?? '';
                const matched = visitors.filter((r) => {
                    if (f.startsWith('VisitorKeyHash =')) return f.includes(String(r.VisitorKeyHash));
                    if (f.startsWith('ID =')) return f.includes(String(r.ID));
                    if (f.startsWith('MergedIntoVisitorID')) return Boolean(r.MergedIntoVisitorID) && f.includes(String(r.MergedIntoVisitorID));
                    if (f.startsWith('PrincipalEntityID =')) return f.includes(`'${String(r.PrincipalRecordID)}'`) && !r.MergedIntoVisitorID && !r.IsErased;
                    return false;
                });
                return {
                    Success: true,
                    Results: matched.map((r) => wrap(r)) as T[],
                    RowCount: matched.length,
                    TotalRowCount: matched.length,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                };
            },
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider;
        const user = new UserInfo(null, { ID: crypto.randomUUID(), Name: 'Sys', Email: 'sys@example.com', IsActive: true });

        // 1. Exact repro: merge anonymous mobile -> desktop, then PromoteVerifiedIdentity(desktop)
        const mobile = await CoreVisitorService.Instance.GetOrCreateVisitor({ RawVisitorKey: 'anon-mobile-first' }, user, provider);
        const desktop = await CoreVisitorService.Instance.GetOrCreateVisitor({ RawVisitorKey: 'anon-desktop-second' }, user, provider);
        const merged = await CoreVisitorService.Instance.MergeVisitorIdentity(
            { SourceVisitorID: mobile.Visitor.ID, TargetVisitorID: desktop.Visitor.ID },
            user,
            provider,
        );
        expect(merged.Success).toBe(true);

        // Simulate a deeper 2-hop descendant (kiosk -> mobile -> desktop) that was not flattened earlier
        const kiosk = await CoreVisitorService.Instance.GetOrCreateVisitor({ RawVisitorKey: 'anon-kiosk-deep' }, user, provider);
        const storedKioskRow = visitors.find((r) => UUIDsEqual(String(r.ID), kiosk.Visitor.ID));
        if (storedKioskRow) {
            storedKioskRow.MergedIntoVisitorID = mobile.Visitor.ID;
        }

        const principal = { EntityID: usersEntityId, RecordID: 'principal-after-anon-merge' };
        const promoted = await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            { VisitorID: desktop.Visitor.ID, Principal: principal, ResolutionSource: 'Form Submit' },
            user,
            provider,
        );
        expect(promoted.Success).toBe(true);

        const storedMobile = visitors.find((r) => UUIDsEqual(String(r.ID), mobile.Visitor.ID));
        const storedKiosk = visitors.find((r) => UUIDsEqual(String(r.ID), kiosk.Visitor.ID));
        expect(storedMobile?.PrincipalEntityID).toBe(usersEntityId);
        expect(storedMobile?.PrincipalRecordID).toBe('principal-after-anon-merge');
        expect(storedMobile?.IdentityConfidence).toBe('Verified');
        expect(storedMobile?.ResolutionSource).toBe('Form Submit');
        expect(storedMobile?.ResolvedAt).toBeTruthy();
        expect(storedKiosk?.MergedIntoVisitorID).toBe(desktop.Visitor.ID);
        expect(storedKiosk?.PrincipalEntityID).toBe(usersEntityId);
        expect(storedKiosk?.PrincipalRecordID).toBe('principal-after-anon-merge');

        // 2. Pre-existing anonymous child of canonicalTarget + multi-hop descendant of source both get stamped on MergeVisitorIdentity
        const tgtChild = await CoreVisitorService.Instance.GetOrCreateVisitor({ RawVisitorKey: 'tgt-child-anon' }, user, provider);
        const tgtRoot = await CoreVisitorService.Instance.GetOrCreateVisitor({ RawVisitorKey: 'tgt-root-anon' }, user, provider);
        await CoreVisitorService.Instance.MergeVisitorIdentity(
            { SourceVisitorID: tgtChild.Visitor.ID, TargetVisitorID: tgtRoot.Visitor.ID },
            user,
            provider,
        );
        const srcGrandchild = await CoreVisitorService.Instance.GetOrCreateVisitor({ RawVisitorKey: 'src-grandchild-anon' }, user, provider);
        const srcChild = await CoreVisitorService.Instance.GetOrCreateVisitor({ RawVisitorKey: 'src-child-anon' }, user, provider);
        const srcRoot = await CoreVisitorService.Instance.GetOrCreateVisitor({ RawVisitorKey: 'src-root-anon' }, user, provider);
        // Set up 2-hop chain srcGrandchild -> srcChild -> srcRoot
        const sgRow = visitors.find((r) => UUIDsEqual(String(r.ID), srcGrandchild.Visitor.ID));
        const scRow = visitors.find((r) => UUIDsEqual(String(r.ID), srcChild.Visitor.ID));
        if (sgRow) sgRow.MergedIntoVisitorID = srcChild.Visitor.ID;
        if (scRow) scRow.MergedIntoVisitorID = srcRoot.Visitor.ID;

        const mergeWithPrincipal = await CoreVisitorService.Instance.MergeVisitorIdentity(
            {
                SourceVisitorID: srcRoot.Visitor.ID,
                TargetVisitorID: tgtRoot.Visitor.ID,
                Principal: { EntityID: usersEntityId, RecordID: 'principal-on-merge' },
                IdentityConfidence: 'Verified',
                ResolutionSource: 'Login',
            },
            user,
            provider,
        );
        expect(mergeWithPrincipal.Success).toBe(true);
        for (const vid of [tgtChild.Visitor.ID, srcGrandchild.Visitor.ID, srcChild.Visitor.ID, srcRoot.Visitor.ID]) {
            const row = visitors.find((r) => UUIDsEqual(String(r.ID), vid));
            expect(row?.MergedIntoVisitorID).toBe(tgtRoot.Visitor.ID);
            expect(row?.PrincipalEntityID).toBe(usersEntityId);
            expect(row?.PrincipalRecordID).toBe('principal-on-merge');
            expect(row?.IdentityConfidence).toBe('Verified');
        }

        // 3. RecordSelfAssertedIdentity binding a Principal also stamps merged anonymous descendants
        const saChild = await CoreVisitorService.Instance.GetOrCreateVisitor({ RawVisitorKey: 'sa-child-anon' }, user, provider);
        const saRoot = await CoreVisitorService.Instance.GetOrCreateVisitor({ RawVisitorKey: 'sa-root-anon' }, user, provider);
        await CoreVisitorService.Instance.MergeVisitorIdentity(
            { SourceVisitorID: saChild.Visitor.ID, TargetVisitorID: saRoot.Visitor.ID },
            user,
            provider,
        );
        const saRes = await CoreVisitorService.Instance.RecordSelfAssertedIdentity(
            {
                VisitorID: saRoot.Visitor.ID,
                Principal: { EntityID: usersEntityId, RecordID: 'principal-self-asserted' },
                ResolutionSource: 'Form Submit',
            },
            user,
            provider,
        );
        expect(saRes).not.toBeNull();
        const storedSaChild = visitors.find((r) => UUIDsEqual(String(r.ID), saChild.Visitor.ID));
        expect(storedSaChild?.PrincipalEntityID).toBe(usersEntityId);
        expect(storedSaChild?.PrincipalRecordID).toBe('principal-self-asserted');
        expect(storedSaChild?.IdentityConfidence).toBe('Self Asserted');
    });

    it('guards PromoteVerifiedIdentity descendant propagation with WHERE IsErased = FALSE/0 and rolls back on concurrent descendant erasure', async () => {
        const usersEntityId = '30000000-0000-4000-8000-000000000001';
        const rootId = crypto.randomUUID();
        const childId = crypto.randomUUID();
        const visEntity = new EntityInfo({
            ID: crypto.randomUUID(),
            Name: 'MJ: Visitors',
            SchemaName: '__mj',
            BaseTable: 'Visitor',
            Status: 'Active',
            EntityFields: [{ ID: 'v-pk', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' }],
        });
        const rows = new Map<string, Record<string, unknown>>([
            [
                rootId,
                {
                    ID: rootId,
                    VisitorKeyHash: HashVisitorKey('adv2-sql-root'),
                    IdentityConfidence: 'Anonymous',
                    TrackingConsentState: 'Granted',
                    IsErased: false,
                    MergedIntoVisitorID: null,
                },
            ],
            [
                childId,
                {
                    ID: childId,
                    VisitorKeyHash: HashVisitorKey('adv2-sql-child'),
                    IdentityConfidence: 'Anonymous',
                    TrackingConsentState: 'Granted',
                    IsErased: false,
                    MergedIntoVisitorID: rootId,
                },
            ],
        ]);
        let rolledBack = false;
        const executedSqls: string[] = [];
        const wrap = (state: Record<string, unknown>): Record<string, unknown> =>
            new Proxy(
                { LatestResult: { CompleteMessage: '' }, Save: async () => true },
                {
                    get: (t, p: string) => (p in t ? (t as Record<string, unknown>)[p] : (state[p] ?? null)),
                    set: (_t, p: string, v: unknown) => {
                        state[p] = v;
                        return true;
                    },
                },
            );
        const pgProvider = {
            PlatformKey: 'postgresql',
            ConfigData: { MJCoreSchemaName: '__mj' },
            SupportsEntityTransactions: true,
            Entities: [visEntity],
            EntityByName: () => visEntity,
            QuoteIdentifier: (c: string) => `"${c}"`,
            QuoteSchemaAndView: (s: string, t: string) => `"${s}"."${t}"`,
            BuildParameterPlaceholder: (i: number) => `$${i + 1}`,
            BeginEntityTransaction: async (): Promise<EntityTransactionScope> => ({
                Commit: async () => undefined,
                Rollback: async () => {
                    rolledBack = true;
                },
            }),
            ExecuteSQL: async (sql: string, params?: unknown[]) => {
                executedSqls.push(sql);
                const targetId = params?.[params.length - 1];
                // Simulate concurrent erasure of the child row right before its UPDATE runs
                if (typeof targetId === 'string' && UUIDsEqual(targetId, childId)) {
                    return [{ UpdatedCount: 0 }];
                }
                return [{ UpdatedCount: 1 }];
            },
            RunView: async <T>(params: { ExtraFilter?: string }) => {
                const f = params.ExtraFilter ?? '';
                const matched = Array.from(rows.values()).filter((r) => {
                    if (f.startsWith('ID =')) return f.includes(String(r.ID));
                    if (f.startsWith('MergedIntoVisitorID')) return Boolean(r.MergedIntoVisitorID) && f.includes(String(r.MergedIntoVisitorID));
                    return false;
                });
                return {
                    Success: true,
                    Results: matched.map((r) => wrap({ ...r })) as T[],
                    RowCount: matched.length,
                    TotalRowCount: matched.length,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                };
            },
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider;
        const user = new UserInfo(null, { ID: crypto.randomUUID(), Name: 'Sys', Email: 'sys@example.com', IsActive: true });

        const promoted = await CoreVisitorService.Instance.PromoteVerifiedIdentity(
            {
                VisitorID: rootId,
                Principal: { EntityID: usersEntityId, RecordID: 'u-concurrent-erase' },
                ResolutionSource: 'Login',
            },
            user,
            pgProvider,
        );
        expect(promoted.Success).toBe(false);
        expect(promoted.Reason).toBe('visitor_erased');
        expect(rolledBack).toBe(true);
        expect(executedSqls.length).toBe(2);
        expect(executedSqls[1]).toContain('"IsErased" = FALSE');
        expect(executedSqls[1]).toContain('"MergedIntoVisitorID"');
    });
});

describe('TestRatchet: ADV-3 fail-closed ConsentCategories across conditional SQL predicates and MergeVisitorIdentity', () => {
    it('emits JSON-type-safe fail-closed ConsentCategories SQL predicates on both PostgreSQL and SQL Server and preserves non-boolean category denials during MergeVisitorIdentity', async () => {
        expect(
            EvaluateVisitorConsent({
                TrackingConsentState: 'Granted',
                JurisdictionCode: 'US',
                ConsentCategories: { enrichment: null as unknown as boolean },
            }).EnrichmentAllowed,
        ).toBe(false);

        const visId = crypto.randomUUID();
        const srcId = crypto.randomUUID();
        const rows = new Map<string, Record<string, unknown>>([
            [
                visId,
                {
                    ID: visId,
                    VisitorKeyHash: HashVisitorKey('adv3-target'),
                    IdentityConfidence: 'Anonymous',
                    TrackingConsentState: 'Granted',
                    Configuration: JSON.stringify({ ConsentCategories: { enrichment: true, analytics: true } }),
                    FirstSeenAt: new Date('2026-12-10T00:00:00Z'),
                    LastSeenAt: new Date('2026-12-10T00:00:00Z'),
                    IsErased: false,
                },
            ],
            [
                srcId,
                {
                    ID: srcId,
                    VisitorKeyHash: HashVisitorKey('adv3-source'),
                    IdentityConfidence: 'Anonymous',
                    TrackingConsentState: 'Granted',
                    Configuration: JSON.stringify({ ConsentCategories: { enrichment: null, analytics: 'true' } }),
                    FirstSeenAt: new Date('2026-12-11T00:00:00Z'),
                    LastSeenAt: new Date('2026-12-11T00:00:00Z'),
                    IsErased: false,
                },
            ],
        ]);
        const visEntity = new EntityInfo({
            ID: crypto.randomUUID(),
            Name: 'MJ: Visitors',
            SchemaName: '__mj',
            BaseTable: 'Visitor',
            Status: 'Active',
            EntityFields: [],
        });
        const user = new UserInfo(null, { ID: crypto.randomUUID(), Name: 'Sys', Email: 'sys@example.com', IsActive: true });
        const wrap = (state: Record<string, unknown>): Record<string, unknown> =>
            new Proxy(
                {
                    LatestResult: { CompleteMessage: '' },
                    Save: async () => {
                        rows.set(String(state.ID), { ...state });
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

        const pgExecutedSql: string[] = [];
        const pgProvider = {
            PlatformKey: 'postgresql',
            ConfigData: { MJCoreSchemaName: '__mj' },
            Entities: [visEntity],
            EntityByName: () => visEntity,
            QuoteIdentifier: (c: string) => `"${c}"`,
            QuoteSchemaAndView: (s: string, t: string) => `"${s}"."${t}"`,
            BuildParameterPlaceholder: (i: number) => `$${i + 1}`,
            ExecuteSQL: async (sql: string) => {
                pgExecutedSql.push(sql);
                return [{ UpdatedCount: 1 }];
            },
            RunView: async <T>(params: { ExtraFilter?: string }) => {
                const f = params.ExtraFilter ?? '';
                const matched = Array.from(rows.values()).filter((r) => f.includes(String(r.ID)));
                return {
                    Success: true,
                    Results: matched.map((r) => wrap({ ...r })) as T[],
                    RowCount: matched.length,
                    TotalRowCount: matched.length,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                };
            },
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider;

        await CoreVisitorService.Instance.RecordEnrichment(
            { VisitorID: visId, EnrichmentProfile: { Provider: 'Test' } },
            user,
            pgProvider,
        );
        await CoreVisitorService.Instance.ApplyTouchAttributionIfNotErased(
            visId,
            { CapturedAt: '2026-12-12T00:00:00Z', PageURL: '/pricing' },
            new Date('2026-12-12T00:00:00Z'),
            user,
            pgProvider,
        );
        expect(pgExecutedSql).toHaveLength(2);
        // PostgreSQL enrichment predicate
        expect(pgExecutedSql[0]).not.toContain(`COALESCE("Configuration"::jsonb->'ConsentCategories'->>'enrichment', 'true') = 'true'`);
        expect(pgExecutedSql[0]).toContain(`jsonb_typeof("Configuration"::jsonb) = 'object'`);
        expect(pgExecutedSql[0]).toContain(`jsonb_typeof("Configuration"::jsonb->'ConsentCategories') = 'object'`);
        expect(pgExecutedSql[0]).toContain(`'true'::jsonb`);
        expect(pgExecutedSql[0]).not.toContain('?');
        // PostgreSQL analytics touch predicate
        expect(pgExecutedSql[1]).not.toContain(`COALESCE("Configuration"::jsonb->'ConsentCategories'->>'analytics', 'true') = 'true'`);
        expect(pgExecutedSql[1]).toContain(`jsonb_typeof("Configuration"::jsonb) = 'object'`);
        expect(pgExecutedSql[1]).toContain(`'analytics'`);
        expect(pgExecutedSql[1]).toContain(`'true'::jsonb`);

        // SQL Server enrichment and analytics touch predicates
        const ssExecutedSql: string[] = [];
        const ssProvider = {
            PlatformKey: 'sqlserver',
            ConfigData: { MJCoreSchemaName: '__mj' },
            Entities: [visEntity],
            EntityByName: () => visEntity,
            QuoteIdentifier: (c: string) => `[${c}]`,
            QuoteSchemaAndView: (s: string, t: string) => `[${s}].[${t}]`,
            BuildParameterPlaceholder: (i: number) => `@p${i}`,
            ExecuteSQL: async (sql: string) => {
                ssExecutedSql.push(sql);
                return [{ UpdatedCount: 1 }];
            },
            RunView: pgProvider.RunView,
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider;

        await CoreVisitorService.Instance.RecordEnrichment(
            { VisitorID: visId, EnrichmentProfile: { Provider: 'Test' } },
            user,
            ssProvider,
        );
        await CoreVisitorService.Instance.ApplyTouchAttributionIfNotErased(
            visId,
            { CapturedAt: '2026-12-13T00:00:00Z', PageURL: '/demo' },
            new Date('2026-12-13T00:00:00Z'),
            user,
            ssProvider,
        );
        expect(ssExecutedSql).toHaveLength(2);
        for (const [idx, cat] of [
            [0, 'enrichment'],
            [1, 'analytics'],
        ] as const) {
            expect(ssExecutedSql[idx]).not.toContain(`COALESCE(JSON_VALUE([Configuration], '$.ConsentCategories.${cat}'), 'true') = 'true'`);
            expect(ssExecutedSql[idx]).toContain('ISJSON([Configuration]) = 1');
            expect(ssExecutedSql[idx]).toContain('OPENJSON([Configuration])');
            expect(ssExecutedSql[idx]).toContain('[type] NOT IN (0, 5)');
            expect(ssExecutedSql[idx]).toContain(`OPENJSON([Configuration], '$.ConsentCategories')`);
            expect(ssExecutedSql[idx]).toContain(`[key] = '${cat}' AND NOT ([type] = 3 AND [value] = 'true')`);
        }

        // MergeVisitorIdentity preserves non-boolean category denials (null / string "true") as strict boolean false
        const merged = await CoreVisitorService.Instance.MergeVisitorIdentity(
            { SourceVisitorID: srcId, TargetVisitorID: visId },
            user,
            pgProvider,
        );
        expect(merged.Success).toBe(true);
        const mergedCfg = JSON.parse(String(merged.CanonicalVisitor?.Configuration ?? '{}'));
        expect(mergedCfg.ConsentCategories?.enrichment).toBe(false);
        expect(mergedCfg.ConsentCategories?.analytics).toBe(false);
    });
});
