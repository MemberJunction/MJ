/**
 * Tests for the Navigation Back/Forward Framework:
 * - BaseResourceComponent query param lifecycle (OnQueryParamsChanged, UpdateQueryParams, GetQueryParams)
 * - NavigationService.NotifyQueryParamsChanged / QueryParamChanged$
 * - Suppression flag prevents loops
 * - Tab-scoped filtering prevents cross-tab leakage
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Subject } from 'rxjs';
import { LogError } from '@memberjunction/core';
import { NavigationService, TabQueryParamUpdateGuard } from '../navigation.service';
import { BaseResourceComponent } from '../base-resource-component';
import { ResourceData } from '@memberjunction/core-entities';

// Mock Angular dependencies
vi.mock('@angular/core', () => ({
  Directive: () => (target: Function) => target,
  Injectable: () => (target: Function) => target,
  OnInit: class {},
  OnDestroy: class {},
  inject: vi.fn(),
  Input: () => () => {},
  Output: () => () => {},
  EventEmitter: class { emit() {} },
}));

vi.mock('@angular/router', () => ({}));

vi.mock('@memberjunction/ng-base-types', () => ({
  BaseAngularComponent: class {},
}));

vi.mock('@memberjunction/core', () => ({
  BaseEntity: class {},
  Metadata: class {},
  CompositeKey: class {},
  LogError: vi.fn(),
}));

vi.mock('@memberjunction/core-entities', () => ({
  ResourceData: class {
    ID = 0;
    Name = '';
    ResourceTypeID = '';
    ResourceRecordID = '';
    Configuration: Record<string, unknown> = {};
    constructor(data?: Record<string, unknown>) {
      if (data) Object.assign(this, data);
    }
  },
}));

// Mirrors the real UUIDsEqual contract (null-safe, trimmed, case-insensitive): the
// tab identity guard compares record ids through it, so a plain === would hide that.
vi.mock('@memberjunction/global', () => ({
  UUIDsEqual: (a: string | null | undefined, b: string | null | undefined) =>
    a == null || b == null ? a == b : a.trim().toLowerCase() === b.trim().toLowerCase(),
}));

// ---- QueryParamChangeEvent tests ----

describe('QueryParamChangeEvent', () => {
  it('should have TabId and Params fields', () => {
    // Verify the interface shape by creating a conforming object
    const event = {
      TabId: 'tab-123',
      Params: { entity: 'Actions', filter: 'active' },
    };
    expect(event.TabId).toBe('tab-123');
    expect(event.Params.entity).toBe('Actions');
    expect(event.Params.filter).toBe('active');
  });
});

// ---- Shell helper function tests (pure functions extracted for testing) ----

describe('extractQueryParamsFromUrl', () => {
  // Replicate the shell's extractQueryParamsFromUrl logic for unit testing
  function extractQueryParamsFromUrl(url: string): Record<string, string> {
    const fragmentIndex = url.indexOf('#');
    const cleanUrl = fragmentIndex !== -1 ? url.substring(0, fragmentIndex) : url;
    const queryIndex = cleanUrl.indexOf('?');
    if (queryIndex === -1) return {};
    const params = new URLSearchParams(cleanUrl.substring(queryIndex + 1));
    const result: Record<string, string> = {};
    params.forEach((value, key) => { result[key] = value; });
    return result;
  }

  it('should extract query params from URL', () => {
    const result = extractQueryParamsFromUrl('/app/data-explorer/Data?entity=Actions&filter=active');
    expect(result).toEqual({ entity: 'Actions', filter: 'active' });
  });

  it('should return empty object for URL without query params', () => {
    expect(extractQueryParamsFromUrl('/app/data-explorer/Data')).toEqual({});
  });

  it('should decode encoded values', () => {
    const result = extractQueryParamsFromUrl('/app/data?entity=MJ%3A%20Actions');
    expect(result.entity).toBe('MJ: Actions');
  });

  it('should handle empty values', () => {
    const result = extractQueryParamsFromUrl('/app/data?key=');
    expect(result.key).toBe('');
  });

  it('should ignore fragment (#hash)', () => {
    const result = extractQueryParamsFromUrl('/app/data?entity=Members#section');
    expect(result.entity).toBe('Members');
    expect(result['#section']).toBeUndefined();
  });

  it('should handle URL with only fragment, no query params', () => {
    const result = extractQueryParamsFromUrl('/app/data#section');
    expect(result).toEqual({});
  });

  it('should handle + as space', () => {
    const result = extractQueryParamsFromUrl('/app/data?entity=My+Entity');
    expect(result.entity).toBe('My Entity');
  });
});

describe('queryParamsEqual', () => {
  // Replicate the shell's queryParamsEqual logic
  function queryParamsEqual(a: Record<string, string>, b: Record<string, string>): boolean {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    return keysA.every(key =>
      decodeURIComponent(a[key]?.replace(/\+/g, ' ') || '') ===
      decodeURIComponent(b[key]?.replace(/\+/g, ' ') || '')
    );
  }

  it('should return true for identical params', () => {
    expect(queryParamsEqual({ entity: 'Actions' }, { entity: 'Actions' })).toBe(true);
  });

  it('should return false for different values', () => {
    expect(queryParamsEqual({ entity: 'Actions' }, { entity: 'Members' })).toBe(false);
  });

  it('should return false for different key counts', () => {
    expect(queryParamsEqual({ entity: 'Actions' }, { entity: 'Actions', filter: 'x' })).toBe(false);
  });

  it('should return true for both empty', () => {
    expect(queryParamsEqual({}, {})).toBe(true);
  });

  it('should return false for one empty, one not', () => {
    expect(queryParamsEqual({}, { entity: 'Actions' })).toBe(false);
  });

  it('should normalize + vs %20 encoding', () => {
    expect(queryParamsEqual({ entity: 'My+Entity' }, { entity: 'My%20Entity' })).toBe(true);
  });

  it('should handle missing keys', () => {
    expect(queryParamsEqual({ a: 'x' }, { b: 'x' })).toBe(false);
  });
});

// ---- buildResourceUrl appendQP helper tests ----

describe('appendQueryParams (appendQP helper)', () => {
  function appendQP(url: string, queryParams: Record<string, string> | undefined): string {
    if (!queryParams || Object.keys(queryParams).length === 0) return url;
    const separator = url.includes('?') ? '&' : '?';
    const params = new URLSearchParams(queryParams);
    return `${url}${separator}${params.toString()}`;
  }

  it('should append params to URL without existing params', () => {
    const result = appendQP('/app/data/record/Entity/123', { entity: 'Actions' });
    expect(result).toBe('/app/data/record/Entity/123?entity=Actions');
  });

  it('should append params to URL with existing params', () => {
    const result = appendQP('/app/data?existing=x', { entity: 'Actions' });
    expect(result).toBe('/app/data?existing=x&entity=Actions');
  });

  it('should return URL unchanged for empty params', () => {
    expect(appendQP('/app/data', {})).toBe('/app/data');
  });

  it('should return URL unchanged for undefined params', () => {
    expect(appendQP('/app/data', undefined)).toBe('/app/data');
  });

  it('should properly encode special characters', () => {
    const result = appendQP('/app/data', { entity: 'MJ: Actions' });
    expect(result).toContain('entity=MJ');
    // URLSearchParams encodes spaces as +
    expect(result).toMatch(/entity=MJ[+%].*Actions/);
  });

  it('should handle multiple params', () => {
    const result = appendQP('/app/data', { entity: 'Actions', filter: 'active', view: 'grid' });
    expect(result).toContain('entity=Actions');
    expect(result).toContain('filter=active');
    expect(result).toContain('view=grid');
  });
});

// ---- shouldReuseRoute logic tests ----

describe('shouldReuseRoute logic', () => {
  // Test the comparison logic (routeConfig + params, NOT queryParams)
  function objectContentsEqual(obj1: Record<string, string>, obj2: Record<string, string>): boolean {
    if (obj1 === obj2) return true;
    if (!obj1 || !obj2) return false;
    const keys1 = Object.keys(obj1);
    const keys2 = Object.keys(obj2);
    if (keys1.length !== keys2.length) return false;
    return keys1.every(key => obj1[key] === obj2[key]);
  }

  function shouldReuseRoute(
    futureConfig: object | null,
    currConfig: object | null,
    futureParams: Record<string, string>,
    currParams: Record<string, string>
  ): boolean {
    return futureConfig === currConfig && objectContentsEqual(futureParams, currParams);
  }

  it('should return true for same config and params with different query params', () => {
    const config = {};
    // Query params intentionally excluded
    expect(shouldReuseRoute(config, config, { id: '1' }, { id: '1' })).toBe(true);
  });

  it('should return false for different path params', () => {
    const config = {};
    expect(shouldReuseRoute(config, config, { id: '1' }, { id: '2' })).toBe(false);
  });

  it('should return false for different route configs', () => {
    expect(shouldReuseRoute({}, {}, { id: '1' }, { id: '1' })).toBe(false);
  });

  it('should return true for same everything', () => {
    const config = {};
    expect(shouldReuseRoute(config, config, {}, {})).toBe(true);
  });

  it('should return false when one has params and other does not', () => {
    const config = {};
    expect(shouldReuseRoute(config, config, { id: '1' }, {})).toBe(false);
  });
});

// ---- Suppression flag behavior ----

describe('_suppressQueryParamSync behavior', () => {
  it('should prevent UpdateQueryParams during suppression', () => {
    let suppressFlag = false;
    const mockUpdateActiveTabQP = vi.fn();

    function updateQueryParams(params: Record<string, string | null>): void {
      if (suppressFlag) return;
      mockUpdateActiveTabQP(params);
    }

    // Normal call
    updateQueryParams({ entity: 'Actions' });
    expect(mockUpdateActiveTabQP).toHaveBeenCalledTimes(1);

    // Suppressed call (simulates being inside OnQueryParamsChanged)
    suppressFlag = true;
    updateQueryParams({ entity: 'Members' });
    expect(mockUpdateActiveTabQP).toHaveBeenCalledTimes(1); // Still 1, not 2

    // After suppression cleared
    suppressFlag = false;
    updateQueryParams({ entity: 'Queries' });
    expect(mockUpdateActiveTabQP).toHaveBeenCalledTimes(2);
  });

  it('should clear suppression flag even if OnQueryParamsChanged throws', () => {
    let suppressFlag = false;

    function simulateSubscription(callback: () => void): void {
      suppressFlag = true;
      try {
        callback();
      } finally {
        suppressFlag = false;
      }
    }

    // The try/finally ensures flag is cleared even when callback throws
    try {
      simulateSubscription(() => {
        throw new Error('Component error');
      });
    } catch {
      // Expected — the error propagates but flag should still be cleared
    }

    // Flag should be cleared despite the error
    expect(suppressFlag).toBe(false);
  });
});

// ---- GetQueryParams behavior ----

describe('GetQueryParams', () => {
  it('should return params from Configuration.queryParams', () => {
    const config: Record<string, unknown> = { queryParams: { entity: 'Actions', filter: 'active' } };
    const result = (config['queryParams'] as Record<string, string>) || {};
    expect(result).toEqual({ entity: 'Actions', filter: 'active' });
  });

  it('should return empty object when no queryParams', () => {
    const config: Record<string, unknown> = {};
    const result = (config['queryParams'] as Record<string, string>) || {};
    expect(result).toEqual({});
  });

  it('should return empty object when Configuration is null', () => {
    const config: Record<string, unknown> | null = null;
    const result = ((config?.['queryParams'] ?? {}) as Record<string, string>);
    expect(result).toEqual({});
  });
});

// ---- Tab-scoped filtering ----

describe('Tab-scoped query param filtering', () => {
  it('should only deliver events matching the component tab ID', () => {
    const componentTabId = 'tab-abc';
    const events = [
      { TabId: 'tab-abc', Params: { entity: 'Actions' } },
      { TabId: 'tab-xyz', Params: { entity: 'Members' } },
      { TabId: 'tab-abc', Params: { entity: 'Queries' } },
    ];

    const received = events.filter(e => e.TabId === componentTabId);
    expect(received).toHaveLength(2);
    expect(received[0].Params.entity).toBe('Actions');
    expect(received[1].Params.entity).toBe('Queries');
  });

  it('should not deliver any events for non-matching tab ID', () => {
    const componentTabId = 'tab-none';
    const events = [
      { TabId: 'tab-abc', Params: { entity: 'Actions' } },
      { TabId: 'tab-xyz', Params: { entity: 'Members' } },
    ];

    const received = events.filter(e => e.TabId === componentTabId);
    expect(received).toHaveLength(0);
  });

  it('should handle empty tab ID gracefully', () => {
    const componentTabId = '';
    const events = [
      { TabId: 'tab-abc', Params: { entity: 'Actions' } },
    ];

    const received = events.filter(e => e.TabId === componentTabId);
    expect(received).toHaveLength(0);
  });
});

// ---- Guarded query param updates ----

describe('UpdateTabQueryParams guard', () => {
  type TestTab = {
    id: string;
    resourceRecordId?: string;
    configuration: Record<string, unknown>;
  };

  beforeEach(() => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function createService(tab: TestTab | null): {
    service: NavigationService;
    updateTabConfiguration: ReturnType<typeof vi.fn>;
  } {
    const updateTabConfiguration = vi.fn();
    const workspaceManager = {
      GetTab: vi.fn(() => tab),
      UpdateTabConfiguration: updateTabConfiguration
    };
    const service = Object.create(NavigationService.prototype) as NavigationService;
    (service as unknown as { workspaceManager: unknown }).workspaceManager = workspaceManager;
    return { service, updateTabConfiguration };
  }

  it('drops writes when the tab resourceType no longer matches', () => {
    const { service, updateTabConfiguration } = createService({
      id: 'tab-1',
      resourceRecordId: 'ID|123',
      configuration: {
        resourceType: 'Records',
        Entity: 'Invoices',
        recordId: 'ID|123'
      }
    });

    const updated = service.UpdateTabQueryParams(
      'tab-1',
      { conversationId: 'conversation-1' },
      { resourceType: 'Custom', navItemName: 'Conversations' }
    );

    expect(updated).toBe(false);
    expect(updateTabConfiguration).not.toHaveBeenCalled();
  });

  it('applies writes when the tab identity matches the guard', () => {
    const { service, updateTabConfiguration } = createService({
      id: 'tab-1',
      resourceRecordId: '',
      configuration: {
        resourceType: 'Custom',
        resourceTypeDriverClass: 'ChatConversationsResource',
        navItemName: 'Conversations',
        queryParams: { artifactId: 'artifact-1' }
      }
    });

    const updated = service.UpdateTabQueryParams(
      'tab-1',
      { conversationId: 'conversation-1' },
      {
        resourceType: 'Custom',
        driverClass: 'ChatConversationsResource',
        recordId: '',
        navItemName: 'Conversations'
      }
    );

    expect(updated).toBe(true);
    expect(updateTabConfiguration).toHaveBeenCalledWith('tab-1', {
      queryParams: {
        artifactId: 'artifact-1',
        conversationId: 'conversation-1'
      }
    });
  });

  it('treats an all-undefined guard as permissive', () => {
    const { service, updateTabConfiguration } = createService({
      id: 'tab-1',
      resourceRecordId: 'ID|123',
      configuration: {
        resourceType: 'Records',
        Entity: 'Invoices',
        recordId: 'ID|123'
      }
    });

    const guard: TabQueryParamUpdateGuard = {
      resourceType: undefined,
      driverClass: undefined,
      recordId: undefined,
      navItemName: undefined,
      entity: undefined
    };

    const updated = service.UpdateTabQueryParams('tab-1', { tab: 'related' }, guard);

    expect(updated).toBe(true);
    expect(updateTabConfiguration).toHaveBeenCalledWith('tab-1', {
      queryParams: { tab: 'related' }
    });
  });

  it('normalizes resourceType, entity and record id but exact-matches class and nav names', () => {
    const { service, updateTabConfiguration } = createService({
      id: 'tab-1',
      resourceRecordId: 'ID|ABC',
      configuration: {
        resourceType: 'Records',
        Entity: 'Invoices',
        recordId: 'ID|ABC',
        driverClass: 'RecordResource',
        navItemName: 'Invoice Record'
      }
    });

    const normalizedMatch = service.UpdateTabQueryParams(
      'tab-1',
      { tab: 'related' },
      {
        resourceType: ' records ',
        entity: ' invoices ',
        recordId: 'ID|ABC',
        driverClass: 'RecordResource',
        navItemName: 'Invoice Record'
      }
    );

    // Record ids compare like UUIDs (case-insensitive); nav item names stay exact.
    const exactMismatch = service.UpdateTabQueryParams(
      'tab-1',
      { tab: 'details' },
      {
        resourceType: 'records',
        entity: 'invoices',
        recordId: 'id|abc',
        driverClass: 'RecordResource',
        navItemName: 'invoice record'
      }
    );

    expect(normalizedMatch).toBe(true);
    expect(exactMismatch).toBe(false);
    expect(updateTabConfiguration).toHaveBeenCalledTimes(1);
  });

  // A Records tab's persisted config never records a driver class, but the tab
  // container injects `resourceTypeDriverClass: 'RecordResource'` into the
  // COMPONENT's Data.Configuration — which is where BaseResourceComponent builds
  // its guard. Treating that as a mismatch dropped every record resource's
  // UpdateQueryParams (MJ#4755: the standard-form strip never reached the URL).
  const recordsTab = (configuration: Record<string, unknown> = {}): TestTab => ({
    id: 'tab-1',
    resourceRecordId: '499EB',
    configuration: { resourceType: 'Records', recordId: '499EB', Entity: 'Caliber: Assessments', ...configuration }
  });
  const recordResourceGuard: TabQueryParamUpdateGuard = {
    resourceType: 'Records',
    driverClass: 'RecordResource',
    recordId: '499EB',
    entity: 'Caliber: Assessments'
  };

  it('applies writes when the tab records no driver class (identity still held by type, record and entity)', () => {
    const { service, updateTabConfiguration } = createService(recordsTab());

    const updated = service.UpdateTabQueryParams('tab-1', { form: 'standard' }, recordResourceGuard);

    expect(updated).toBe(true);
    expect(updateTabConfiguration).toHaveBeenCalledWith('tab-1', { queryParams: { form: 'standard' } });
  });

  it('still drops writes when the tab records a DIFFERENT driver class', () => {
    const { service, updateTabConfiguration } = createService(recordsTab({ driverClass: 'Other' }));

    expect(service.UpdateTabQueryParams('tab-1', { form: 'standard' }, recordResourceGuard)).toBe(false);
    expect(updateTabConfiguration).not.toHaveBeenCalled();
  });

  it('matches record ids case-insensitively (a save rewrites the component id to the server casing)', () => {
    const { service, updateTabConfiguration } = createService(recordsTab());

    const updated = service.UpdateTabQueryParams('tab-1', { form: 'standard' }, { ...recordResourceGuard, recordId: ' 499eb ' });

    expect(updated).toBe(true);
    expect(updateTabConfiguration).toHaveBeenCalledWith('tab-1', { queryParams: { form: 'standard' } });
  });

  it('still drops writes when the record differs, even without a recorded driver class', () => {
    const { service, updateTabConfiguration } = createService(recordsTab());

    const updated = service.UpdateTabQueryParams('tab-1', { form: 'standard' }, { ...recordResourceGuard, recordId: 'OTHER' });

    expect(updated).toBe(false);
    expect(updateTabConfiguration).not.toHaveBeenCalled();
  });

  it('GetTabRecordIdentity reads the record a tab hosts NOW (entity + record id)', () => {
    const { service } = createService(recordsTab());
    expect(service.GetTabRecordIdentity('tab-1')).toEqual({ Entity: 'Caliber: Assessments', RecordId: '499EB' });
  });

  it('GetTabRecordIdentity is null for a closed tab', () => {
    const { service } = createService(null);
    expect(service.GetTabRecordIdentity('tab-1')).toBeNull();
  });

  it('quietly ignores writes to closed or removed tabs', () => {
    const { service, updateTabConfiguration } = createService(null);

    const updated = service.UpdateTabQueryParams('missing-tab', { conversationId: 'conversation-1' });

    expect(updated).toBe(false);
    expect(updateTabConfiguration).not.toHaveBeenCalled();
  });
});

// ---- BaseResourceComponent query param glue ----

/** `UpdateQueryParams` is protected; specs reach it through this named seam rather than a cast. */
type UpdateQueryParamsSeam = { UpdateQueryParams(params: Record<string, unknown>): void };

/** Builds the ResourceData stub these specs need, typed through the component's own field type. */
const resourceData = (configuration: Record<string, unknown> = {}): BaseResourceComponent['Data'] =>
  ({ ResourceRecordID: '', Configuration: configuration }) as unknown as BaseResourceComponent['Data'];

describe('BaseResourceComponent UpdateQueryParams', () => {
  // Seam for invoking the protected method under test.

  function createComponent(data: { ResourceRecordID?: string; Configuration?: Record<string, unknown> }): {
    component: BaseResourceComponent;
    updateTabQueryParams: ReturnType<typeof vi.fn>;
    updateActiveTabQueryParams: ReturnType<typeof vi.fn>;
  } {
    const component = Object.create(BaseResourceComponent.prototype) as BaseResourceComponent;
    const updateTabQueryParams = vi.fn(() => true);
    const updateActiveTabQueryParams = vi.fn();
    (component as unknown as { navigationService: unknown }).navigationService = {
      UpdateTabQueryParams: updateTabQueryParams,
      UpdateActiveTabQueryParams: updateActiveTabQueryParams
    };
    component.Data = {
      ResourceRecordID: data.ResourceRecordID || '',
      Configuration: data.Configuration || {}
    } as unknown as BaseResourceComponent['Data'];
    return { component, updateTabQueryParams, updateActiveTabQueryParams };
  }

  it('uses the component tab id and builds a guard from resource data', () => {
    const { component, updateTabQueryParams, updateActiveTabQueryParams } = createComponent({
      ResourceRecordID: 'ID|123',
      Configuration: {
        tabId: 'tab-1',
        resourceType: 'Records',
        resourceTypeDriverClass: 'RecordResource',
        Entity: 'Invoices',
        recordId: 'ID|123',
        navItemName: 'Invoice Record'
      }
    });

    (component as unknown as UpdateQueryParamsSeam).UpdateQueryParams({ tab: 'related' });

    expect(updateTabQueryParams).toHaveBeenCalledWith('tab-1', { tab: 'related' }, {
      resourceType: 'Records',
      driverClass: 'RecordResource',
      recordId: 'ID|123',
      navItemName: 'Invoice Record',
      entity: 'Invoices'
    });
    expect(updateActiveTabQueryParams).not.toHaveBeenCalled();
  });

  it('prefers ParentTabId when wrapping child resource content', () => {
    const { component, updateTabQueryParams } = createComponent({
      ResourceRecordID: 'dashboard-1',
      Configuration: {
        tabId: 'configuration-tab',
        resourceType: 'Dashboards',
        driverClass: 'DashboardResource',
        recordId: 'dashboard-1'
      }
    });
    component.ParentTabId = 'parent-tab';

    (component as unknown as UpdateQueryParamsSeam).UpdateQueryParams({ section: 'summary' });

    expect(updateTabQueryParams).toHaveBeenCalledWith('parent-tab', { section: 'summary' }, expect.objectContaining({
      resourceType: 'Dashboards',
      driverClass: 'DashboardResource',
      recordId: 'dashboard-1'
    }));
  });

  /**
   * The cross-tab URL corruption this replaced: a component with no tab id used to write into
   * "the active tab" — the tab the USER is looking at, not the caller's. A background dashboard
   * finishing an async load therefore rewrote the visible tab's deep link. There is no safe
   * fallback, so a tab-less component writes nowhere and says so loudly.
   */
  it('refuses to write query params when it cannot identify its own tab', () => {
    const { component, updateTabQueryParams, updateActiveTabQueryParams } = createComponent({
      Configuration: {
        resourceType: 'Custom',
        navItemName: 'Embedded'
      }
    });

    (component as unknown as UpdateQueryParamsSeam).UpdateQueryParams({ panel: 'details' });

    expect(updateActiveTabQueryParams).not.toHaveBeenCalled();
    expect(updateTabQueryParams).not.toHaveBeenCalled();
  });

  it('logs the offending component and the dropped params instead of writing somewhere arbitrary', () => {
    class BackgroundStudioDashboard extends BaseResourceComponent {
      async GetResourceDisplayName(_data: ResourceData): Promise<string> { return 'Studio'; }
      async GetResourceIconClass(_data: ResourceData): Promise<string> { return 'fa-solid fa-flask'; }
    }
    const component = Object.create(BackgroundStudioDashboard.prototype) as BaseResourceComponent;
    const updateTabQueryParams = vi.fn(() => true);
    (component as unknown as { navigationService: unknown }).navigationService = {
      UpdateTabQueryParams: updateTabQueryParams,
      UpdateActiveTabQueryParams: vi.fn()
    };
    component.Data = resourceData();

    (component as unknown as UpdateQueryParamsSeam).UpdateQueryParams({ section: 'blueprint' });

    expect(updateTabQueryParams).not.toHaveBeenCalled();
    const message = vi.mocked(LogError).mock.calls.at(-1)?.[0] as string;
    expect(message).toContain('BackgroundStudioDashboard');
    expect(message).toContain('section');
    expect(message).toContain('ParentTabId');
  });

  it('still writes — scoped to its own tab — once the host supplies a tab id', () => {
    const { component, updateTabQueryParams, updateActiveTabQueryParams } = createComponent({
      Configuration: {
        resourceType: 'Custom',
        navItemName: 'Embedded'
      }
    });
    // What DashboardResource / BaseAdminContainer now do for ClassFactory-resolved dashboards.
    component.ParentTabId = 'host-tab';

    (component as unknown as UpdateQueryParamsSeam).UpdateQueryParams({ panel: 'details' });

    expect(updateTabQueryParams).toHaveBeenCalledWith('host-tab', { panel: 'details' }, expect.objectContaining({
      resourceType: 'Custom',
      navItemName: 'Embedded'
    }));
    expect(updateActiveTabQueryParams).not.toHaveBeenCalled();
  });
});

/**
 * The stamp a host puts on a child is a SNAPSHOT of where the host was when it created it. A cache
 * reattach (`tab-container` calls `RebindTabId`) moves the host to a different tab without
 * recreating anything, so a stamp that does not move leaves the child reading and writing the tab
 * it was born in — from inside a tab it no longer belongs to. Same cross-tab corruption, slower
 * route.
 */
describe('BaseResourceComponent re-homing on a cache reattach', () => {
  /** A child whose only job is to record where its writes land. */
  function makeChild(): { child: BaseResourceComponent; updateTabQueryParams: ReturnType<typeof vi.fn> } {
    class ChildDashboard extends BaseResourceComponent {
      async GetResourceDisplayName(_data: ResourceData): Promise<string> { return 'Child'; }
      async GetResourceIconClass(_data: ResourceData): Promise<string> { return 'fa-solid fa-cube'; }
    }
    const child = Object.create(ChildDashboard.prototype) as BaseResourceComponent;
    const updateTabQueryParams = vi.fn(() => true);
    (child as unknown as { navigationService: unknown }).navigationService = {
      UpdateTabQueryParams: updateTabQueryParams,
      UpdateActiveTabQueryParams: vi.fn(),
      ObserveTabQueryParams: vi.fn(() => ({ pipe: () => ({ subscribe: () => ({ unsubscribe: () => undefined }) }) })),
    };
    child.Data = resourceData();
    return { child, updateTabQueryParams };
  }

  /** A host that stamps one child at creation and re-homes it when it is itself rebound. */
  function makeHost(child: BaseResourceComponent): BaseResourceComponent {
    class HostWrapper extends BaseResourceComponent {
      async GetResourceDisplayName(_data: ResourceData): Promise<string> { return 'Host'; }
      async GetResourceIconClass(_data: ResourceData): Promise<string> { return 'fa-solid fa-window'; }
      protected override onTabIdRebound(tabId: string): void {
        this.rehomeChildToTab(child, tabId);
      }
    }
    const host = Object.create(HostWrapper.prototype) as BaseResourceComponent;
    (host as unknown as { navigationService: unknown }).navigationService = {
      UpdateTabQueryParams: vi.fn(() => true),
      UpdateActiveTabQueryParams: vi.fn(),
      ObserveTabQueryParams: vi.fn(() => ({ pipe: () => ({ subscribe: () => ({ unsubscribe: () => undefined }) }) })),
    };
    host.Data = resourceData({ tabId: 'tab-birth' });
    return host;
  }

  it("moves a child's tab stamp when the host is rebound to another tab", () => {
    const { child, updateTabQueryParams } = makeChild();
    const host = makeHost(child);
    child.ParentTabId = host.getTabId();          // what the host does at createComponent time
    expect(child.getTabId()).toBe('tab-birth');

    host.RebindTabId('tab-reattached');

    expect(child.getTabId()).toBe('tab-reattached');
    (child as unknown as UpdateQueryParamsSeam).UpdateQueryParams({ section: 'evidence' });
    expect(updateTabQueryParams).toHaveBeenCalledWith('tab-reattached', { section: 'evidence' }, expect.anything());
  });

  it('clears the stale stamp rather than layering over it', () => {
    // `getTabId()` prefers ParentTabId over the rebound id, so a re-home that only calls the child's
    // RebindTabId would be a silent no-op — it early-returns when getTabId() already matches.
    const { child } = makeChild();
    const host = makeHost(child);
    child.ParentTabId = 'tab-birth';

    host.RebindTabId('tab-reattached');

    expect(child.ParentTabId).toBeNull();
    expect(child.getTabId()).toBe('tab-reattached');
  });

  it('is a no-op for a host with no children', () => {
    const { child } = makeChild();
    const host = makeHost(child);
    // Rebinding to the tab it already has must not touch the child at all.
    child.ParentTabId = 'tab-birth';

    host.RebindTabId('tab-birth');

    expect(child.ParentTabId).toBe('tab-birth');
  });
});

describe('BaseResourceComponent query-param delivery while its tab shows another resource', () => {
  type DeliverySeam = { setupQueryParamSubscription(): void; setupInitialParamDelivery(): void };

  /** A resource that records what it receives, over a NavigationService double that reports `showing`. */
  function makeResource(showing: boolean): {
    component: BaseResourceComponent;
    received: Record<string, string>[];
    popstate: Subject<{ TabId: string; Params: Record<string, string>; Force?: boolean }>;
    observeTabQueryParams: ReturnType<typeof vi.fn>;
    isTabShowingResource: ReturnType<typeof vi.fn>;
  } {
    const received: Record<string, string>[] = [];
    class CachedResource extends BaseResourceComponent {
      async GetResourceDisplayName(_data: ResourceData): Promise<string> { return 'Cached'; }
      async GetResourceIconClass(_data: ResourceData): Promise<string> { return 'fa-solid fa-cube'; }
      protected override OnQueryParamsChanged(params: Record<string, string>): void { received.push(params); }
    }
    const component = Object.create(CachedResource.prototype) as BaseResourceComponent;
    const internals = component as unknown as Record<string, unknown>;
    // Object.create skips the field initializers
    internals['destroy$'] = new Subject<void>();
    internals['_lastDeliveredParamsKey'] = null;
    const popstate = new Subject<{ TabId: string; Params: Record<string, string>; Force?: boolean }>();
    const observeTabQueryParams = vi.fn(() => new Subject<Record<string, string>>().asObservable());
    const isTabShowingResource = vi.fn(() => showing);
    internals['navigationService'] = {
      QueryParamChanged$: popstate.asObservable(),
      ObserveTabQueryParams: observeTabQueryParams,
      IsTabShowingResource: isTabShowingResource,
    };
    component.Data = resourceData({ tabId: 'tab-1', resourceType: 'Custom', driverClass: 'LibraryResource' });
    return { component, received, popstate, observeTabQueryParams, isTabShowingResource };
  }

  it('ignores a back/forward change on its tab while the tab shows another resource', () => {
    const { component, received, popstate, isTabShowingResource } = makeResource(false);
    (component as unknown as DeliverySeam).setupQueryParamSubscription();

    popstate.next({ TabId: 'tab-1', Params: { dashboard: 'd-1' } });

    expect(received).toEqual([]);
    expect(isTabShowingResource).toHaveBeenCalledWith('tab-1', component.Data);
  });

  it('applies a back/forward change on its tab while the tab shows it', () => {
    const { component, received, popstate } = makeResource(true);
    (component as unknown as DeliverySeam).setupQueryParamSubscription();

    popstate.next({ TabId: 'tab-1', Params: { dashboard: 'd-1' } });

    expect(received).toEqual([{ dashboard: 'd-1' }]);
  });

  it('still applies a back/forward change for a child its host stamps with ParentTabId', () => {
    const { component, received, popstate, isTabShowingResource } = makeResource(false);
    component.ParentTabId = 'host-tab';
    (component as unknown as DeliverySeam).setupQueryParamSubscription();

    popstate.next({ TabId: 'host-tab', Params: { section: 'summary' } });

    expect(received).toEqual([{ section: 'summary' }]);
    expect(isTabShowingResource).not.toHaveBeenCalled();
  });

  it("observes its tab's params as the resource the tab container gave it", () => {
    const { component, observeTabQueryParams } = makeResource(true);

    (component as unknown as DeliverySeam).setupInitialParamDelivery();

    expect(observeTabQueryParams).toHaveBeenCalledWith('tab-1', component.Data);
  });

  it("observes its host tab's params with no owner when a host stamps it with ParentTabId", () => {
    const { component, observeTabQueryParams } = makeResource(true);
    component.ParentTabId = 'host-tab';

    (component as unknown as DeliverySeam).setupInitialParamDelivery();

    expect(observeTabQueryParams).toHaveBeenCalledWith('host-tab', undefined);
  });

  it('suppresses both incoming delivery and outgoing UpdateQueryParams while EmbeddedSectionActive is false', () => {
    const { component, received, popstate } = makeResource(true);
    const updateTabQueryParams = vi.fn(() => true);
    const internals = component as unknown as { navigationService: Record<string, unknown> };
    internals.navigationService['UpdateTabQueryParams'] = updateTabQueryParams;
    component.ParentTabId = 'host-tab';
    component.EmbeddedSectionActive = false;
    (component as unknown as DeliverySeam).setupQueryParamSubscription();

    popstate.next({ TabId: 'host-tab', Params: { section: 'other' } });
    (component as unknown as UpdateQueryParamsSeam).UpdateQueryParams({ tab: 'stale' });

    expect(received).toEqual([]);
    expect(updateTabQueryParams).not.toHaveBeenCalled();

    component.EmbeddedSectionActive = true;
    popstate.next({ TabId: 'host-tab', Params: { section: 'active' } });
    (component as unknown as UpdateQueryParamsSeam).UpdateQueryParams({ tab: 'live' });

    expect(received).toEqual([{ section: 'active' }]);
    expect(updateTabQueryParams).toHaveBeenCalledWith('host-tab', { tab: 'live' }, expect.anything());
  });
});
