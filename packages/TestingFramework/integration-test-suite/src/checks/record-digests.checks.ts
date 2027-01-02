import 'reflect-metadata';
/**
 * IT262 — Record Digests & Record Processes (Dual-Engine SQL Server + PostgreSQL)
 *
 * Exercises live database persistence, security invariants, source-hash skipping,
 * identity disambiguation holds, fail-closed epoch revocation, managed-artifact
 * no-index exclusion, explicit FK edge allowlists, claim entailment validation,
 * and deterministic evenly-spread / LastDay scheduling using synthetic ICF fixtures.
 */
import crypto from 'node:crypto';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { PermissionDeniedError, RunView, UserInfo as UserInfoClass } from '@memberjunction/core';
import {
    MJArtifactEntity,
    MJArtifactVersionEntity,
    MJRecordArtifactEntity,
    MJRecordDigestCitationEntity,
    MJRecordDigestDocumentEntity,
    MJRecordDigestEntity,
    MJRecordDigestEpochEntity,
    MJRecordDigestRequestEntity,
    MJRecordDigestTypeEntity,
    MJRecordDigestTypeSourceEntity,
} from '@memberjunction/core-entities';
import {
    ComputeLastDayOfMonth,
    ComputeSpreadDistribution,
    RecordDigestSourceProviderRegistry,
    ValidateAndFilterClaims,
    type RecordDigestCollectionContext,
    type RecordDigestCollectionResult,
} from '@memberjunction/record-digests-base';
import {
    EvaluateExplicitForeignKeyEdgePolicy,
    ParseExplicitForeignKeyAllowlist,
    RecordDigestArtifactPermissionDelegate,
    RecordDigestEngine,
    RecordDigestSecurityService,
} from '@memberjunction/record-digests-engine';
import { ArtifactGraphIndexer } from '@memberjunction/content-pipeline';
import { ComputeBoundedLogicalItemKey, QueueProcessRunDispatcher } from '@memberjunction/record-set-processor';
import {
    Assert,
    AssertEqual,
    IntegrationCheckRegistry,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';

const TEST_PROVIDER_KEY = 'it262.icf-synthetic-provider';

interface LiveFixtureIds {
    DigestTypeID: string;
    DigestTypeKey: string;
    SourceID: string;
    SourceKey: string;
    TargetEntityID: string;
    TargetEntityName: string;
    TargetRecordID: string;
    ReaderRoleID: string;
    DocumentID?: string;
    ArtifactID?: string;
    DigestIDs: string[];
    EpochKeys: string[];
}

/**
 * The first of the user's roles whose members may read `entity`, judged as the engine judges a
 * digest's reader role. A user can also hold roles without that permission, in any order.
 */
export function ResolveReaderRoleID(user: UserInfo, entity: EntityInfo, provider: IMetadataProvider): string {
    const readerRole = user.UserRoles.find((r) => {
        const audience = RecordDigestSecurityService.BuildAudiencePrincipal(r.RoleID, provider);
        return audience !== null && entity.GetUserPermisions(audience).CanRead;
    });
    if (!readerRole) {
        const held = user.UserRoles.map((r) => r.Role).join(', ') || 'none';
        throw new Error(`No role of test user '${user.Email}' may read '${entity.Name}' (roles held: ${held}). Give the user a role with read permission on it.`);
    }
    return readerRole.RoleID;
}

function resolveLiveTargetAndRole(ctx: IntegrationCheckContext): {
    EntityID: string;
    EntityName: string;
    RecordID: string;
    RoleID: string;
} {
    const entity = ctx.Provider.EntityByName('MJ: Users');
    if (!entity) {
        throw new Error('MJ: Users entity must exist in metadata');
    }
    return {
        EntityID: entity.ID,
        EntityName: entity.Name,
        RecordID: ctx.User.ID,
        RoleID: ResolveReaderRoleID(ctx.User, entity, ctx.Provider),
    };
}

async function createDigestTypeFixture(ctx: IntegrationCheckContext, suffix: string): Promise<LiveFixtureIds> {
    const provider = ctx.Provider;
    const target = resolveLiveTargetAndRole(ctx);
    const typeKey = `it262-icf-digest-${suffix}`;
    const sourceKey = `icf.synthetic-feed-${suffix}`;

    const dtype = await provider.GetEntityObject<MJRecordDigestTypeEntity>('MJ: Record Digest Types', ctx.User);
    dtype.NewRecord();
    dtype.Name = `IT262 ICF Member Dossier (${suffix})`;
    dtype.TypeKey = typeKey;
    dtype.EntityID = target.EntityID;
    dtype.Purpose = 'ICF executive dossier synthesis';
    dtype.RunAsUserID = ctx.User.ID;
    dtype.ReaderRoleID = target.RoleID;
    dtype.Status = 'Active';
    dtype.MaxCostUSD = 0.50;
    dtype.MaxDurationSeconds = 60;
    dtype.MaxDepth = 2;
    dtype.MaxRecords = 25;
    dtype.IdentityMatchThreshold = 0.85;
        const savedType = await dtype.Save();
    Assert(savedType, `Failed to save MJ: Record Digest Types fixture: ${dtype.LatestResult?.CompleteMessage ?? ''}`);

    const source = await provider.GetEntityObject<MJRecordDigestTypeSourceEntity>('MJ: Record Digest Type Sources', ctx.User);
    source.NewRecord();
    source.RecordDigestTypeID = dtype.ID;
    source.SourceKey = sourceKey;
    source.Kind = 'Plugin';
    source.OwnerApp = 'IT262 ICF Fixture';
    source.ProviderKey = TEST_PROVIDER_KEY;
    source.TrustTier = 'High';
    source.Sequence = 1;
    source.MaxRecords = 10;
    source.IdentityThreshold = 0.85;
    source.Enabled = true;
    const savedSource = await source.Save();
    Assert(savedSource, `Failed to save MJ: Record Digest Type Sources fixture: ${source.LatestResult?.CompleteMessage ?? ''}`);

    return {
        DigestTypeID: dtype.ID,
        DigestTypeKey: typeKey,
        SourceID: source.ID,
        SourceKey: sourceKey,
        TargetEntityID: target.EntityID,
        TargetEntityName: target.EntityName,
        TargetRecordID: target.RecordID,
        ReaderRoleID: target.RoleID,
        DigestIDs: [],
        EpochKeys: [],
    };
}

async function cleanupFixture(ctx: IntegrationCheckContext, fx: LiveFixtureIds): Promise<void> {
    const provider = ctx.Provider;
    const rv = RunView.FromMetadataProvider(provider);

    for (const digestId of fx.DigestIDs) {
        const cites = await rv.RunView<MJRecordDigestCitationEntity>(
            { EntityName: 'MJ: Record Digest Citations', ExtraFilter: `RecordDigestID='${digestId}'`, ResultType: 'entity_object' },
            ctx.User,
        );
        for (const c of cites.Results) {
            await c.Delete();
        }
        const reqs = await rv.RunView<MJRecordDigestRequestEntity>(
            { EntityName: 'MJ: Record Digest Requests', ExtraFilter: `RecordDigestID='${digestId}'`, ResultType: 'entity_object' },
            ctx.User,
        );
        for (const r of reqs.Results) {
            await r.Delete();
        }
    }

    const docsForType = await rv.RunView<MJRecordDigestDocumentEntity>(
        { EntityName: 'MJ: Record Digest Documents', ExtraFilter: `RecordDigestTypeID='${fx.DigestTypeID}'`, ResultType: 'entity_object' },
        ctx.User,
    );
    for (const doc of docsForType.Results) {
        if (!fx.DocumentID) fx.DocumentID = doc.ID;
        if (!fx.ArtifactID && doc.ArtifactID) fx.ArtifactID = doc.ArtifactID;
        const allDocDigests = await rv.RunView<MJRecordDigestEntity>(
            { EntityName: 'MJ: Record Digests', ExtraFilter: `DocumentID='${doc.ID}'`, ResultType: 'entity_object' },
            ctx.User,
        );
        const existingDigestIds = new UUIDSet(fx.DigestIDs);
        for (const d of allDocDigests.Results) {
            if (!existingDigestIds.Has(d.ID)) {
                existingDigestIds.Add(d.ID);
                fx.DigestIDs.push(d.ID);
            }
        }
        doc.LatestDigestID = null;
        await doc.Save();
    }

    for (const digestId of fx.DigestIDs) {
        const d = await provider.GetEntityObject<MJRecordDigestEntity>('MJ: Record Digests', ctx.User);
        if (await d.Load(digestId)) {
            await d.Delete();
        }
    }

    if (fx.DocumentID) {
        const doc = await provider.GetEntityObject<MJRecordDigestDocumentEntity>('MJ: Record Digest Documents', ctx.User);
        if (await doc.Load(fx.DocumentID)) {
            await doc.Delete();
        }
    }

    if (fx.ArtifactID) {
        const links = await rv.RunView<MJRecordArtifactEntity>(
            { EntityName: 'MJ: Record Artifacts', ExtraFilter: `ArtifactID='${fx.ArtifactID}'`, ResultType: 'entity_object' },
            ctx.User,
        );
        for (const l of links.Results) {
            await l.Delete();
        }
        const versions = await rv.RunView<MJArtifactVersionEntity>(
            { EntityName: 'MJ: Artifact Versions', ExtraFilter: `ArtifactID='${fx.ArtifactID}'`, ResultType: 'entity_object' },
            ctx.User,
        );
        for (const v of versions.Results) {
            await v.Delete();
        }
        const art = await provider.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', ctx.User);
        if (await art.Load(fx.ArtifactID)) {
            await art.Delete();
        }
    }

    const src = await provider.GetEntityObject<MJRecordDigestTypeSourceEntity>('MJ: Record Digest Type Sources', ctx.User);
    if (await src.Load(fx.SourceID)) {
        await src.Delete();
    }
    const dtype = await provider.GetEntityObject<MJRecordDigestTypeEntity>('MJ: Record Digest Types', ctx.User);
    if (await dtype.Load(fx.DigestTypeID)) {
        await dtype.Delete();
    }

    for (const ek of fx.EpochKeys) {
        const eps = await rv.RunView<MJRecordDigestEpochEntity>(
            { EntityName: 'MJ: Record Digest Epoches', ExtraFilter: `LOWER(ScopeKey)='${ek.toLowerCase()}'`, ResultType: 'entity_object' },
            ctx.User,
        );
        for (const ep of eps.Results) {
            await ep.Delete();
        }
    }
}

async function checkLiveBuildSkipDisambiguationAndRevocation(ctx: IntegrationCheckContext): Promise<void> {
    const suffix = crypto.randomBytes(4).toString('hex');
    const fx = await createDigestTypeFixture(ctx, suffix);
    const provider = ctx.Provider;
    const engine = RecordDigestEngine.Instance;

    const reg = RecordDigestSourceProviderRegistry.Instance;
    reg.Register({
        ProviderKey: TEST_PROVIDER_KEY,
        ProviderVersion: '1.0.0',
        SupportedKinds: ['Plugin'],
        ValidateConfiguration: () => ({ Valid: true, Errors: [] }),
        async Collect(_sctx: RecordDigestCollectionContext): Promise<RecordDigestCollectionResult> {
            return {
                Evidence: [
                    {
                        EvidenceID: 'icf-ev-1',
                        SourceKey: fx.SourceKey,
                        SourceKind: 'Plugin',
                        OwnerApp: 'IT262 ICF Fixture',
                        EvidenceLocator: 'ICF/Member/ClaireDubois',
                        Title: 'ICF Executive Profile',
                        TrustTier: 'High',
                        IdentityStatus: 'Confirmed',
                        ConfidenceScore: 0.96,
                        ExcerptText: 'Claire Dubois chairs the 2026 International Cheese Federation Digital Standards Taskforce for Fromagerie Saint-Clair.',
                        ObservedAtISO: '2026-04-01T12:00:00.000Z',
                        AccessRuleLabel: 'ICF Staff',
                        ContentFingerprint: 'icf-fp-1',
                    },
                ],
                HeldCandidates: [
                    {
                        CandidateID: 'namesake-lyon-1',
                        DisplayName: 'Claire Dubois (Lyon Culinary Institute)',
                        SourceKey: fx.SourceKey,
                        SourceURI: 'https://lyon-culinary.example/faculty',
                        MatchScore: 0.41,
                        Threshold: 0.85,
                        Reason: 'Name match only; employer mismatch',
                        ExcerptPreview: 'Teaches pastry fundamentals in Lyon.',
                        Status: 'Pending',
                    },
                ],
                CostUSD: 0.03,
                RecordsExamined: 2,
            };
        },
    });

    try {
        // RD1: Full 7-step build + atomic MJ Doc & Citations publication
        const build1 = await engine.GetOrBuild(
            {
                EntityName: fx.TargetEntityName,
                RecordID: fx.TargetRecordID,
                DigestTypeKey: fx.DigestTypeKey,
                ForceRefresh: true,
            },
            ctx.User,
            provider,
        );
        fx.DocumentID = build1.DocumentID;
        fx.ArtifactID = build1.ArtifactID ?? undefined;
        fx.DigestIDs.push(build1.RecordDigestID);

        AssertEqual(build1.Status, 'Ready', 'First build must succeed with Status=Ready');
        AssertEqual(build1.VersionNumber, 1, 'First build must be VersionNumber=1');
        Assert(!build1.ReusedExisting, 'First build must not be marked ReusedExisting');
        Assert(Boolean(build1.ArtifactID) && Boolean(build1.ArtifactVersionID), 'Atomic MJ Doc ArtifactID & ArtifactVersionID must be persisted');

        // Verify Artifact Visibility='System Only' and RecordArtifact Role='Record Digest'
        const art = await provider.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', ctx.User);
        Assert(await art.Load(build1.ArtifactID!), 'Managed MJ: Artifacts row must exist');
        AssertEqual(art.Visibility, 'System Only', 'Managed digest artifact MUST have Visibility=System Only');

        const indexer = ArtifactGraphIndexer.Instance;
        Assert(
            await indexer.IsNoIndexManagedArtifact(art, provider, ctx.User),
            'ArtifactGraphIndexer.IsNoIndexManagedArtifact MUST exclude published Record Digest artifact',
        );

        const rv = RunView.FromMetadataProvider(provider);
        const linksRes = await rv.RunView<MJRecordArtifactEntity>(
            { EntityName: 'MJ: Record Artifacts', ExtraFilter: `ArtifactID='${build1.ArtifactID}'`, ResultType: 'entity_object' },
            ctx.User,
        );
        Assert(linksRes.Success && linksRes.Results.length === 1, 'Exactly one MJ: Record Artifacts link must exist');
        AssertEqual(linksRes.Results[0].Role, 'Record Digest', 'Record Artifact Role must be Record Digest');

        // Verify Get returns authorized body, citations, and held namesake (omitted from prose!)
        const got = await engine.Get(
            {
                EntityName: fx.TargetEntityName,
                RecordID: fx.TargetRecordID,
                DigestTypeKey: fx.DigestTypeKey,
            },
            ctx.User,
            provider,
        );
        Assert(got.Authorized, 'Authorized caller must be able to read freshly built digest');
        Assert(Boolean(got.MarkdownContent && got.MarkdownContent.includes('Fromagerie Saint-Clair')), 'Digest Markdown must include confirmed ICF fact');
        Assert(!got.MarkdownContent!.includes('Lyon Culinary Institute'), 'Unconfirmed namesake (< 0.85) MUST NOT appear in digest prose');
        Assert(got.Citations.length >= 1, 'At least one verbatim citation must be persisted and returned');
        AssertEqual(got.PendingDisambiguations.length, 1, 'Unconfirmed namesake must be held in PendingDisambiguations');

        // RD2: SourceHash unchanged skip ($0 cost, reuses ArtifactVersionID!)
        const build2 = await engine.GetOrBuild(
            {
                EntityName: fx.TargetEntityName,
                RecordID: fx.TargetRecordID,
                DigestTypeKey: fx.DigestTypeKey,
                ForceRefresh: true,
            },
            ctx.User,
            provider,
        );
        if (!fx.DigestIDs.includes(build2.RecordDigestID)) {
            fx.DigestIDs.push(build2.RecordDigestID);
        }
        Assert(build2.ReusedExisting, 'Identical evidence SourceHash must trigger unchanged skip');
        AssertEqual(build2.RecordDigestID, build1.RecordDigestID, 'Unchanged skip must preserve canonical published RecordDigestID & citations (H10)');
        Assert(Math.abs(build2.ActualCostUSD - 0.03) < 0.0001, 'Unchanged skip must preserve incurred collection cost ($0.03) with $0 synthesis cost (H10)');
        Assert(build2.CitationCount >= 1, 'Unchanged skip must retain existing citation count (H10)');
        AssertEqual(build2.ArtifactVersionID, build1.ArtifactVersionID, 'Unchanged skip must reuse existing ArtifactVersionID');

        // ResolveDisambiguation updates pending namesake candidate
        const resolved = await engine.ResolveDisambiguation(
            {
                RecordDigestID: build1.RecordDigestID,
                CandidateID: got.PendingDisambiguations[0].CandidateID,
                Decision: 'ConfirmDifferent',
                Notes: 'Different Claire Dubois in Lyon',
            },
            ctx.User,
            provider,
        );
        Assert(resolved.Resolved, 'ResolveDisambiguation must succeed');
        AssertEqual(resolved.RemainingPendingCount, 0, 'RemainingPendingCount must drop to 0 after resolution');

        // RD3a: Non-member restricted user is denied fail-closed (body + citations BOTH empty)
        const restrictedUser = {
            ID: '00000000-0000-4000-8000-000000009999',
            Name: 'Restricted Guest',
            Email: 'guest@icf.example',
            Type: 'User',
            IsActive: true,
            UserRoles: [{ RoleID: '00000000-0000-4000-8000-000000008888' }],
        } as unknown as UserInfo;
        const deniedRead = await engine.Get(
            {
                EntityName: fx.TargetEntityName,
                RecordID: fx.TargetRecordID,
                DigestTypeKey: fx.DigestTypeKey,
            },
            restrictedUser,
            provider,
        );
        Assert(!deniedRead.Authorized, 'Non-member restricted user must be denied fail-closed');
        Assert(!deniedRead.MarkdownContent, 'Denied read must NOT return MarkdownContent');
        AssertEqual(deniedRead.Citations.length, 0, 'Denied read must clear Citations completely');
        AssertEqual(deniedRead.PendingDisambiguations.length, 0, 'Denied read must clear PendingDisambiguations completely');

        // RD3b: Epoch revocation immediately revokes read, citation, AND delegate CanRead!
        fx.EpochKeys.push(fx.SourceKey);
        const advanced = await RecordDigestSecurityService.AdvanceEpoch(
            'Source',
            fx.SourceKey,
            'IT262 revocation proof',
            ctx.User,
            provider,
            ctx.User,
        );
        Assert(Number(advanced.Generation) >= 2, 'AdvanceEpoch must increment epoch generation');

        const revokedGet = await engine.Get(
            {
                EntityName: fx.TargetEntityName,
                RecordID: fx.TargetRecordID,
                DigestTypeKey: fx.DigestTypeKey,
            },
            ctx.User,
            provider,
        );
        Assert(!revokedGet.Authorized, 'Epoch-revoked digest MUST fail-closed on Get');
        Assert(Boolean(revokedGet.DenialReason?.startsWith('EpochRevoked')), 'Revoked Get must report EpochRevoked');
        Assert(!revokedGet.MarkdownContent, 'Revoked Get must clear MarkdownContent');
        AssertEqual(revokedGet.Citations.length, 0, 'Revoked Get must clear Citations');

        const revokedCite = await engine.GetCitation(
            { CitationID: got.Citations[0].ID },
            ctx.User,
            provider,
        );
        Assert(!revokedCite.Authorized, 'Epoch-revoked digest MUST fail-closed on GetCitation');
        Assert(!revokedCite.Citation, 'Revoked GetCitation must return null Citation');

        const delegate = new RecordDigestArtifactPermissionDelegate();
        const delegateDecision = await delegate.CanRead(
            {
                ArtifactID: build1.ArtifactID!,
                EntityName: 'MJ: Record Digest Documents',
                RecordID: build1.DocumentID,
                Provider: provider,
            } as never,
            ctx.User,
        );
        Assert(delegateDecision === false, 'RecordDigestArtifactPermissionDelegate.CanRead must deny revoked document');
    } finally {
        reg.Unregister(TEST_PROVIDER_KEY);
        await cleanupFixture(ctx, fx);
    }
}

async function checkNoIndexAllowlistEntailmentAndSpreadScheduling(): Promise<void> {
    // 1. ArtifactGraphIndexer managed-artifact no-index exclusion (System Only & DelegateEntity)
    const indexer = ArtifactGraphIndexer.Instance;
    Assert(
        await indexer.IsNoIndexManagedArtifact({ Visibility: 'System Only' } as never, {} as never, {} as never),
        'System Only artifact must be excluded from ArtifactGraphIndexer',
    );

    // 2. Explicit FK edge allowlist denies every unlisted edge
    const allowlist = ParseExplicitForeignKeyAllowlist('Deals.PrimaryContactID', null);
    AssertEqual(
        EvaluateExplicitForeignKeyEdgePolicy(
            { SourceEntityName: 'People', TargetEntityName: 'Deals', JoinField: 'PrimaryContactID', Kind: 'Reverse' as never, SourceKey: {} as never, SourceRecordData: {}, Depth: 1 },
            allowlist,
        ),
        'Deep',
        'Listed FK edge must be allowed',
    );
    AssertEqual(
        EvaluateExplicitForeignKeyEdgePolicy(
            { SourceEntityName: 'People', TargetEntityName: 'Payroll', JoinField: 'PersonID', Kind: 'Reverse' as never, SourceKey: {} as never, SourceRecordData: {}, Depth: 1 },
            allowlist,
        ),
        'Skip',
        'Unlisted FK edge must be denied fail-closed',
    );

    // 3. Verbatim claim entailment guard rejects uncited & fabricated citations
    const entailment = ValidateAndFilterClaims(
        {
            Title: 'ICF Dossier',
            Summary: 'Summary',
            Sections: [
                {
                    Heading: 'Facts',
                    Claims: [
                        { Text: 'Supported claim', EvidenceIDs: ['e1'] },
                        { Text: 'Bad citation', EvidenceIDs: ['missing'] },
                    ],
                },
            ],
        },
        [
            {
                EvidenceID: 'e1',
                SourceKey: 'icf.core',
                SourceKind: 'ForeignKey',
                OwnerApp: 'ICF',
                EvidenceLocator: 'ICF/1',
                Title: 'ICF Fact',
                TrustTier: 'High',
                IdentityStatus: 'Internal',
                ConfidenceScore: 1,
                ExcerptText: 'Supported fact.',
                ObservedAtISO: '2026-04-01T00:00:00Z',
                AccessRuleLabel: 'ICF Staff',
                ContentFingerprint: 'fp-e1',
            },
        ],
    );
    AssertEqual(entailment.Citations.length, 1, 'Supported claim must pass entailment');
    AssertEqual(entailment.RejectedClaims.length, 1, 'Unsupported citation must be rejected');

    // 3b. H13 entailment contradiction guard: 'Rejected in 2022' MUST fail against 'Approved in 2024'
    const contra = ValidateAndFilterClaims(
        {
            Title: 'ICF Dossier',
            Summary: 'Rejected in 2022',
            Sections: [{ Heading: 'Status', Claims: [{ Text: 'Application was rejected in 2022', EvidenceIDs: ['e-status'] }] }],
        },
        [
            {
                EvidenceID: 'e-status',
                SourceKey: 'icf.core',
                SourceKind: 'ForeignKey',
                OwnerApp: 'ICF',
                EvidenceLocator: 'ICF/status-1',
                Title: 'Application Decision',
                TrustTier: 'High',
                IdentityStatus: 'Internal',
                ConfidenceScore: 1,
                ExcerptText: 'Application was approved in 2024 by the ICF board.',
                ObservedAtISO: '2026-04-01T00:00:00Z',
                AccessRuleLabel: 'ICF Staff',
                ContentFingerprint: 'fp-status',
            },
        ],
    );
    AssertEqual(contra.Citations.length, 0, 'Contradictory claim (Rejected in 2022 vs Approved in 2024) must be rejected (H13)');
    AssertEqual(contra.RejectedClaims.length, 1, 'Contradictory claim must be recorded in RejectedClaims (H13)');

    // 3c. H3 hard run cost cap ($0.00 blocks $0.20) + H7 bounded 64-char LogicalItemKey for 300-char RecordID
    const zeroCap = QueueProcessRunDispatcher.EvaluateCostCapAdmission(0, 0, 0.20, 0);
    Assert(!zeroCap.Allowed, '$0.00 CostCapUSD must reject $0.20 paid item (H3)');
    const longKey = ComputeBoundedLogicalItemKey('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', 'R'.repeat(300));
    Assert(longKey.length <= 200 && longKey.length === 64, 'LogicalItemKey must be bounded 64-char SHA-256 even for 300-char RecordID (H7)');

    // 4. Deterministic evenly-spread & LastDay scheduling
    const dist = ComputeSpreadDistribution('icf-monthly-seed', 'ent-icf', Array.from({ length: 90 }, (_, i) => `icf-${i}`), 30);
    AssertEqual(dist.reduce((a, b) => a + b, 0), 90, 'Spread distribution must assign all 90 records across 30 slots');
    AssertEqual(ComputeLastDayOfMonth(2028, 2), 29, 'Leap-year February LastDay must be 29');
    AssertEqual(ComputeLastDayOfMonth(2026, 2), 28, 'Non-leap-year February LastDay must be 28');
}

/**
 * RD3 — Live BuilderRoleID enforcement against SQL Server + PostgreSQL:
 * role set / held (builds), role missing + stale cache (returns cached digest at $0 with
 * BuildSkippedReason: 'InsufficientBuilderAuthorization'), and role missing + forced (throws PermissionDeniedError).
 */
async function checkLiveBuilderRoleAuthorization(ctx: IntegrationCheckContext): Promise<void> {
    const suffix = `m4-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
    const fixture = await createDigestTypeFixture(ctx, suffix);
    let syntheticProviderRegistered = false;
    try {
        RecordDigestSourceProviderRegistry.Instance.Register({
            ProviderKey: TEST_PROVIDER_KEY,
            ProviderVersion: '1.0.0',
            SupportedKinds: ['Plugin'],
            ValidateConfiguration: () => ({ Valid: true, Errors: [] }),
            Collect: async (c: RecordDigestCollectionContext): Promise<RecordDigestCollectionResult> => ({
                Evidence: [
                    {
                        EvidenceID: `m4-ev-${suffix}`,
                        SourceKey: c.Source.SourceKey,
                        SourceKind: 'Plugin',
                        OwnerApp: 'ICF',
                        EvidenceLocator: `ICF/m4/${suffix}`,
                        Title: 'Builder Auth Live Fixture',
                        TrustTier: 'High',
                        IdentityStatus: 'Internal',
                        ConfidenceScore: 1,
                        ExcerptText: `Live builder authorization test evidence for ${suffix}.`,
                        ObservedAtISO: new Date().toISOString(),
                        AccessRuleLabel: 'Live Fixture',
                        ContentFingerprint: `fp-${suffix}`,
                    },
                ],
                HeldCandidates: [],
                CostUSD: 0,
                RecordsExamined: 1,
                LimitHit: null,
            }),
        });
        syntheticProviderRegistered = true;

        const dtype = await ctx.Provider.GetEntityObject<MJRecordDigestTypeEntity>('MJ: Record Digest Types', ctx.User);
        Assert(await dtype.Load(fixture.DigestTypeID), 'RD3 must load digest type fixture');
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const rolesRes = await rv.RunView<{ ID: string; Name: string }>(
            { EntityName: 'MJ: Roles', Fields: ['ID', 'Name'], ResultType: 'simple' },
            ctx.User,
        );
        const otherRole = (rolesRes.Results ?? []).find((r) => !UUIDsEqual(r.ID, fixture.ReaderRoleID));
        Assert(Boolean(otherRole?.ID), 'RD3 requires a second MJ: Roles row distinct from ReaderRoleID');
        dtype.BuilderRoleID = otherRole!.ID;
        Assert(await dtype.Save(), `RD3 failed setting BuilderRoleID: ${dtype.LatestResult?.CompleteMessage ?? 'unknown'}`);

        const engine = RecordDigestEngine.Instance;

        // 1. Non-owner caller holding BOTH ReaderRoleID and BuilderRoleID builds cleanly
        const builderRoleHolder = new UserInfoClass(undefined, {
            ID: ctx.User.ID,
            Name: ctx.User.Name,
            Email: ctx.User.Email,
            Type: 'User',
            IsActive: true,
            UserRoles: [
                { UserID: ctx.User.ID, RoleID: fixture.ReaderRoleID, Role: 'Reader' },
                { UserID: ctx.User.ID, RoleID: otherRole!.ID, Role: otherRole!.Name },
            ],
        });
        const built = await engine.GetOrBuild(
            {
                EntityName: fixture.TargetEntityName,
                RecordID: fixture.TargetRecordID,
                DigestTypeKey: fixture.DigestTypeKey,
                ForceRefresh: true,
            },
            builderRoleHolder,
            ctx.Provider,
        );
        fixture.DocumentID = built.DocumentID;
        fixture.ArtifactID = built.ArtifactID ?? undefined;
        fixture.DigestIDs.push(built.RecordDigestID);
        AssertEqual(built.Status, 'Ready', 'RD3 builder caller must publish Ready digest');
        Assert(!built.BuildSkippedReason, 'RD3 builder caller must not set BuildSkippedReason');

        // 2. Non-owner caller holding ReaderRoleID only (missing BuilderRoleID)
        const readerOnlyUser = new UserInfoClass(undefined, {
            ID: ctx.User.ID,
            Name: ctx.User.Name,
            Email: ctx.User.Email,
            Type: 'User',
            IsActive: true,
            UserRoles: [{ UserID: ctx.User.ID, RoleID: fixture.ReaderRoleID, Role: 'Reader' }],
        });
        const stale = await engine.GetOrBuild(
            {
                EntityName: fixture.TargetEntityName,
                RecordID: fixture.TargetRecordID,
                DigestTypeKey: fixture.DigestTypeKey,
                MaxAgeSeconds: 0,
            },
            readerOnlyUser,
            ctx.Provider,
        );
        AssertEqual(stale.ReusedExisting, true, 'RD3 reader-only non-forced call must reuse stored digest');
        AssertEqual(stale.ActualCostUSD, 0, 'RD3 reader-only stale fallback must cost $0');
        AssertEqual(
            stale.BuildSkippedReason,
            'InsufficientBuilderAuthorization',
            'RD3 reader-only stale fallback must set BuildSkippedReason',
        );

        let threwDenied = false;
        try {
            await engine.GetOrBuild(
                {
                    EntityName: fixture.TargetEntityName,
                    RecordID: fixture.TargetRecordID,
                    DigestTypeKey: fixture.DigestTypeKey,
                    ForceRefresh: true,
                },
                readerOnlyUser,
                ctx.Provider,
            );
        } catch (err) {
            threwDenied = err instanceof PermissionDeniedError;
        }
        Assert(threwDenied, 'RD3 reader-only forced refresh must throw PermissionDeniedError');
    } finally {
        if (syntheticProviderRegistered) {
            RecordDigestSourceProviderRegistry.Instance.Unregister(TEST_PROVIDER_KEY);
        }
        await cleanupFixture(ctx, fixture);
    }
}

export const RecordDigestsChecks: NamedCheck[] = [
    {
        Id: 'record-digests.RD1',
        Name: 'Live 7-step Record Digest build, SourceHash skip, namesake hold, and fail-closed epoch/role revocation (SQL Server + PostgreSQL)',
        RequiresMutation: true,
        Fn: checkLiveBuildSkipDisambiguationAndRevocation,
    },
    {
        Id: 'record-digests.RD2',
        Name: 'ArtifactGraphIndexer no-index exclusion, explicit FK allowlist denial, claim entailment guard, and deterministic spread scheduling',
        Fn: checkNoIndexAllowlistEntailmentAndSpreadScheduling,
    },
    {
        Id: 'record-digests.RD3',
        Name: 'Live BuilderRoleID enforcement: builder builds, reader-only gets stale fallback with BuildSkippedReason, forced throws PermissionDeniedError',
        RequiresMutation: true,
        Fn: checkLiveBuilderRoleAuthorization,
    },
];

for (const check of RecordDigestsChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
