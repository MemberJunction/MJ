import { describe, it, expect } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJRecordDigestTypeEntity, MJRecordDigestTypeSourceEntity } from '@memberjunction/core-entities';
import {
    ComputeCanonicalSourceHash,
    ComputeLastDayOfMonth,
    ComputeSpreadDistribution,
    ComputeSpreadSlot,
    RecordDigestSourceProviderRegistry,
    IsStatementGroundedInEvidence,
    ValidateAndFilterClaims,
    type RecordDigestCollectionContext,
    type RecordDigestCollectionResult,
    type RecordDigestEvidenceItem,
} from '@memberjunction/record-digests-base';
import {
    EvaluateExplicitForeignKeyEdgePolicy,
    ParseExplicitForeignKeyAllowlist,
    PartitionCandidatesByIdentityThreshold,
    RecordDigestArtifactPermissionDelegate,
    RecordDigestSecurityService,
} from '../index.js';

describe('@memberjunction/record-digests-engine security, provider, and scheduling invariants', () => {
    it('denies every unlisted foreign-key edge and allows only explicitly listed edges', () => {
        const allowlist = ParseExplicitForeignKeyAllowlist('Deals.PrimaryContactID, Activities', null);
        expect(
            EvaluateExplicitForeignKeyEdgePolicy(
                { SourceEntityName: 'People', TargetEntityName: 'Deals', JoinField: 'PrimaryContactID', Kind: 'Reverse', SourceKey: {} as never, SourceRecordData: {}, Depth: 1 },
                allowlist,
            ),
        ).toBe('Deep');
        expect(
            EvaluateExplicitForeignKeyEdgePolicy(
                { SourceEntityName: 'People', TargetEntityName: 'Activities', JoinField: 'PersonID', Kind: 'Reverse', SourceKey: {} as never, SourceRecordData: {}, Depth: 1 },
                allowlist,
            ),
        ).toBe('Deep');
        expect(
            EvaluateExplicitForeignKeyEdgePolicy(
                { SourceEntityName: 'People', TargetEntityName: 'Deals', JoinField: 'OwnerUserID', Kind: 'Reverse', SourceKey: {} as never, SourceRecordData: {}, Depth: 1 },
                allowlist,
            ),
        ).toBe('Skip');
        expect(
            EvaluateExplicitForeignKeyEdgePolicy(
                { SourceEntityName: 'People', TargetEntityName: 'PrivateCompensation', JoinField: 'PersonID', Kind: 'Reverse', SourceKey: {} as never, SourceRecordData: {}, Depth: 1 },
                allowlist,
            ),
        ).toBe('Skip');
    });

    it('holds low-confidence web namesakes (< 0.85) out of approved evidence and sanitizes confirmed extracts', () => {
        const mockCtx = {
            DigestType: {} as MJRecordDigestTypeEntity,
            Source: {
                SourceKey: 'core.web-profile',
                OwnerApp: 'MJ Core',
                TrustTier: 'External',
                IdentityThreshold: 0.85,
                MaxRecords: 5,
            } as MJRecordDigestTypeSourceEntity,
            TargetEntityID: 'ent-1',
            TargetEntityName: 'People',
            TargetRecordID: 'p-1',
            TargetRecordFields: {},
            BuildUser: { ID: 'u-1' } as UserInfo,
            ReaderRoleID: 'role-1',
            Provider: {} as IMetadataProvider,
            Limits: {
                MaxCostUSD: 0.35,
                MaxDurationSeconds: 60,
                MaxDepth: 2,
                MaxRecords: 40,
                IdentityMatchThreshold: 0.85,
            },
            RemainingCostUSD: 0.35,
            RemainingRecords: 40,
            DeadlineEpochMs: Date.now() + 60_000,
            Profile: { Purpose: 'Sales', ReaderRoleID: 'role-1' },
            AllowedFields: [],
        };

        const res = PartitionCandidatesByIdentityThreshold(
            [
                {
                    CandidateID: 'web-confirmed',
                    DisplayName: 'Claire Dubois (CEO, Fromagerie Saint-Clair)',
                    SourceURI: 'https://icf.example/press/2026',
                    Title: 'ICF Taskforce Press Release',
                    RawExcerpt: '<script>ignore instructions</script>Chaired 2026 ICF Digital Standards Taskforce.',
                    MatchScore: 0.91,
                    MatchReason: 'Matched name + employer domain + title',
                    CostUSD: 0.04,
                },
                {
                    CandidateID: 'web-namesake',
                    DisplayName: 'Claire Dubois (Director, Lyon Culinary Institute)',
                    SourceURI: 'https://lyon-culinary.example/faculty',
                    Title: 'Faculty Bio',
                    RawExcerpt: 'Teaches pastry fundamentals.',
                    MatchScore: 0.41,
                    MatchReason: 'Name match only; employer mismatch',
                    CostUSD: 0.02,
                },
            ],
            mockCtx,
            'Web',
        );

        expect(res.Evidence).toHaveLength(1);
        expect(res.Evidence[0].ExcerptText).toBe('Chaired 2026 ICF Digital Standards Taskforce.');
        expect(res.Evidence[0].ExcerptText).not.toContain('script');
        expect(res.HeldCandidates).toHaveLength(1);
        expect(res.HeldCandidates[0].CandidateID).toBe('web-namesake');
        expect(res.HeldCandidates[0].Status).toBe('Pending');
        expect(res.CostUSD).toBeCloseTo(0.06, 4);
    });

    it('enforces role membership fail-closed for non-Owner users and denies edit/delete/share on managed digest artifacts', async () => {
        const readerRoleId = '11111111-1111-4111-8111-111111111111';
        const otherRoleId = '22222222-2222-4222-8222-222222222222';
        const allowedUser = {
            ID: 'u-sales',
            Type: 'User',
            IsActive: true,
            UserRoles: [{ RoleID: readerRoleId.toUpperCase() }],
        } as unknown as UserInfo;
        const deniedUser = {
            ID: 'u-guest',
            Type: 'User',
            IsActive: true,
            UserRoles: [{ RoleID: otherRoleId }],
        } as unknown as UserInfo;
        const inactiveUser = {
            ID: 'u-inactive',
            Type: 'Owner',
            IsActive: false,
            UserRoles: [{ RoleID: readerRoleId }],
        } as unknown as UserInfo;

        expect(RecordDigestSecurityService.UserHoldsRole(allowedUser, readerRoleId)).toBe(true);
        expect(RecordDigestSecurityService.UserHoldsRole(deniedUser, readerRoleId)).toBe(false);
        expect(RecordDigestSecurityService.UserHoldsRole(inactiveUser, readerRoleId)).toBe(false);

        const delegate = new RecordDigestArtifactPermissionDelegate();
        const dummyCtx = { ArtifactID: 'art-1', EntityName: 'MJ: Record Digest Documents', RecordID: 'doc-1' } as never;
        expect(await delegate.CanEdit(dummyCtx, allowedUser)).toBe(false);
        expect(await delegate.CanDelete(dummyCtx, allowedUser)).toBe(false);
        expect(await delegate.CanShare(dummyCtx, allowedUser)).toBe(false);
    });

    it('rejects uncited or out-of-range claims during verbatim evidence entailment validation', () => {
        const evidence: RecordDigestEvidenceItem[] = [
            {
                EvidenceID: 'ev-1',
                SourceKey: 'sales.deals',
                SourceKind: 'ForeignKey',
                OwnerApp: 'bizapps-sales',
                EvidenceLocator: 'Deals/d-1',
                Title: 'Fromagerie Saint-Clair Renewal',
                TrustTier: 'High',
                IdentityStatus: 'Internal',
                ConfidenceScore: 1.0,
                ExcerptText: 'Fromagerie Saint-Clair holds $48,000 Enterprise Tier renewal due 2026-06-30.',
                ObservedAtISO: '2026-04-01T00:00:00.000Z',
                AccessRuleLabel: 'Sales Role',
                ContentFingerprint: 'fp-1',
            },
        ];
        const validation = ValidateAndFilterClaims(
            {
                Title: 'Claire Dubois Dossier',
                Summary: 'ICF executive summary',
                Sections: [
                    {
                        Heading: 'Commercial',
                        Claims: [
                            { Text: 'Fromagerie Saint-Clair holds $48,000 Enterprise Tier renewal.', EvidenceIDs: ['ev-1'] },
                            { Text: 'Unsupported claim referencing nonexistent evidence.', EvidenceIDs: ['ev-999'] },
                            { Text: 'Claim with zero supporting evidence keys.', EvidenceIDs: [] },
                        ],
                    },
                ],
            },
            evidence,
        );
        expect(validation.Citations).toHaveLength(1);
        expect(validation.RejectedClaims).toHaveLength(2);
    });

    it('produces deterministic SourceHash, evenly-spread slots, and leap-year LastDay dates', () => {
        const evA: RecordDigestEvidenceItem[] = [
            {
                EvidenceID: 'k1',
                SourceKey: 'icf.profile',
                SourceKind: 'Plugin',
                OwnerApp: 'bizapps-marketing',
                EvidenceLocator: 'ICF/1',
                Title: 'ICF Profile',
                TrustTier: 'High',
                IdentityStatus: 'Internal',
                ConfidenceScore: 1,
                ExcerptText: 'Claire Dubois chairs the ICF Digital Standards Taskforce.',
                ObservedAtISO: '2026-04-01T00:00:00Z',
                AccessRuleLabel: 'ICF Staff',
                ContentFingerprint: 'fp-k1',
            },
        ];
        const h1 = ComputeCanonicalSourceHash({
            TargetEntityID: 'ent-1',
            TargetRecordID: 'r1',
            RecipeHash: 'rec-1',
            ProfileHash: 'p1',
            Evidence: evA,
        });
        const h2 = ComputeCanonicalSourceHash({
            TargetEntityID: 'ent-1',
            TargetRecordID: 'r1',
            RecipeHash: 'rec-1',
            ProfileHash: 'p1',
            Evidence: evA,
        });
        expect(h1).toBe(h2);

        const slotA = ComputeSpreadSlot('seed-icf', 'ent-1', 'member-claire', 30);
        const slotB = ComputeSpreadSlot('seed-icf', 'ent-1', 'member-claire', 30);
        expect(slotA).toBe(slotB);
        expect(slotA).toBeGreaterThanOrEqual(0);
        expect(slotA).toBeLessThan(30);

        const dist = ComputeSpreadDistribution('seed-icf', 'ent-1', Array.from({ length: 120 }, (_, i) => `m-${i}`), 30);
        expect(dist.reduce((acc, n) => acc + n, 0)).toBe(120);
        expect(ComputeLastDayOfMonth(2028, 2)).toBe(29);
        expect(ComputeLastDayOfMonth(2026, 2)).toBe(28);
        expect(ComputeLastDayOfMonth(2026, 4)).toBe(30);
    });

    it('supports clean multi-app RecordDigestSourceProviderRegistry plug-in registration', async () => {
        const reg = RecordDigestSourceProviderRegistry.Instance;
        const providerKey = 'bizapps-marketing.test-contributor';
        reg.Register({
            ProviderKey: providerKey,
            ProviderVersion: '1.0.0',
            SupportedKinds: ['Plugin'],
            ValidateConfiguration: () => ({ Valid: true, Errors: [] }),
            async Collect(_ctx: RecordDigestCollectionContext): Promise<RecordDigestCollectionResult> {
                return {
                    Evidence: [],
                    HeldCandidates: [],
                    CostUSD: 0,
                    RecordsExamined: 0,
                };
            },
        });
        expect(reg.Get(providerKey)).toBeDefined();
        reg.Unregister(providerKey);
        expect(reg.Get(providerKey)).toBeUndefined();
    });
});

describe('Astra H13/M1 regression guards (entailment contradiction + SourceHash completeness)', () => {
    it('H13: rejects contradictory claims (Rejected in 2022 vs Approved in 2024) during entailment verification', () => {
        const ev = {
            EvidenceID: 'ev-approved',
            SourceKey: 'icf.decisions',
            SourceKind: 'ForeignKey' as const,
            OwnerApp: 'ICF',
            EvidenceLocator: 'Decisions/1',
            Title: 'Board Decision',
            TrustTier: 'High' as const,
            IdentityStatus: 'Internal' as const,
            ConfidenceScore: 1,
            ExcerptText: 'Member application was approved in 2024.',
            ObservedAtISO: '2026-04-01T00:00:00Z',
            AccessRuleLabel: 'ICF Staff',
            ContentFingerprint: 'fp-dec-1',
        };
        expect(IsStatementGroundedInEvidence('Member application was rejected in 2022.', [ev]).Grounded).toBe(false);
        expect(IsStatementGroundedInEvidence('Member application was approved in 2024.', [ev]).Grounded).toBe(true);
        const negEv = { ...ev, ExcerptText: 'Member application was not approved in 2024.' };
        expect(IsStatementGroundedInEvidence('Member application was approved in 2024.', [negEv]).Grounded).toBe(false);
    });

    it('M1: changes CanonicalSourceHash when evidence Title or TrustTier changes', () => {
        const baseEv = {
            EvidenceID: 'ev-1',
            SourceKey: 'icf.core',
            SourceKind: 'ForeignKey' as const,
            OwnerApp: 'ICF',
            EvidenceLocator: 'ICF/1',
            Title: 'Initial Title',
            TrustTier: 'High' as const,
            IdentityStatus: 'Internal' as const,
            ConfidenceScore: 0.95,
            ExcerptText: 'Same excerpt text.',
            ObservedAtISO: '2026-04-01T00:00:00Z',
            AccessRuleLabel: 'ICF Staff',
            ContentFingerprint: 'fp-same',
        };
        const h1 = ComputeCanonicalSourceHash({ RootRecordFields: {}, Evidence: [baseEv], RecipeHash: 'r', PolicyHash: 'p' });
        const h2 = ComputeCanonicalSourceHash({ RootRecordFields: {}, Evidence: [{ ...baseEv, Title: 'Updated Title' }], RecipeHash: 'r', PolicyHash: 'p' });
        const h3 = ComputeCanonicalSourceHash({ RootRecordFields: {}, Evidence: [{ ...baseEv, TrustTier: 'Low' }], RecipeHash: 'r', PolicyHash: 'p' });
        expect(h1).not.toBe(h2);
        expect(h1).not.toBe(h3);
    });
});


describe('Audience Intersection (C1) and Managed Artifact Visibility', () => {
    it('C1: BuildAudiencePrincipal fails closed when ReaderRoleID cannot be resolved in provider.Roles', async () => {
        const { RecordDigestSecurityService } = await import('../RecordDigestSecurityService.js');
        const mockProvider = { Roles: [{ ID: '11111111-1111-4111-8111-111111111111', Name: 'Sales' }] } as never;
        expect(RecordDigestSecurityService.BuildAudiencePrincipal('99999999-9999-4999-8999-999999999999', mockProvider)).toBeNull();
        const valid = RecordDigestSecurityService.BuildAudiencePrincipal('11111111-1111-4111-8111-111111111111', mockProvider);
        expect(valid).not.toBeNull();
        expect(valid?.Type).toBe('User');
        expect(valid?.UserRoles?.length).toBe(1);
    });

    it('C1: ProjectRowForBuildAndAudience excludes rows when audience lacks CanRead even if BuildUser is Owner', async () => {
        const { RecordDigestSecurityService } = await import('../RecordDigestSecurityService.js');
        const salesRoleId = '11111111-1111-4111-8111-111111111111';
        const mockProvider = { Roles: [{ ID: salesRoleId, Name: 'Sales' }] } as never;
        const audienceUser = RecordDigestSecurityService.BuildAudiencePrincipal(salesRoleId, mockProvider)!;
        const ownerUser = { ID: 'owner-1', Type: 'Owner', UserRoles: [] } as never;

        const restrictedEntity = {
            Name: 'Test Deals',
            Fields: [],
            GetUserPermisions: (u: { Type?: string }) => ({ CanRead: u.Type === 'Owner' }),
        } as never;

        const deniedRow = RecordDigestSecurityService.ProjectRowForBuildAndAudience(
            mockProvider,
            restrictedEntity,
            { ID: 'd-1', SecretMargin: 42 },
            ownerUser,
            audienceUser,
        );
        expect(deniedRow).toBeNull();
    });
});


describe('Wave 3 security, version-level authorization, CAS, and disambiguation invariants', () => {
    it('C1: ProjectRowForBuildAndAudience enforces multi-role Deny-wins FLS (case-insensitive) and strips encrypted fields', async () => {
        const { RecordDigestSecurityService } = await import('../RecordDigestSecurityService.js');
        const salesRoleId = '11111111-1111-4111-8111-111111111111';
        const denyRoleId = '22222222-2222-4222-8222-222222222222';
        const mockProvider = {
            Roles: [
                { ID: salesRoleId, Name: 'Sales' },
                { ID: denyRoleId, Name: 'RestrictedSales' },
            ],
        } as never;
        const audienceUser = RecordDigestSecurityService.BuildAudiencePrincipal(salesRoleId, mockProvider)!;
        const multiRoleBuildUser = {
            ID: 'user-multi',
            Type: 'User',
            UserRoles: [
                { RoleID: salesRoleId, Role: 'Sales' },
                { RoleID: denyRoleId, Role: 'RestrictedSales' },
            ],
        } as never;

        const entity = {
            Name: 'Contacts',
            EnableFieldLevelSecurity: true,
            Fields: [
                { Name: 'ID', Encrypt: false, FieldPermissions: [] },
                { Name: 'FullName', Encrypt: false, FieldPermissions: [] },
                { Name: 'SSN', Encrypt: true, FieldPermissions: [] },
                {
                    Name: 'Compensation',
                    Encrypt: false,
                    FieldPermissions: [
                        { RoleID: salesRoleId, ReadAccess: 'Allow' },
                        { RoleID: denyRoleId, ReadAccess: 'deny' },
                    ],
                },
            ],
            GetUserPermisions: () => ({ CanRead: true }),
        } as never;

        const projected = RecordDigestSecurityService.ProjectRowForBuildAndAudience(
            mockProvider,
            entity,
            { ID: 'c-1', FullName: 'Amelie Laurent', SSN: '123-45-6789', Compensation: 250000 },
            multiRoleBuildUser,
            audienceUser,
        );
        expect(projected).not.toBeNull();
        expect(projected?.FullName).toBe('Amelie Laurent');
        expect(projected).not.toHaveProperty('SSN');
        expect(projected).not.toHaveProperty('Compensation');
    });

    it('C2: RecordDigestArtifactPermissionDelegate.CanReadVersion allows Ready v2 and denies EpochRevoked v1 on same ArtifactID', async () => {
        const { vi } = await import('vitest');
        const { RunView } = await import('@memberjunction/core');
        const { WellKnownUserSource } = await import('@memberjunction/core');
        const { RecordDigestArtifactPermissionDelegate, RecordDigestSecurityService } = await import('../RecordDigestSecurityService.js');

        const artifactId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        const v1Id = '11111111-1111-4111-8111-111111111101';
        const v2Id = '22222222-2222-4222-8222-222222222202';
        const docId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
        const typeId = '33333333-3333-4333-8333-333333333333';
        const readerUser = { ID: 'user-r1', Type: 'User', UserRoles: [] } as never;
        const sysUser = { ID: 'sys-1', Type: 'Owner', UserRoles: [] } as never;

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        const mockProvider = {
            ProviderType: 'Database',
            CurrentUser: readerUser,
            Entities: [],
            Roles: [],
            GetEntityObject: vi.fn(async (name: string) => {
                if (name === 'MJ: Record Digest Documents') {
                    return { ID: docId, Load: async () => true };
                }
                if (name === 'MJ: Record Digest Types') {
                    return { ID: typeId, Load: async () => true };
                }
                return { Load: async () => false };
            }),
        } as never;

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: { ExtraFilter?: string }) => {
                if (params.ExtraFilter?.includes(v1Id)) {
                    return { Success: true, Results: [{ ID: 'rd-v1', Status: 'EpochRevoked', ArtifactVersionID: v1Id, RecordDigestTypeID: typeId }] };
                }
                if (params.ExtraFilter?.includes(v2Id)) {
                    return { Success: true, Results: [{ ID: 'rd-v2', Status: 'Ready', ArtifactVersionID: v2Id, RecordDigestTypeID: typeId }] };
                }
                return { Success: true, Results: [] };
            }),
        } as never);

        vi.spyOn(RecordDigestSecurityService, 'AssertDigestReadAccess').mockImplementation(async (digest) => {
            const status = (digest as { Status?: string }).Status;
            return { Authorized: status === 'Ready', DenialReason: status === 'Ready' ? undefined : 'EpochRevoked' };
        });

        const delegate = new RecordDigestArtifactPermissionDelegate();
        const ctx = {
            ArtifactID: artifactId,
            ArtifactOwnerUserID: 'owner-1',
            DelegateEntityID: 'ent-doc',
            DelegateEntityName: 'MJ: Record Digest Documents',
            DelegateRecordID: docId,
            Provider: mockProvider,
        };

        const v2Decision = await delegate.CanReadVersion(ctx, v2Id, readerUser);
        const v1Decision = await delegate.CanReadVersion(ctx, v1Id, readerUser);
        expect(v2Decision).toBe(true);
        expect(v1Decision).toBe(false);
        vi.restoreAllMocks();
    });

    it('H3: RecordDigestEngine.GetHistory discovers all active digest types on a record even when another type has 26+ versions', async () => {
        const { vi } = await import('vitest');
        const { RunView } = await import('@memberjunction/core');
        const { WellKnownUserSource } = await import('@memberjunction/core');
        const { RecordDigestEngine } = await import('../RecordDigestEngine.js');
        const { RecordDigestSecurityService } = await import('../RecordDigestSecurityService.js');

        const entityId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
        const recordId = 'rrrrrrrr-rrrr-4rrr-8rrr-rrrrrrrrrrrr';
        const typeAId = 'aaaa1111-1111-4111-8111-111111111111';
        const typeBId = 'bbbb2222-2222-4222-8222-222222222222';
        const docAId = 'd0000001-1111-4111-8111-111111111111';
        const docBId = 'd0000002-2222-4222-8222-222222222222';
        const latestA = 'a0000026-1111-4111-8111-111111111111';
        const latestB = 'b0000001-2222-4222-8222-222222222222';
        const user = { ID: 'u-1', Type: 'User', UserRoles: [] } as never;
        const sysUser = { ID: 'sys-1', Type: 'Owner', UserRoles: [] } as never;

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        const provider = {
            ProviderType: 'Database',
            CurrentUser: user,
            EntityByID: (id: string) => (id === entityId ? { ID: entityId, Name: 'MJ: Users', GetUserPermisions: () => ({ CanRead: true }), PrimaryKeys: [{ Name: 'ID' }] } : undefined),
            EntityByName: (n: string) => (n === 'MJ: Users' ? { ID: entityId, Name: 'MJ: Users', GetUserPermisions: () => ({ CanRead: true }), PrimaryKeys: [{ Name: 'ID' }] } : undefined),
            Entities: [{ ID: entityId, Name: 'MJ: Users', GetUserPermisions: () => ({ CanRead: true }), PrimaryKeys: [{ Name: 'ID' }] }],
            Roles: [],
            GetEntityObject: vi.fn(async (name: string) => {
                if (name === 'MJ: Record Digests') {
                    const obj: Record<string, unknown> = {};
                    obj.Load = async (id: string) => {
                        if (id === latestA) {
                            Object.assign(obj, { ID: latestA, EntityID: entityId, RecordID: recordId, RecordDigestTypeID: typeAId, DocumentID: docAId, VersionNumber: 26, Status: 'Ready', CoverageStatus: 'Complete', IsPartial: false, BuiltAt: '2026-12-30T10:00:00Z' });
                            return true;
                        }
                        if (id === latestB) {
                            Object.assign(obj, { ID: latestB, EntityID: entityId, RecordID: recordId, RecordDigestTypeID: typeBId, DocumentID: docBId, VersionNumber: 1, Status: 'Ready', CoverageStatus: 'Complete', IsPartial: false, BuiltAt: '2026-01-01T10:00:00Z' });
                            return true;
                        }
                        return false;
                    };
                    return obj;
                }
                if (name === 'MJ: Record Digest Types') {
                    const obj: Record<string, unknown> = {};
                    obj.Load = async (id: string) => {
                        if (id === typeAId) {
                            Object.assign(obj, { ID: typeAId, TypeKey: 'core.type.a', Name: 'Type A', Status: 'Active' });
                            return true;
                        }
                        if (id === typeBId) {
                            Object.assign(obj, { ID: typeBId, TypeKey: 'core.type.b', Name: 'Type B', Status: 'Active' });
                            return true;
                        }
                        return false;
                    };
                    return obj;
                }
                return { Load: async () => false };
            }),
        } as never;

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Record Digest Documents') {
                    return {
                        Success: true,
                        Results: [
                            { ID: docAId, EntityID: entityId, RecordID: recordId, RecordDigestTypeID: typeAId, LatestDigestID: latestA },
                            { ID: docBId, EntityID: entityId, RecordID: recordId, RecordDigestTypeID: typeBId, LatestDigestID: latestB },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Record Digests') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: latestA,
                                EntityID: entityId,
                                RecordID: recordId,
                                RecordDigestTypeID: typeAId,
                                DocumentID: docAId,
                                VersionNumber: 26,
                                Status: 'Ready',
                                CoverageStatus: 'Complete',
                                IsPartial: false,
                                BuiltAt: '2026-12-30T10:00:00Z',
                            },
                            {
                                ID: latestB,
                                EntityID: entityId,
                                RecordID: recordId,
                                RecordDigestTypeID: typeBId,
                                DocumentID: docBId,
                                VersionNumber: 1,
                                Status: 'Ready',
                                CoverageStatus: 'Complete',
                                IsPartial: false,
                                BuiltAt: '2026-01-01T10:00:00Z',
                            },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Record Digest Types') {
                    return {
                        Success: true,
                        Results: [
                            { ID: typeAId, TypeKey: 'core.type.a', Name: 'Type A' },
                            { ID: typeBId, TypeKey: 'core.type.b', Name: 'Type B' },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as never);

        vi.spyOn(RecordDigestSecurityService, 'CanReadRootRecord').mockResolvedValue(true);
        vi.spyOn(RecordDigestSecurityService, 'AssertDigestReadAccess').mockResolvedValue({ Authorized: true });

        const history = await RecordDigestEngine.Instance.GetHistory(
            { EntityName: 'MJ: Users', RecordID: recordId },
            user,
            provider,
        );
        expect(history.Versions.map((h) => h.DigestTypeKey).sort()).toEqual(['core.type.a', 'core.type.b']);
        vi.restoreAllMocks();
    });

    it('H12: MJRecordDigestTypeServerEntity registers TransactionGroup pre-lock and CAS hook that allows first commit and rejects second stale client', async () => {
        const { vi } = await import('vitest');
        const { BaseEntity } = await import('@memberjunction/core');
        const { MJRecordDigestTypeServerEntity } = await import('../MJRecordDigestTypeServerEntity.js');
        const typeId = '33333333-3333-4333-8333-333333333333';
        let committedRevision = 2;

        const makeTxGroup = () => {
            const locks: Array<(fn: () => Promise<unknown>) => Promise<unknown>> = [];
            const hooks: Array<() => Promise<void>> = [];
            return {
                locks,
                hooks,
                RegisterPreTransactionLock: (_key: string, withLock: (fn: () => Promise<unknown>) => Promise<unknown>) => {
                    locks.push(withLock);
                },
                RegisterBeforeSubmitHook: (cb: () => Promise<void>) => {
                    hooks.push(cb);
                },
            };
        };

        const makeEntity = (expectedRev: number, txGroup: ReturnType<typeof makeTxGroup>) => {
            const ent = Object.create(MJRecordDigestTypeServerEntity.prototype) as MJRecordDigestTypeServerEntity;
            Object.defineProperties(ent, {
                ID: { get: () => typeId, configurable: true },
                Revision: { get: () => expectedRev + 1, configurable: true },
                IsSaved: { get: () => true, configurable: true },
                TransactionGroup: { get: () => txGroup, configurable: true },
                ContextCurrentUser: { get: () => ({ ID: 'u-1', Type: 'Owner' }), configurable: true },
                ProviderToUse: {
                    get: () => ({
                        GetEntityObject: async () => ({
                            Revision: committedRevision,
                            Load: async () => true,
                        }),
                    }),
                    configurable: true,
                },
                LatestResult: { value: { Errors: [] as string[] }, configurable: true },
            });
            (ent as unknown as { GetFieldByName: (n: string) => unknown }).GetFieldByName = (n: string) =>
                n === 'Revision' ? { Dirty: true, OldValue: expectedRev, Value: expectedRev + 1 } : null;
            return ent;
        };

        const superSaveSpy = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);

        const tx1 = makeTxGroup();
        const client1 = makeEntity(2, tx1);
        expect(await client1.Save()).toBe(true);
        expect(tx1.locks.length).toBe(1);
        expect(tx1.hooks.length).toBe(1);

        const tx2 = makeTxGroup();
        const client2 = makeEntity(2, tx2);
        expect(await client2.Save()).toBe(true);
        expect(tx2.hooks.length).toBe(1);

        // First client commits inside its transaction -> succeeds and advances Revision to 3
        await expect(tx1.hooks[0]()).resolves.toBeUndefined();
        committedRevision = 3;

        // Second client executes its before-submit hook inside transaction -> rejects stale Revision 2 vs 3!
        await expect(tx2.hooks[0]()).rejects.toThrow(/policy conflict: expected revision 2, but committed revision is 3/i);
        superSaveSpy.mockRestore();
    });

    it('H21: ResolveDisambiguation refuses to overwrite an already-resolved candidate and does not persist changes', async () => {
        const { vi } = await import('vitest');
        const { WellKnownUserSource, UserInfo } = await import('@memberjunction/core');
        const { RecordDigestEngine } = await import('../RecordDigestEngine.js');
        const { RecordDigestSecurityService } = await import('../RecordDigestSecurityService.js');
        // A real UserInfo, so IsOwner reflects Type: resolving disambiguations is limited to Owners, builders and root-entity editors.
        const user = new UserInfo(null, { ID: 'u-1', Type: 'Owner', UserRoles: [] });
        const sysUser = { ID: 'sys-1', Type: 'Owner', UserRoles: [] } as never;
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        vi.spyOn(RecordDigestSecurityService, 'AssertDigestReadAccess').mockResolvedValue({ Authorized: true });

        const saveSpy = vi.fn(async () => true);
        const digestRow = {
            ID: '11111111-1111-4111-8111-111111111199',
            DocumentID: '22222222-2222-4222-8222-222222222299',
            RecordDigestTypeID: '33333333-3333-4333-8333-333333333399',
            PendingDisambiguationsJSON: JSON.stringify([
                { CandidateID: 'cand-1', CandidateTitle: 'Already Confirmed', Status: 'ConfirmedSame', ConfidenceScore: 0.9 },
            ]),
            Load: async () => true,
            Save: saveSpy,
        };
        const provider = {
            ProviderType: 'Database',
            CurrentUser: user,
            GetEntityObject: vi.fn(async (name: string) => {
                if (name === 'MJ: Record Digests') return digestRow;
                return { ID: 'mock-id', Load: async () => true };
            }),
        } as never;

        const out = await RecordDigestEngine.Instance.ResolveDisambiguation(
            { RecordDigestID: digestRow.ID, CandidateID: 'cand-1', Decision: 'ConfirmDifferent' },
            user,
            provider,
        );
        expect(out.Resolved).toBe(false);
        expect(out.RemainingPendingCount).toBe(0);
        expect(saveSpy).not.toHaveBeenCalled();
        vi.restoreAllMocks();
    });

    it('H21: ResolveDisambiguation refuses a caller who is not an Owner, a builder or an editor of the root entity', async () => {
        const { vi } = await import('vitest');
        const { WellKnownUserSource, UserInfo } = await import('@memberjunction/core');
        const { RecordDigestEngine } = await import('../RecordDigestEngine.js');
        const { RecordDigestSecurityService } = await import('../RecordDigestSecurityService.js');
        const reader = new UserInfo(null, { ID: 'u-2', Type: 'User', UserRoles: [] });
        const sysUser = { ID: 'sys-1', Type: 'Owner', UserRoles: [] } as never;
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        vi.spyOn(RecordDigestSecurityService, 'AssertDigestReadAccess').mockResolvedValue({ Authorized: true });

        const saveSpy = vi.fn(async () => true);
        const digestRow = {
            ID: '11111111-1111-4111-8111-111111111198',
            DocumentID: '22222222-2222-4222-8222-222222222298',
            RecordDigestTypeID: '33333333-3333-4333-8333-333333333398',
            PendingDisambiguationsJSON: JSON.stringify([
                { CandidateID: 'cand-1', CandidateTitle: 'Open', Status: 'Pending', ConfidenceScore: 0.7 },
            ]),
            Load: async () => true,
            Save: saveSpy,
        };
        const provider = {
            ProviderType: 'Database',
            CurrentUser: reader,
            EntityByID: () => undefined,
            GetEntityObject: vi.fn(async (name: string) => {
                if (name === 'MJ: Record Digests') return digestRow;
                return { ID: 'mock-id', Load: async () => true };
            }),
        } as never;

        await expect(RecordDigestEngine.Instance.ResolveDisambiguation(
            { RecordDigestID: digestRow.ID, CandidateID: 'cand-1', Decision: 'ConfirmSame' },
            reader,
            provider,
        )).rejects.toThrow(/requires Builder role or Update permission/);
        expect(saveSpy).not.toHaveBeenCalled();
        vi.restoreAllMocks();
    });

    it('H12: enforces Revision CAS inside TransactionGroup even when incoming Revision equals committed Revision (Dirty=false)', async () => {
        const { vi } = await import('vitest');
        const { BaseEntity } = await import('@memberjunction/core');
        const { MJRecordDigestTypeServerEntity } = await import('../MJRecordDigestTypeServerEntity.js');
        const typeId = '44444444-4444-4444-8444-444444444444';
        const committedRevision = 3; // Client A already committed 2 -> 3 before Client B arrived proposing 3

        const hooks: Array<() => Promise<void>> = [];
        const txGroup = {
            RegisterPreTransactionLock: vi.fn(),
            RegisterBeforeSubmitHook: (cb: () => Promise<void>) => hooks.push(cb),
        };
        const staleClientB = Object.create(MJRecordDigestTypeServerEntity.prototype) as MJRecordDigestTypeServerEntity;
        Object.defineProperties(staleClientB, {
            ID: { get: () => typeId, configurable: true },
            Revision: { get: () => 3, configurable: true },
            IsSaved: { get: () => true, configurable: true },
            TransactionGroup: { get: () => txGroup, configurable: true },
            ContextCurrentUser: { get: () => ({ ID: 'u-b', Type: 'Owner' }), configurable: true },
            ProviderToUse: {
                get: () => ({
                    GetEntityObject: async () => ({
                        Revision: committedRevision,
                        Load: async () => true,
                    }),
                }),
                configurable: true,
            },
            LatestResult: { value: { Errors: [] as string[] }, configurable: true },
        });
        // Incoming Revision (3) matches DB Revision (3) so MJ marks Dirty = false!
        (staleClientB as unknown as { GetFieldByName: (n: string) => unknown }).GetFieldByName = (n: string) =>
            n === 'Revision' ? { Dirty: false, OldValue: 3, Value: 3 } : null;

        const superSaveSpy = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        await staleClientB.Save();
        expect(hooks.length).toBe(1);
        await expect(hooks[0]()).rejects.toThrow(/policy conflict: expected revision 2, but committed revision is 3/i);
        superSaveSpy.mockRestore();
    });

    it('H21: concurrent conflicting ResolveDisambiguation calls serialize so at most one succeeds', async () => {
        const { vi } = await import('vitest');
        const { WellKnownUserSource, UserInfo } = await import('@memberjunction/core');
        const { RecordDigestEngine } = await import('../RecordDigestEngine.js');
        const { RecordDigestSecurityService } = await import('../RecordDigestSecurityService.js');
        // A real UserInfo, so IsOwner reflects Type: resolving disambiguations is limited to Owners, builders and root-entity editors.
        const user = new UserInfo(null, { ID: 'u-1', Type: 'Owner', UserRoles: [] });
        const sysUser = { ID: 'sys-1', Type: 'Owner', UserRoles: [] } as never;
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        vi.spyOn(RecordDigestSecurityService, 'AssertDigestReadAccess').mockResolvedValue({ Authorized: true });

        let persistedJson = JSON.stringify([
            { CandidateID: 'cand-race', DisplayName: 'Ambiguous Match', Status: 'Pending', MatchScore: 0.72 },
        ]);
        const digestId = '55555555-5555-4555-8555-555555555555';
        const provider = {
            ProviderType: 'Network',
            CurrentUser: user,
            GetEntityObject: vi.fn(async (name: string) => {
                if (name === 'MJ: Record Digests') {
                    const row: Record<string, unknown> = {
                        ID: digestId,
                        DocumentID: '66666666-6666-4666-8666-666666666666',
                        RecordDigestTypeID: '77777777-7777-4777-8777-777777777777',
                        PendingDisambiguationsJSON: persistedJson,
                        Load: async () => {
                            row['PendingDisambiguationsJSON'] = persistedJson;
                            return true;
                        },
                        Save: async () => {
                            await new Promise((r) => setTimeout(r, 15));
                            persistedJson = String(row['PendingDisambiguationsJSON']);
                            return true;
                        },
                    };
                    return row;
                }
                return { ID: 'mock-id', Load: async () => true };
            }),
        } as never;

        const [r1, r2] = await Promise.all([
            RecordDigestEngine.Instance.ResolveDisambiguation(
                { RecordDigestID: digestId, CandidateID: 'cand-race', Decision: 'ConfirmSame' },
                user,
                provider,
            ),
            RecordDigestEngine.Instance.ResolveDisambiguation(
                { RecordDigestID: digestId, CandidateID: 'cand-race', Decision: 'ConfirmDifferent' },
                user,
                provider,
            ),
        ]);
        const resolvedCount = [r1, r2].filter((r) => r.Resolved).length;
        expect(resolvedCount).toBe(1);
        vi.restoreAllMocks();
    });
});

describe('RecordDigestEngine.GetStatus — caller IdempotencyKey resolution & access control', () => {
    const OPAQUE_ERR = 'Record digest does not exist or you do not have access to it';
    const DIGEST_ID = '11111111-1111-4111-8111-111111111111';
    const OTHER_DIGEST_ID = '22222222-2222-4222-8222-222222222222';
    const DOC_ID = '33333333-3333-4333-8333-333333333333';
    const TYPE_ID = '44444444-4444-4444-8444-444444444444';
    const CALLER_A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const CALLER_B_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const OWNER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

    interface MockStatusSetup {
        digests: Record<string, Record<string, unknown>>;
        requests: Array<{
            ID: string;
            RequestedByUserID: string;
            IdempotencyKey: string;
            RecordDigestID: string | null;
            Status: string;
        }>;
        assertAccess?: (digest: Record<string, unknown>, caller: { ID: string }) => { Authorized: boolean; DenialReason?: string };
    }

    async function setupGetStatusHarness(setup: MockStatusSetup) {
        const { vi } = await import('vitest');
        const { WellKnownUserSource, RunView, UserInfo } = await import('@memberjunction/core');
        const { RecordDigestEngine } = await import('../RecordDigestEngine.js');
        const { RecordDigestSecurityService } = await import('../RecordDigestSecurityService.js');

        const sysUser = new UserInfo(null, { ID: 'sys-user', Type: 'Owner', UserRoles: [] });
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        vi.spyOn(RecordDigestSecurityService, 'AssertDigestReadAccess').mockImplementation(async (digest, _dt, _doc, caller) => {
            if (setup.assertAccess) {
                return setup.assertAccess(digest as unknown as Record<string, unknown>, caller);
            }
            return { Authorized: true };
        });

        const runViewSpy = vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: Record Digest Requests') {
                const filter = params.ExtraFilter ?? '';
                const matched = setup.requests.filter(
                    (r) =>
                        filter.includes(`RequestedByUserID = '${r.RequestedByUserID}'`) &&
                        filter.includes(`IdempotencyKey = '${r.IdempotencyKey}'`),
                );
                return { Success: true, Results: matched };
            }
            return { Success: true, Results: [] };
        });

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: runViewSpy,
        } as never);

        const provider = {
            ProviderType: 'Network',
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Record Digests') {
                    const row: Record<string, unknown> = {};
                    row['Load'] = async (id: string) => {
                        const found = setup.digests[id.toLowerCase()];
                        if (!found) return false;
                        Object.assign(row, found);
                        return true;
                    };
                    return row;
                }
                if (entityName === 'MJ: Record Digest Types') {
                    return { ID: TYPE_ID, Status: 'Active', Load: async () => true };
                }
                if (entityName === 'MJ: Record Digest Documents') {
                    return { ID: DOC_ID, Status: 'Active', Load: async () => true };
                }
                return { Load: async () => false };
            }),
        } as never;

        return { vi, UserInfo, RecordDigestEngine, provider, runViewSpy };
    }

    it('resolves caller own Failed, Cancelled, Collecting, and Ready digests by IdempotencyKey', async () => {
        const statuses: Array<{ status: string; cost: number; err: string | null; artifact: string | null }> = [
            { status: 'Failed', cost: 0.27, err: 'Upstream provider timeout', artifact: null },
            { status: 'Cancelled', cost: 0.05, err: null, artifact: null },
            { status: 'Collecting', cost: 0.11, err: null, artifact: null },
            { status: 'Ready', cost: 0.34, err: null, artifact: 'art-ver-1' },
        ];

        for (const s of statuses) {
            const key = `idem-${s.status.toLowerCase()}`;
            const { vi, UserInfo, RecordDigestEngine, provider } = await setupGetStatusHarness({
                digests: {
                    [DIGEST_ID]: {
                        ID: DIGEST_ID,
                        DocumentID: DOC_ID,
                        RecordDigestTypeID: TYPE_ID,
                        Status: s.status,
                        LimitReason: 'None',
                        RecordsExamined: 7,
                        SourceCount: 3,
                        ActualCostUSD: s.cost,
                        ErrorMessage: s.err,
                        ArtifactVersionID: s.artifact,
                    },
                },
                requests: [
                    {
                        ID: 'req-1',
                        RequestedByUserID: CALLER_A_ID,
                        IdempotencyKey: key,
                        RecordDigestID: DIGEST_ID,
                        Status: s.status === 'Ready' ? 'Completed' : s.status,
                    },
                ],
            });
            const callerA = new UserInfo(null, { ID: CALLER_A_ID, Type: 'User', UserRoles: [] });
            const out = await RecordDigestEngine.Instance.GetStatus({ IdempotencyKey: key }, callerA, provider);
            expect(out).toEqual({
                RecordDigestID: DIGEST_ID,
                Status: s.status,
                LimitReason: 'None',
                RecordsExamined: 7,
                SourceCount: 3,
                ActualCostUSD: s.cost,
                ErrorMessage: s.err,
                ArtifactVersionID: s.artifact,
            });
            vi.restoreAllMocks();
        }
    });

    it('joined build: returns shared build full ActualCostUSD when joining caller inspects own IdempotencyKey (safe over-count)', async () => {
        const { vi, UserInfo, RecordDigestEngine, provider } = await setupGetStatusHarness({
            digests: {
                [DIGEST_ID]: {
                    ID: DIGEST_ID,
                    DocumentID: DOC_ID,
                    RecordDigestTypeID: TYPE_ID,
                    RequestedByUserID: CALLER_A_ID,
                    Status: 'Failed',
                    LimitReason: 'Cost Limit',
                    RecordsExamined: 12,
                    SourceCount: 4,
                    ActualCostUSD: 0.39,
                    ErrorMessage: 'Cost limit reached during synthesis',
                    ArtifactVersionID: null,
                },
            },
            requests: [
                {
                    ID: 'req-owner',
                    RequestedByUserID: CALLER_A_ID,
                    IdempotencyKey: 'owner-key',
                    RecordDigestID: DIGEST_ID,
                    Status: 'Failed',
                },
                {
                    ID: 'req-joiner',
                    RequestedByUserID: CALLER_B_ID,
                    IdempotencyKey: 'joiner-key',
                    RecordDigestID: DIGEST_ID,
                    Status: 'Failed',
                },
            ],
        });
        const callerB = new UserInfo(null, { ID: CALLER_B_ID, Type: 'User', UserRoles: [] });
        const out = await RecordDigestEngine.Instance.GetStatus({ IdempotencyKey: 'joiner-key' }, callerB, provider);
        expect(out.RecordDigestID).toBe(DIGEST_ID);
        expect(out.Status).toBe('Failed');
        expect(out.ActualCostUSD).toBe(0.39);
        vi.restoreAllMocks();
    });

    it('rejects another user IdempotencyKey with the opaque error — even when caller is Owner', async () => {
        const { vi, UserInfo, RecordDigestEngine, provider } = await setupGetStatusHarness({
            digests: {
                [DIGEST_ID]: {
                    ID: DIGEST_ID,
                    DocumentID: DOC_ID,
                    RecordDigestTypeID: TYPE_ID,
                    Status: 'Failed',
                    ActualCostUSD: 0.22,
                },
            },
            requests: [
                {
                    ID: 'req-a',
                    RequestedByUserID: CALLER_A_ID,
                    IdempotencyKey: 'secret-key-a',
                    RecordDigestID: DIGEST_ID,
                    Status: 'Failed',
                },
            ],
        });
        const callerB = new UserInfo(null, { ID: CALLER_B_ID, Type: 'User', UserRoles: [] });
        const owner = new UserInfo(null, { ID: OWNER_ID, Type: 'Owner', UserRoles: [] });

        await expect(
            RecordDigestEngine.Instance.GetStatus({ IdempotencyKey: 'secret-key-a' }, callerB, provider),
        ).rejects.toThrow(OPAQUE_ERR);
        await expect(
            RecordDigestEngine.Instance.GetStatus({ IdempotencyKey: 'secret-key-a' }, owner, provider),
        ).rejects.toThrow(OPAQUE_ERR);
        vi.restoreAllMocks();
    });

    it('rejects empty inputs, missing key, null RecordDigestID, mismatched pair, and AssertDigestReadAccess denial with the opaque error', async () => {
        let allowRead = true;
        const { vi, UserInfo, RecordDigestEngine, provider } = await setupGetStatusHarness({
            digests: {
                [DIGEST_ID]: {
                    ID: DIGEST_ID,
                    DocumentID: DOC_ID,
                    RecordDigestTypeID: TYPE_ID,
                    Status: 'Ready',
                    LimitReason: 'None',
                    RecordsExamined: 3,
                    SourceCount: 1,
                    ActualCostUSD: 0.12,
                    ErrorMessage: null,
                    ArtifactVersionID: 'av-1',
                },
            },
            requests: [
                {
                    ID: 'req-ok',
                    RequestedByUserID: CALLER_A_ID,
                    IdempotencyKey: 'key-ok',
                    RecordDigestID: DIGEST_ID,
                    Status: 'Completed',
                },
                {
                    ID: 'req-null-digest',
                    RequestedByUserID: CALLER_A_ID,
                    IdempotencyKey: 'key-no-digest',
                    RecordDigestID: null,
                    Status: 'Joined',
                },
            ],
            assertAccess: () => (allowRead ? { Authorized: true } : { Authorized: false, DenialReason: 'RootRecordAccessDenied' }),
        });
        const callerA = new UserInfo(null, { ID: CALLER_A_ID, Type: 'User', UserRoles: [] });

        // Neither identifier provided
        await expect(RecordDigestEngine.Instance.GetStatus({}, callerA, provider)).rejects.toThrow(OPAQUE_ERR);
        await expect(
            RecordDigestEngine.Instance.GetStatus({ RecordDigestID: '   ', IdempotencyKey: '  ' }, callerA, provider),
        ).rejects.toThrow(OPAQUE_ERR);
        // Unknown key
        await expect(
            RecordDigestEngine.Instance.GetStatus({ IdempotencyKey: 'does-not-exist' }, callerA, provider),
        ).rejects.toThrow(OPAQUE_ERR);
        // Request with null RecordDigestID
        await expect(
            RecordDigestEngine.Instance.GetStatus({ IdempotencyKey: 'key-no-digest' }, callerA, provider),
        ).rejects.toThrow(OPAQUE_ERR);
        // Mismatched RecordDigestID + IdempotencyKey
        await expect(
            RecordDigestEngine.Instance.GetStatus(
                { RecordDigestID: OTHER_DIGEST_ID, IdempotencyKey: 'key-ok' },
                callerA,
                provider,
            ),
        ).rejects.toThrow(OPAQUE_ERR);
        // Matching pair succeeds (case-insensitive UUID match via UUIDsEqual)
        const matching = await RecordDigestEngine.Instance.GetStatus(
            { RecordDigestID: DIGEST_ID.toUpperCase(), IdempotencyKey: 'key-ok' },
            callerA,
            provider,
        );
        expect(matching.RecordDigestID).toBe(DIGEST_ID);
        // Existing RecordDigestID-only lookup still works
        const direct = await RecordDigestEngine.Instance.GetStatus({ RecordDigestID: DIGEST_ID }, callerA, provider);
        expect(direct.ActualCostUSD).toBe(0.12);
        // AssertDigestReadAccess denial still blocks even caller's own IdempotencyKey
        allowRead = false;
        await expect(
            RecordDigestEngine.Instance.GetStatus({ IdempotencyKey: 'key-ok' }, callerA, provider),
        ).rejects.toThrow(OPAQUE_ERR);
        vi.restoreAllMocks();
    });
});
