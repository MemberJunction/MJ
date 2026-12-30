import '@angular/compiler';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IMetadataProvider, RunView, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import {
  ArtifactMetadataEngine,
  ArtifactPermissionEngine,
  type ArtifactPreviewSnapshot,
  FileStorageEngineBase,
  MJArtifactTypeEntity,
} from '@memberjunction/core-entities';
import {
  LoadArtifactVersionConfigurations,
  LoadLibraryFirstPage,
  VERSION_METADATA_FIELDS,
} from '../lib/components/library/library-workspace-data';
import { LibraryWorkspaceComponent } from '../lib/components/library/library-workspace.component';
import { LibraryFullViewComponent } from '../lib/components/library/library-full-view.component';

const USER = {
  ID: '11111111-1111-4111-8111-111111111111',
  Name: 'Perf User',
  Email: 'perf@example.com',
} as UserInfo;

const ENV_ID = '22222222-2222-4222-8222-222222222222';
const DOC_TYPE_ID = '33333333-3333-4333-8333-333333333333';

const TYPES: MJArtifactTypeEntity[] = [
  {
    ID: DOC_TYPE_ID,
    Name: 'Markdown Document',
    DriverClass: 'MarkdownArtifactViewerPlugin',
    ContentType: 'text/markdown',
    IsEnabled: true,
  } as MJArtifactTypeEntity,
];

function makeUuid(prefix: string, i: number): string {
  return `${prefix}-0000-4000-8000-${String(i).padStart(12, '0')}`;
}

function ok<T>(rows: T[], total = rows.length): RunViewResult<T> {
  return {
    Success: true,
    Results: rows,
    RowCount: rows.length,
    TotalRowCount: total,
    ExecutionTime: 1,
    ErrorMessage: '',
    UserViewRunID: '',
  };
}

describe('Library load performance regressions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function measureFirstPageForCount(itemCount: number) {
    const ownedIds = Array.from({ length: itemCount }, (_u, i) => makeUuid('aaaaaaaa', i + 1));
    const colIds = Array.from({ length: 5 }, (_u, i) => makeUuid('cccccccc', i + 1));
    const batches: RunViewParams[][] = [];

    const rv = {
      RunViews: vi.fn(async (queries: RunViewParams[]): Promise<RunViewResult[]> => {
        batches.push(queries);
        return queries.map((q): RunViewResult => {
          const filter = typeof q.ExtraFilter === 'string' ? q.ExtraFilter : '';
          if (q.EntityName === 'MJ: Artifacts' && filter.includes(`UserID='${USER.ID}'`)) {
            const page = ownedIds.slice(q.StartRow ?? 0, (q.StartRow ?? 0) + (q.MaxRows ?? 200));
            return ok(
              page.map((id, idx) => ({
                ID: id,
                Name: `Artifact ${idx + 1}`,
                TypeID: DOC_TYPE_ID,
                UserID: USER.ID,
                EnvironmentID: ENV_ID,
                __mj_UpdatedAt: new Date(Date.UTC(2026, 11, 1, 0, idx)),
              })),
              ownedIds.length,
            );
          }
          if (q.EntityName === 'MJ: Collections' && filter.includes(`OwnerID='${USER.ID}'`)) {
            return ok(colIds.map((id, idx) => ({ ID: id, Name: `Col ${idx + 1}`, OwnerID: USER.ID, EnvironmentID: ENV_ID })));
          }
          if (q.EntityName === 'MJ: Artifact Versions') {
            return ok(
              ownedIds.slice(0, 200).map((artId, idx) => ({
                ID: makeUuid('bbbbbbbb', idx + 1),
                ArtifactID: artId,
                VersionNumber: 3,
                Name: `v3`,
                Description: null,
                ContentMode: 'Text',
                MimeType: 'text/markdown',
                FileName: null,
                __mj_UpdatedAt: new Date(Date.UTC(2026, 11, 1, 0, idx)),
              })),
            );
          }
          return ok([]);
        });
      }),
    } as unknown as RunView;

    const result = await LoadLibraryFirstPage(rv, USER, ENV_ID, 200);
    return { result, batches };
  }

  it('keeps RunViews batch count flat O(1) across 10 vs 500 items and never fetches Content or Configuration on initial list load', async () => {
    const small = await measureFirstPageForCount(10);
    const large = await measureFirstPageForCount(500);

    // Flat collections + owned artifacts complete in exactly 2 RunViews round-trips regardless of library size
    expect(small.batches.length).toBe(2);
    expect(large.batches.length).toBe(2);

    for (const batch of [...small.batches, ...large.batches]) {
      for (const q of batch) {
        if (q.EntityName === 'MJ: Artifact Versions') {
          expect(q.Fields).toEqual(VERSION_METADATA_FIELDS);
          expect(q.Fields).not.toContain('Content');
          expect(q.Fields).not.toContain('Configuration');
          expect(q.SkipTotalRowCount).toBe(true);
        }
      }
    }
    expect(large.result.Scoped.Artifacts).toHaveLength(200);
    expect(large.result.TotalArtifactCount).toBe(500);
  });

  it('lazily fetches Configuration only for requested latest-version IDs via LoadArtifactVersionConfigurations', async () => {
    const queries: RunViewParams[] = [];
    const rv = {
      RunViews: vi.fn(async (batch: RunViewParams[]): Promise<RunViewResult[]> => {
        queries.push(...batch);
        return [
          ok([
            {
              ID: makeUuid('bbbbbbbb', 1),
              ArtifactID: makeUuid('aaaaaaaa', 1),
              Configuration: JSON.stringify({ posterFileId: makeUuid('eeeeeeee', 1) }),
            },
          ]),
        ];
      }),
    } as unknown as RunView;

    const configs = await LoadArtifactVersionConfigurations(rv, USER, [
      makeUuid('bbbbbbbb', 1),
      makeUuid('bbbbbbbb', 1), // duplicate should be deduped
    ]);

    expect(queries).toHaveLength(1);
    expect(queries[0].EntityName).toBe('MJ: Artifact Versions');
    expect(queries[0].Fields).toEqual(['ID', 'ArtifactID', 'Configuration']);
    expect(queries[0].Fields).not.toContain('Content');
    expect(queries[0].SkipTotalRowCount).toBe(true);
    expect(configs.size).toBe(1);
  });

  it('memoizes FilteredItems across repeated change-detection reads and uses O(1) IsItemSelected', () => {
    const comp = Object.create(LibraryWorkspaceComponent.prototype) as LibraryWorkspaceComponent;
    const itemA = {
      Id: makeUuid('aaaaaaaa', 1),
      Name: 'Quarterly Memo',
      Description: 'Board summary',
      TypeName: 'Markdown Document',
      Category: 'documents',
      IsOwnedByCurrentUser: true,
      IsSharedWithMe: false,
      IsStarred: false,
      CollectionIds: [],
      CollectionNames: [],
    };
    Object.assign(comp as object, {
      SurfaceMode: 'hub',
      HubTab: 'overview',
      NavigatorSection: 'all',
      SelectedCollectionId: null,
      SelectedDriveId: null,
      CategoryFilter: 'all',
      OwnershipFilter: 'all',
      SearchQuery: '',
      ActiveArtifactId: itemA.Id,
      AllItems: [itemA],
    });

    const first = comp.FilteredItems;
    const second = comp.FilteredItems;
    expect(second).toBe(first);
    expect(comp.IsItemSelected(itemA.Id)).toBe(true);
    expect(comp.IsItemSelected(makeUuid('aaaaaaaa', 2))).toBe(false);

    comp.SearchQuery = 'board';
    const filtered = comp.FilteredItems;
    expect(filtered).not.toBe(first);
    expect(filtered).toHaveLength(1);
  });

  it('parallelizes ArtifactMetadataEngine.Config with LoadLibraryFirstPage and FileStorageEngineBase.Config', async () => {
    let configStarted = false;
    let firstPageStartedBeforeConfigFinished = false;
    let resolveConfig!: () => void;
    const configGate = new Promise<void>((res) => {
      resolveConfig = res;
    });

    vi.spyOn(ArtifactMetadataEngine.Instance, 'Config').mockImplementation(async () => {
      configStarted = true;
      await configGate;
    });
    vi.spyOn(ArtifactMetadataEngine.Instance, 'ArtifactTypes', 'get').mockReturnValue(TYPES);
    vi.spyOn(FileStorageEngineBase.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(FileStorageEngineBase.Instance, 'AccountsWithProviders', 'get').mockReturnValue([]);
    vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(async (queries: RunViewParams[]) => {
      if (configStarted) {
        firstPageStartedBeforeConfigFinished = true;
      }
      resolveConfig();
      return queries.map(() => ok([]));
    });

    const comp = Object.create(LibraryWorkspaceComponent.prototype) as LibraryWorkspaceComponent;
    const provider = { CurrentUser: USER } as unknown as IMetadataProvider;
    Object.defineProperty(comp, 'ProviderToUse', { configurable: true, get: () => provider });
    Object.assign(comp as object, {
      CurrentUser: USER,
      EnvironmentId: ENV_ID,
      ArtifactPageSize: 200,
      ShowCardThumbnails: false,
      SearchQuery: '',
      CategoryFilter: 'all',
      OwnershipFilter: 'all',
      reloadGeneration: 0,
      isDestroyed: false,
      AllItems: [],
      FlatCollections: [],
      CollectionTree: [],
      ConnectedDrives: [],
      StarredArtifactIds: new Set<string>(),
      ExpandedCollectionIds: new Set<string>(),
      collectionPermByColId: new Map(),
      LoadComplete: { emit: vi.fn() },
      StateChange: { emit: vi.fn() },
      cdr: { markForCheck: vi.fn(), detectChanges: vi.fn() },
      iconService: { GetArtifactIcon: () => 'fa-solid fa-file' },
      prefetch: { Take: vi.fn().mockResolvedValue(null) },
    });

    await comp.ReloadWorkspaceData();
    expect(firstPageStartedBeforeConfigFinished).toBe(true);
  });

  it('LibraryFullViewComponent batches collection permissions and excludes Content/Configuration from version lookup', async () => {
    const colA = makeUuid('cccccccc', 1);
    const colB = makeUuid('cccccccc', 2);
    const ver1 = makeUuid('bbbbbbbb', 1);
    const art1 = makeUuid('aaaaaaaa', 1);

    const singleSpy = vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolveCollectionAncestryPermissions');
    const batchSpy = vi
      .spyOn(ArtifactPermissionEngine.Instance, 'ResolveCollectionAncestryPermissionsBatch')
      .mockResolvedValue(
        new Map([
          [colA, { CollectionID: colA, CanRead: true, CanEdit: false, CanDelete: false, CanShare: false, Source: 'CollectionPermission', Reason: 'Shared' }],
          [colB, { CollectionID: colB, CanRead: false, CanEdit: false, CanDelete: false, CanShare: false, Source: 'Denied', Reason: 'Denied' }],
        ]),
      );
    vi.spyOn(ArtifactPermissionEngine.Instance, 'BuildReadableArtifactIdSet').mockResolvedValue(
      new Set([art1.toLowerCase()]),
    );

    const capturedParams: RunViewParams[] = [];
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn(async (params: RunViewParams) => {
        capturedParams.push(params);
        if (params.EntityName === 'MJ: Collections') {
          return ok([
            { ID: colA, Name: 'Shared A', OwnerID: makeUuid('99999999', 1), ParentID: null },
            { ID: colB, Name: 'Hidden B', OwnerID: makeUuid('99999999', 1), ParentID: null },
          ]);
        }
        if (params.EntityName === 'MJ: Collection Artifacts') {
          return ok([{ ID: makeUuid('dddddddd', 1), CollectionID: colA, ArtifactVersionID: ver1 }]);
        }
        if (params.EntityName === 'MJ: Artifact Versions') {
          return ok([{ ID: ver1, ArtifactID: art1 }]);
        }
        if (params.EntityName === 'MJ: Artifacts') {
          return ok([{ ID: art1, Name: 'Doc 1' }]);
        }
        return ok([]);
      }),
    } as unknown as RunView);

    const comp = new LibraryFullViewComponent();
    comp.CurrentUser = USER;
    comp.EnvironmentId = ENV_ID;
    // Root level: exercises batched ResolveCollectionAncestryPermissionsBatch across top-level collections
    comp.CurrentCollectionId = null;
    await comp.LoadCollections();

    expect(singleSpy).not.toHaveBeenCalled();
    expect(batchSpy).toHaveBeenCalledTimes(1);

    // Collection view: exercises lightweight version lookup without Content/Configuration
    comp.CurrentCollectionId = colA;
    await comp.LoadCollections();

    const versionQuery = capturedParams.find((p) => p.EntityName === 'MJ: Artifact Versions');
    expect(versionQuery?.ResultType).toBe('simple');
    expect(versionQuery?.Fields).toEqual(['ID', 'ArtifactID']);
    expect(versionQuery?.SkipTotalRowCount).toBe(true);
  });

  it('defers card Configuration hydration via IntersectionObserver until cards enter the viewport', async () => {
    const origIO = globalThis.IntersectionObserver;
    let observerCallback: IntersectionObserverCallback | null = null;
    const observedEls: Element[] = [];

    class FakeIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '200px 0px';
      readonly thresholds = [0];
      constructor(cb: IntersectionObserverCallback) {
        observerCallback = cb;
      }
      observe(el: Element): void {
        observedEls.push(el);
      }
      unobserve(): void {
        // noop
      }
      disconnect(): void {
        // noop
      }
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
    }

    globalThis.IntersectionObserver = FakeIntersectionObserver as unknown as typeof IntersectionObserver;

    try {
      const verVisible = makeUuid('bbbbbbbb', 1);
      const verOffscreen = makeUuid('bbbbbbbb', 2);
      const artVisible = makeUuid('aaaaaaaa', 1);
      const artOffscreen = makeUuid('aaaaaaaa', 2);
      const fetchedBatches: RunViewParams[][] = [];

      const expectedSnapshot: ArtifactPreviewSnapshot = {
        Kind: 'doc',
        Heading: 'Visible Memo',
        Excerpt: 'Executive summary',
      };

      vi.spyOn(ArtifactMetadataEngine.Instance, 'ArtifactTypes', 'get').mockReturnValue(TYPES);
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunViews: vi.fn(async (queries: RunViewParams[]): Promise<RunViewResult[]> => {
          fetchedBatches.push(queries);
          return [
            ok([
              {
                ID: verVisible,
                ArtifactID: artVisible,
                Configuration: JSON.stringify({
                  previewSnapshot: expectedSnapshot,
                }),
              },
            ]),
          ];
        }),
      } as unknown as RunView);

      const elVisible = {
        getAttribute: (k: string) => (k === 'data-artifact-id' ? artVisible : null),
        getBoundingClientRect: () => ({ width: 240, height: 260, top: 0, left: 0, bottom: 260, right: 240, x: 0, y: 0, toJSON: () => ({}) }),
      } as unknown as HTMLElement;
      const elOffscreen = {
        getAttribute: (k: string) => (k === 'data-artifact-id' ? artOffscreen : null),
        getBoundingClientRect: () => ({ width: 240, height: 260, top: 2000, left: 0, bottom: 2260, right: 240, x: 0, y: 2000, toJSON: () => ({}) }),
      } as unknown as HTMLElement;

      const comp = Object.create(LibraryWorkspaceComponent.prototype) as LibraryWorkspaceComponent;
      const provider = { CurrentUser: USER } as unknown as IMetadataProvider;
      Object.defineProperty(comp, 'ProviderToUse', { configurable: true, get: () => provider });
      Object.assign(comp as object, {
        CurrentUser: USER,
        EnvironmentId: ENV_ID,
        ShowCardThumbnails: true,
        isDestroyed: false,
        reloadGeneration: 1,
        observedCardElements: new Map<Element, string>(),
        hydratedPreviewVersionIds: new Set<string>(),
        pendingPreviewVersionIds: new Set<string>(),
        versionConfigCache: new Map<string, string | null>(),
        posterUrlCache: new Map(),
        failedPosterKeys: new Set<string>(),
        posterUrlInFlight: new Map(),
        cdr: { markForCheck: vi.fn(), detectChanges: vi.fn() },
        cardElements: {
          toArray: () => [{ nativeElement: elVisible }, { nativeElement: elOffscreen }],
        },
        AllItems: [
          {
            Id: artVisible,
            LatestVersionId: verVisible,
            Name: 'Visible Memo',
            Description: '',
            TypeId: DOC_TYPE_ID,
            TypeName: 'Markdown Document',
            DriverClass: 'MarkdownArtifactViewerPlugin',
            PreviewSnapshot: null,
            ThumbnailDataUrl: null,
            PosterFileId: null,
            PosterUrl: null,
          },
          {
            Id: artOffscreen,
            LatestVersionId: verOffscreen,
            Name: 'Offscreen Memo',
            Description: '',
            TypeId: DOC_TYPE_ID,
            TypeName: 'Markdown Document',
            DriverClass: 'MarkdownArtifactViewerPlugin',
            PreviewSnapshot: null,
            ThumbnailDataUrl: null,
            PosterFileId: null,
            PosterUrl: null,
          },
        ],
      });

      // Trigger scheduling — with real layout, NO Configuration query should run before intersection!
      (comp as unknown as { scheduleCardPreviewAndPosterHydration: (items: unknown[]) => void }).scheduleCardPreviewAndPosterHydration(comp.AllItems);
      await Promise.resolve();
      await Promise.resolve();

      expect(observedEls).toHaveLength(2);
      expect(fetchedBatches).toHaveLength(0);

      // Simulate only elVisible entering the viewport
      observerCallback!(
        [
          {
            isIntersecting: true,
            target: elVisible,
          } as unknown as IntersectionObserverEntry,
        ],
        {} as IntersectionObserver,
      );
      await new Promise((r) => setTimeout(r, 10));

      expect(fetchedBatches).toHaveLength(1);
      expect(String(fetchedBatches[0][0].ExtraFilter)).toContain(verVisible);
      expect(String(fetchedBatches[0][0].ExtraFilter)).not.toContain(verOffscreen);
      const hydratedSnap = comp.AllItems[0].PreviewSnapshot;
      expect(hydratedSnap?.Kind).toBe('doc');
      if (hydratedSnap?.Kind === 'doc') {
        expect(hydratedSnap.Heading).toBe('Visible Memo');
        expect(hydratedSnap.Excerpt).toBe('Executive summary');
      }
      expect(comp.AllItems[1].PreviewSnapshot).toBeNull();

      // H3: Switching Provider.CurrentUser (even with an observer intersection firing BEFORE ngDoCheck
      // and lastPosterScopeKey=null) must synchronously invalidate the previous principal's workspace
      // and previews rather than overwriting lastWorkspaceScopeKey or leaving prior items visible.
      Object.assign(comp as object, {
        CategoryFilter: 'all',
        OwnershipFilter: 'all',
        SearchQuery: '',
        lastPosterScopeKey: null,
      });
      Object.assign(provider as object, {
        CurrentUser: { ID: makeUuid('ffffffff', 3), Name: 'Other User', Email: 'other@example.com' },
      });
      observerCallback!(
        [
          {
            isIntersecting: true,
            target: elOffscreen,
          } as unknown as IntersectionObserverEntry,
        ],
        {} as IntersectionObserver,
      );
      await Promise.resolve();
      comp.ngDoCheck();

      expect(comp.AllItems.some((item) => Boolean(item.PreviewSnapshot))).toBe(false);
      expect(comp.FilteredItems).toHaveLength(0);
      // No Configuration query should have fired for elOffscreen after the principal switched!
      expect(fetchedBatches).toHaveLength(1);
    } finally {
      globalThis.IntersectionObserver = origIO;
    }
  });

  it('rejects stale LoadMoreArtifacts pages, deep-link hydrations, and open dialog references on scope change (H3)', async () => {
    vi.spyOn(ArtifactMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(ArtifactMetadataEngine.Instance, 'ArtifactTypes', 'get').mockReturnValue(TYPES);
    vi.spyOn(FileStorageEngineBase.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(FileStorageEngineBase.Instance, 'AccountsWithProviders', 'get').mockReturnValue([]);

    let resolvePage2!: (res: RunViewResult[]) => void;
    let callCount = 0;
    vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(async (queries: RunViewParams[]) => {
      callCount++;
      // Intercept LoadMoreArtifacts (page 2, StartRow = 1) so we can switch EnvironmentId mid-flight
      if (queries.some((q) => q.EntityName === 'MJ: Artifacts' && q.StartRow === 1)) {
        return new Promise<RunViewResult[]>((res) => {
          resolvePage2 = res;
        });
      }
      return queries.map((q) => {
        if (q.EntityName === 'MJ: Artifacts') {
          return ok(
            [
              {
                ID: makeUuid('aaaaaaaa', callCount),
                Name: `Private ${callCount}`,
                TypeID: DOC_TYPE_ID,
                UserID: USER.ID,
                EnvironmentID: ENV_ID,
                __mj_UpdatedAt: new Date(Date.UTC(2026, 11, 1)),
              },
            ],
            2,
          );
        }
        return ok([]);
      });
    });

    const comp = Object.create(LibraryWorkspaceComponent.prototype) as LibraryWorkspaceComponent;
    const provider = { CurrentUser: USER } as unknown as IMetadataProvider;
    Object.defineProperty(comp, 'ProviderToUse', { configurable: true, get: () => provider });
    Object.assign(comp as object, {
      CurrentUser: USER,
      EnvironmentId: ENV_ID,
      ArtifactPageSize: 1,
      ShowCardThumbnails: false,
      SearchQuery: '',
      CategoryFilter: 'all',
      OwnershipFilter: 'all',
      reloadGeneration: 0,
      offPageArtifactRequestSeq: 0,
      isDestroyed: false,
      AllItems: [],
      FlatCollections: [],
      CollectionTree: [],
      ConnectedDrives: [],
      StarredArtifactIds: new Set<string>(),
      ExpandedCollectionIds: new Set<string>(),
      collectionPermByColId: new Map(),
      LoadComplete: { emit: vi.fn() },
      StateChange: { emit: vi.fn() },
      cdr: { markForCheck: vi.fn(), detectChanges: vi.fn() },
      iconService: { GetArtifactIcon: () => 'fa-solid fa-file' },
      prefetch: { Take: vi.fn().mockResolvedValue(null) },
    });

    await comp.ReloadWorkspaceData();
    expect(comp.AllItems).toHaveLength(1);
    expect(comp.CanLoadMore).toBe(true);

    // Open export dialog referencing previous environment's item
    comp.IsExportDriveDialogOpen = true;
    comp.ExportingItem = comp.AllItems[0];

    const pagePromise = comp.LoadMoreArtifacts();
    comp.EnvironmentId = makeUuid('22222222', 99);
    resolvePage2([
      ok([
        {
          ID: makeUuid('aaaaaaaa', 2),
          Name: 'Private 2',
          TypeID: DOC_TYPE_ID,
          UserID: USER.ID,
          EnvironmentID: ENV_ID,
          __mj_UpdatedAt: new Date(Date.UTC(2026, 11, 2)),
        },
      ], 2),
    ]);
    await pagePromise;
    comp.ngDoCheck();

    expect(comp.AllItems).toHaveLength(0);
    expect(comp.IsExportDriveDialogOpen).toBe(false);
    expect(comp.ExportingItem).toBeNull();

    // H3.1 + H3.2: Scope change immediately BEFORE LoadMoreArtifacts() or ReloadWorkspaceData()
    // (before ngDoCheck runs) must invalidate old records and close Transfer/Export dialogs.
    comp.EnvironmentId = ENV_ID;
    await comp.ReloadWorkspaceData();
    const oldItem = comp.AllItems[0];
    expect(oldItem).toBeDefined();
    comp.OpenExportToDriveModal(oldItem);
    comp.OpenTransferDialog('import');
    expect(comp.IsTransferDialogOpen).toBe(true);

    comp.EnvironmentId = makeUuid('22222222', 99);
    await comp.LoadMoreArtifacts();
    comp.ngDoCheck();

    expect(comp.AllItems.map((i) => i.Id)).not.toContain(oldItem.Id);
    expect(comp.ExportingItem).toBeNull();
    expect(comp.IsExportDriveDialogOpen).toBe(false);
    expect(comp.IsTransferDialogOpen).toBe(false);

    // Navigation & StateChange bypass guard: switching principal before ngDoCheck and calling
    // ApplyExternalRouteState or OpenArtifactStudio must never emit previous user's items.
    comp.EnvironmentId = ENV_ID;
    await comp.ReloadWorkspaceData();
    const loadedItem = comp.AllItems[0];
    expect(loadedItem).toBeDefined();
    const stateEmitSpy = comp.StateChange.emit as ReturnType<typeof vi.fn>;
    stateEmitSpy.mockClear();

    comp.CurrentUser = { ID: makeUuid('ffffffff', 9), Name: 'New User', Email: 'new@example.com' } as UserInfo;
    comp.ApplyExternalRouteState({ mode: 'navigator', section: 'all' });
    const lastEmitted = stateEmitSpy.mock.calls.at(-1)?.[0] as { VisibleItems?: Array<{ Id: string }> } | undefined;
    expect(lastEmitted?.VisibleItems ?? []).toHaveLength(0);
    expect(comp.AllItems).toHaveLength(0);
  });
});
