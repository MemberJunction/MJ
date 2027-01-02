import '@angular/compiler';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { BaseEntity, EntityInfo, type IMetadataProvider, RunView } from '@memberjunction/core';
import {
    RecordDigestCancelOperation,
    RecordDigestCompareOperation,
    RecordDigestGetHistoryOperation,
    RecordDigestGetOperation,
    RecordDigestGetOrBuildOperation,
    RecordDigestRefreshOperation,
} from '@memberjunction/core-entities';
import { DEFAULT_PINNED_TOOLBAR_ACTIONS } from '@memberjunction/ng-base-forms';
import {
    EnsureDigestTypesLoaded,
    GetActiveDigestTypesForEntitySync,
    InvalidateDigestTypesCache,
} from '../record-digest-type-cache';
import { RecordDigestsToolbarAction } from '../record-digests-toolbar-action';
import { ExtractDigestSummarySnippet, RecordDigestFormPanel } from '../record-digest-form-panel.component';
import { RecordDigestDrawerComponent } from '../record-digest-drawer.component';

function createMockProvider(userId: string, entities: Array<{ ID: string; Name: string }>): IMetadataProvider {
    return {
        CurrentUser: { ID: userId, Name: 'Test User', Type: 'User', IsActive: true } as never,
        Entities: entities as never,
        EntityByID: (id: string) => entities.find((e) => e.ID.toLowerCase() === id.toLowerCase()) as never,
        EntityByName: (name: string) => entities.find((e) => e.Name === name) as never,
    } as unknown as IMetadataProvider;
}

describe('Record Digests Entity Form Integration (Toolbar, Wildcard Panel, Real MJ Doc Drawer)', () => {
    const usersEntityId = 'e1238f34-2837-ef11-86d4-6045bdee16e6';
    const otherEntityId = '99999999-9999-4999-8999-999999999999';
    const digestTypeId = '22222222-2222-4222-8222-222222222201';
    const recordId = '11111111-1111-4111-8111-111111111102';

    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('keeps Digests unpinned by default (strictly NOT in DEFAULT_PINNED_TOOLBAR_ACTIONS)', () => {
        expect(DEFAULT_PINNED_TOOLBAR_ACTIONS).not.toContain('digests');
    });

    it('H5: isolates cached digest types per (provider, principal) and hydrates source counts via RunView.FromMetadataProvider', async () => {
        const providerA = createMockProvider('user-a', [{ ID: usersEntityId, Name: 'MJ: Users' }]);
        const providerB = createMockProvider('user-b', [{ ID: usersEntityId, Name: 'MJ: Users' }]);

        const runViewsSpy = vi.fn(async () => [
            {
                Success: true,
                Results: [
                    {
                        ID: digestTypeId,
                        EntityID: usersEntityId,
                        TypeKey: 'common.person.professional',
                        Name: 'Executive Dossier',
                        Description: 'Test',
                        Purpose: 'Account Brief',
                        MaxCostUSD: 0.35,
                        TargetWords: 450,
                        Status: 'Active',
                    },
                ],
            },
            {
                Success: true,
                Results: [
                    { RecordDigestTypeID: digestTypeId, Enabled: true },
                    { RecordDigestTypeID: digestTypeId, Enabled: true },
                ],
            },
        ]);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunViews: runViewsSpy } as never);

        await EnsureDigestTypesLoaded(providerA);
        const listA = GetActiveDigestTypesForEntitySync(providerA, usersEntityId);
        expect(listA).toHaveLength(1);
        expect(listA?.[0]?.SourceCount).toBe(2);

        // Second provider is isolated (not hydrated until loaded for providerB)
        expect(GetActiveDigestTypesForEntitySync(providerB, usersEntityId)).toBeNull();

        // Switching principal on the same provider instance isolates cache (H5)
        (providerA as { CurrentUser: { ID: string } }).CurrentUser = { ID: 'user-switched' };
        expect(GetActiveDigestTypesForEntitySync(providerA, usersEntityId)).toBeNull();

        InvalidateDigestTypesCache(providerA);
        InvalidateDigestTypesCache(providerB);
    });

    it('H3: RecordDigestsToolbarAction uses authorized RecordDigest.GetHistory (zero raw MJ: Record Digests RunView)', async () => {
        const provider = createMockProvider('user-a', [{ ID: usersEntityId, Name: 'MJ: Users' }]);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunViews: vi.fn(async () => [
                {
                    Success: true,
                    Results: [
                        {
                            ID: digestTypeId,
                            EntityID: usersEntityId,
                            TypeKey: 'common.person.professional',
                            Name: 'Executive Dossier',
                            Purpose: 'Account Brief',
                            MaxCostUSD: 0.35,
                            TargetWords: 450,
                            Status: 'Active',
                        },
                    ],
                },
                { Success: true, Results: [] },
            ]),
        } as never);
        await EnsureDigestTypesLoaded(provider);

        const histSpy = vi.spyOn(RecordDigestGetHistoryOperation.prototype, 'Execute').mockResolvedValue({
            Success: true,
            Output: {
                Versions: [
                    {
                        RecordDigestID: 'd-v2',
                        DocumentID: 'doc-1',
                        ArtifactVersionID: 'av-2',
                        DigestTypeKey: 'common.person.professional',
                        VersionNumber: 2,
                        Status: 'Ready',
                        ActualCostUSD: 0.16,
                        IsRevoked: false,
                    },
                    {
                        RecordDigestID: 'd-v1',
                        DocumentID: 'doc-1',
                        ArtifactVersionID: 'av-1',
                        DigestTypeKey: 'common.person.professional',
                        VersionNumber: 1,
                        Status: 'Ready',
                        ActualCostUSD: 0.12,
                        IsRevoked: false,
                    },
                    {
                        RecordDigestID: 'd-revoked',
                        DocumentID: 'doc-2',
                        ArtifactVersionID: 'av-3',
                        DigestTypeKey: 'common.person.revoked',
                        VersionNumber: 1,
                        Status: 'Ready',
                        ActualCostUSD: 0.1,
                        IsRevoked: true,
                    },
                ],
            },
        } as never);

        const action = new RecordDigestsToolbarAction();
        const setBadge = vi.fn();
        const requestCD = vi.fn();
        const usersEntityInfo = { ID: usersEntityId, Name: 'MJ: Users', DisplayNameOrName: 'Users' } as unknown as EntityInfo;
        const otherEntityInfo = { ID: otherEntityId, Name: 'MJ: Actions', DisplayNameOrName: 'Actions' } as unknown as EntityInfo;

        const unpinnedCtx = {
            Record: { IsSaved: true, EntityInfo: usersEntityInfo, PrimaryKey: { ToCompactURLSegment: () => recordId } } as unknown as BaseEntity,
            EntityInfo: usersEntityInfo,
            Provider: provider,
            IsPinned: false,
            IsVisibleOnBar: false,
            SetBadge: setBadge,
            RequestChangeDetection: requestCD,
        };

        // Zero queries on entity with 0 digest types
        const otherCtx = {
            ...unpinnedCtx,
            Record: { IsSaved: true, EntityInfo: otherEntityInfo, PrimaryKey: { ToCompactURLSegment: () => recordId } } as unknown as BaseEntity,
            EntityInfo: otherEntityInfo,
            IsPinned: true,
        };
        expect(action.IsApplicable(otherCtx as never)).toBe(false);
        await action.OnPrewarm(otherCtx as never);
        expect(histSpy).not.toHaveBeenCalled();

        // Zero queries when unpinned on eligible entity
        expect(action.IsApplicable(unpinnedCtx as never)).toBe(true);
        await action.OnPrewarm(unpinnedCtx as never);
        expect(histSpy).not.toHaveBeenCalled();

        // When pinned on eligible entity, triggers authorized GetHistory and deduplicates non-revoked active types to count 1
        const pinnedCtx = { ...unpinnedCtx, IsPinned: true };
        await action.OnPrewarm(pinnedCtx as never);
        expect(histSpy).toHaveBeenCalledTimes(1);
        expect(setBadge).toHaveBeenCalledWith(1);
        expect(requestCD).toHaveBeenCalled();

        InvalidateDigestTypesCache(provider);
    });

    it('H8: ExtractDigestSummarySnippet skips Markdown headings and italicized As-Of metadata lines', () => {
        const engineMarkdown = [
            '# ICF Member Executive Dossier',
            '*As of 2026-12-30T12:00:00Z · Sources: 3*',
            '---',
            '## Executive Summary',
            '**Claire Dubois** leads Fromagerie Saint-Clair and chairs the Artisan Aging Standards committee. [1]',
        ].join('\n');
        expect(ExtractDigestSummarySnippet(engineMarkdown)).toBe(
            'Claire Dubois leads Fromagerie Saint-Clair and chairs the Artisan Aging Standards committee.',
        );
    });

    it('renders authorized digest into real MJArtifactVersionEntity, supports Open in MJ Docs, immutable deletion-only diff (H9), and live Cancel via IdempotencyKey (H6)', async () => {
        const artVerInfo = new EntityInfo({
            ID: 'art-ver-ent-id',
            Name: 'MJ: Artifact Versions',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', ReadOnly: false, AllowUpdateAPI: true },
                { Name: 'ArtifactID', Type: 'uniqueidentifier', ReadOnly: false, AllowUpdateAPI: true },
                { Name: 'VersionNumber', Type: 'int', ReadOnly: false, AllowUpdateAPI: true },
                { Name: 'Name', Type: 'nvarchar', ReadOnly: false, AllowUpdateAPI: true },
                { Name: 'Content', Type: 'nvarchar', ReadOnly: false, AllowUpdateAPI: true },
                { Name: 'ContentMode', Type: 'nvarchar', ReadOnly: false, AllowUpdateAPI: true },
                { Name: 'MimeType', Type: 'nvarchar', ReadOnly: false, AllowUpdateAPI: true },
            ],
        });
        const provider = createMockProvider('user-a', [
            { ID: usersEntityId, Name: 'MJ: Users' },
            artVerInfo as unknown as { ID: string; Name: string },
        ]);
        const openArtifactSpy = vi.fn();
        const markForCheckSpy = vi.fn();

        const drawer = Object.create(RecordDigestDrawerComponent.prototype) as RecordDigestDrawerComponent;
        Object.assign(drawer, {
            cdr: { markForCheck: markForCheckSpy },
            navigationService: { OpenArtifact: openArtifactSpy, OpenEntityRecord: vi.fn() },
            EntityInfo: { ID: usersEntityId, Name: 'MJ: Users', DisplayNameOrName: 'Users', NameField: { Name: 'Name' } },
            Record: {
                IsSaved: true,
                GetAll: () => ({ Name: 'Claire Dubois' }),
                PrimaryKey: { ToCompactURLSegment: () => recordId },
            },
            Provider: provider,
            Closed: { emit: vi.fn() },
            DigestUpdated: { emit: vi.fn() },
            EligibleTypes: [
                {
                    ID: digestTypeId,
                    EntityID: usersEntityId,
                    TypeKey: 'common.person.professional',
                    Name: 'ICF Member Executive Dossier',
                    Description: null,
                    Purpose: 'Account Brief',
                    MaxCostUSD: 0.35,
                    TargetWords: 450,
                    SourceCount: 3,
                },
            ],
            SelectedTypeKey: 'common.person.professional',
            VersionOptions: [],
            Citations: [],
            PendingDisambiguations: [],
            CompareDiffLines: [],
            ViewMode: 'loading',
            IsGenerating: false,
            BuildProgressPct: 0,
            BuildStageText: '',
            ShowDiff: false,
            CompareLoading: false,
            CompareError: null,
            ErrorMessage: null,
            DenialMessage: '',
            CopyVersionFeedback: '',
            activeBuildDigestId: null,
            activeBuildRequestKey: null,
            pollTimer: null,
            pollConsecutiveErrors: 0,
            destroyed: false,
            dossierLoadSeq: 0,
            compareLoadSeq: 0,
            buildSeq: 0,
        });

        vi.spyOn(RecordDigestGetOperation.prototype, 'Execute').mockResolvedValue({
            Success: true,
            Output: {
                Authorized: true,
                RecordDigestID: 'rd-v2',
                DocumentID: 'doc-1',
                ArtifactID: 'art-1111',
                ArtifactVersionID: 'av-2222',
                DigestTypeKey: 'common.person.professional',
                DigestTypeName: 'ICF Member Executive Dossier',
                VersionNumber: 2,
                Status: 'Ready',
                ActualCostUSD: 0.16,
                MaxCostUSD: 0.35,
                MarkdownContent: '# ICF Member Executive Dossier\n\nClaire Dubois is CEO of Fromagerie Saint-Clair. [1]',
                Citations: [
                    {
                        ID: 'cit-1',
                        ClaimNumber: 1,
                        Sequence: 1,
                        SourceKey: 'forms.direct-answers',
                        SourceKind: 'ForeignKey',
                        OwnerApp: 'bizapps-forms',
                        SourceEntityID: usersEntityId,
                        SourceRecordID: recordId,
                        ExcerptText: 'Survey quote',
                        TrustTier: 'First Person',
                        IdentityStatus: 'Confirmed',
                        ConfidenceScore: 0.99,
                    },
                ],
                PendingDisambiguations: [],
            },
        } as never);

        vi.spyOn(RecordDigestGetHistoryOperation.prototype, 'Execute').mockResolvedValue({
            Success: true,
            Output: {
                Versions: [
                    { RecordDigestID: 'rd-v2', DocumentID: 'doc-1', DigestTypeKey: 'common.person.professional', VersionNumber: 2, Status: 'Ready', ActualCostUSD: 0.16, IsRevoked: false },
                    { RecordDigestID: 'rd-v1', DocumentID: 'doc-1', DigestTypeKey: 'common.person.professional', VersionNumber: 1, Status: 'Ready', ActualCostUSD: 0.12, IsRevoked: false },
                ],
            },
        } as never);

        await drawer.OnDigestTypeChanged('common.person.professional');
        expect(drawer.ViewMode).toBe('dossier');
        expect(drawer.ActiveArtifactVersion?.Content).toContain('Claire Dubois is CEO of Fromagerie Saint-Clair');
        expect(drawer.ActiveArtifactId).toBe('art-1111');
        expect(drawer.Citations[0]?.SourceEntityName).toBe('MJ: Users');

        // Open in MJ Docs CTA navigates directly to the underlying ArtifactID
        drawer.OpenInMJDocs();
        expect(openArtifactSpy).toHaveBeenCalledWith('art-1111', 'ICF Member Executive Dossier — Claire Dubois', { queryParams: { version: '2' } });

        // H9: Deletion-only diff renders cleanly without mutating version content, and clears on toggle off
        vi.spyOn(RecordDigestCompareOperation.prototype, 'Execute').mockResolvedValue({
            Success: true,
            Output: {
                Authorized: true,
                Lines: [{ Kind: 'Removed', Text: 'Deprecated Q1 note' }],
            },
        } as never);
        await drawer.ToggleDiff();
        expect(drawer.ShowDiff).toBe(true);
        expect(drawer.CompareDiffLines).toEqual([{ Kind: 'Removed', Text: 'Deprecated Q1 note' }]);
        await drawer.ToggleDiff();
        expect(drawer.ShowDiff).toBe(false);
        expect(drawer.CompareDiffLines).toEqual([]);
        expect(drawer.ActiveArtifactVersion?.Content).toContain('Claire Dubois is CEO of Fromagerie Saint-Clair');

        // H6: Clicking Cancel while GetOrBuild is in-flight immediately dispatches RecordDigest.Cancel with client RequestID
        let resolvePendingBuild!: (val: unknown) => void;
        vi.spyOn(RecordDigestGetOrBuildOperation.prototype, 'Execute').mockImplementation(
            () => new Promise((resolve) => { resolvePendingBuild = resolve; }) as never,
        );
        const cancelSpy = vi.spyOn(RecordDigestCancelOperation.prototype, 'Execute').mockResolvedValue({
            Success: true,
            Output: { Cancelled: true, Status: 'Cancelled' },
        } as never);

        const genPromise = drawer.GenerateSelectedDigest();
        expect(drawer.IsGenerating).toBe(true);
        await drawer.CancelGeneration();
        expect(cancelSpy).toHaveBeenCalledTimes(1);
        expect(cancelSpy.mock.calls[0]?.[0]?.RequestID).toBeTruthy();
        expect(drawer.IsGenerating).toBe(false);

        // Resolving stale cancelled build must NOT overwrite drawer state (H7)
        resolvePendingBuild({ Success: true, Output: { RecordDigestID: 'stale', Status: 'Ready' } });
        await genPromise;
        expect(drawer.IsGenerating).toBe(false);
    });

    it('H7: separates Denied and Error responses from generatable Empty state', async () => {
        const artVerEntityInfo = new EntityInfo({
            ID: 'art-ver-ent-id',
            Name: 'MJ: Artifact Versions',
            EntityFields: [
                { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', ReadOnly: false, AllowUpdateAPI: true },
                { Name: 'ArtifactID', Type: 'uniqueidentifier', ReadOnly: false, AllowUpdateAPI: true },
                { Name: 'VersionNumber', Type: 'int', ReadOnly: false, AllowUpdateAPI: true },
                { Name: 'Name', Type: 'nvarchar', ReadOnly: false, AllowUpdateAPI: true },
                { Name: 'Content', Type: 'nvarchar', ReadOnly: false, AllowUpdateAPI: true },
                { Name: 'ContentMode', Type: 'nvarchar', ReadOnly: false, AllowUpdateAPI: true },
                { Name: 'MimeType', Type: 'nvarchar', ReadOnly: false, AllowUpdateAPI: true },
            ],
        });
        const provider = createMockProvider('user-a', [
            { ID: usersEntityId, Name: 'MJ: Users' },
            artVerEntityInfo as unknown as { ID: string; Name: string },
        ]);
        const drawer = Object.create(RecordDigestDrawerComponent.prototype) as RecordDigestDrawerComponent;
        Object.assign(drawer, {
            cdr: { markForCheck: vi.fn() },
            EntityInfo: { ID: usersEntityId, Name: 'MJ: Users', DisplayNameOrName: 'Users' },
            Record: { IsSaved: true, GetAll: () => ({}), PrimaryKey: { ToCompactURLSegment: () => recordId } },
            Provider: provider,
            SelectedTypeKey: 'common.person.professional',
            VersionOptions: [],
            Citations: [],
            PendingDisambiguations: [],
            CompareDiffLines: [],
            destroyed: false,
            dossierLoadSeq: 0,
            compareLoadSeq: 0,
            buildSeq: 0,
        });

        vi.spyOn(RecordDigestGetHistoryOperation.prototype, 'Execute').mockResolvedValue({ Success: true, Output: { Versions: [] } } as never);
        vi.spyOn(RecordDigestGetOperation.prototype, 'Execute').mockResolvedValueOnce({
            Success: true,
            Output: { Authorized: false, DenialReason: 'EpochRevoked', Citations: [], PendingDisambiguations: [] },
        } as never);

        await drawer.OnDigestTypeChanged('common.person.professional');
        expect(drawer.ViewMode).toBe('denied');

        vi.spyOn(RecordDigestGetOperation.prototype, 'Execute').mockResolvedValueOnce({
            Success: false,
            ErrorMessage: 'Network timeout',
        } as never);
        await drawer.OnDigestTypeChanged('common.person.professional');
        expect(drawer.ViewMode).toBe('error');
    });

    it('H3: RecordDigestFormPanel stays strictly empty (0 DOM) when entity has no active digest types', async () => {
        const provider = createMockProvider('user-a', [{ ID: otherEntityId, Name: 'MJ: Actions' }]);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunViews: vi.fn(async () => [{ Success: true, Results: [] }, { Success: true, Results: [] }]),
        } as never);
        const histSpy = vi.spyOn(RecordDigestGetHistoryOperation.prototype, 'Execute');

        const panel = Object.create(RecordDigestFormPanel.prototype) as RecordDigestFormPanel;
        Object.assign(panel, {
            cdr: { markForCheck: vi.fn() },
            drawerService: { Open: vi.fn() },
            Record: {
                IsSaved: true,
                EntityInfo: { ID: otherEntityId, Name: 'MJ: Actions' },
                PrimaryKey: { ToCompactURLSegment: () => recordId },
                ProviderToUse: provider,
            },
            ActiveDigests: [],
            loadSequence: 0,
            destroyed: false,
        });

        await panel.Refresh();
        expect(panel.ActiveDigests).toEqual([]);
        expect(histSpy).not.toHaveBeenCalled();
        InvalidateDigestTypesCache(provider);
    });
});


describe('Wave 3 Record Digest Drawer & Panel invariants (H6, H7, H8, H9, H21)', () => {
    const usersEntityId = 'e0238f34-2837-ef11-86d4-6045bdee16e6';
    const recordId = '11111111-1111-4111-8111-111111111102';

    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('H8: ExtractDigestSummarySnippet skips blockquote notices and extracts the executive summary paragraph', () => {
        const md = [
            '# Executive Dossier',
            '',
            '> **Partial Digest Notice:** One external source timed out.',
            '> See provenance rail for details.',
            '',
            'Amelie Laurent leads Global Advisory at International Consulting Federation with strong Q4 momentum [1].',
        ].join('\n');
        const snippet = ExtractDigestSummarySnippet(md);
        expect(snippet).toContain('Amelie Laurent leads Global Advisory');
        expect(snippet).not.toContain('Partial Digest Notice');
    });

    it('H8/H9/H21: applyAuthorizedDossier aligns 2 claims across 3 evidence markers [1..3], scopes VersionOptions to active DocumentID with exact vN-1 diff, and filters Pending disambiguations only', () => {
        const artVerInfo = new EntityInfo({
            ID: '33333333-3333-4333-8333-333333333301',
            Name: 'MJ: Artifact Versions',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
                { Name: 'ArtifactID', Type: 'uniqueidentifier' },
                { Name: 'VersionNumber', Type: 'int' },
                { Name: 'Name', Type: 'nvarchar' },
                { Name: 'Content', Type: 'nvarchar' },
                { Name: 'ContentMode', Type: 'nvarchar' },
                { Name: 'MimeType', Type: 'nvarchar' },
            ],
        });
        const provider = {
            ...createMockProvider('user-a', [{ ID: usersEntityId, Name: 'MJ: Users' }]),
            EntityByName: (n: string) =>
                n === 'MJ: Artifact Versions'
                    ? (artVerInfo as never)
                    : n === 'MJ: Users'
                        ? ({ ID: usersEntityId, Name: 'MJ: Users' } as never)
                        : undefined,
        } as unknown as IMetadataProvider;

        const drawer = Object.create(RecordDigestDrawerComponent.prototype) as RecordDigestDrawerComponent;
        Object.assign(drawer, {
            cdr: { markForCheck: vi.fn() },
            navigationService: null,
            Provider: provider,
            EntityInfo: { ID: usersEntityId, Name: 'MJ: Users' },
            Record: { IsSaved: true, EntityInfo: { ID: usersEntityId, Name: 'MJ: Users' }, PrimaryKey: { ToCompactURLSegment: () => recordId }, ProviderToUse: provider },
            SelectedTypeKey: 'common.person.professional',
            EligibleTypes: [{ DigestTypeID: 'dt-1', TypeKey: 'common.person.professional', Name: 'Professional Dossier', SourceCount: 3 }],
            VersionOptions: [],
            Citations: [],
            PendingDisambiguations: [],
            ViewMode: 'loading',
            ShowDiff: false,
            CompareDiffLines: [],
            CompareError: null,
            activeCompareKey: null,
            compareLoadSeq: 0,
            dossierLoadSeq: 1,
            activeSelectionGen: 1,
            destroyed: false,
        });

        (drawer as unknown as {
            applyAuthorizedDossier: (out: Record<string, unknown>, history: Array<Record<string, unknown>>) => void;
        }).applyAuthorizedDossier(
            {
                Authorized: true,
                Found: true,
                RecordDigestID: 'rd-doc1-v3',
                DocumentID: 'doc-1',
                ArtifactID: 'art-1',
                ArtifactVersionID: 'artv-3',
                VersionNumber: 3,
                Status: 'Ready',
                MarkdownContent: 'First claim [1] and second evidence [2]. Second claim [2] and third [3].',
                Citations: [
                    { ClaimNumber: 1, Sequence: 1, SourceKey: 'src.a', EvidenceLocator: 'loc-1', ExcerptText: 'Excerpt 1', TrustTier: 'High' },
                    { ClaimNumber: 1, Sequence: 2, SourceKey: 'src.b', EvidenceLocator: 'loc-2', ExcerptText: 'Excerpt 2', TrustTier: 'High' },
                    { ClaimNumber: 2, Sequence: 1, SourceKey: 'src.b', EvidenceLocator: 'loc-2', ExcerptText: 'Excerpt 2', TrustTier: 'High' },
                    { ClaimNumber: 2, Sequence: 2, SourceKey: 'src.c', EvidenceLocator: 'loc-3', ExcerptText: 'Excerpt 3', TrustTier: 'Medium' },
                ],
                PendingDisambiguations: [
                    { CandidateID: 'c-1', CandidateLabel: 'Pending Match', Status: 'Pending', ConfidenceScore: 0.72 },
                    { CandidateID: 'c-2', CandidateLabel: 'Confirmed Match', Status: 'ConfirmedSame', ConfidenceScore: 0.95 },
                    { CandidateID: 'c-3', CandidateLabel: 'Rejected Match', Status: 'ConfirmedDifferent', ConfidenceScore: 0.41 },
                ],
            },
            [
                { RecordDigestID: 'rd-doc1-v3', DocumentID: 'doc-1', VersionNumber: 3, DigestTypeKey: 'common.person.professional', Status: 'Ready', IsRevoked: false },
                { RecordDigestID: 'rd-doc1-v1', DocumentID: 'doc-1', VersionNumber: 1, DigestTypeKey: 'common.person.professional', Status: 'Ready', IsRevoked: false },
                { RecordDigestID: 'rd-doc2-v2', DocumentID: 'doc-2', VersionNumber: 2, DigestTypeKey: 'common.person.professional', Status: 'Ready', IsRevoked: false },
            ],
        );

        // H8: 3 distinct evidence items aligned to MarkerNumber 1, 2, 3 and clickable #rd-cite-N links in artifact Content
        expect(drawer.Citations.map((c) => c.MarkerNumber)).toEqual([1, 2, 3]);
        expect(drawer.Citations.map((c) => c.SourceKey)).toEqual(['src.a', 'src.b', 'src.c']);
        expect(drawer.ActiveArtifactVersion?.Content).toContain('(#rd-cite-1)');
        expect(drawer.ActiveArtifactVersion?.Content).toContain('(#rd-cite-3)');

        // H9: VersionOptions strictly scoped to active DocumentID (doc-1) & exact vN-1 (v2) missing -> CanCompareWithPrevious is false!
        expect(drawer.VersionOptions.map((v) => v.RecordDigestID)).toEqual(['rd-doc1-v3', 'rd-doc1-v1']);
        expect(drawer.CanCompareWithPrevious).toBe(false);

        // H21: PendingDisambiguations excludes ConfirmedSame & ConfirmedDifferent candidates
        expect(drawer.PendingDisambiguations.map((c) => c.CandidateID)).toEqual(['c-1']);
    });

    it('H7: switching to v1 while a refresh is in flight drops the stale refresh response', async () => {
        const provider = createMockProvider('user-a', [{ ID: usersEntityId, Name: 'MJ: Users' }]);
        let resolveRefresh!: (val: unknown) => void;
        const refreshPromise = new Promise((r) => { resolveRefresh = r; });

        vi.spyOn(RecordDigestGetOrBuildOperation.prototype, 'Execute').mockReturnValue(refreshPromise as never);
        vi.spyOn(RecordDigestGetHistoryOperation.prototype, 'Execute').mockResolvedValue({
            Success: true,
            Output: {
                Versions: [
                    { RecordDigestID: 'rd-v2', DocumentID: 'doc-1', VersionNumber: 2, DigestTypeKey: 'common.person.professional', Status: 'Ready', IsRevoked: false },
                    { RecordDigestID: 'rd-v1', DocumentID: 'doc-1', VersionNumber: 1, DigestTypeKey: 'common.person.professional', Status: 'Ready', IsRevoked: false },
                ],
            },
        } as never);
        vi.spyOn(RecordDigestGetOperation.prototype, 'Execute').mockResolvedValue({
            Success: true,
            Output: {
                Authorized: true,
                Found: true,
                RecordDigestID: 'rd-v1',
                DocumentID: 'doc-1',
                VersionNumber: 1,
                MarkdownContent: 'Version 1 pinned body',
                Status: 'Ready',
                Citations: [],
                PendingDisambiguations: [],
            },
        } as never);

        const drawer = Object.create(RecordDigestDrawerComponent.prototype) as RecordDigestDrawerComponent;
        Object.assign(drawer, {
            cdr: { markForCheck: vi.fn() },
            navigationService: null,
            Provider: provider,
            EntityInfo: { ID: usersEntityId, Name: 'MJ: Users' },
            Record: { IsSaved: true, EntityInfo: { ID: usersEntityId, Name: 'MJ: Users' }, PrimaryKey: { ToCompactURLSegment: () => recordId }, ProviderToUse: provider },
            SelectedTypeKey: 'common.person.professional',
            SelectedVersionNumber: 2,
            EligibleTypes: [{ DigestTypeID: 'dt-1', TypeKey: 'common.person.professional', Name: 'Professional Dossier', SourceCount: 3 }],
            ViewMode: 'ready',
            ActiveDigest: { RecordDigestID: 'rd-v2', DocumentID: 'doc-1', VersionNumber: 2, MarkdownContent: 'v2' },
            VersionOptions: [
                { RecordDigestID: 'rd-v2', VersionNumber: 2, Status: 'Ready', AsOfAt: null, ActualCostUSD: 0, IsRevoked: false },
                { RecordDigestID: 'rd-v1', VersionNumber: 1, Status: 'Ready', AsOfAt: null, ActualCostUSD: 0, IsRevoked: false },
            ],
            Citations: [],
            PendingDisambiguations: [],
            ShowDiff: false,
            CompareDiffLines: [],
            CompareError: null,
            activeCompareKey: null,
            activeSelectionGen: 1,
            dossierLoadSeq: 1,
            compareLoadSeq: 0,
            buildSeq: 0,
            destroyed: false,
            pollTimer: null,
            cancelRetryTimer: null,
            activeBuildRequestKey: null,
            activeBuildDigestId: null,
            cancelRequestedForBuildSeq: null,
            DigestUpdated: { emit: vi.fn() },
        });

        const refreshCall = drawer.OnRefreshDigest('common.person.professional');
        // User switches to v1 before refresh completes
        await drawer.OnVersionChanged(1);
        expect(drawer.ActiveDigest?.RecordDigestID).toBe('rd-v1');

        // Stale refresh resolves late -> must NOT overwrite v1!
        resolveRefresh({
            Success: true,
            Output: {
                Status: 'Ready',
                RecordDigestID: 'rd-v3',
                VersionNumber: 3,
            },
        });
        await refreshCall;
        expect(drawer.ActiveDigest?.RecordDigestID).toBe('rd-v1');
    });

    it('H6: early CancelGeneration on NotFound retries boundedly and reconciles cleanly', async () => {
        vi.useFakeTimers();
        try {
            const provider = createMockProvider('user-a', [{ ID: usersEntityId, Name: 'MJ: Users' }]);
            let attempts = 0;
            vi.spyOn(RecordDigestCancelOperation.prototype, 'Execute').mockImplementation(async () => {
                attempts++;
                if (attempts === 1) {
                    return { Success: true, Output: { Cancelled: false, Status: 'NotFound' } } as never;
                }
                return { Success: true, Output: { Cancelled: true, Status: 'Cancelled' } } as never;
            });

            const drawer = Object.create(RecordDigestDrawerComponent.prototype) as RecordDigestDrawerComponent;
            Object.assign(drawer, {
                cdr: { markForCheck: vi.fn() },
                navigationService: null,
                Provider: provider,
                EntityInfo: { ID: usersEntityId, Name: 'MJ: Users' },
                Record: { IsSaved: true, EntityInfo: { ID: usersEntityId, Name: 'MJ: Users' }, PrimaryKey: { ToCompactURLSegment: () => recordId }, ProviderToUse: provider },
                SelectedTypeKey: 'common.person.professional',
                ViewMode: 'building',
                IsGenerating: true,
                ActiveDigest: null,
                activeBuildRequestKey: 'idem-early-1',
                activeBuildDigestId: null,
                activeSelectionGen: 1,
                dossierLoadSeq: 1,
                buildSeq: 1,
                cancelRequestedForBuildSeq: null,
                destroyed: false,
                pollTimer: null,
                cancelRetryTimer: null,
            });

            await drawer.CancelGeneration();
            await vi.advanceTimersByTimeAsync(1500);
            expect(attempts).toBeGreaterThanOrEqual(2);
            expect(drawer.IsGenerating).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it('M4: surfaces BuildSkippedNotice when GetOrBuild returns BuildSkippedReason on stale cache', async () => {
        const provider = createMockProvider('user-a', [{ ID: usersEntityId, Name: 'MJ: Users' }]);
        vi.spyOn(RecordDigestGetOrBuildOperation.prototype, 'Execute').mockResolvedValue({
            Success: true,
            Output: {
                RecordDigestID: 'rd-stale-1',
                DocumentID: 'doc-1',
                ArtifactVersionID: 'av-1',
                ArtifactID: 'art-1',
                VersionNumber: 2,
                Status: 'Ready',
                ReusedExisting: true,
                ActualCostUSD: 0,
                CitationCount: 1,
                PendingDisambiguationCount: 0,
                BuildSkippedReason: 'InsufficientBuilderAuthorization',
            },
        } as never);
        vi.spyOn(RecordDigestGetOperation.prototype, 'Execute').mockResolvedValue({
            Success: true,
            Output: {
                Authorized: true,
                RecordDigestID: 'rd-stale-1',
                DocumentID: 'doc-1',
                ArtifactID: 'art-1',
                ArtifactVersionID: 'av-1',
                VersionNumber: 2,
                Status: 'Ready',
                MarkdownContent: '# Cached digest',
                Citations: [],
                PendingDisambiguations: [],
                AvailableVersions: [],
            },
        } as never);
        vi.spyOn(RecordDigestGetHistoryOperation.prototype, 'Execute').mockResolvedValue({
            Success: true,
            Output: { Versions: [] },
        } as never);

        const drawer = Object.create(RecordDigestDrawerComponent.prototype) as RecordDigestDrawerComponent;
        Object.assign(drawer, {
            cdr: { markForCheck: vi.fn() },
            navigationService: null,
            Provider: provider,
            EntityInfo: { ID: usersEntityId, Name: 'MJ: Users' },
            Record: { IsSaved: true, EntityInfo: { ID: usersEntityId, Name: 'MJ: Users' }, PrimaryKey: { ToCompactURLSegment: () => recordId }, ProviderToUse: provider },
            SelectedTypeKey: 'common.person.professional',
            ViewMode: 'dossier',
            IsGenerating: false,
            ErrorMessage: null,
            BuildSkippedNotice: null,
            ActiveDigest: null,
            activeBuildRequestKey: null,
            activeBuildDigestId: null,
            activeSelectionGen: 1,
            dossierLoadSeq: 1,
            buildSeq: 1,
            cancelRequestedForBuildSeq: null,
            destroyed: false,
            pollTimer: null,
            cancelRetryTimer: null,
            DigestUpdated: { emit: vi.fn() },
        });

        await drawer.GenerateSelectedDigest();
        expect(drawer.BuildSkippedNotice).toContain('do not have permission to generate a new version');
        expect(drawer.IsGenerating).toBe(false);

        // Verify the drawer template actually renders <mj-alert ... data-testid="rdd-build-skipped-alert">
        const fs = await import('node:fs');
        const path = await import('node:path');
        const drawerSrc = fs.readFileSync(
            path.resolve(__dirname, '../record-digest-drawer.component.ts'),
            'utf8',
        );
        expect(drawerSrc).toContain('<mj-alert');
        expect(drawerSrc).toContain('data-testid="rdd-build-skipped-alert"');
        expect(drawerSrc).toContain('{{ BuildSkippedNotice }}');

        // Verify FORBIDDEN on forced Refresh shows plain permission message (not raw server error)
        vi.spyOn(RecordDigestRefreshOperation.prototype, 'Execute').mockResolvedValueOnce({
            Success: false,
            ResultCode: 'FORBIDDEN',
            ErrorMessage: 'Permission denied: raw internal detail',
        } as never);
        await drawer.OnRefreshDigest('common.person.professional');
        expect(drawer.ErrorMessage).toBe('You do not have permission to generate or refresh this digest.');
        expect(drawer.ErrorMessage).not.toContain('raw internal detail');

        // Verify deferred-cancel branch does NOT say "build completed" when server returns stale BuildSkippedReason
        let resolveStale!: (value: unknown) => void;
        vi.spyOn(RecordDigestGetOrBuildOperation.prototype, 'Execute').mockImplementationOnce(
            () => new Promise((r) => { resolveStale = r; }) as never,
        );
        const genPromise = drawer.GenerateSelectedDigest();
        (drawer as unknown as { cancelRequestedForBuildSeq: number | null; buildSeq: number }).cancelRequestedForBuildSeq =
            (drawer as unknown as { buildSeq: number }).buildSeq;
        resolveStale({
            Success: true,
            Output: {
                RecordDigestID: 'rd-stale-1',
                DocumentID: 'doc-1',
                ArtifactVersionID: 'av-1',
                ArtifactID: 'art-1',
                VersionNumber: 2,
                Status: 'Ready',
                ReusedExisting: true,
                ActualCostUSD: 0,
                CitationCount: 1,
                PendingDisambiguationCount: 0,
                BuildSkippedReason: 'InsufficientBuilderAuthorization',
            },
        });
        await genPromise;
        expect(drawer.ErrorMessage).toBeNull();
        expect(drawer.BuildSkippedNotice).toContain('do not have permission to generate a new version');
    });
});
