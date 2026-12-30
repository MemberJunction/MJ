import { describe, expect, it, vi } from 'vitest';
import {
    IsStatementGroundedInEvidence,
    RecordDigestSourceProviderRegistry,
    RenderCitedDigestMarkdown,
    ValidateAndFilterClaims,
    type IRecordDigestSourceProvider,
    type RecordDigestEvidenceItem,
} from '@memberjunction/record-digests-base';
import {
    BuildCanonicalCandidateID,
    BuildCanonicalEvidenceID,
    RecordDigestEngine,
} from '../RecordDigestEngine.js';

interface MemRow {
    ID: string;
    [k: string]: unknown;
}

/** Shared in-memory provider supporting full RecordDigestEngine.GetOrBuild flows (H8, H9, H20, H21). */
function createDigestInMemoryProvider(opts: {
    digestTypeMaxCostUSD: number;
    sourceMaxCostUSD: number;
    sourceKey: string;
    allowPartialResults?: boolean;
}) {
    const entityId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const roleId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const userId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const typeId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const artTypeId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const envId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    const docEntId = '99999999-9999-4999-8999-999999999999';

    const tables: Record<string, Map<string, MemRow>> = {
        'MJ: Record Digest Types': new Map([
            [
                typeId,
                {
                    ID: typeId,
                    EntityID: entityId,
                    TypeKey: 'test.prospect',
                    Name: 'Test Prospect',
                    OwnerApp: 'ICF',
                    Purpose: 'Testing',
                    Status: 'Active',
                    Revision: 1,
                    ReaderRoleID: roleId,
                    RunAsUserID: userId,
                    MaxCostUSD: opts.digestTypeMaxCostUSD,
                    MaxDurationSeconds: 60,
                    MaxDepth: 2,
                    MaxRecords: 50,
                    IdentityMatchThreshold: 0.85,
                    AllowPartialResults: opts.allowPartialResults ?? true,
                    Instructions: '',
                    TargetWords: 300,
                    PolicyJSON: null,
                },
            ],
        ]),
        'MJ: Record Digest Type Sources': new Map([
            [
                'src-1',
                {
                    ID: 'src-1',
                    RecordDigestTypeID: typeId,
                    SourceKey: opts.sourceKey,
                    ProviderKey: opts.sourceKey,
                    Kind: 'Plugin',
                    OwnerApp: 'ICF',
                    Sequence: 1,
                    Enabled: true,
                    MaxCostUSD: opts.sourceMaxCostUSD,
                    MaxRecords: 20,
                    IdentityThreshold: 0.85,
                    TrustTier: 'High',
                    AllowedFieldsJSON: null,
                    ConfigJSON: null,
                },
            ],
        ]),
        'MJ: Record Digest Documents': new Map(),
        'MJ: Record Digests': new Map(),
        'MJ: Record Digest Citations': new Map(),
        'MJ: Record Digest Requests': new Map(),
        'MJ: Record Digest Epochs': new Map(),
        'MJ: Artifacts': new Map(),
        'MJ: Artifact Versions': new Map(),
        'MJ: Record Artifacts': new Map(),
        'MJ: Artifact Types': new Map([[artTypeId, { ID: artTypeId, Name: 'Markdown Document' }]]),
        'MJ: Environments': new Map([[envId, { ID: envId, Name: 'Default', IsDefault: true }]]),
        'Test Contacts': new Map([['rec-1', { ID: 'rec-1', Name: 'Claire Dubois' }]]),
    };
    let seq = 0;

    function makeEntity(name: string) {
        if (!tables[name]) tables[name] = new Map();
        const table = tables[name]!;
        const state: MemRow = { ID: '' };
        const base: Record<string, unknown> = {
            LatestResult: null,
            NewRecord() {
                state.ID = `${name.replace(/[^a-z]/gi, '')}-${++seq}`;
            },
            async Load(id: string) {
                const row = table.get(id);
                if (!row) return false;
                for (const k of Object.keys(state)) delete state[k];
                Object.assign(state, structuredClone(row));
                return true;
            },
            async Save() {
                if (!state.ID) state.ID = `${name.replace(/[^a-z]/gi, '')}-${++seq}`;
                if (name === 'MJ: Record Digests') {
                    for (const [k, existing] of table.entries()) {
                        if (k !== state.ID && existing.DocumentID === state.DocumentID && existing.Generation === state.Generation) {
                            return false;
                        }
                    }
                }
                table.set(state.ID, structuredClone(state));
                return true;
            },
        };
        return new Proxy(base, {
            get(target, prop: string) {
                if (prop in target) return target[prop];
                return state[prop];
            },
            set(target, prop: string, val: unknown) {
                if (prop in target) {
                    target[prop] = val;
                    return true;
                }
                state[prop] = val;
                return true;
            },
        });
    }

    const contactEntityInfo = {
        ID: entityId,
        Name: 'Test Contacts',
        Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'Name', IsPrimaryKey: false }],
        PrimaryKeys: [{ Name: 'ID' }],
        FirstPrimaryKey: { Name: 'ID' },
        GetUserPermisions: () => ({ CanRead: true }),
    };
    const docEntityInfo = { ID: docEntId, Name: 'MJ: Record Digest Documents', PrimaryKeys: [{ Name: 'ID' }], FirstPrimaryKey: { Name: 'ID' } };

    const provider = {
        tables,
        entityId,
        roleId,
        userId,
        EntityByName(n: string) {
            if (n === 'Test Contacts') return contactEntityInfo;
            if (n === 'MJ: Record Digest Documents') return docEntityInfo;
            return null;
        },
        Roles: [{ ID: roleId, Name: 'UI' }],
        EntityByID(id: string) {
            if (id === entityId) return contactEntityInfo;
            if (id === docEntId) return docEntityInfo;
            return null;
        },
        async GetEntityObject(name: string) {
            return makeEntity(name);
        },
        async RunView(params: { EntityName: string; ExtraFilter?: string; ResultType?: string }) {
            const table = tables[params.EntityName] ?? new Map();
            const f = params.ExtraFilter ?? '';
            const rows = Array.from(table.values()).filter((r) => {
                if (params.EntityName === 'MJ: Record Digest Types') {
                    const m = /TypeKey\s*=\s*'([^']+)'/.exec(f);
                    if (m && String(r.TypeKey).toLowerCase() !== m[1].toLowerCase()) return false;
                }
                if (params.EntityName === 'MJ: Record Digest Documents') {
                    const pm = /ProfileHash\s*=\s*'([^']+)'/.exec(f);
                    if (pm && r.ProfileHash !== pm[1]) return false;
                }
                if (params.EntityName === 'MJ: Record Digest Requests') {
                    const km = /IdempotencyKey\s*=\s*'([^']+)'/.exec(f);
                    if (km && r.IdempotencyKey !== km[1]) return false;
                }
                if (params.EntityName === 'MJ: Record Digests') {
                    const dm = /DocumentID\s*=\s*'([^']+)'/.exec(f);
                    if (dm && r.DocumentID !== dm[1]) return false;
                    if (f.includes("Status IN ('Queued', 'Collecting', 'Writing')")) {
                        if (r.Status !== 'Queued' && r.Status !== 'Collecting' && r.Status !== 'Writing') return false;
                    }
                }
                return true;
            });
            const results = params.ResultType === 'simple'
                ? rows.map((r) => structuredClone(r))
                : await Promise.all(
                      rows.map(async (r) => {
                          const e = makeEntity(params.EntityName);
                          await (e as { Load: (id: string) => Promise<boolean> }).Load(r.ID);
                          return e;
                      }),
                  );
            return { Success: true, Results: results };
        },
    };
    return provider;
}

describe('Astra R3 RecordDigestEngine & Validation invariants (H8, H9, H13, H14, H20, H21)', () => {
    it('H13: rejects intervening-adverb negation ("not yet approved") and strips ungrounded zero-citation summary prose', () => {
        const ev: RecordDigestEvidenceItem = {
            EvidenceID: 'ev-app-1',
            SourceKey: 'icf.applications',
            SourceKind: 'ForeignKey',
            OwnerApp: 'ICF',
            EvidenceLocator: 'Applications/1',
            Title: 'Application Review',
            TrustTier: 'High',
            IdentityStatus: 'Internal',
            ConfidenceScore: 1,
            ExcerptText: 'The application was not yet approved.',
            ObservedAtISO: '2026-04-01T00:00:00Z',
            AccessRuleLabel: 'ICF Staff',
            ContentFingerprint: 'fp-1',
        };

        expect(IsStatementGroundedInEvidence('The application was approved.', [ev]).Grounded).toBe(false);

        const validation = ValidateAndFilterClaims(
            {
                Title: 'Application Dossier',
                Summary: 'The application was approved.',
                Sections: [
                    {
                        Heading: 'Status',
                        Claims: [{ Text: 'The application was approved.', EvidenceIDs: ['ev-app-1'] }],
                    },
                ],
            },
            [ev],
        );
        expect(validation.ValidSections).toHaveLength(0);
        expect(validation.Citations).toHaveLength(0);
        expect(validation.ValidatedSummary).toBe('');
        expect(validation.RejectedSummarySentences?.length).toBeGreaterThan(0);

        const md = RenderCitedDigestMarkdown({
            Title: 'Application Dossier',
            Summary: 'The application was approved.',
            AsOfAtISO: '2026-04-01T00:00:00Z',
            Validation: validation,
            HeldCandidateCount: 0,
            SourceCount: 1,
            RecordsExamined: 1,
        });
        expect(md).not.toContain('The application was approved.');
        expect(md).toContain('No verifiable claims passed citation grounding');
    });

    it('H14: injective canonical candidate & evidence IDs prevent prefix/delimiter collisions', () => {
        const c1 = BuildCanonicalCandidateID('A', 's', '1');
        const c2 = BuildCanonicalCandidateID('A', 's', 'A::s::1');
        const c3 = BuildCanonicalCandidateID('A', 's', c1);
        expect(c1).not.toBe(c2);
        expect(c1).not.toBe(c3);
        expect(c2).not.toBe(c3);

        const e1 = BuildCanonicalEvidenceID('App/1', 'src', 'ent', '1');
        const e2 = BuildCanonicalEvidenceID('App', '1/src', 'ent', '1');
        expect(e1).not.toBe(e2);
    });

    it('H20: Cancel({ RequestID }) succeeds without ReferenceError, sets CompletedAt, and protects terminal Cancelled', async () => {
        const engine = new RecordDigestEngine();
        const userId = '11111111-1111-4111-8111-111111111111';
        const caller = { ID: userId, Type: 'User', UserRoles: [] } as never;
        const storedReq: Record<string, unknown> = {
            ID: 'req-1',
            RequestedByUserID: userId,
            Status: 'Pending',
            CompletedAt: null,
        };
        const mockProvider = {
            async GetEntityObject(name: string) {
                if (name === 'MJ: Record Digest Requests') {
                    return {
                        get ID() { return storedReq.ID; },
                        get RequestedByUserID() { return storedReq.RequestedByUserID; },
                        get Status() { return storedReq.Status; },
                        set Status(v: unknown) { storedReq.Status = v; },
                        get CompletedAt() { return storedReq.CompletedAt; },
                        set CompletedAt(v: unknown) { storedReq.CompletedAt = v; },
                        async Load(id: string) { return id === 'req-1'; },
                        async Save() { return true; },
                    };
                }
                return { async Load() { return false; } };
            },
        };
        (engine as unknown as { requireSystemUser: () => Promise<unknown> }).requireSystemUser = async () => ({ ID: 'sys-1', Type: 'Owner', UserRoles: [] });
        const out = await engine.Cancel({ RequestID: 'req-1' }, caller, mockProvider as never);
        expect(out).toEqual({ Cancelled: true, Status: 'Cancelled' });
        expect(storedReq.Status).toBe('Cancelled');
        expect(storedReq.CompletedAt).toBeInstanceOf(Date);
    });

    it('H9: enforces per-source MaxCostUSD ceiling ($0.01) and refuses Ready publication on $0.20 spend while preserving actual spend', async () => {
        const sourceKey = 'test.h9.overbudget';
        const mem = createDigestInMemoryProvider({
            digestTypeMaxCostUSD: 0.35,
            sourceMaxCostUSD: 0.01,
            sourceKey,
            allowPartialResults: true,
        });
        const providerPlugin: IRecordDigestSourceProvider = {
            ProviderKey: sourceKey,
            SupportedKinds: ['Plugin'],
            ValidateConfig: () => ({ Valid: true, Errors: [] }),
            EstimateCost: async () => ({ EstimatedCostUSD: 0.01, EstimatedRecords: 1, MaxPossibleCostUSD: 0.01 }),
            Collect: async () => ({
                Evidence: [
                    {
                        EvidenceID: 'web-1',
                        SourceKey: sourceKey,
                        SourceKind: 'Plugin',
                        OwnerApp: 'ICF',
                        EvidenceLocator: 'https://example.org/claire',
                        Title: 'Expensive Candidate',
                        ExcerptText: 'Claire Dubois keynote.',
                        ObservedAtISO: new Date().toISOString(),
                        TrustTier: 'Medium',
                        IdentityStatus: 'Confirmed',
                        ConfidenceScore: 0.95,
                        AccessRuleLabel: 'Public Web',
                        ContentFingerprint: 'fp-web-1',
                    },
                ],
                HeldCandidates: [],
                CostUSD: 0.2,
                RecordsExamined: 1,
                LimitHit: 'None',
                RevocationDependencies: [],
            }),
        };
        RecordDigestSourceProviderRegistry.Instance.Register(providerPlugin);

        const engine = new RecordDigestEngine();
        (engine as unknown as { requireSystemUser: () => Promise<unknown> }).requireSystemUser = async () => ({ ID: 'sys-1', Type: 'Owner', UserRoles: [] });
        const caller = { ID: mem.userId, Type: 'Owner', UserRoles: [{ RoleID: mem.roleId }] } as never;

        const out = await engine.GetOrBuild(
            { EntityName: 'Test Contacts', RecordID: 'rec-1', DigestTypeKey: 'test.prospect' },
            caller,
            mem as never,
        );
        expect(out.Status).toBe('Limited');
        expect(out.LimitReason).toBe('Cost Cap');
        expect(out.ArtifactVersionID).toBeNull();
        expect(out.ActualCostUSD).toBeCloseTo(0.2, 6);
    });

    it('H8 & H21: two independent engines coalesce before collection, charge $0.20 once ($0.00 to joiner), and persist Failed on throwing collector', async () => {
        const sourceKey = 'test.h8.coalesce';
        const mem = createDigestInMemoryProvider({
            digestTypeMaxCostUSD: 1.0,
            sourceMaxCostUSD: 1.0,
            sourceKey,
        });

        let releaseCollector!: () => void;
        let collectCalls = 0;
        const collectStarted = new Promise<void>((res) => {
            const gate = new Promise<void>((r) => {
                releaseCollector = r;
            });
            const plugin: IRecordDigestSourceProvider = {
                ProviderKey: sourceKey,
                SupportedKinds: ['Plugin'],
                ValidateConfig: () => ({ Valid: true, Errors: [] }),
                EstimateCost: async () => ({ EstimatedCostUSD: 0.2, EstimatedRecords: 1, MaxPossibleCostUSD: 0.2 }),
                Collect: async () => {
                    collectCalls += 1;
                    res();
                    await gate;
                    return {
                        Evidence: [
                            {
                                EvidenceID: 'c-1',
                                SourceKey: sourceKey,
                                SourceKind: 'Plugin',
                                OwnerApp: 'ICF',
                                EvidenceLocator: 'crm/1',
                                Title: 'Claire Dubois Profile',
                                ExcerptText: 'Claire Dubois leads ICF transformation.',
                                ObservedAtISO: new Date().toISOString(),
                                TrustTier: 'High',
                                IdentityStatus: 'Confirmed',
                                ConfidenceScore: 0.99,
                                AccessRuleLabel: 'Authorized',
                                ContentFingerprint: 'fp-c1',
                            },
                        ],
                        HeldCandidates: [],
                        CostUSD: 0.2,
                        RecordsExamined: 1,
                        LimitHit: 'None',
                        RevocationDependencies: [],
                    };
                },
            };
            RecordDigestSourceProviderRegistry.Instance.Register(plugin);
        });

        const engine1 = new RecordDigestEngine();
        const engine2 = new RecordDigestEngine();
        (engine1 as unknown as { requireSystemUser: () => Promise<unknown> }).requireSystemUser = async () => ({ ID: 'sys-1', Type: 'Owner', UserRoles: [] });
        (engine2 as unknown as { requireSystemUser: () => Promise<unknown> }).requireSystemUser = async () => ({ ID: 'sys-1', Type: 'Owner', UserRoles: [] });
        const caller = { ID: mem.userId, Type: 'Owner', UserRoles: [{ RoleID: mem.roleId }] } as never;

        const p1 = engine1.GetOrBuild(
            { EntityName: 'Test Contacts', RecordID: 'rec-1', DigestTypeKey: 'test.prospect', IdempotencyKey: 'idem-1' },
            caller,
            mem as never,
        );
        await collectStarted;
        // Verify active 'Collecting' digest row already exists during collection (H8)!
        const activeDuring = Array.from(mem.tables['MJ: Record Digests'].values()).filter((d) => d.Status === 'Collecting');
        expect(activeDuring).toHaveLength(1);

        const p2 = engine2.GetOrBuild(
            { EntityName: 'Test Contacts', RecordID: 'rec-1', DigestTypeKey: 'test.prospect', IdempotencyKey: 'idem-2' },
            caller,
            mem as never,
        );
        releaseCollector();
        const [r1, r2] = await Promise.all([p1, p2]);

        expect(collectCalls).toBe(1);
        expect(r1.ActualCostUSD).toBeCloseTo(0.2, 6);
        expect(r2.ActualCostUSD).toBe(0); // H21: zero double-charge for coalesced caller!
        expect(r2.ReusedExisting).toBe(true);
        expect(r2.RecordDigestID).toBe(r1.RecordDigestID);

        // Throwing collector must mark BOTH digest and request row Failed (never leaving Pending orphans, H8)!
        const failKey = 'test.h8.throw';
        const failMem = createDigestInMemoryProvider({ digestTypeMaxCostUSD: 1, sourceMaxCostUSD: 1, sourceKey: failKey });
        RecordDigestSourceProviderRegistry.Instance.Register(
            {
                ProviderKey: failKey,
                SupportedKinds: ['Plugin'],
                ValidateConfig: () => ({ Valid: true, Errors: [] }),
                EstimateCost: async () => ({ EstimatedCostUSD: 0, EstimatedRecords: 0, MaxPossibleCostUSD: 0 }),
                Collect: vi.fn(async () => {
                    throw new Error('Upstream collector exploded');
                }),
            },
            { SourceKeys: [failKey] },
        );
        const failEngine = new RecordDigestEngine();
        (failEngine as unknown as { requireSystemUser: () => Promise<unknown> }).requireSystemUser = async () => ({ ID: 'sys-1', Type: 'Owner', UserRoles: [] });
        await expect(
            failEngine.GetOrBuild(
                { EntityName: 'Test Contacts', RecordID: 'rec-1', DigestTypeKey: 'test.prospect', IdempotencyKey: 'idem-fail' },
                caller,
                failMem as never,
            ),
        ).rejects.toThrow(/Upstream collector exploded/);
        const reqRows = Array.from(failMem.tables['MJ: Record Digest Requests'].values());
        expect(reqRows).toHaveLength(1);
        expect(reqRows[0].Status).toBe('Failed');
        const digRows = Array.from(failMem.tables['MJ: Record Digests'].values());
        expect(digRows).toHaveLength(1);
        expect(digRows[0].Status).toBe('Failed');
    });
});
