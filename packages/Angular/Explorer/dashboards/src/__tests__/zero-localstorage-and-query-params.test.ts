import '@angular/compiler';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChangeDetectorRef, Injector, runInInjectionContext } from '@angular/core';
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
  'packages/Angular/Generic/notifications/src/lib/notifications.service.ts',
  'packages/Angular/Generic/notifications/src/lib/os-notification.service.ts',
  'packages/Angular/Generic/ai-test-harness/src/lib/ai-test-harness.component.ts',
  'packages/Angular/Explorer/dashboards/src/Pages/pages-resource.component.ts',
  'packages/Angular/Generic/pages/src/lib/pages-workspace/pages-workspace.component.ts',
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
      { detectChanges: vi.fn(), markForCheck: vi.fn() } as Partial<ChangeDetectorRef> as ChangeDetectorRef,
    ));

    interface DashboardBrowserPrefsAccess {
      loadViewPreference(): void;
      saveViewPreference(mode: 'cards' | 'list'): void;
    }
    const prefsAccess = component as object as DashboardBrowserPrefsAccess;
    prefsAccess.loadViewPreference();
    expect(component.ViewMode).toBe('list');

    prefsAccess.saveViewPreference('cards');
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
    const component = runInInjectionContext(injector, () => new ClusterVisualizationResourceComponent());

    component.VisualizationTitle = 'Test Cluster Session';
    component.Result = { Points: [], Clusters: [] } as Partial<NonNullable<ClusterVisualizationResourceComponent['Result']>> as ClusterVisualizationResourceComponent['Result'];
    component.ActiveConfig = {
      ...component.ActiveConfig,
      EntityName: 'MJ: Entities',
    };

    interface ClusterSessionAccess {
      saveLastSession(): void;
      restoreLastSession(): void;
    }
    const sessionAccess = component as object as ClusterSessionAccess;
    sessionAccess.saveLastSession();
    expect(setDebouncedSpy).toHaveBeenCalledTimes(1);
    const [savedKey, savedJson] = setDebouncedSpy.mock.calls[0];
    expect(savedKey).toContain('KnowledgeHub_LastClusterSession');
    expect(savedJson).toContain('Test Cluster Session');

    // Clear in-memory state and restore from UserInfoEngine
    component.Result = null;
    component.VisualizationTitle = '';
    sessionAccess.restoreLastSession();
    expect(component.VisualizationTitle).toBe('Test Cluster Session');
    expect(component.Result).not.toBeNull();
  });
});

const QUERY_PARAM_WIRED_RESOURCES = [
  'packages/Angular/Explorer/dashboards/src/Actions/components/actions-overview.component.ts',
  'packages/Angular/Explorer/dashboards/src/Actions/components/execution-monitoring.component.ts',
  'packages/Angular/Explorer/dashboards/src/AI/components/agents/agent-configuration.component.ts',
  'packages/Angular/Explorer/dashboards/src/AI/components/analytics/ai-analytics-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/AI/components/models/model-management.component.ts',
  'packages/Angular/Explorer/dashboards/src/AI/components/prompts/prompt-management.component.ts',
  'packages/Angular/Explorer/dashboards/src/AI/components/requests/agent-requests-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/AI/components/system/system-configuration.component.ts',
  'packages/Angular/Explorer/dashboards/src/AI/components/autotagging/autotagging-pipeline-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/AI/components/tags/tags-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/AI/components/duplicates/duplicate-detection-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/AI/components/vectors/vector-management-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Archiving/components/archive-config-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Archiving/components/archive-runs-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/BulkOperations/bulk-operations-operations.component.ts',
  'packages/Angular/Explorer/dashboards/src/BulkOperations/bulk-operations-run-history.component.ts',
  'packages/Angular/Explorer/dashboards/src/ChiefOfStaff/chief-of-staff-overview.component.ts',
  'packages/Angular/Explorer/dashboards/src/ChiefOfStaff/chief-of-staff-governance.component.ts',
  'packages/Angular/Explorer/dashboards/src/ChiefOfStaff/chief-of-staff-agent-channels.component.ts',
  'packages/Angular/Explorer/dashboards/src/Communication/communication-logs-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Communication/communication-monitor-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Communication/communication-new-message-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Communication/communication-providers-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Communication/communication-runs-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Communication/communication-templates-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/ComponentStudio/component-studio-dashboard.component.ts',
  'packages/Angular/Explorer/dashboards/src/ConnectedAccounts/connected-accounts-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Credentials/components/credentials-audit-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Credentials/components/credentials-categories-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Credentials/components/credentials-list-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Credentials/components/credentials-overview-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Credentials/components/credentials-types-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/FormBuilder/form-builder-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Integration/components/activity/activity.component.ts',
  'packages/Angular/Explorer/dashboards/src/Integration/components/connections/connections.component.ts',
  'packages/Angular/Explorer/dashboards/src/Integration/components/overview/overview.component.ts',
  'packages/Angular/Explorer/dashboards/src/Integration/components/schedules/schedules.component.ts',
  'packages/Angular/Explorer/dashboards/src/KnowledgeHub/components/analytics/analytics-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/KnowledgeHub/components/clusters/cluster-visualization-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/KnowledgeHub/components/config/knowledge-config-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/KnowledgeHub/components/feature-pipelines/feature-pipelines-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/KnowledgeHub/components/scheduling/scheduling-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/KnowledgeHub/components/visualize/visualize-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Lists/components/lists-browse-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Lists/components/lists-categories-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Lists/components/lists-my-lists-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Lists/components/lists-operations-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Lists/components/lists-refreshes-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/LoginStudio/login-studio-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Pages/pages-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Permissions/audit-log-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Permissions/resource-access-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Permissions/user-access-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/PredictiveStudio/resources/ps-predictions-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/RealtimeRecordings/realtime-recordings-dashboard.component.ts',
  'packages/Angular/Explorer/dashboards/src/Rubrics/rubrics-dashboard.component.ts',
  'packages/Angular/Explorer/dashboards/src/Rubrics/scales-dashboard.component.ts',
  'packages/Angular/Explorer/dashboards/src/Scheduling/components/scheduling-activity-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Scheduling/components/scheduling-jobs-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Scheduling/components/scheduling-overview-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/TelephonyOperations/telephony-operations-dashboard.component.ts',
  'packages/Angular/Explorer/dashboards/src/Testing/components/testing-analytics-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Testing/components/testing-dashboard-tab-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Testing/components/testing-explorer-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Testing/components/testing-review-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Testing/components/testing-runs-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/UserRoutines/user-routines-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/VersionHistory/components/diff-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/VersionHistory/components/graph-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/VersionHistory/components/labels-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/VersionHistory/components/restore-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/VideoStudio/resources/video-studio-archetypes-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/VideoStudio/resources/video-studio-brand-kits-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/VideoStudio/resources/video-studio-productions-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Workflows/components/workflow-runs-resource.component.ts',
  'packages/Angular/Explorer/explorer-core/src/lib/conversation-feedback/conversation-feedback.ts',
  'packages/Angular/Explorer/explorer-core/src/lib/resource-wrappers/human-handoff-console-resource.component.ts',
  'packages/Angular/Explorer/explorer-core/src/lib/resource-wrappers/livekit-room-resource.component.ts',
  'packages/Angular/Explorer/explorer-core/src/lib/resource-wrappers/meetings-resource.component.ts',
];

const AS_SPLIT_REMOVED_TARGETS = [
  'packages/Angular/Explorer/dashboards/src/Credentials/components/credentials-types-resource.component.html',
  'packages/Angular/Explorer/dashboards/src/Credentials/components/credentials-categories-resource.component.html',
  'packages/Angular/Explorer/dashboards/src/Integration/components/activity/activity.component.html',
  'packages/Angular/Explorer/dashboards/src/LoginStudio/login-studio-resource.component.html',
  'packages/Angular/Explorer/dashboards/src/RealtimeRecordings/realtime-recordings-dashboard.component.html',
  'packages/Angular/Generic/archive-manager/src/lib/archive-config/archive-config-admin.component.html',
];

const READ_ONLY_QUERY_PARAM_RESOURCES = new Set([
  'packages/Angular/Explorer/dashboards/src/Communication/communication-runs-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Credentials/components/credentials-overview-resource.component.ts',
  'packages/Angular/Explorer/dashboards/src/Integration/components/overview/overview.component.ts',
  'packages/Angular/Explorer/dashboards/src/Integration/components/schedules/schedules.component.ts',
]);

describe('Phase 7.2-7.3 Query-Param Deep-Linking & Split-Pane Modernization', () => {
  it('wires GetQueryParams, UpdateQueryParams, and OnQueryParamsChanged on every target resource', () => {
    for (const relPath of QUERY_PARAM_WIRED_RESOURCES) {
      const code = readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
      expect(code, `Expected GetQueryParams in ${relPath}`).toMatch(/\bGetQueryParams\b/);
      expect(code, `Expected OnQueryParamsChanged in ${relPath}`).toMatch(/\bOnQueryParamsChanged\b/);
      if (!READ_ONLY_QUERY_PARAM_RESOURCES.has(relPath)) {
        expect(code, `Expected UpdateQueryParams in ${relPath}`).toMatch(/\bUpdateQueryParams\b/);
      }
    }
  });

  it('uses <mj-split-pane> instead of <as-split> on modernized dual-pane templates', () => {
    for (const relPath of AS_SPLIT_REMOVED_TARGETS) {
      const template = readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
      expect(template, `Expected <mj-split-pane> in ${relPath}`).toContain('<mj-split-pane');
      expect(template, `Expected no <as-split in ${relPath}`).not.toContain('<as-split');
    }
  });
});
