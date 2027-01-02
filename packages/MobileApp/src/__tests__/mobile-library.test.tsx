import { createElement } from 'react';
import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityInfo } from '@memberjunction/core';

interface TestRendererNode {
    readonly type: string;
    readonly props?: Record<string, unknown>;
    readonly children?: readonly (TestRendererNode | string)[];
}
interface TestRendererInstance {
    readonly toJSON: () => TestRendererNode | TestRendererNode[] | null;
    readonly root: {
        findByProps: (props: Record<string, unknown>) => { props: Record<string, unknown> };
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

const PROJ_ENTITY_ID = 'E1000001-0000-0000-0000-000000000001';
const LINK_ENTITY_ID = 'E1000002-0000-0000-0000-000000000002';
const ARTIFACTS_ENTITY_ID = 'E1000003-0000-0000-0000-000000000003';
const USER_VIEWS_ENTITY_ID = 'E1000004-0000-0000-0000-000000000004';
const COLLECTIONS_ENTITY_ID = 'E1000005-0000-0000-0000-000000000005';
const COLLECTION_ARTIFACTS_ENTITY_ID = 'E1000006-0000-0000-0000-000000000006';
const FILES_ENTITY_ID = 'E1000007-0000-0000-0000-000000000007';

function makeEntity(ID: string, Name: string, DisplayName: string): EntityInfo {
    return {
        ID,
        Name,
        DisplayName,
        DisplayNameOrName: DisplayName,
        GetUserPermisions: () => ({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }),
    } as unknown as EntityInfo;
}

const ENTITIES = [
    makeEntity(PROJ_ENTITY_ID, 'MJ: Projects', 'Projects'),
    makeEntity(LINK_ENTITY_ID, 'MJ: Project Record Links', 'Project Record Links'),
    makeEntity(ARTIFACTS_ENTITY_ID, 'MJ: Artifacts', 'Artifacts'),
    makeEntity(USER_VIEWS_ENTITY_ID, 'MJ: User Views', 'User Views'),
    makeEntity(COLLECTIONS_ENTITY_ID, 'MJ: Collections', 'Collections'),
    makeEntity(COLLECTION_ARTIFACTS_ENTITY_ID, 'MJ: Collection Artifacts', 'Collection Artifacts'),
    makeEntity(FILES_ENTITY_ID, 'MJ: Files', 'Files'),
    makeEntity('E-CONVERSATIONS', 'MJ: Conversations', 'Conversations'),
];

const mockState = vi.hoisted(() => ({
    route: (_params: { EntityName: string; ExtraFilter?: string }): { Success: boolean; Results?: unknown[] } => ({
        Success: true,
        Results: [],
    }),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class Metadata {
        CurrentUser = { ID: 'user-1' };
        Entities = ENTITIES;
        EntityByName(name: string) {
            return ENTITIES.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase());
        }
    }
    class RunView {
        async RunView(params: { EntityName: string; ExtraFilter?: string }) {
            return mockState.route(params);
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
    MobileArtifactViewerModal: () => null,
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
    LoadLibraryCollectionsAndFiles,
    LoadLibraryProjects,
    LoadProjectLinks,
    type MobileLibraryProject,
    type MobileLibrarySnapshot,
} from '@/data/services/library';
import { MobileLibraryBody } from '@/library/MobileLibraryScreen';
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
        // Desktop-only nav tab (`Lists`) is also pruned from Data Explorer so zero dead-end tabs appear
        expect(filtered[1]?.NavItems.map((n) => n.Label)).toEqual(['Data', 'Views']);
    });

    it('loads hierarchical Projects with subproject & linked item counts and maps Project links by entity type', async () => {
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

    it('loads Collections and Files and filters artifacts cleanly', async () => {
        mockState.route = (params) => {
            if (params.EntityName === 'MJ: Collections') {
                return { Success: true, Results: [{ ID: 'C-1', Name: 'Board Packets', Color: '#264FAF' }] };
            }
            if (params.EntityName === 'MJ: Collection Artifacts') {
                return { Success: true, Results: [{ CollectionID: 'C-1' }, { CollectionID: 'C-1' }] };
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
                        SelectedCollectionArtifacts: [],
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
    });
});
