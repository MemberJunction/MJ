import '@angular/compiler';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { BaseEntity, EntityInfo, IMetadataProvider } from '@memberjunction/core';
import {
    DEFAULT_PINNED_TOOLBAR_ACTIONS,
    type FormToolbarActionLifecycleContext,
} from '@memberjunction/ng-base-forms';
import { RecordDigestsToolbarAction } from '../record-digests-toolbar-action';
import { RecordDigestDrawerService } from '../record-digest-drawer.service';
import { RecordDigestFormPanel } from '../record-digest-form-panel.component';
import {
    EnsureDigestTypesLoaded,
    InvalidateDigestTypesCache,
} from '../record-digest-type-cache';

function makeMockProvider(options: {
    digestTypes?: Array<{
        ID: string;
        EntityID: string;
        TypeKey: string;
        Name: string;
        Description: string | null;
        MaxCostUSD: number;
        TargetWords: number;
        Status: string;
    }>;
    readyDigests?: Array<{
        ID: string;
        RecordDigestTypeID: string;
        VersionNumber: number;
        AsOfAt: string;
        Status: string;
        SourceCount: number;
    }>;
}) {
    const runViewSpy = vi.fn(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Record Digests') {
            return { Success: true, Results: options.readyDigests ?? [] };
        }
        return { Success: true, Results: [] };
    });
    const runViewsSpy = vi.fn(async (queries: Array<{ EntityName: string }>) =>
        queries.map((q) => {
            if (q.EntityName === 'MJ: Record Digest Types') {
                return { Success: true, Results: options.digestTypes ?? [] };
            }
            if (q.EntityName === 'MJ: Record Digest Type Sources') {
                return { Success: true, Results: [] };
            }
            return { Success: true, Results: [] };
        }),
    );

    const provider = {
        RunView: runViewSpy,
        RunViews: runViewsSpy,
        RouteOperation: vi.fn(async () => ({ Success: false })),
    } as unknown as IMetadataProvider;

    return { provider, runViewSpy, runViewsSpy };
}

function makeMockRecord(entityId: string, recordId: string): { record: BaseEntity; entityInfo: EntityInfo } {
    const entityInfo = {
        ID: entityId,
        Name: 'MJ_BizApps_Common: People',
        DisplayNameOrName: 'People',
    } as unknown as EntityInfo;

    const record = {
        IsSaved: true,
        EntityInfo: entityInfo,
        PrimaryKey: {
            ToCompactURLSegment: () => recordId,
        },
        GetAll: () => ({ Name: 'Claire Dubois' }),
    } as unknown as BaseEntity;

    return { record, entityInfo };
}

describe('RecordDigestsToolbarAction & RecordDigestFormPanel', () => {
    const ENTITY_WITH_DIGEST = '11111111-1111-4111-8111-111111111111';
    const ENTITY_WITHOUT_DIGEST = '99999999-9999-4999-8999-999999999999';
    const RECORD_ID = '22222222-2222-4222-8222-222222222222';
    const DIGEST_TYPE_ID = '33333333-3333-4333-8333-333333333333';

    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('keeps digests strictly out of DEFAULT_PINNED_TOOLBAR_ACTIONS (unpinned by default)', () => {
        expect(DEFAULT_PINNED_TOOLBAR_ACTIONS).not.toContain('digests');
    });

    it('issues ZERO per-record network queries when unpinned or on entities with 0 digest types', async () => {
        const { provider, runViewSpy } = makeMockProvider({
            digestTypes: [
                {
                    ID: DIGEST_TYPE_ID,
                    EntityID: ENTITY_WITH_DIGEST,
                    TypeKey: 'common.person.professional',
                    Name: 'Executive Dossier',
                    Description: 'Cited executive summary',
                    MaxCostUSD: 0.35,
                    TargetWords: 450,
                    Status: 'Active',
                },
            ],
            readyDigests: [
                {
                    ID: '44444444-4444-4444-8444-444444444444',
                    RecordDigestTypeID: DIGEST_TYPE_ID,
                    VersionNumber: 2,
                    AsOfAt: '2026-12-30T10:00:00Z',
                    Status: 'Ready',
                    SourceCount: 4,
                },
            ],
        });

        InvalidateDigestTypesCache(provider);
        await EnsureDigestTypesLoaded(provider);

        const action = new RecordDigestsToolbarAction();
        const setBadge = vi.fn();
        const reqCd = vi.fn();

        // 1. Entity with 0 digest types -> not applicable, 0 RunView calls
        const noDigest = makeMockRecord(ENTITY_WITHOUT_DIGEST, RECORD_ID);
        const noDigestCtx = {
            Record: noDigest.record,
            EntityInfo: noDigest.entityInfo,
            Provider: provider,
            EditMode: false,
            IsDirty: false,
            IsPinned: true,
            IsVisibleOnBar: true,
            FormComponent: null,
            SetBadge: setBadge,
            SetLoading: vi.fn(),
            SetDisabled: vi.fn(),
            SetActive: vi.fn(),
            SetRecordLinksDrawerOpen: vi.fn(),
            IsRecordLinksDrawerOpen: () => false,
            SetLinksSummary: vi.fn(),
            RequestChangeDetection: reqCd,
        } as unknown as FormToolbarActionLifecycleContext;

        expect(action.IsApplicable(noDigestCtx)).toBe(false);
        await action.OnPrewarm(noDigestCtx);
        expect(runViewSpy).not.toHaveBeenCalled();

        // 2. Entity WITH digest type, but UNPINNED -> applicable, 0 per-record RunView calls
        const withDigest = makeMockRecord(ENTITY_WITH_DIGEST, RECORD_ID);
        const unpinnedCtx = {
            ...noDigestCtx,
            Record: withDigest.record,
            EntityInfo: withDigest.entityInfo,
            IsPinned: false,
            IsVisibleOnBar: false,
        } as unknown as FormToolbarActionLifecycleContext;

        expect(action.IsApplicable(unpinnedCtx)).toBe(true);
        await action.OnPrewarm(unpinnedCtx);
        expect(runViewSpy).not.toHaveBeenCalled();

        // 3. User pins the Digests button -> prewarms badge count via 1 lightweight RunView
        const pinnedCtx = {
            ...unpinnedCtx,
            IsPinned: true,
            IsVisibleOnBar: true,
        } as unknown as FormToolbarActionLifecycleContext;
        await action.OnPinStateChanged(pinnedCtx, true);
        expect(runViewSpy).toHaveBeenCalledTimes(1);
        expect(setBadge).toHaveBeenCalledWith(1);
    });

    it('opens RecordDigestDrawerService via ctx.Injector on OnExecute', () => {
        const { provider } = makeMockProvider({});
        const { record, entityInfo } = makeMockRecord(ENTITY_WITH_DIGEST, RECORD_ID);
        const closeSpy = vi.fn();
        const openSpy = vi.fn(() => ({ Close: closeSpy }));
        const setActive = vi.fn();

        const ctx = {
            Record: record,
            EntityInfo: entityInfo,
            Provider: provider,
            EditMode: false,
            IsDirty: false,
            IsPinned: false,
            IsVisibleOnBar: false,
            FormComponent: null,
            Injector: {
                get: (token: unknown) => (token === RecordDigestDrawerService ? { Open: openSpy } : null),
            },
            SetBadge: vi.fn(),
            SetLoading: vi.fn(),
            SetDisabled: vi.fn(),
            SetActive: setActive,
            SetRecordLinksDrawerOpen: vi.fn(),
            IsRecordLinksDrawerOpen: () => false,
            SetLinksSummary: vi.fn(),
            RequestChangeDetection: vi.fn(),
        } as unknown as FormToolbarActionLifecycleContext;

        const action = new RecordDigestsToolbarAction();
        action.OnExecute(ctx);

        expect(openSpy).toHaveBeenCalledTimes(1);
        expect(setActive).toHaveBeenCalledWith(true);

        action.OnDestroy();
        expect(closeSpy).toHaveBeenCalledTimes(1);
    });

    it('RecordDigestFormPanel strictly self-hides (0 DOM, 0 queries) on non-digest entities and 0-digest records, and hydrates when Ready digests exist', async () => {
        const { provider, runViewSpy } = makeMockProvider({
            digestTypes: [
                {
                    ID: DIGEST_TYPE_ID,
                    EntityID: ENTITY_WITH_DIGEST,
                    TypeKey: 'common.person.professional',
                    Name: 'Executive Dossier',
                    Description: 'Cited executive summary',
                    MaxCostUSD: 0.35,
                    TargetWords: 450,
                    Status: 'Active',
                },
            ],
            readyDigests: [],
        });

        InvalidateDigestTypesCache(provider);

        const panel = Object.create(RecordDigestFormPanel.prototype) as RecordDigestFormPanel;
        const priv = panel as unknown as {
            cdr: { markForCheck: () => void };
            drawerService: { Open: ReturnType<typeof vi.fn> };
            loadSequence: number;
            resolveProvider: () => IMetadataProvider;
        };
        priv.cdr = { markForCheck: vi.fn() };
        priv.drawerService = { Open: vi.fn() };
        priv.loadSequence = 0;
        priv.resolveProvider = () => provider;
        panel.ActiveDigests = [];

        // 1. Entity with 0 digest types -> 0 per-record queries, ActiveDigests stays empty
        panel.Record = makeMockRecord(ENTITY_WITHOUT_DIGEST, RECORD_ID).record;
        await panel.Refresh();
        expect(panel.ActiveDigests).toHaveLength(0);
        expect(runViewSpy).not.toHaveBeenCalled();

        // 2. Entity with digest type, but 0 Ready digests for this record -> ActiveDigests stays empty
        panel.Record = makeMockRecord(ENTITY_WITH_DIGEST, RECORD_ID).record;
        await panel.Refresh();
        expect(panel.ActiveDigests).toHaveLength(0);
        expect(runViewSpy).toHaveBeenCalledTimes(1);

        // 3. Record WITH an active Ready digest -> populates card and opens drawer on click
        const { provider: providerWithReady } = makeMockProvider({
            digestTypes: [
                {
                    ID: DIGEST_TYPE_ID,
                    EntityID: ENTITY_WITH_DIGEST,
                    TypeKey: 'common.person.professional',
                    Name: 'Executive Dossier',
                    Description: 'Cited executive summary',
                    MaxCostUSD: 0.35,
                    TargetWords: 450,
                    Status: 'Active',
                },
            ],
            readyDigests: [
                {
                    ID: '55555555-5555-4555-8555-555555555555',
                    RecordDigestTypeID: DIGEST_TYPE_ID,
                    VersionNumber: 3,
                    AsOfAt: '2026-12-30T11:00:00Z',
                    Status: 'Ready',
                    SourceCount: 5,
                },
            ],
        });
        InvalidateDigestTypesCache(providerWithReady);
        priv.resolveProvider = () => providerWithReady;
        await panel.Refresh();

        expect(panel.ActiveDigests).toHaveLength(1);
        expect(panel.ActiveDigests[0].DigestTypeName).toBe('Executive Dossier');
        expect(panel.ActiveDigests[0].VersionNumber).toBe(3);

        panel.OpenFullDossier(panel.ActiveDigests[0], false);
        expect(priv.drawerService.Open).toHaveBeenCalledTimes(1);
    });
});
