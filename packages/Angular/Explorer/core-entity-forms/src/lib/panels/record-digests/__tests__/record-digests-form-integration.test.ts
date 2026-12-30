import '@angular/compiler';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { BaseEntity, EntityInfo, type IMetadataProvider, RunView } from '@memberjunction/core';
import {
    RecordDigestCancelOperation,
    RecordDigestCompareOperation,
    RecordDigestGetHistoryOperation,
    RecordDigestGetOperation,
    RecordDigestGetOrBuildOperation,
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
        expect(openArtifactSpy).toHaveBeenCalledWith('art-1111', 'ICF Member Executive Dossier — Claire Dubois');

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
