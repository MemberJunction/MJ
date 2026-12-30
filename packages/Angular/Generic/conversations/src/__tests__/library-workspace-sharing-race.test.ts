import '@angular/compiler';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IMetadataProvider, RunView, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import {
  ArtifactMetadataEngine,
  MJArtifactEntity,
  MJArtifactTypeEntity,
} from '@memberjunction/core-entities';
import { LibraryWorkspaceComponent } from '../lib/components/library/library-workspace.component';
import { LibrarySharedEntry, LibraryWorkspaceState } from '../lib/components/library/library.models';

const TEST_USER = {
  ID: '11111111-1111-4111-8111-111111111111',
  Name: 'Recipient User',
  Email: 'recipient@example.com',
} as UserInfo;

const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const ENV_ID = '33333333-3333-4333-8333-333333333333';

const ARTIFACT_TYPES: MJArtifactTypeEntity[] = [
  {
    ID: 'aaaa0001-0000-4000-8000-000000000001',
    Name: 'Markdown Document',
    ContentType: 'text/markdown',
    DriverClass: 'MarkdownArtifactViewerPlugin',
    IsEnabled: true,
  } as MJArtifactTypeEntity,
];

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeArtifactEntity(id: string, name: string, updatedAt: string): MJArtifactEntity {
  return {
    ID: id,
    Name: name,
    Description: `${name} description`,
    TypeID: ARTIFACT_TYPES[0].ID,
    Type: ARTIFACT_TYPES[0].Name,
    EnvironmentID: ENV_ID,
    UserID: OTHER_USER_ID,
    User: 'Owner User',
    Visibility: 'Always',
    __mj_CreatedAt: new Date(updatedAt),
    __mj_UpdatedAt: new Date(updatedAt),
  } as Partial<MJArtifactEntity> as MJArtifactEntity;
}

describe('LibraryWorkspaceComponent loadSharingEntries + LoadMoreArtifacts concurrency', () => {
  beforeEach(() => {
    vi.spyOn(ArtifactMetadataEngine.Instance, 'ArtifactTypes', 'get').mockReturnValue(ARTIFACT_TYPES);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('preserves shared artifacts paged by LoadMoreArtifacts while loadSharingEntries is awaiting RunViews', async () => {
    const s0Id = '44440000-0000-4000-8000-000000000001';
    const s1Id = '44440000-0000-4000-8000-000000000002';
    const convId = '55550000-0000-4000-8000-000000000001';

    const s0 = makeArtifactEntity(s0Id, 'Shared Doc S0', '2026-10-01T10:00:00Z');
    const s1 = makeArtifactEntity(s1Id, 'Shared Doc S1', '2026-10-02T10:00:00Z');
    const permS0 = {
      ID: '66660000-0000-4000-8000-000000000001',
      ArtifactID: s0Id,
      UserID: TEST_USER.ID,
      CanRead: true,
      CanEdit: false,
      CanShare: false,
      SharedByUserID: OTHER_USER_ID,
      SharedByUser: 'Owner User',
      User: TEST_USER.Name,
      __mj_CreatedAt: new Date('2026-10-01T10:00:00Z'),
    };
    const permS1 = {
      ID: '66660000-0000-4000-8000-000000000002',
      ArtifactID: s1Id,
      UserID: TEST_USER.ID,
      CanRead: true,
      CanEdit: true,
      CanShare: false,
      SharedByUserID: OTHER_USER_ID,
      SharedByUser: 'Owner User',
      User: TEST_USER.Name,
      __mj_CreatedAt: new Date('2026-10-02T10:00:00Z'),
    };

    const sharingGate = createDeferred<void>();

    const sharingRv = {
      RunViews: vi.fn(async (paramsList: RunViewParams[]): Promise<RunViewResult[]> => {
        if (paramsList[0]?.EntityName === 'MJ: Resource Permissions') {
          await sharingGate.promise;
          return [
            {
              Success: true,
              Results: [
                {
                  ID: '77770000-0000-4000-8000-000000000001',
                  ResourceRecordID: convId,
                  Type: 'User',
                  RoleID: null,
                  UserID: TEST_USER.ID,
                  PermissionLevel: 'View',
                  SharedByUserID: OTHER_USER_ID,
                  SharedByUser: 'Owner User',
                  User: TEST_USER.Name,
                  Role: null,
                  __mj_CreatedAt: new Date('2026-10-03T10:00:00Z'),
                },
              ],
            } as unknown as RunViewResult,
            { Success: true, Results: [] } as unknown as RunViewResult,
            { Success: true, Results: [] } as unknown as RunViewResult,
            { Success: true, Results: [] } as unknown as RunViewResult,
          ];
        }
        // Hydrate shared conversation
        return [
          {
            Success: true,
            Results: [
              {
                ID: convId,
                Name: 'Shared Thread C1',
                Description: 'Strategy thread',
                UserID: OTHER_USER_ID,
                User: 'Owner User',
                ParentID: null,
                __mj_UpdatedAt: new Date('2026-10-03T10:00:00Z'),
              },
            ],
          } as unknown as RunViewResult,
        ];
      }),
      RunView: vi.fn(async () => ({ Success: true, Results: [] } as unknown as RunViewResult)),
    } as unknown as RunView;

    const loadMoreRv = {
      RunViews: vi.fn(async (paramsList: RunViewParams[]): Promise<RunViewResult[]> => {
        if (paramsList[0]?.EntityName === 'MJ: Artifacts') {
          return [
            { Success: true, Results: [], TotalRowCount: 0 } as unknown as RunViewResult,
            { Success: true, Results: [s1], TotalRowCount: 1 } as unknown as RunViewResult,
          ];
        }
        if (paramsList[0]?.EntityName === 'MJ: Artifact Versions') {
          return [
            {
              Success: true,
              Results: [
                {
                  ID: '88880000-0000-4000-8000-000000000002',
                  ArtifactID: s1Id,
                  VersionNumber: 1,
                  Name: 'v1',
                  Description: null,
                  ContentMode: 'Text',
                  MimeType: 'text/markdown',
                  FileName: null,
                  __mj_CreatedAt: new Date('2026-10-02T10:00:00Z'),
                  __mj_UpdatedAt: new Date('2026-10-02T10:00:00Z'),
                },
              ],
            } as unknown as RunViewResult,
          ];
        }
        return paramsList.map(() => ({ Success: true, Results: [] } as unknown as RunViewResult));
      }),
    } as unknown as RunView;

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(loadMoreRv);

    const component = Object.create(LibraryWorkspaceComponent.prototype) as LibraryWorkspaceComponent;
    const emittedStates: LibraryWorkspaceState[] = [];
    const initialS0Entry: LibrarySharedEntry = {
      Id: `art-in:${permS0.ID}`,
      ItemKind: 'artifact',
      ResourceId: s0Id,
      Title: s0.Name,
      Description: s0.Description!,
      Icon: 'fa-solid fa-file-lines',
      SharerName: 'Owner User',
      RecipientName: TEST_USER.Name,
      ShareDate: new Date('2026-10-01T10:00:00Z'),
      PermissionLevel: 'View',
      IsSideThread: false,
      ParentConversationId: null,
      PermissionRecordId: permS0.ID,
      CanRevoke: false,
    };

    Object.assign(component as object, {
      CurrentUser: TEST_USER,
      EnvironmentId: ENV_ID,
      Provider: {} as IMetadataProvider,
      StateChange: { emit: (s: LibraryWorkspaceState) => emittedStates.push(s) },
      HostNavigate: { emit: vi.fn() },
      LoadComplete: { emit: vi.fn() },
      SurfaceMode: 'hub',
      HubTab: 'shared',
      NavigatorSection: 'all',
      ListStyle: 'cards',
      LeftRailCollapsed: false,
      PreferredItemViewMode: 'split',
      SelectedCollectionId: null,
      SelectedDriveId: null,
      DriveFolderPrefix: '',
      ActiveArtifactId: null,
      ActiveVersionNumber: undefined,
      IsFullCanvasOpen: false,
      FullCanvasOriginMode: 'hub',
      SearchQuery: '',
      CategoryFilter: 'all',
      OwnershipFilter: 'all',
      FilterPanelValues: { category: 'all', ownership: 'all' },
      ArtifactPageSize: 1,
      IsLoading: false,
      IsLoadingMore: false,
      IsStreamingSharedPermissions: false,
      LoadedArtifactCount: 1,
      TotalArtifactCount: 2,
      LoadError: null,
      LoadMoreError: null,
      ExpandedCollectionIds: new Set<string>(),
      StarredArtifactIds: new Set<string>(),
      RefreshViewerSubject: new Subject<{ artifactId: string; versionNumber: number }>(),
      reloadGeneration: 1,
      ownedArtifactOffset: 0,
      directSharedArtifactOffset: 1,
      allDirectSharedArtIds: [s0Id, s1Id],
      engineReadableArtifactIds: new Set<string>(),
      collectionPermByColId: new Map(),
      collectionEntityById: new Map(),
      AllItems: [],
      FlatCollections: [],
      CollectionTree: [],
      ConnectedDrives: [],
      SharedWithMeEntries: [initialS0Entry],
      SharedByMeEntries: [],
      cachedWorkspaceRecords: {
        Artifacts: [s0],
        Versions: [
          {
            ID: '88880000-0000-4000-8000-000000000001',
            ArtifactID: s0Id,
            VersionNumber: 1,
            Name: 'v1',
            Description: null,
            ContentMode: 'Text',
            MimeType: 'text/markdown',
            FileName: null,
            __mj_CreatedAt: new Date('2026-10-01T10:00:00Z'),
            __mj_UpdatedAt: new Date('2026-10-01T10:00:00Z'),
          },
        ],
        Collections: [],
        CollectionLinks: [],
        ArtifactPerms: [permS0, permS1],
        CollectionPerms: [],
      },
      cdr: { markForCheck: vi.fn(), detectChanges: vi.fn() },
      notifications: { CreateSimpleNotification: vi.fn() },
      iconService: { GetArtifactIcon: () => 'fa-solid fa-file-lines' },
      isDestroyed: false,
    });

    // 1. Start loadSharingEntries under generation 1; it pauses inside RunViews
    const loadSharing = (
      component as unknown as {
        loadSharingEntries: (rv: RunView, user: UserInfo, generation: number) => Promise<void>;
      }
    ).loadSharingEntries(sharingRv, TEST_USER, 1);
    await Promise.resolve();

    // 2. Concurrently page in S1 via LoadMoreArtifacts under the same generation 1
    expect(component.CanLoadMore).toBe(true);
    await component.LoadMoreArtifacts();
    expect(component.SharedWithMeEntries.map(e => e.ResourceId)).toContain(s0Id);
    expect(component.SharedWithMeEntries.map(e => e.ResourceId)).toContain(s1Id);

    // 3. Complete loadSharingEntries; S1 must NOT be wiped
    sharingGate.resolve();
    await loadSharing;

    const resourceIds = component.SharedWithMeEntries.map(e => e.ResourceId);
    expect(resourceIds).toContain(s0Id);
    expect(resourceIds).toContain(s1Id);
    expect(resourceIds).toContain(convId);
  });
});
