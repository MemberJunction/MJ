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
