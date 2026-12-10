import '@angular/compiler';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChangeDetectorRef, Injector, NgZone, runInInjectionContext } from '@angular/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { ActivityService, DashboardFavoritesService, NavigationService } from '@memberjunction/ng-shared';
import { RecentAccessService } from '@memberjunction/ng-shared-generic';
import { ApplicationManager } from '@memberjunction/ng-base-application';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { ClusteringService } from '@memberjunction/ng-clustering';
import { DashboardBrowserResourceComponent } from '../DashboardBrowser/dashboard-browser-resource.component';
import { ClusterVisualizationResourceComponent } from '../KnowledgeHub/components/clusters/cluster-visualization-resource.component';

const REPO_ROOT = resolve(__dirname, '../../../../../..');

const ZERO_LOCALSTORAGE_TARGET_FILES = [
  'packages/Angular/Explorer/dashboards/src/DashboardBrowser/dashboard-browser-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/KnowledgeHub/components/clusters/cluster-visualization-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/MCP/mcp-dashboard.component.ts',
  'packages/Angular/Explorer/explorer-core/src/lib/oauth/oauth-callback.component.ts',
  'packages/Angular/Explorer/explorer-core/src/lib/single-list-detail/single-list-detail.component.ts',
  'packages/Angular/Generic/conversations/src/lib/services/notification.service.ts',
  'packages/Angular/Generic/ai-test-harness/src/lib/ai-test-harness.component.ts',
];

/** Strips single-line and multi-line comments so doc comments never trigger false positives. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

describe('Phase 7.1 Zero-localStorage / Zero-sessionStorage compliance', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('contains zero runtime localStorage or sessionStorage calls in migrated files', () => {
    for (const relPath of ZERO_LOCALSTORAGE_TARGET_FILES) {
      const code = stripComments(readFileSync(resolve(REPO_ROOT, relPath), 'utf8'));
      expect(code, `Expected zero localStorage usage in ${relPath}`).not.toMatch(/\blocalStorage\b/);
      expect(code, `Expected zero sessionStorage usage in ${relPath}`).not.toMatch(/\bsessionStorage\b/);
    }
  });

  it('contains zero dynamic import() of @memberjunction/graphql-dataprovider in MCPDashboardComponent', () => {
    const code = readFileSync(
      resolve(REPO_ROOT, 'packages/Angular/Explorer/dashboards/src/MCP/mcp-dashboard.component.ts'),
      'utf8',
    );
    expect(code).not.toMatch(/import\(\s*['"]@memberjunction\/graphql-dataprovider['"]\s*\)/);
  });

  it('persists DashboardBrowserResource viewMode via UserInfoEngine without touching Storage', async () => {
    const settingsStore = new Map<string, string>();
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((key: string) => settingsStore.get(key));
    const setSettingSpy = vi
      .spyOn(UserInfoEngine.Instance, 'SetSetting')
      .mockImplementation(async (key: string, value: string) => {
        settingsStore.set(key, value);
        return true;
      });

    settingsStore.set('mj.dashboardBrowser.prefs.v1', JSON.stringify({ ViewMode: 'list' }));

    const injector = Injector.create({
      providers: [
        { provide: NavigationService, useValue: { ObserveTabQueryParams: vi.fn(), UpdateTabQueryParams: vi.fn() } },
        { provide: ApplicationManager, useValue: {} },
        { provide: DashboardFavoritesService, useValue: {} },
        { provide: RecentAccessService, useValue: {} },
        { provide: MJNotificationService, useValue: {} },
      ],
    });
    const component = runInInjectionContext(injector, () => new DashboardBrowserResourceComponent(
      { run: (fn: () => unknown) => fn(), runOutsideAngular: (fn: () => unknown) => fn() } as unknown as NgZone,
      { detectChanges: vi.fn(), markForCheck: vi.fn() } as unknown as ChangeDetectorRef,
    ));

    (component as unknown as { loadViewPreference: () => void }).loadViewPreference();
    expect(component.ViewMode).toBe('list');

    (component as unknown as { saveViewPreference: (m: 'cards' | 'list') => void }).saveViewPreference('cards');
    await vi.advanceTimersByTimeAsync(600);
    expect(setSettingSpy).toHaveBeenCalled();
    expect(settingsStore.get('mj.dashboardBrowser.prefs.v1')).toContain('"ViewMode":"cards"');
  });

  it('persists ClusterVisualizationResource last session via UserInfoEngine without touching Storage', () => {
    const settingsStore = new Map<string, string>();
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((key: string) => settingsStore.get(key));
    const setDebouncedSpy = vi
      .spyOn(UserInfoEngine.Instance, 'SetSettingDebounced')
      .mockImplementation((key: string, value: string) => {
        settingsStore.set(key, value);
      });

    const injector = Injector.create({
      providers: [
        { provide: ChangeDetectorRef, useValue: { detectChanges: vi.fn(), markForCheck: vi.fn() } },
        { provide: ClusteringService, useValue: {} },
        { provide: ActivityService, useValue: {} },
        { provide: NavigationService, useValue: {} },
      ],
    });
    const component = runInInjectionContext(injector, () => new ClusterVisualizationResourceComponent(
      { detectChanges: vi.fn(), markForCheck: vi.fn() } as unknown as ChangeDetectorRef,
    ));

    component.VisualizationTitle = 'Test Cluster Session';
    component.Result = { Points: [], Clusters: [] } as unknown as ClusterVisualizationResourceComponent['Result'];
    component.ActiveConfig = { EntityName: 'MJ: Entities' } as unknown as ClusterVisualizationResourceComponent['ActiveConfig'];

    (component as unknown as { saveLastSession: () => void }).saveLastSession();
    expect(setDebouncedSpy).toHaveBeenCalledTimes(1);
    const [savedKey, savedJson] = setDebouncedSpy.mock.calls[0];
    expect(savedKey).toContain('KnowledgeHub_LastClusterSession');
    expect(savedJson).toContain('Test Cluster Session');

    // Clear in-memory state and restore from UserInfoEngine
    component.Result = null;
    component.VisualizationTitle = '';
    (component as unknown as { restoreLastSession: () => void }).restoreLastSession();
    expect(component.VisualizationTitle).toBe('Test Cluster Session');
    expect(component.Result).not.toBeNull();
  });
});
