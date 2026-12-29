import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
  inject,
} from '@angular/core';
import { RunView } from '@memberjunction/core';
import { ResourceData, UserInfoEngine } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { GraphQLDataProvider, GraphQLListsClient } from '@memberjunction/graphql-dataprovider';
import { ListRefreshService } from '@memberjunction/ng-list-management';
import {
  BaseResourceComponent,
  FlushPendingUserJsonSetting,
  ReadUserJsonSetting,
  WriteUserJsonSettingDebounced,
} from '@memberjunction/ng-shared';
import { ValidateStringParam } from '../../shared/agent-tool-validation';
import {
  BuildListsHubAgentContext,
  DEFAULT_LISTS_HUB_LAYOUT_PREFS,
  GetListsHubSectionMeta,
  LISTS_HUB_DEFAULT_RAIL_WIDTH,
  LISTS_HUB_LAYOUT_PREFS_KEY,
  LISTS_HUB_MAX_RAIL_WIDTH,
  LISTS_HUB_MIN_RAIL_WIDTH,
  LISTS_HUB_RAIL_GROUPS,
  LISTS_HUB_SECTIONS,
  ListsHubLayoutPrefs,
  ListsHubSection,
  ListsHubSectionCounts,
  ListsHubSectionGroup,
  ListsHubSectionItem,
  NormalizeListsHubLayoutPrefs,
  ResolveListsHubSection,
} from '../lists-hub.helper';
import { NeedsAttention } from '../lists-refresh-status';

/**
 * Unified Lists Hub inside Data Explorer (`Lists` tab).
 *
 * Consolidates all five Lists surfaces — All Lists, Shared With Me, View Refreshes,
 * Set Operations, and Categories — behind a resizable, collapsible Command Studio
 * left navigation rail (`<mj-split-pane>`), with zero-localStorage layout persistence
 * via `UserInfoEngine`, URL query-param round-trip (`?section=...`), live badge counts,
 * and AI agent context/tool integration.
 *
 * 🚨 SAFETY BOUNDARY (AI Agent Tools):
 * Exposes read-only / navigational tools ONLY (`SwitchListsSection`, `ToggleListsRail`,
 * `RefreshListsHubCounts`). Destructive operations (delete, share, bulk mutations) stay
 * explicitly human-driven in the UI.
 */
@RegisterClass(BaseResourceComponent, 'ListsHubResource')
@Component({
  standalone: false,
  selector: 'mj-lists-hub-resource',
  templateUrl: './lists-hub-resource.component.html',
  styleUrls: ['./lists-hub-resource.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ListsHubResource extends BaseResourceComponent implements OnInit, AfterViewInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly listRefreshService = inject(ListRefreshService);

  private isDestroyed = false;

  // Split-pane sizing constants exposed for template bindings
  public readonly DefaultRailWidth = LISTS_HUB_DEFAULT_RAIL_WIDTH;
  public readonly MinRailWidth = LISTS_HUB_MIN_RAIL_WIDTH;
  public readonly MaxRailWidth = LISTS_HUB_MAX_RAIL_WIDTH;

  /** Ordered section metadata for rail navigation. */
  public readonly Sections: readonly ListsHubSectionItem[] = LISTS_HUB_SECTIONS;

  /** Grouped rail structure matching Command Studio's left rail hierarchy. */
  public readonly RailGroups: readonly { Key: ListsHubSectionGroup; Label: string; Items: ListsHubSectionItem[] }[] =
    LISTS_HUB_RAIL_GROUPS.map((group) => ({
      Key: group.Key,
      Label: group.Label,
      Items: LISTS_HUB_SECTIONS.filter((s) => s.Group === group.Key),
    }));

  // Persisted layout state (backed exclusively by UserInfoEngine)
  public RailWidth: number = LISTS_HUB_DEFAULT_RAIL_WIDTH;
  public RailCollapsed = false;
  public ActiveSection: ListsHubSection = 'browse';

  /** Live counts surfaced in the left rail badges. */
  public Counts: ListsHubSectionCounts = {
    AllLists: 0,
    SharedWithMe: 0,
    SelfUpdating: 0,
    AttentionCount: 0,
    Categories: 0,
  };

  /** True once initial rail counts have finished loading. */
  public CountsLoaded = false;

  /** Metadata for the currently active section. */
  public get ActiveSectionMeta(): ListsHubSectionItem {
    return GetListsHubSectionMeta(this.ActiveSection);
  }

  public override async GetResourceDisplayName(data: ResourceData): Promise<string> {
    return data?.Name || 'Lists';
  }

  public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-list-check';
  }

  public override async ngOnInit(): Promise<void> {
    super.ngOnInit();

    try {
      await UserInfoEngine.Instance.Config(false, this.ProviderToUse.CurrentUser, this.ProviderToUse);
      const prefs = ReadUserJsonSetting<ListsHubLayoutPrefs>(
        LISTS_HUB_LAYOUT_PREFS_KEY,
        DEFAULT_LISTS_HUB_LAYOUT_PREFS,
        NormalizeListsHubLayoutPrefs
      );
      this.RailWidth = prefs.RailWidth;
      this.RailCollapsed = prefs.RailCollapsed;
      this.ActiveSection = prefs.ActiveSection;

      // Explicit URL query param takes precedence over last-visited section
      const urlSection = ResolveListsHubSection(this.GetQueryParams()['section']);
      if (urlSection) {
        this.ActiveSection = urlSection;
      }

      // Load lightweight badge counts asynchronously so first paint is instant
      void this.LoadSectionCounts();
    } catch (error) {
      console.error('[ListsHubResource] ngOnInit failed:', error);
    } finally {
      if (!this.isDestroyed) {
        this.cdr.markForCheck();
      }
      this.NotifyLoadComplete();
    }
  }

  public ngAfterViewInit(): void {
    this.registerAgentTools();
    this.publishAgentContext();
  }

  public override ngOnDestroy(): void {
    this.isDestroyed = true;
    void FlushPendingUserJsonSetting(LISTS_HUB_LAYOUT_PREFS_KEY);
    super.ngOnDestroy();
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    const resolved = ResolveListsHubSection(params['section']);
    const target: ListsHubSection = resolved ?? 'browse';
    if (target !== this.ActiveSection) {
      this.ActiveSection = target;
      this.persistLayoutPrefs();
      this.publishAgentContext();
      this.cdr.markForCheck();
    }
  }

  // ========================================
  // Section & Rail Interactions
  // ========================================

  /** Switch to a section, persist last-visited state via UserInfoEngine, and sync URL query params. */
  public SelectSection(section: ListsHubSection): void {
    if (this.ActiveSection === section) {
      return;
    }
    this.ActiveSection = section;
    this.persistLayoutPrefs();
    this.UpdateQueryParams({ section: section !== 'browse' ? section : null });
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  /** Toggle left rail collapsed/expanded state and persist via UserInfoEngine. */
  public ToggleRailCollapsed(): void {
    this.OnRailCollapsedChanged(!this.RailCollapsed);
  }

  /** Handle live drag width changes from `<mj-split-pane>`. */
  public OnRailWidthChanged(width: number): void {
    const normalized = NormalizeListsHubLayoutPrefs({
      RailWidth: width,
      RailCollapsed: this.RailCollapsed,
      ActiveSection: this.ActiveSection,
    });
    this.RailWidth = normalized.RailWidth;
    this.cdr.markForCheck();
  }

  /** Persist final rail width on resize drag end via UserInfoEngine. */
  public OnRailWidthSaved(width: number): void {
    const normalized = NormalizeListsHubLayoutPrefs({
      RailWidth: width,
      RailCollapsed: this.RailCollapsed,
      ActiveSection: this.ActiveSection,
    });
    this.RailWidth = normalized.RailWidth;
    this.persistLayoutPrefs();
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  /** Handle collapsed state changes from `<mj-split-pane>` or collapse buttons. */
  public OnRailCollapsedChanged(collapsed: boolean): void {
    if (this.RailCollapsed === collapsed) {
      return;
    }
    this.RailCollapsed = collapsed;
    this.persistLayoutPrefs();
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  /** Returns the live badge count to display for a given section, or null when omitted. */
  public GetSectionBadgeCount(section: ListsHubSection): number | null {
    if (!this.CountsLoaded) {
      return null;
    }
    switch (section) {
      case 'browse':
        return this.Counts.AllLists;
      case 'shared':
        return this.Counts.SharedWithMe > 0 ? this.Counts.SharedWithMe : null;
      case 'refreshes':
        return this.Counts.SelfUpdating > 0 ? this.Counts.SelfUpdating : null;
      case 'categories':
        return this.Counts.Categories > 0 ? this.Counts.Categories : null;
      case 'operations':
      default:
        return null;
    }
  }

  // ========================================
  // Lightweight Section Counts
  // ========================================

  /** Loads lightweight section counts for the left rail badges without blocking initial render. */
  public async LoadSectionCounts(): Promise<void> {
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const [countsResults, refreshCounts, sharedCount] = await Promise.all([
        rv.RunViews([
          { EntityName: 'MJ: Lists', ResultType: 'count_only' },
          { EntityName: 'MJ: List Categories', ResultType: 'count_only' },
        ]),
        this.loadRefreshCountsSafe(),
        this.loadSharedCountSafe(),
      ]);

      const listsCount = countsResults[0]?.Success ? (countsResults[0].TotalRowCount ?? 0) : 0;
      const categoriesCount = countsResults[1]?.Success ? (countsResults[1].TotalRowCount ?? 0) : 0;

      this.Counts = {
        AllLists: listsCount,
        SharedWithMe: sharedCount,
        SelfUpdating: refreshCounts.SelfUpdating,
        AttentionCount: refreshCounts.Attention,
        Categories: categoriesCount,
      };
      this.CountsLoaded = true;
      this.publishAgentContext();
    } catch (error) {
      console.error('[ListsHubResource] Failed to load section counts:', error);
    } finally {
      if (!this.isDestroyed) {
        this.cdr.markForCheck();
      }
    }
  }

  private async loadRefreshCountsSafe(): Promise<{ SelfUpdating: number; Attention: number }> {
    try {
      this.listRefreshService.Provider = this.ProviderToUse;
      const summaries = await this.listRefreshService.LoadSummariesAsync();
      const selfUpdating = summaries.filter((s) => s.Status !== 'Static');
      const attention = selfUpdating.filter((s) => NeedsAttention(s.Status));
      return { SelfUpdating: selfUpdating.length, Attention: attention.length };
    } catch {
      return { SelfUpdating: 0, Attention: 0 };
    }
  }

  private async loadSharedCountSafe(): Promise<number> {
    try {
      const provider = this.ProviderToUse;
      if (provider instanceof GraphQLDataProvider) {
        const client = new GraphQLListsClient(provider);
        const shares = await client.ListsSharedWithMe();
        return shares.length;
      }
      return 0;
    } catch {
      return 0;
    }
  }

  // ========================================
  // Persistence & Agent Context / Tools
  // ========================================

  private persistLayoutPrefs(): void {
    const prefs: ListsHubLayoutPrefs = {
      RailWidth: this.RailWidth,
      RailCollapsed: this.RailCollapsed,
      ActiveSection: this.ActiveSection,
    };
    WriteUserJsonSettingDebounced(LISTS_HUB_LAYOUT_PREFS_KEY, prefs);
  }

  private publishAgentContext(): void {
    this.navigationService.SetAgentContext(
      this,
      BuildListsHubAgentContext({
        ActiveSection: this.ActiveSection,
        RailCollapsed: this.RailCollapsed,
        RailWidth: this.RailWidth,
        Counts: this.Counts,
      })
    );
  }

  private registerAgentTools(): void {
    this.navigationService.SetAgentClientTools(this, [
      {
        Name: 'SwitchListsSection',
        Description:
          'Switch the active section inside Data Explorer Lists Hub: browse (All Lists), shared (Shared With Me), refreshes (View Refreshes), operations (Set Operations), or categories (Categories).',
        ParameterSchema: {
          type: 'object',
          properties: {
            section: {
              type: 'string',
              description: 'Section key or label (browse, shared, refreshes, operations, categories).',
            },
          },
          required: ['section'],
        },
        Handler: async (params: Record<string, unknown>) => {
          const validated = ValidateStringParam(params['section'], 'section');
          if (!validated.ok) return validated.result;
          const resolved = ResolveListsHubSection(validated.value);
          if (!resolved) {
            return {
              Success: false,
              ErrorMessage: `Unknown Lists section "${validated.value}". Expected one of: browse, shared, refreshes, operations, categories.`,
            };
          }
          this.SelectSection(resolved);
          return {
            Success: true,
            Data: { ActiveSection: resolved, Label: GetListsHubSectionMeta(resolved).Label },
          };
        },
      },
      {
        Name: 'ToggleListsRail',
        Description: 'Expand or collapse the Lists Hub left navigation rail.',
        ParameterSchema: {
          type: 'object',
          properties: {
            collapsed: {
              type: 'boolean',
              description: 'Optional explicit collapsed state. Omit to toggle.',
            },
          },
        },
        Handler: async (params: Record<string, unknown>) => {
          const target = typeof params['collapsed'] === 'boolean' ? params['collapsed'] : !this.RailCollapsed;
          this.OnRailCollapsedChanged(target);
          return { Success: true, Data: { RailCollapsed: this.RailCollapsed } };
        },
      },
      {
        Name: 'RefreshListsHubCounts',
        Description: 'Refresh the live section counts shown in the Lists Hub left navigation rail.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          await this.LoadSectionCounts();
          return { Success: true, Data: { Counts: this.Counts } };
        },
      },
    ]);
  }
}

/** Retains `ListsHubResource` from tree-shaking. */
export function LoadListsHubResource(): void {
  void ListsHubResource;
}
