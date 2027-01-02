import { createElement } from 'react';
import { createRequire } from 'node:module';
import { FlatList } from 'react-native';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, UserInfo } from '@memberjunction/core';
import { PROJECTS_RESOURCE_TYPE_ID } from '@memberjunction/core-entities';
import type { ActiveArtifactSheetRequest } from '@/artifacts/MobileArtifactViewer';

interface TestRendererNode {
    readonly type: string;
    readonly props?: Record<string, unknown>;
    readonly children?: readonly (TestRendererNode | string)[];
}
interface TestRendererInstance {
    readonly toJSON: () => TestRendererNode | TestRendererNode[] | null;
    readonly root: {
        findByProps: (props: Record<string, unknown>) => {
            type: unknown;
            props: Record<string, unknown>;
        };
    };
    readonly unmount: () => void;
}
interface TestRendererModule {
    readonly create: (element: React.ReactElement) => TestRendererInstance;
    readonly act: (cb: () => void | Promise<void>) => Promise<void>;
}

const localReq = createRequire(import.meta.url);
const expoRouterReq = createRequire(localReq.resolve('expo-router/package.json'));
const tlrnReq = createRequire(expoRouterReq.resolve('@testing-library/react-native/package.json'));
const TestRenderer = tlrnReq('react-test-renderer') as TestRendererModule;

const TEST_ROLE_ID = 'R1000001-0000-0000-0000-000000000001';
const TEST_USER_ID = 'U1000001-0000-0000-0000-000000000001';
const OTHER_USER_ID = 'U1000002-0000-0000-0000-000000000002';

const PROJ_ENTITY_ID = 'E1000001-0000-0000-0000-000000000001';
const LINK_ENTITY_ID = 'E1000002-0000-0000-0000-000000000002';
const ARTIFACTS_ENTITY_ID = 'E1000003-0000-0000-0000-000000000003';
const USER_VIEWS_ENTITY_ID = 'E1000004-0000-0000-0000-000000000004';
const COLLECTIONS_ENTITY_ID = 'E1000005-0000-0000-0000-000000000005';
const COLLECTION_ARTIFACTS_ENTITY_ID = 'E1000006-0000-0000-0000-000000000006';
const FILES_ENTITY_ID = 'E1000007-0000-0000-0000-000000000007';
const CONVERSATIONS_ENTITY_ID = 'E1000008-0000-0000-0000-000000000008';
const ARTIFACT_VERSIONS_ENTITY_ID = 'E1000009-0000-0000-0000-000000000009';
const RESOURCE_PERMS_ENTITY_ID = 'E1000010-0000-0000-0000-000000000010';
const COLLECTION_PERMS_ENTITY_ID = 'E1000011-0000-0000-0000-000000000011';

function makeEntity(
    ID: string,
    Name: string,
    DisplayName: string,
    canRead: boolean = true,
): EntityInfo {
    return new EntityInfo({
        ID,
        Name,
        DisplayName,
        Fields: [
            { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { Name: 'Name', Type: 'nvarchar', IsNameField: true },
        ],
        Permissions: canRead
            ? [
                  {
                      EntityID: ID,
                      RoleID: TEST_ROLE_ID,
                      CanRead: true,
                      CanCreate: false,
                      CanUpdate: false,
                      CanDelete: false,
                      Type: 'Allow',
                  },
              ]
            : [],
    });
}

function buildDefaultEntities(overrides: Readonly<Record<string, boolean>> = {}): EntityInfo[] {
    const canRead = (name: string): boolean => overrides[name] ?? true;
    return [
        makeEntity(PROJ_ENTITY_ID, 'MJ: Projects', 'Projects', canRead('MJ: Projects')),
        makeEntity(
            LINK_ENTITY_ID,
            'MJ: Project Record Links',
            'Project Record Links',
            canRead('MJ: Project Record Links'),
        ),
        makeEntity(ARTIFACTS_ENTITY_ID, 'MJ: Artifacts', 'Artifacts', canRead('MJ: Artifacts')),
        makeEntity(
            ARTIFACT_VERSIONS_ENTITY_ID,
            'MJ: Artifact Versions',
            'Artifact Versions',
            canRead('MJ: Artifact Versions'),
        ),
        makeEntity(USER_VIEWS_ENTITY_ID, 'MJ: User Views', 'User Views', canRead('MJ: User Views')),
        makeEntity(COLLECTIONS_ENTITY_ID, 'MJ: Collections', 'Collections', canRead('MJ: Collections')),
        makeEntity(
            COLLECTION_ARTIFACTS_ENTITY_ID,
            'MJ: Collection Artifacts',
            'Collection Artifacts',
            canRead('MJ: Collection Artifacts'),
        ),
        makeEntity(
            COLLECTION_PERMS_ENTITY_ID,
            'MJ: Collection Permissions',
            'Collection Permissions',
            canRead('MJ: Collection Permissions'),
        ),
        makeEntity(
            RESOURCE_PERMS_ENTITY_ID,
            'MJ: Resource Permissions',
            'Resource Permissions',
            canRead('MJ: Resource Permissions'),
        ),
        makeEntity(FILES_ENTITY_ID, 'MJ: Files', 'Files', canRead('MJ: Files')),
        makeEntity(
            CONVERSATIONS_ENTITY_ID,
            'MJ: Conversations',
            'Conversations',
            canRead('MJ: Conversations'),
        ),
    ];
}

function makeTestUser(): UserInfo {
    return new UserInfo(undefined, {
        ID: TEST_USER_ID,
        Name: 'Test User',
        Email: 'test@example.com',
        UserRoles: [{ UserID: TEST_USER_ID, RoleID: TEST_ROLE_ID, Role: 'UI' }],
    });
}

type MockRunViewParams = { EntityName: string; ExtraFilter?: string; Fields?: string[] };
type MockRunViewResult = { Success: boolean; Results?: unknown[]; ErrorMessage?: string };

const mockState = vi.hoisted(() => ({
    entities: [] as EntityInfo[],
    currentUser: null as UserInfo | null,
    capturedModalRequest: null as ActiveArtifactSheetRequest | null,
    route: (_params: MockRunViewParams): MockRunViewResult => ({
        Success: true,
        Results: [],
    }),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class Metadata {
        get CurrentUser() {
            return mockState.currentUser;
        }
        get Entities() {
            return mockState.entities;
        }
        EntityByName(name: string) {
            return mockState.entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase());
        }
    }
    class RunView {
        async RunView(params: MockRunViewParams) {
            return mockState.route(params);
        }
        async RunViews(params: MockRunViewParams[]) {
            return params.map((p) => mockState.route(p));
        }
    }
    return { ...actual, Metadata, RunView };
});

vi.mock('expo-router', () => ({
    router: { push: vi.fn(), back: vi.fn() },
}));

vi.mock('@/providers/mj-provider', () => ({
    useMJ: () => ({ status: 'ready' }),
    UseMJ: () => ({ status: 'ready' }),
}));

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    Circle: 'Circle',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
}));

vi.mock('@/artifacts/MobileArtifactViewer', () => ({
    MobileArtifactViewerModal: (props: { Request: ActiveArtifactSheetRequest | null }) => {
        mockState.capturedModalRequest = props.Request;
        return null;
    },
}));
vi.mock('@/inbox/MobileInboxScreen', () => ({
    MobileInboxScreen: () => null,
}));
vi.mock('@/chat/MobileConversationsScreen', () => ({
    MobileConversationsScreen: () => null,
}));
vi.mock('@/artifacts/MobileArtifactsListScreen', () => ({
    MobileArtifactsListScreen: () => null,
}));
vi.mock('@/explorer/ExplorerLists', () => ({
    DashboardList: () => null,
    EntityList: () => null,
    QueryList: () => null,
}));
vi.mock('@/explorer/ViewsList', () => ({
    ViewsList: () => null,
}));
vi.mock('@/explorer/MobileUserViewViewer', () => ({
    MobileUserViewViewer: () => null,
}));
vi.mock('@/components/dashboard/DashboardView', () => ({
    DashboardView: () => null,
}));

import { ThemeProvider } from '@/theme/ThemeContext';
import {
    FilterLibraryArtifacts,
    FilterLibraryProjects,
    LoadCollectionArtifacts,
    LoadLibraryCollections,
    LoadLibraryCollectionsAndFiles,
    LoadLibraryProjects,
    LoadMobileLibrarySnapshot,
    LoadProjectLinks,
    type MobileLibraryCollection,
    type MobileLibraryCollectionArtifactItem,
    type MobileLibraryProject,
    type MobileLibrarySnapshot,
} from '@/data/services/library';
import { MobileLibraryBody, MobileLibraryScreen } from '@/library/MobileLibraryScreen';
import { LoadGenericMobileResources } from '@/host/generic-resources';
import { LoadLibraryMobileResources } from '@/host/library-resources';
import { LoadDataExplorerMobileResources } from '@/host/data-explorer-resources';
import { LoadInboxAndChatMobileResources } from '@/host/inbox-and-chat-resources';
import { ResolveMobileResource } from '@/host/BaseMobileResource';
import { FilterMobileSupportedApplications, type MobileApplication } from '@/host/applications';

function collectText(node: TestRendererNode | TestRendererNode[] | string | null): string {
    if (!node) return '';
    if (typeof node === 'string') return node;
    if (Array.isArray(node)) return node.map(collectText).join(' ');
    return (node.children ?? []).map((c) => collectText(c)).join(' ');
}

beforeEach(() => {
    mockState.entities = buildDefaultEntities();
    mockState.currentUser = makeTestUser();
    mockState.capturedModalRequest = null;
    mockState.route = () => ({ Success: true, Results: [] });
    LoadGenericMobileResources();
    LoadLibraryMobileResources();
    LoadDataExplorerMobileResources();
    LoadInboxAndChatMobileResources();
});

describe('Mobile Library service & host registration', () => {
    it('registers LibraryResource and FileBrowserResource as native BaseMobileResource implementations', () => {
        const lib = ResolveMobileResource('LibraryResource');
        const files = ResolveMobileResource('FileBrowserResource');
        expect(lib).not.toBeNull();
        expect(lib?.Title).toBe('Library');
        expect(files).not.toBeNull();
        expect(files?.Title).toBe('Files & Collections');
    });

    it('filters desktop-only applications out of Mobile Apps grid while keeping Library, Data Explorer, Chat, and Inbox', () => {
        const apps: MobileApplication[] = [
            {
                ID: 'app-library',
                Name: 'Library',
                Description: 'Docs & Projects',
                Icon: 'fa-solid fa-book-open',
                Color: '#0284c7',
                Sequence: 1,
                DefaultSequence: 20,
                NavItems: [
                    { Label: 'Library', ResourceType: 'Custom', DriverClass: 'LibraryResource', isDefault: true },
                    { Label: 'File Browser', ResourceType: 'Custom', DriverClass: 'FileBrowserResource', isDefault: false },
                ],
            },
            {
                ID: 'app-data-explorer',
                Name: 'Data Explorer',
                Description: 'Browse data',
                Icon: 'fa-solid fa-compass',
                Color: '#5c6bc0',
                Sequence: 2,
                DefaultSequence: 60,
                NavItems: [
                    { Label: 'Data', ResourceType: 'Custom', DriverClass: 'DataExplorerResource', isDefault: true },
                    { Label: 'Views', ResourceType: 'Custom', DriverClass: 'UserViewsLibraryResource', isDefault: false },
                    { Label: 'Lists', ResourceType: 'Custom', DriverClass: 'ListsHubResource', isDefault: false },
                ],
            },
            {
                ID: 'app-admin',
                Name: 'Admin',
                Description: 'Desktop only administration',
                Icon: 'fa-solid fa-screwdriver-wrench',
                Color: '#4caf50',
                Sequence: 3,
                DefaultSequence: 900,
                NavItems: [
                    { Label: 'Overview', ResourceType: 'Custom', DriverClass: 'AdminOverviewResource', isDefault: true },
                ],
            },
            {
                ID: 'app-workflows',
                Name: 'Workflows',
                Description: 'Desktop workflow studio',
                Icon: 'fa-solid fa-diagram-project',
                Color: '#9c27b0',
                Sequence: 4,
                DefaultSequence: 950,
                NavItems: [
                    { Label: 'Workflows', ResourceType: 'Custom', DriverClass: 'WorkflowsResource', isDefault: true },
                ],
            },
            {
                ID: 'app-forms',
                Name: 'Forms',
                Description: 'Desktop Angular code dashboard app',
                Icon: 'fa-solid fa-pen-to-square',
                Color: '#2e7d32',
                Sequence: 5,
                DefaultSequence: 80,
                NavItems: [
                    { Label: 'Forms', ResourceType: 'Dashboards', RecordID: 'DASH-CODE-1', isDefault: true },
                    { Label: 'Responses', ResourceType: 'Dashboards', RecordID: 'DASH-CODE-2', isDefault: false },
                ],
            },
        ];

        const desktopCodeDashboards = new Set(['DASH-CODE-1', 'DASH-CODE-2']);
        const filtered = FilterMobileSupportedApplications(apps, desktopCodeDashboards);
        expect(filtered.map((a) => a.Name)).toEqual(['Library', 'Data Explorer']);
        expect(filtered[1]?.NavItems.map((n) => n.Label)).toEqual(['Data', 'Views']);
    });

    it('loads hierarchical Projects with verified subproject & linked item counts and maps Project links by entity type', async () => {
        mockState.route = (params) => {
            if (params.EntityName === 'MJ: Projects') {
                return {
                    Success: true,
                    Results: [
                        { ID: 'P-1', ParentID: null, Name: 'Q1 Revenue', Description: 'Executive planning', Color: '#264FAF' },
                        { ID: 'P-2', ParentID: 'P-1', Name: 'Regional Breakdown', Description: 'Subproject', Color: '#0284c7' },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Project Record Links') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'L-1',
                            ProjectID: 'P-1',
                            EntityID: ARTIFACTS_ENTITY_ID,
                            RecordID: 'ART-1',
                            DisplayLabel: 'Board Memo',
                            IsPinned: true,
                            Notes: 'Latest draft',
                        },
                        {
                            ID: 'L-2',
                            ProjectID: 'P-1',
                            EntityID: USER_VIEWS_ENTITY_ID,
                            RecordID: 'VIEW-1',
                            DisplayLabel: 'Monthly Orders Chart',
                            IsPinned: false,
                        },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Artifacts') {
                return { Success: true, Results: [{ ID: 'ART-1', Name: 'Board Memo' }] };
            }
            if (params.EntityName === 'MJ: User Views') {
                return { Success: true, Results: [{ ID: 'VIEW-1', Name: 'Monthly Orders Chart' }] };
            }
            if (params.EntityName === 'MJ: Conversations') {
                return {
                    Success: true,
                    Results: [
                        { ID: 'CONV-1', ProjectID: 'P-1', Name: 'Skip Revenue Run', Description: 'Q1 prompt' },
                    ],
                };
            }
            return { Success: true, Results: [] };
        };

        const projects = await LoadLibraryProjects();
        expect(projects).toHaveLength(2);
        expect(projects[0]).toMatchObject({ Name: 'Q1 Revenue', SubprojectCount: 1, LinkedItemCount: 3 });
        expect(FilterLibraryProjects(projects, '').map((p) => p.ID)).toEqual(['P-1']);
        expect(FilterLibraryProjects(projects, '', 'P-1').map((p) => p.ID)).toEqual(['P-2']);

        const links = await LoadProjectLinks('P-1');
        expect(links.map((l) => l.NavigationKind)).toEqual(['artifact', 'user-view', 'conversation']);
    });

    it('Blocker 1: omits project links whose target record is unreadable in BOTH LoadProjectLinks and project item counts', async () => {
        mockState.route = ({ EntityName }) => {
            if (EntityName === 'MJ: Projects') {
                return {
                    Success: true,
                    Results: [{ ID: 'P', ParentID: null, Name: 'Restricted Hub' }],
                };
            }
            if (EntityName === 'MJ: Project Record Links') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'L-RESTRICTED',
                            ProjectID: 'P',
                            EntityID: USER_VIEWS_ENTITY_ID,
                            RecordID: 'V-SECRET',
                            DisplayLabel: 'Restricted view',
                        },
                    ],
                };
            }
            // Target query on `MJ: User Views` returns zero authorized records
            return { Success: true, Results: [] };
        };

        expect(await LoadProjectLinks('P')).toEqual([]);
        const projects = await LoadLibraryProjects();
        expect(projects).toHaveLength(1);
        expect(projects[0]?.LinkedItemCount).toBe(0);
    });

    it('Blocker 2: preserves ArtifactVersionID across multi-version collections, row identity, and ActiveArtifactSheetRequest', async () => {
        const ART_ID = 'A1000001-0000-0000-0000-000000000001';
        const VER_1_ID = 'AV000001-0000-0000-0000-000000000001';
        const VER_2_ID = 'AV000002-0000-0000-0000-000000000002';
        const COL_ID = 'C1000001-0000-0000-0000-000000000001';

        mockState.route = ({ EntityName }) => {
            if (EntityName === 'MJ: Collections') {
                return { Success: true, Results: [{ ID: COL_ID, Name: 'Approved Board Deck' }] };
            }
            if (EntityName === 'MJ: Collection Artifacts') {
                return {
                    Success: true,
                    Results: [
                        { CollectionID: COL_ID, ArtifactVersionID: VER_1_ID, Sequence: 1 },
                        { CollectionID: COL_ID, ArtifactVersionID: VER_2_ID, Sequence: 2 },
                    ],
                };
            }
            if (EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: true,
                    Results: [
                        { ID: VER_1_ID, ArtifactID: ART_ID, VersionNumber: 1, Name: 'Board Deck (Approved v1)' },
                        { ID: VER_2_ID, ArtifactID: ART_ID, VersionNumber: 2, Name: 'Board Deck (Draft v2)' },
                    ],
                };
            }
            if (EntityName === 'MJ: Artifacts') {
                return {
                    Success: true,
                    Results: [{ ID: ART_ID, Name: 'Board Deck', Type: 'Document' }],
                };
            }
            return { Success: true, Results: [] };
        };

        const { Collections } = await LoadLibraryCollectionsAndFiles();
        expect(Collections[0]?.ArtifactCount).toBe(2);

        const collectionItems = await LoadCollectionArtifacts(COL_ID);
        expect(collectionItems).toHaveLength(2);
        expect(collectionItems.map((i) => i.ArtifactVersionID)).toEqual([VER_1_ID, VER_2_ID]);
        expect(collectionItems.map((i) => i.VersionNumber)).toEqual([1, 2]);
        expect(collectionItems.every((i) => i.ID === ART_ID)).toBe(true);

        // Verify MobileLibraryScreen renders distinct version rows and passes ArtifactVersionID into ActiveArtifactSheetRequest
        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                createElement(ThemeProvider, null, createElement(MobileLibraryScreen, { InitialTab: 'collections' })),
            );
        });
        const colCard = renderer.root.findByProps({ testID: `library-collection-${COL_ID}` });
        await TestRenderer.act(async () => {
            (colCard.props['onPress'] as () => void)();
        });

        const v1Row = renderer.root.findByProps({ testID: `library-collection-artifact-${VER_1_ID}` });
        const v2Row = renderer.root.findByProps({ testID: `library-collection-artifact-${VER_2_ID}` });
        expect(v1Row).toBeDefined();
        expect(v2Row).toBeDefined();

        await TestRenderer.act(async () => {
            (v1Row.props['onPress'] as () => void)();
        });
        expect(mockState.capturedModalRequest).toEqual({
            ArtifactID: ART_ID,
            ArtifactVersionID: VER_1_ID,
            Source: 'artifact',
        });
        renderer.unmount();
    });

    it('Blocker 7: includes shared projects (MJ: Resource Permissions), shared collections (MJ: Collection Permissions), and direct conversations when Project Record Links is denied', async () => {
        const SHARED_PROJ_ID = 'A9000001-0000-0000-0000-000000000001';
        const SHARED_COL_ID = 'C9000001-0000-0000-0000-000000000001';
        let capturedProjectFilter = '';
        let capturedCollectionFilter = '';

        mockState.route = ({ EntityName, ExtraFilter }) => {
            if (EntityName === 'MJ: Resource Permissions') {
                expect(ExtraFilter).toContain(PROJECTS_RESOURCE_TYPE_ID);
                return {
                    Success: true,
                    Results: [{ ResourceRecordID: `ID|${SHARED_PROJ_ID}` }],
                };
            }
            if (EntityName === 'MJ: Projects') {
                capturedProjectFilter = ExtraFilter ?? '';
                return {
                    Success: true,
                    Results: [
                        {
                            ID: SHARED_PROJ_ID,
                            ParentID: null,
                            Name: 'Shared Personal Folder',
                            OwnerUserID: OTHER_USER_ID,
                        },
                    ],
                };
            }
            if (EntityName === 'MJ: Collection Permissions') {
                return { Success: true, Results: [{ CollectionID: SHARED_COL_ID }] };
            }
            if (EntityName === 'MJ: Collections') {
                capturedCollectionFilter = ExtraFilter ?? '';
                return { Success: true, Results: [{ ID: SHARED_COL_ID, Name: 'Shared Curated Docs' }] };
            }
            if (EntityName === 'MJ: Conversations') {
                return {
                    Success: true,
                    Results: [{ ID: 'CONV-DIRECT', ProjectID: SHARED_PROJ_ID, Name: 'Direct Project Thread' }],
                };
            }
            return { Success: true, Results: [] };
        };

        const projects = await LoadLibraryProjects();
        expect(capturedProjectFilter.toLowerCase()).toContain(SHARED_PROJ_ID.toLowerCase());
        expect(projects).toHaveLength(1);
        expect(projects[0]?.IsPersonal).toBe(false);
        expect(projects[0]?.LinkedItemCount).toBe(1);

        const { Collections } = await LoadLibraryCollectionsAndFiles();
        expect(capturedCollectionFilter.toLowerCase()).toContain(SHARED_COL_ID.toLowerCase());
        expect(Collections.map((c) => c.ID)).toEqual([SHARED_COL_ID]);

        // Deny MJ: Project Record Links — direct conversations MUST still appear in LoadProjectLinks!
        mockState.entities = buildDefaultEntities({ 'MJ: Project Record Links': false });
        const detailLinks = await LoadProjectLinks(SHARED_PROJ_ID);
        expect(detailLinks).toHaveLength(1);
        expect(detailLinks[0]).toMatchObject({
            RecordID: 'CONV-DIRECT',
            DisplayLabel: 'Direct Project Thread',
            NavigationKind: 'conversation',
        });
    });

    it('Blocker 8: propagates failures instead of masquerading as empty arrays and preserves valid sections on partial failures', async () => {
        // 1. Total outage -> LoadMobileLibrarySnapshot rejects!
        mockState.route = () => ({ Success: false, ErrorMessage: 'MJAPI gateway timeout' });
        await expect(LoadMobileLibrarySnapshot()).rejects.toThrow(/MJAPI gateway timeout/i);
        await expect(LoadProjectLinks('P-1')).rejects.toThrow(/MJAPI gateway timeout/i);
        await expect(LoadCollectionArtifacts('C-1')).rejects.toThrow(/MJAPI gateway timeout/i);

        // 2. Partial outage (Projects fails, Collections & Files succeed) -> preserves valid sections + populates Errors.Projects
        mockState.route = ({ EntityName }) => {
            if (EntityName === 'MJ: Projects') {
                return { Success: false, ErrorMessage: 'Projects service temporarily unavailable' };
            }
            if (EntityName === 'MJ: Collections') {
                return { Success: true, Results: [{ ID: 'C-OK', Name: 'Healthy Collection' }] };
            }
            if (EntityName === 'MJ: Files') {
                return { Success: true, Results: [{ ID: 'F-OK', Name: 'report.pdf', Status: 'Uploaded' }] };
            }
            return { Success: true, Results: [] };
        };

        const partial = await LoadMobileLibrarySnapshot();
        expect(partial.Projects).toEqual([]);
        expect(partial.Errors?.Projects).toContain('Projects service temporarily unavailable');
        expect(partial.Collections.map((c) => c.ID)).toEqual(['C-OK']);
        expect(partial.Files.map((f) => f.ID)).toEqual(['F-OK']);

        // 3. UI renders retryable error state instead of "No projects yet"
        const onRefresh = vi.fn();
        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileLibraryBody, {
                        Snapshot: partial,
                        Loading: false,
                        ErrorMessage: null,
                        ActiveTab: 'projects',
                        SearchQuery: '',
                        ArtifactTypeFilter: null,
                        SelectedProject: null,
                        SelectedProjectLinks: [],
                        LoadingProjectLinks: false,
                        SelectedCollection: null,
                        SelectedCollectionArtifacts: [],
                        LoadingCollectionArtifacts: false,
                        OnSelectTab: vi.fn(),
                        OnSearchChange: vi.fn(),
                        OnSelectArtifactType: vi.fn(),
                        OnOpenProject: vi.fn(),
                        OnCloseProject: vi.fn(),
                        OnOpenCollection: vi.fn(),
                        OnCloseCollection: vi.fn(),
                        OnOpenArtifact: vi.fn(),
                        OnOpenProjectLink: vi.fn(),
                        OnOpenFile: vi.fn(),
                        OnRefresh: onRefresh,
                    }),
                ),
            );
        });
        const renderedText = collectText(renderer.toJSON());
        expect(renderedText).toContain('Projects service temporarily unavailable');
        expect(renderedText).not.toContain('No projects yet');
        const retryBtn = renderer.root.findByProps({ testID: 'library-projects-retry' });
        await TestRenderer.act(async () => {
            (retryBtn.props['onPress'] as () => void)();
        });
        expect(onRefresh).toHaveBeenCalledTimes(1);
        renderer.unmount();
    });

    it('loads Collections and Files and filters artifacts cleanly', async () => {
        mockState.route = (params) => {
            if (params.EntityName === 'MJ: Collections') {
                return { Success: true, Results: [{ ID: 'C-1', Name: 'Board Packets', Color: '#264FAF' }] };
            }
            if (params.EntityName === 'MJ: Collection Artifacts') {
                return {
                    Success: true,
                    Results: [
                        { CollectionID: 'C-1', ArtifactVersionID: 'AV-1' },
                        { CollectionID: 'C-1', ArtifactVersionID: 'AV-2' },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: true,
                    Results: [
                        { ID: 'AV-1', ArtifactID: 'ART-1', VersionNumber: 1 },
                        { ID: 'AV-2', ArtifactID: 'ART-2', VersionNumber: 1 },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Artifacts') {
                return {
                    Success: true,
                    Results: [
                        { ID: 'ART-1', Name: 'Q1 Brief', Type: 'Document' },
                        { ID: 'ART-2', Name: 'Orders Chart', Type: 'Data' },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Files') {
                return {
                    Success: true,
                    Results: [{ ID: 'F-1', Name: 'forecast.pdf', ContentType: 'application/pdf', Status: 'Uploaded' }],
                };
            }
            return { Success: true, Results: [] };
        };

        const { Collections, Files } = await LoadLibraryCollectionsAndFiles();
        expect(Collections).toHaveLength(1);
        expect(Collections[0]?.ArtifactCount).toBe(2);
        expect(Files).toHaveLength(1);

        const filtered = FilterLibraryArtifacts(
            [
                { ID: 'A1', Name: 'Q1 Brief', Description: 'Executive doc', ArtifactType: 'Document', Source: 'artifact' },
                { ID: 'A2', Name: 'Orders Chart', Description: 'SQL data', ArtifactType: 'Data', Source: 'artifact' },
            ],
            'orders',
            'Data',
        );
        expect(filtered.map((a) => a.ID)).toEqual(['A2']);
    });

    it('renders MobileLibraryBody across Projects and Project Detail drill-down with zero desktop-only copy', async () => {
        const project: MobileLibraryProject = {
            ID: 'P-1',
            ParentID: null,
            Name: 'Q1 Revenue',
            Description: 'Executive planning',
            Color: '#264FAF',
            Icon: null,
            IsPersonal: false,
            SubprojectCount: 0,
            LinkedItemCount: 1,
            UpdatedAt: null,
        };
        const snapshot: MobileLibrarySnapshot = {
            Projects: [project],
            Artifacts: [
                {
                    ID: 'A-1',
                    Name: 'Executive Brief',
                    Description: 'Markdown report',
                    ArtifactType: 'Document',
                    Source: 'artifact',
                },
            ],
            Collections: [],
            Files: [],
        };

        const onOpenProject = vi.fn();
        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileLibraryBody, {
                        Snapshot: snapshot,
                        Loading: false,
                        ErrorMessage: null,
                        ActiveTab: 'projects',
                        SearchQuery: '',
                        ArtifactTypeFilter: null,
                        SelectedProject: null,
                        SelectedProjectLinks: [],
                        LoadingProjectLinks: false,
                        SelectedCollection: null,
                        SelectedCollectionArtifacts: [] as MobileLibraryCollectionArtifactItem[],
                        LoadingCollectionArtifacts: false,
                        OnSelectTab: vi.fn(),
                        OnSearchChange: vi.fn(),
                        OnSelectArtifactType: vi.fn(),
                        OnOpenProject: onOpenProject,
                        OnCloseProject: vi.fn(),
                        OnOpenCollection: vi.fn(),
                        OnCloseCollection: vi.fn(),
                        OnOpenArtifact: vi.fn(),
                        OnOpenProjectLink: vi.fn(),
                        OnOpenFile: vi.fn(),
                        OnRefresh: vi.fn(),
                    }),
                ),
            );
        });

        const text = collectText(renderer.toJSON());
        expect(text).toContain('Q1 Revenue');
        expect(text).not.toContain('opens on desktop');
        const projRow = renderer.root.findByProps({ testID: 'library-project-P-1' });
        await TestRenderer.act(async () => {
            (projRow.props['onPress'] as () => void)();
        });
        expect(onOpenProject).toHaveBeenCalledWith(project);
        renderer.unmount();

        // Also verify detail-view retryable error card for Collection detail
        const col: MobileLibraryCollection = {
            ID: 'C-ERR',
            ParentID: null,
            Name: 'Quarterly Reviews',
            Description: null,
            Color: null,
            Icon: null,
            ArtifactCount: 3,
            UpdatedAt: null,
        };
        const onRetryCollection = vi.fn();
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileLibraryBody, {
                        Snapshot: snapshot,
                        Loading: false,
                        ErrorMessage: null,
                        ActiveTab: 'collections',
                        SearchQuery: '',
                        ArtifactTypeFilter: null,
                        SelectedProject: null,
                        SelectedProjectLinks: [],
                        LoadingProjectLinks: false,
                        SelectedCollection: col,
                        SelectedCollectionArtifacts: [],
                        LoadingCollectionArtifacts: false,
                        CollectionArtifactsError: 'Failed to reach artifact store',
                        OnSelectTab: vi.fn(),
                        OnSearchChange: vi.fn(),
                        OnSelectArtifactType: vi.fn(),
                        OnOpenProject: vi.fn(),
                        OnCloseProject: vi.fn(),
                        OnOpenCollection: vi.fn(),
                        OnCloseCollection: vi.fn(),
                        OnRetryCollectionArtifacts: onRetryCollection,
                        OnOpenArtifact: vi.fn(),
                        OnOpenProjectLink: vi.fn(),
                        OnOpenFile: vi.fn(),
                        OnRefresh: vi.fn(),
                    }),
                ),
            );
        });
        const detailErrText = collectText(renderer.toJSON());
        expect(detailErrText).toContain('Failed to reach artifact store');
        expect(detailErrText).not.toContain('This collection is empty');
        const retryDetail = renderer.root.findByProps({ testID: 'library-collection-artifacts-retry' });
        await TestRenderer.act(async () => {
            (retryDetail.props['onPress'] as () => void)();
        });
        expect(onRetryCollection).toHaveBeenCalledTimes(1);
        expect(renderer.root.findByProps({ testID: 'library-collection-detail-list' }).type).toBe(
            FlatList,
        );
        renderer.unmount();
    });

    it('preserves case-sensitive target record identity', async () => {
        const entity = makeEntity('E', 'Codes', 'Codes');
        entity.PrimaryKeys[0].Type = 'nvarchar';
        mockState.entities.push(entity);

        mockState.route = ({ EntityName }) => {
            if (EntityName === 'MJ: Projects') {
                return { Success: true, Results: [{ ID: 'P', ParentID: null, Name: 'Codes Hub' }] };
            }
            if (EntityName === 'MJ: Project Record Links') {
                return {
                    Success: true,
                    Results: ['abc', 'ABC'].map((RecordID) => ({
                        ID: RecordID,
                        ProjectID: 'P',
                        EntityID: 'E',
                        RecordID,
                    })),
                };
            }
            if (EntityName === 'Codes') {
                return { Success: true, Results: [{ ID: 'abc', Name: 'Lowercase Code' }] };
            }
            return { Success: true, Results: [] };
        };

        expect((await LoadProjectLinks('P')).map((l) => l.RecordID)).toEqual(['abc']);
        const projects = await LoadLibraryProjects();
        expect(projects[0]?.LinkedItemCount).toBe(1);
    });

    it('P2 #4: propagates failed target RunView verification queries instead of returning empty links or zero badge counts', async () => {
        mockState.route = ({ EntityName }) => {
            if (EntityName === 'MJ: Projects') {
                return { Success: true, Results: [{ ID: 'P-1', ParentID: null, Name: 'Revenue' }] };
            }
            if (EntityName === 'MJ: Project Record Links') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'L-1',
                            ProjectID: 'P-1',
                            EntityID: USER_VIEWS_ENTITY_ID,
                            RecordID: 'VIEW-1',
                            DisplayLabel: 'Revenue Chart',
                        },
                    ],
                };
            }
            if (EntityName === 'MJ: User Views') {
                return { Success: false, ErrorMessage: 'Target RunView timeout' };
            }
            return { Success: true, Results: [] };
        };

        await expect(LoadProjectLinks('P-1')).rejects.toThrow(/Target RunView timeout/i);
        await expect(LoadLibraryProjects()).rejects.toThrow(/Target RunView timeout/i);

        const snapshot = await LoadMobileLibrarySnapshot();
        expect(snapshot.Errors?.Projects).toContain('Target RunView timeout');
    });

    it('P2 #5: returns all combined owned and shared collections without truncating shared collections at 150', async () => {
        const ownedRows = Array.from({ length: 150 }, (_, idx) => ({
            ID: `10000000-0000-0000-0000-${String(idx + 1).padStart(12, '0')}`,
            Name: `Owned ${String(idx + 1).padStart(3, '0')}`,
            Sequence: idx + 1,
        }));
        const sharedRows = Array.from({ length: 151 }, (_, idx) => ({
            ID: `20000000-0000-0000-0000-${String(idx + 1).padStart(12, '0')}`,
            Name: `Shared ${String(idx + 1).padStart(3, '0')}`,
            Sequence: 1000 + idx + 1,
        }));

        mockState.route = ({ EntityName, ExtraFilter }) => {
            if (EntityName === 'MJ: Collection Permissions') {
                return {
                    Success: true,
                    Results: sharedRows.map((r) => ({ CollectionID: r.ID })),
                };
            }
            if (EntityName === 'MJ: Collections') {
                const filter = ExtraFilter ?? '';
                if (filter.includes('OwnerID=')) {
                    return { Success: true, Results: ownedRows };
                }
                const matched = sharedRows.filter((r) => filter.includes(r.ID));
                return { Success: true, Results: matched };
            }
            return { Success: true, Results: [] };
        };

        const collections = await LoadLibraryCollections();
        expect(collections).toHaveLength(301);
        const returnedIds = new Set(collections.map((c) => c.ID));
        for (const shared of sharedRows) {
            expect(returnedIds.has(shared.ID)).toBe(true);
        }
    });

    it('P2 #6: computes collection badge counts using the exact same resolved-version and visible-artifact eligibility as LoadCollectionArtifacts', async () => {
        const COL_ID = 'C2000001-0000-0000-0000-000000000001';
        const V1 = 'AV200001-0000-0000-0000-000000000001';
        const V2 = 'AV200002-0000-0000-0000-000000000002';
        const V3_EXCLUDED = 'AV200003-0000-0000-0000-000000000003';
        const A1 = 'A2000001-0000-0000-0000-000000000001';
        const A2_HIDDEN = 'A2000002-0000-0000-0000-000000000002';

        mockState.route = ({ EntityName }) => {
            if (EntityName === 'MJ: Collections') {
                return { Success: true, Results: [{ ID: COL_ID, Name: 'Curated Reports' }] };
            }
            if (EntityName === 'MJ: Collection Artifacts') {
                return {
                    Success: true,
                    Results: [
                        { CollectionID: COL_ID, ArtifactVersionID: V1 },
                        { CollectionID: COL_ID, ArtifactVersionID: V2 },
                        { CollectionID: COL_ID, ArtifactVersionID: V3_EXCLUDED },
                    ],
                };
            }
            if (EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: true,
                    Results: [
                        { ID: V1, ArtifactID: A1, VersionNumber: 1, Name: 'Visible v1' },
                        { ID: V2, ArtifactID: A1, VersionNumber: 2, Name: 'Visible v2' },
                        { ID: V3_EXCLUDED, ArtifactID: A2_HIDDEN, VersionNumber: 1, Name: 'System Only v1' },
                    ],
                };
            }
            if (EntityName === 'MJ: Artifacts') {
                // Only A1 passes (Visibility IS NULL OR Visibility='Always'); A2_HIDDEN is excluded.
                return {
                    Success: true,
                    Results: [{ ID: A1, Name: 'Visible Report', Type: 'Document' }],
                };
            }
            return { Success: true, Results: [] };
        };

        const collections = await LoadLibraryCollections();
        const detailItems = await LoadCollectionArtifacts(COL_ID);
        expect(detailItems).toHaveLength(2);
        expect(collections[0]?.ArtifactCount).toBe(detailItems.length);
    });

    it('renders virtualized FlatList containers for main tabs and Project detail instead of eager vertical ScrollViews', async () => {
        const project: MobileLibraryProject = {
            ID: 'P-FLAT',
            ParentID: null,
            Name: 'Virtualized Hub',
            Description: null,
            Color: null,
            Icon: null,
            IsPersonal: true,
            SubprojectCount: 0,
            LinkedItemCount: 0,
            UpdatedAt: null,
        };
        const snapshot: MobileLibrarySnapshot = {
            Projects: [project],
            Artifacts: [],
            Collections: [],
            Files: [],
        };

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileLibraryBody, {
                        Snapshot: snapshot,
                        Loading: false,
                        ErrorMessage: null,
                        ActiveTab: 'projects',
                        SearchQuery: '',
                        ArtifactTypeFilter: null,
                        SelectedProject: null,
                        SelectedProjectLinks: [],
                        LoadingProjectLinks: false,
                        SelectedCollection: null,
                        SelectedCollectionArtifacts: [],
                        LoadingCollectionArtifacts: false,
                        OnSelectTab: vi.fn(),
                        OnSearchChange: vi.fn(),
                        OnSelectArtifactType: vi.fn(),
                        OnOpenProject: vi.fn(),
                        OnCloseProject: vi.fn(),
                        OnOpenCollection: vi.fn(),
                        OnCloseCollection: vi.fn(),
                        OnOpenArtifact: vi.fn(),
                        OnOpenProjectLink: vi.fn(),
                        OnOpenFile: vi.fn(),
                        OnRefresh: vi.fn(),
                    }),
                ),
            );
        });
        expect(renderer.root.findByProps({ testID: 'library-main-list' }).type).toBe(FlatList);
        renderer.unmount();

        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileLibraryBody, {
                        Snapshot: snapshot,
                        Loading: false,
                        ErrorMessage: null,
                        ActiveTab: 'projects',
                        SearchQuery: '',
                        ArtifactTypeFilter: null,
                        SelectedProject: project,
                        SelectedProjectLinks: [],
                        LoadingProjectLinks: false,
                        SelectedCollection: null,
                        SelectedCollectionArtifacts: [],
                        LoadingCollectionArtifacts: false,
                        OnSelectTab: vi.fn(),
                        OnSearchChange: vi.fn(),
                        OnSelectArtifactType: vi.fn(),
                        OnOpenProject: vi.fn(),
                        OnCloseProject: vi.fn(),
                        OnOpenCollection: vi.fn(),
                        OnCloseCollection: vi.fn(),
                        OnOpenArtifact: vi.fn(),
                        OnOpenProjectLink: vi.fn(),
                        OnOpenFile: vi.fn(),
                        OnRefresh: vi.fn(),
                    }),
                ),
            );
        });
        expect(renderer.root.findByProps({ testID: 'library-project-detail-list' }).type).toBe(
            FlatList,
        );
        renderer.unmount();
    });

    it('routes every Project Record Link entity (Artifact Version, Query, Dashboard, Inbox Thread, View, Conversation, Record) to its real native viewer', async () => {
        const QUERIES_ENTITY_ID = 'E1000012-0000-0000-0000-000000000012';
        const DASHBOARDS_ENTITY_ID = 'E1000013-0000-0000-0000-000000000013';
        const INBOX_THREADS_ENTITY_ID = 'E1000014-0000-0000-0000-000000000014';
        const CONTACTS_ENTITY_ID = 'E1000015-0000-0000-0000-000000000015';
        const NOTIFS_ENTITY_ID = 'E1000016-0000-0000-0000-000000000016';
        const CONV_ART_VER_ENTITY_ID = 'E1000017-0000-0000-0000-000000000017';
        const PROJ_ID = 'P9000001-0000-0000-0000-000000000001';
        const VER_ID = 'AV900001-0000-0000-0000-000000000001';
        const PARENT_ART_ID = 'A9000001-0000-0000-0000-000000000001';
        const LEGACY_VER_ID = 'CV900001-0000-0000-0000-000000000001';
        const LEGACY_PARENT_ID = 'CA900001-0000-0000-0000-000000000001';
        const QRY_ID = 'Q9000001-0000-0000-0000-000000000001';
        const DASH_ID = 'D9000001-0000-0000-0000-000000000001';
        const THREAD_ID = 'T9000001-0000-0000-0000-000000000001';
        const NOTIF_ID = 'N9000001-0000-0000-0000-000000000001';
        const CONTACT_ID = 'C9000001-0000-0000-0000-000000000001';

        mockState.entities = [
            ...buildDefaultEntities(),
            makeEntity(QUERIES_ENTITY_ID, 'MJ: Queries', 'Queries', true),
            makeEntity(DASHBOARDS_ENTITY_ID, 'MJ: Dashboards', 'Dashboards', true),
            makeEntity(INBOX_THREADS_ENTITY_ID, 'MJ: Inbox Threads', 'Inbox Threads', true),
            makeEntity(NOTIFS_ENTITY_ID, 'MJ: User Notifications', 'User Notifications', true),
            makeEntity(CONV_ART_VER_ENTITY_ID, 'MJ: Conversation Artifact Versions', 'Conversation Artifact Versions', true),
            makeEntity(CONTACTS_ENTITY_ID, 'Contacts', 'Contacts', true),
        ];
        mockState.capturedModalRequest = null;

        mockState.route = ({ EntityName }) => {
            if (EntityName === 'MJ: Projects') {
                return { Success: true, Results: [{ ID: PROJ_ID, Name: 'Executive Hub', OwnerUserID: TEST_USER_ID }] };
            }
            if (EntityName === 'MJ: Project Record Links') {
                return {
                    Success: true,
                    Results: [
                        { ID: 'L-VER', ProjectID: PROJ_ID, EntityID: ARTIFACT_VERSIONS_ENTITY_ID, RecordID: VER_ID, DisplayLabel: 'Board Deck v2' },
                        { ID: 'L-CVER', ProjectID: PROJ_ID, EntityID: CONV_ART_VER_ENTITY_ID, RecordID: LEGACY_VER_ID, DisplayLabel: 'Legacy Draft v1' },
                        { ID: 'L-QRY', ProjectID: PROJ_ID, EntityID: QUERIES_ENTITY_ID, RecordID: QRY_ID, DisplayLabel: 'Revenue Query' },
                        { ID: 'L-DASH', ProjectID: PROJ_ID, EntityID: DASHBOARDS_ENTITY_ID, RecordID: DASH_ID, DisplayLabel: 'KPI Dashboard' },
                        { ID: 'L-INBOX', ProjectID: PROJ_ID, EntityID: INBOX_THREADS_ENTITY_ID, RecordID: THREAD_ID, DisplayLabel: 'Board Thread' },
                        { ID: 'L-NOTIF', ProjectID: PROJ_ID, EntityID: NOTIFS_ENTITY_ID, RecordID: NOTIF_ID, DisplayLabel: 'Approval Alert' },
                        { ID: 'L-REC', ProjectID: PROJ_ID, EntityID: CONTACTS_ENTITY_ID, RecordID: CONTACT_ID, DisplayLabel: 'Jane Doe' },
                    ],
                };
            }
            if (EntityName === 'MJ: Artifact Versions') {
                return { Success: true, Results: [{ ID: VER_ID, ArtifactID: PARENT_ART_ID, Name: 'Board Deck v2' }] };
            }
            if (EntityName === 'MJ: Conversation Artifact Versions') {
                return { Success: true, Results: [{ ID: LEGACY_VER_ID, ConversationArtifactID: LEGACY_PARENT_ID, Name: 'Legacy Draft v1' }] };
            }
            if (EntityName === 'MJ: Queries') return { Success: true, Results: [{ ID: QRY_ID, Name: 'Revenue Query' }] };
            if (EntityName === 'MJ: Dashboards') return { Success: true, Results: [{ ID: DASH_ID, Name: 'KPI Dashboard' }] };
            if (EntityName === 'MJ: Inbox Threads') return { Success: true, Results: [{ ID: THREAD_ID, Name: 'Board Thread' }] };
            if (EntityName === 'MJ: User Notifications') return { Success: true, Results: [{ ID: NOTIF_ID, Name: 'Approval Alert' }] };
            if (EntityName === 'Contacts') return { Success: true, Results: [{ ID: CONTACT_ID, Name: 'Jane Doe' }] };
            return { Success: true, Results: [] };
        };

        const links = await LoadProjectLinks(PROJ_ID);
        expect(links.map((l) => l.NavigationKind)).toEqual([
            'artifact-version',
            'artifact-version',
            'query',
            'dashboard',
            'inbox-thread',
            'inbox-thread',
            'record',
        ]);
        expect(links[0]?.ResolvedArtifactID).toBe(PARENT_ART_ID);
        expect(links[1]?.ResolvedArtifactID).toBe(LEGACY_PARENT_ID);

        // Mount MobileLibraryScreen, open project, and tap each linked item
        const { router: expoRouter } = await import('expo-router');
        vi.mocked(expoRouter.push).mockClear();

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(createElement(ThemeProvider, null, createElement(MobileLibraryScreen)));
            await Promise.resolve();
            await Promise.resolve();
        });

        const projBtn = renderer.root.findByProps({ testID: `library-project-${PROJ_ID}` });
        await TestRenderer.act(async () => {
            (projBtn.props.onPress as () => void)();
            await Promise.resolve();
            await Promise.resolve();
        });

        // 1. Artifact Version opens MobileArtifactViewerModal pinned to parent ArtifactID + VersionID
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'library-project-link-L-VER' }).props.onPress as () => void)();
        });
        expect(mockState.capturedModalRequest).toEqual({
            ArtifactID: PARENT_ART_ID,
            ArtifactVersionID: VER_ID,
            Source: 'artifact',
        });

        // 1b. Legacy Conversation Artifact Version resolves ConversationArtifactID with source 'conversation-artifact'
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'library-project-link-L-CVER' }).props.onPress as () => void)();
        });
        expect(mockState.capturedModalRequest).toEqual({
            ArtifactID: LEGACY_PARENT_ID,
            ArtifactVersionID: LEGACY_VER_ID,
            Source: 'conversation-artifact',
        });

        // 2. Saved Query routes to /explorer/query/[id]
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'library-project-link-L-QRY' }).props.onPress as () => void)();
        });
        expect(expoRouter.push).toHaveBeenCalledWith({
            pathname: '/explorer/query/[id]',
            params: { id: QRY_ID },
        });

        // 3. Dashboard routes to /explorer/dashboard/[id]
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'library-project-link-L-DASH' }).props.onPress as () => void)();
        });
        expect(expoRouter.push).toHaveBeenCalledWith({
            pathname: '/explorer/dashboard/[id]',
            params: { id: DASH_ID },
        });

        // 4. Inbox Thread routes to /inbox with threadKey AND openDetail='1' so thread detail opens immediately
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'library-project-link-L-INBOX' }).props.onPress as () => void)();
        });
        expect(expoRouter.push).toHaveBeenCalledWith({
            pathname: '/inbox',
            params: { threadKey: THREAD_ID, openDetail: '1' },
        });

        // 4b. User Notification routes to /inbox with notificationId
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'library-project-link-L-NOTIF' }).props.onPress as () => void)();
        });
        expect(expoRouter.push).toHaveBeenCalledWith({
            pathname: '/inbox',
            params: { notificationId: NOTIF_ID },
        });

        // 5. Generic Entity Record routes to /explorer/record/[id]
        await TestRenderer.act(async () => {
            (renderer.root.findByProps({ testID: 'library-project-link-L-REC' }).props.onPress as () => void)();
        });
        expect(expoRouter.push).toHaveBeenCalledWith({
            pathname: '/explorer/record/[id]',
            params: { id: CONTACT_ID, entity: 'Contacts' },
        });

        renderer.unmount();
    });
});
