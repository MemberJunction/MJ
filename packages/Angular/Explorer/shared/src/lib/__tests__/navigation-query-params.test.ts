import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UUIDsEqual } from '@memberjunction/global';
import { Subject } from 'rxjs';
import { CompositeKey } from '@memberjunction/core';
import { WorkspaceStateManager, CreateDefaultWorkspaceConfiguration } from '@memberjunction/ng-base-application';
import { NavigationService } from '../navigation.service';
import { SetRecordOpenStyle } from '../record-open-style';
import { SharedService } from '../shared.service';

vi.mock(import('@angular/core'), async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    Directive: () => <T>(target: T) => target,
    Injectable: () => <T>(target: T) => target,
    inject: vi.fn(),
  };
});
vi.mock('@angular/router', () => ({}));
vi.mock('golden-layout', () => ({ VirtualLayout: class {} }));
vi.mock('@memberjunction/ng-base-types', () => ({
  BaseAngularComponent: class {},
  RecordNavigationAdapter: { Register: vi.fn() },
}));
vi.mock('@memberjunction/ai-engine-base', () => ({ AIEngineBase: { Instance: {} } }));
vi.mock('@memberjunction/entity-communications-base', () => ({ EntityCommunicationsEngineBase: { Instance: {} } }));
vi.mock('@memberjunction/graphql-dataprovider', () => ({ GraphQLDataProvider: class {} }));
vi.mock('@memberjunction/ng-notifications', () => ({ MJNotificationService: class {} }));
vi.mock('@memberjunction/ng-shared-generic', () => ({ IsDescendantElement: vi.fn(() => false) }));
vi.mock('@memberjunction/core', () => ({
  BaseEntity: class {},
  Metadata: {
    Provider: {
      EntityByName: () => undefined,
      GetCachedRecordNameOnlyIfCached: () => undefined,
    },
  },
  LocalCacheManager: class {},
  CompositeKey: class {
    public KeyValuePairs: Array<{ FieldName: string; Value: string }> = [];
    public static FromID(id: string) {
      const k = new this();
      k.KeyValuePairs = [{ FieldName: 'ID', Value: id }];
      return k;
    }
    public static FromURLSegment(_entity: unknown, segment: string) {
      const k = new this();
      const raw = segment.startsWith('ID|') ? segment.slice(3) : segment;
      k.KeyValuePairs = [{ FieldName: 'ID', Value: raw }];
      return k;
    }
    public ToURLSegment() {
      return this.KeyValuePairs.map(kv => `${kv.FieldName}|${kv.Value}`).join('||');
    }
  },
  StartupManager: { Instance: {} },
  LogError: vi.fn(),
  LogStatus: vi.fn(),
}));
vi.mock('@memberjunction/core-entities', () => ({
  ResourceData: class {},
  ResourcePermissionEngine: { Instance: {} },
  ArtifactMetadataEngine: { Instance: {} },
  ViewColumnInfo: class {},
  MJResourceTypeEntity: class {},
  MJUserNotificationEntity: class {},
  UserInfoEngine: { Instance: {} },
  DashboardEngine: { Instance: {} },
}));
// The shell and navigation service share the record-open style through the global store.
const globalStore = vi.hoisted(() => ({}));
vi.mock('@memberjunction/global', () => ({
  UUIDsEqual: (a: string | null | undefined, b: string | null | undefined) =>
    !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase(),
  GetGlobalObjectStore: () => globalStore,
  MJGlobal: { Instance: { GetEventListener: () => ({ subscribe: vi.fn() }) } },
  MJEventType: {},
  ConvertMarkdownStringToHtmlList: vi.fn(),
  InvokeManualResize: vi.fn(),
}));

const HOME = { ID: 'A0000000-0000-4000-8000-00000000000A', Name: 'Home', GetColor: () => '#111111' };

const DATA_EXPLORER = {
  ID: 'A0000000-0000-4000-8000-00000000000D',
  Name: 'Data Explorer',
  GetColor: () => 'var(--mj-brand-primary)',
};

function createService(activeApp: typeof HOME | null = HOME): { service: NavigationService; manager: WorkspaceStateManager } {
  const manager = new WorkspaceStateManager();
  manager.UpdateConfiguration(CreateDefaultWorkspaceConfiguration());
  const service = Object.create(NavigationService.prototype) as NavigationService;
  const internals = service as unknown as Record<string, unknown>;
  internals['dashboardEditModeRequests'] = new Subject<string>();
  internals['workspaceManager'] = manager;
  internals['appManager'] = {
    GetAppByName: (name: string) => (name === 'Home' ? HOME : null),
    GetAppById: (id: string) => [HOME, DATA_EXPLORER].find(app => UUIDsEqual(app.ID, id)),
    GetActiveApp: () => activeApp,
  };
  internals['shiftKeyPressed'] = false;
  return { service, manager };
}

describe('NavigationService deep-link queryParams', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    SetRecordOpenStyle('records');
  });

  it.each([
    { entity: 'MJ: Split Test Variants', activeApp: HOME, style: 'records' },
    { entity: 'MJ: Workflow Enrollments', activeApp: null, style: 'records' },
    { entity: 'MJ: Workflow Enrollments', activeApp: DATA_EXPLORER, style: 'classic' },
  ] as const)('keeps a new $entity record in the deep-linked app ($style)', ({ entity, activeApp, style }) => {
    SetRecordOpenStyle(style);
    const { service, manager } = createService(activeApp);
    const tabId = service.OpenNavItem(DATA_EXPLORER.ID, {
      Label: 'Data', ResourceType: 'Custom', DriverClass: 'DataExplorerResource',
    }, DATA_EXPLORER.GetColor(), { queryParams: { entity } });

    const recordTabId = service.OpenNewEntityRecord(entity, { SourceTabId: tabId });

    expect(manager.GetTab(recordTabId)).toMatchObject({
      applicationId: DATA_EXPLORER.ID,
      configuration: {
        Entity: entity, isNew: true, sourceTabId: tabId, sourceAppId: DATA_EXPLORER.ID,
        sourceNavItemName: 'Data', sourceQueryParams: { entity },
      },
    });
  });

  it('keeps the default app fallback when the source tab has closed', () => {
    const { service, manager } = createService(null);
    const recordTabId = service.OpenNewEntityRecord('Accounts', { SourceTabId: 'closed' });
    expect(manager.GetTab(recordTabId)?.applicationId).toBe(HOME.ID);
  });

  it('OpenEntityRecord applies options.queryParams on both new tab and dedup hit', () => {
    const { service, manager } = createService();
    const recordId = '11111111-1111-4111-8111-111111111111';
    const key = CompositeKey.FromID(recordId);

    const firstTabId = service.OpenEntityRecord('Accounts', key, {
      queryParams: {
        conversationId: 'conv-1',
        anchorType: 'Field',
        anchorKey: 'Status',
      },
    });
    expect(manager.GetTab(firstTabId)?.configuration?.['queryParams']).toMatchObject({
      conversationId: 'conv-1',
      anchorType: 'Field',
      anchorKey: 'Status',
    });

    const secondTabId = service.OpenEntityRecord('Accounts', key, {
      queryParams: {
        conversationId: 'conv-2',
        conversationDetailId: 'detail-2',
        anchorType: 'Field',
        anchorKey: 'Owner',
      },
    });
    expect(secondTabId).toBe(firstTabId);
    expect(manager.GetTab(firstTabId)?.configuration?.['queryParams']).toMatchObject({
      conversationId: 'conv-2',
      conversationDetailId: 'detail-2',
      anchorType: 'Field',
      anchorKey: 'Owner',
    });
  });

  it('OpenArtifact applies options.queryParams on both new tab and case-insensitive dedup hit', () => {
    const { service, manager } = createService();
    const upperId = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
    const lowerId = upperId.toLowerCase();

    const firstTabId = service.OpenArtifact(upperId, 'Proposal', {
      queryParams: {
        conversationId: 'conv-art-1',
        anchorType: 'DocBlock',
        anchorKey: 'blk-1',
      },
    });
    expect(manager.GetTab(firstTabId)?.configuration?.['queryParams']).toMatchObject({
      conversationId: 'conv-art-1',
      anchorType: 'DocBlock',
      anchorKey: 'blk-1',
    });

    const secondTabId = service.OpenArtifact(lowerId, 'Proposal', {
      queryParams: {
        conversationId: 'conv-art-2',
        conversationDetailId: 'detail-art-2',
        suggestionId: 'sug-art-2',
      },
    });
    expect(secondTabId).toBe(firstTabId);
    expect(manager.GetTab(firstTabId)?.configuration?.['queryParams']).toMatchObject({
      conversationId: 'conv-art-2',
      conversationDetailId: 'detail-art-2',
      suggestionId: 'sug-art-2',
    });
  });

  it('SharedService maps artifacts and conversations resource types to route segments', () => {
    const shared = new SharedService(
      {} as ConstructorParameters<typeof SharedService>[0],
      {} as ConstructorParameters<typeof SharedService>[1]
    );
    expect(shared.MapResourceTypeNameToRouteSegment('Artifacts')).toBe('artifact');
    expect(shared.MapResourceTypeNameToRouteSegment('Conversations')).toBe('conversation');
  });
});
