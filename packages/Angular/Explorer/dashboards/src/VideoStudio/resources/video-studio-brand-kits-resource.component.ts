import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
  inject,
} from '@angular/core';
import { CompositeKey, LogError, UserInfo } from '@memberjunction/core';
import {
  BrandKitEngine,
  MJBrandKitEntity,
  MJEnvironmentEntityExtended,
  ResourceData,
} from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
  GraphQLDataProvider,
  GraphQLFileStorageClient,
} from '@memberjunction/graphql-dataprovider';
import { GetVideoStatusBadgeVariant, type VideoBadgeVariant } from '@memberjunction/ng-artifacts';
import { DeleteBrandKitWithAssets } from '@memberjunction/ng-brand-kits';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';
import { FilterFieldConfig, MJConfirmService } from '@memberjunction/ng-ui-components';
import {
  BRAND_KIT_STATUS_FILTERS,
  BrandKitCardSnapshot,
  BrandKitFilterState,
  BrandKitStatusFilter,
  BuildBrandKitsAgentContext,
  FilterBrandKitCards,
  MapBrandKitToCard,
  ResolveVideoStudioItem,
  StudioBriefClientToolDefinition,
} from '../video-studio-agent-context';

export type BrandKitCardItem = BrandKitCardSnapshot;

/**
 * Brand Kits resource tab for the Video Studio application.
 *
 * Displays all `MJ: Brand Kits` from `BrandKitEngine` as cards showing the kit
 * name, primary logo thumbnail, company scope (or "Workspace default"), default
 * star indicator, status badge, color palette swatch strip (`kit.StyleObject.Palette`),
 * and asset count (`engine.GetAssets(kit.ID).length`).
 */
@RegisterClass(BaseResourceComponent, 'VideoStudioBrandKitsResource')
@Component({
  standalone: false,
  selector: 'mj-video-studio-brand-kits-resource',
  templateUrl: './video-studio-brand-kits-resource.component.html',
  styleUrls: ['./video-studio-brand-kits-resource.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class VideoStudioBrandKitsResourceComponent
  extends BaseResourceComponent
  implements OnInit, OnDestroy
{
  private static readonly PREFS_SETTING = 'mj.videoStudio.brandKits.prefs.v1';

  public IsLoading = false;
  public LoadError: string | null = null;
  public DeleteError: string | null = null;
  public DeletingKitId: string | null = null;
  public IsBrandKitCreatorOpen = false;

  public AllBrandKits: BrandKitCardSnapshot[] = [];
  public FilteredBrandKits: BrandKitCardSnapshot[] = [];
  public SelectedBrandKit: BrandKitCardSnapshot | null = null;

  public SearchText = '';
  public StatusFilter: BrandKitStatusFilter = 'all';
  public CompanyFilter = 'all';

  public FilterFields: FilterFieldConfig[] = [];
  public FilterValues: Record<string, unknown> = {
    status: null,
    companyId: null,
  };

  public PageContext: Record<string, unknown> = this.buildBrandKitsContext();
  public readonly PageTools: StudioBriefClientToolDefinition[] = this.buildBrandKitsClientTools();

  private kitsById = new Map<string, MJBrandKitEntity>();
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly confirmService = inject(MJConfirmService);

  public get CurrentUser(): UserInfo | null {
    return this.ProviderToUse?.CurrentUser ?? null;
  }

  public get EnvironmentId(): string {
    return (
      (this.Data?.Configuration?.['environmentId'] as string | undefined) ||
      MJEnvironmentEntityExtended.DefaultEnvironmentID
    );
  }

  public get ApplicationId(): string {
    return (this.Data?.Configuration?.['applicationId'] as string | undefined) ?? '';
  }

  async ngOnInit(): Promise<void> {
    super.ngOnInit();
    this.loadPreferences();
    this.applyQueryParams(this.GetQueryParams());
    await this.LoadBrandKits(false);
    this.NotifyLoadComplete();
  }

  override ngOnDestroy(): void {
    void FlushPendingUserJsonSetting(VideoStudioBrandKitsResourceComponent.PREFS_SETTING);
    super.ngOnDestroy();
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    this.applyQueryParams(params);
    this.applyFiltersAndSync(false);
  }

  public async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return 'Brand Kits';
  }

  public async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-palette';
  }

  public get TotalCount(): number {
    return this.AllBrandKits.length;
  }

  public get FilteredCount(): number {
    return this.FilteredBrandKits.length;
  }

  public get ActivePopoverFilterCount(): number {
    let count = 0;
    if (this.StatusFilter && this.StatusFilter !== 'all') {
      count++;
    }
    if (this.CompanyFilter && this.CompanyFilter !== 'all') {
      count++;
    }
    return count;
  }

  public async Refresh(): Promise<void> {
    await this.LoadBrandKits(true);
  }

  public async LoadBrandKits(forceRefresh = false): Promise<void> {
    this.IsLoading = true;
    this.LoadError = null;
    this.DeleteError = null;
    this.cdr.markForCheck();

    try {
      const engine = BrandKitEngine.GetProviderInstance<BrandKitEngine>(
        this.ProviderToUse,
        BrandKitEngine,
      ) as BrandKitEngine;
      await engine.Config(forceRefresh, undefined, this.ProviderToUse);
      const kits = engine.BrandKits;
      this.kitsById.clear();
      for (const kit of kits) {
        this.kitsById.set(kit.ID, kit);
      }
      this.AllBrandKits = kits.map((kit) => this.mapKitToCard(kit, engine));
      this.rebuildFilterFieldOptions();
      this.applyFiltersAndSync(false);
      await this.mintLogoUrls(this.AllBrandKits);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      LogError(msg);
      this.LoadError = msg;
    } finally {
      this.IsLoading = false;
      this.syncAgentContext();
      this.cdr.markForCheck();
    }
  }

  public OnSearchChange(value: string): void {
    this.SearchText = value;
    this.applyFiltersAndSync();
  }

  public OnFilterValuesChange(values: Record<string, unknown>): void {
    this.FilterValues = { ...values };
    const rawStatus = typeof values['status'] === 'string' ? values['status'] : '';
    this.StatusFilter = (BRAND_KIT_STATUS_FILTERS as readonly string[]).includes(rawStatus)
      ? (rawStatus as BrandKitStatusFilter)
      : 'all';
    const rawCompany = typeof values['companyId'] === 'string' ? values['companyId'] : '';
    this.CompanyFilter = rawCompany.trim() ? rawCompany.trim() : 'all';
    this.applyFiltersAndSync();
  }

  public ClearAllFilters(): void {
    this.StatusFilter = 'all';
    this.CompanyFilter = 'all';
    this.FilterValues = {
      status: null,
      companyId: null,
    };
    this.applyFiltersAndSync();
  }

  public ResetFiltersAndSearch(): void {
    this.ClearAllFilters();
    this.OnSearchChange('');
  }

  public StatusBadgeVariant(status: string): VideoBadgeVariant {
    return GetVideoStatusBadgeVariant(status);
  }

  public CreateNewBrandKit(): void {
    this.IsBrandKitCreatorOpen = true;
    this.cdr.markForCheck();
  }

  public CloseBrandKitCreator(): void {
    this.IsBrandKitCreatorOpen = false;
    this.cdr.markForCheck();
  }

  public async OnBrandKitCreatorSaved(newBrandKitId: string): Promise<void> {
    await this.LoadBrandKits(true);
    const created = this.AllBrandKits.find((k) => UUIDsEqual(k.ID, newBrandKitId));
    if (created) {
      this.SelectedBrandKit = created;
      this.syncAgentContext();
    }
    this.cdr.markForCheck();
  }

  public OnBrandKitCreatorOpenMoreSettings(brandKitId: string): void {
    this.IsBrandKitCreatorOpen = false;
    this.navigationService.OpenEntityRecord(
      'MJ: Brand Kits',
      CompositeKey.FromID(brandKitId),
    );
    this.cdr.markForCheck();
  }

  public OpenBrandKit(item: BrandKitCardSnapshot): void {
    this.SelectedBrandKit = item;
    this.syncAgentContext();
    this.navigationService.OpenEntityRecord(
      'MJ: Brand Kits',
      CompositeKey.FromID(item.ID),
    );
    this.cdr.markForCheck();
  }

  public async DeleteBrandKit(card: BrandKitCardSnapshot, event?: Event): Promise<void> {
    event?.stopPropagation();
    const kit = this.kitsById.get(card.ID);
    if (!kit || this.DeletingKitId) {
      return;
    }
    const confirmed = await this.confirmService.ConfirmDelete({
      title: 'Delete brand kit',
      message: `Delete "${card.Name}" and its ${card.AssetCount} asset(s)?`,
    });
    if (!confirmed) {
      return;
    }

    this.DeletingKitId = card.ID;
    this.DeleteError = null;
    this.cdr.markForCheck();

    try {
      const result = await DeleteBrandKitWithAssets(kit, this.ProviderToUse);
      if (!result.Success) {
        this.DeleteError = result.ErrorMessage || 'Failed to delete brand kit.';
        return;
      }
      await this.LoadBrandKits(true);
    } finally {
      this.DeletingKitId = null;
      this.cdr.markForCheck();
    }
  }

  // ============================================================================
  // AI Agent Client Tools
  //
  // SAFETY BOUNDARY: The Brand Kits surface exposes ONLY read, search, filter,
  // open-for-viewing, and refresh tools to the AI agent. No create, edit, copy,
  // share, or delete tools are exposed.
  // ============================================================================

  private buildBrandKitsClientTools(): StudioBriefClientToolDefinition[] {
    // SAFETY BOUNDARY: Read-only navigation, search, filter, open-record, and refresh tools only.
    return [
      {
        Name: 'SearchBrandKits',
        Description:
          'Search brand kits by name, description, company scope, or status. Read-only filter operation.',
        ParameterSchema: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
        },
        Handler: async (params: Record<string, unknown>) => {
          // SAFETY BOUNDARY: Only updates local search filter state.
          const query = typeof params?.['query'] === 'string' ? params['query'] : '';
          this.OnSearchChange(query);
          return { Success: true };
        },
      },
      {
        Name: 'FilterBrandKits',
        Description:
          'Filter brand kits by companyId ("all", "org-wide", or a specific Company ID) and/or status ("all", "Active", "Inactive"). Read-only filter operation.',
        ParameterSchema: {
          type: 'object',
          properties: {
            companyId: { type: 'string' },
            status: { type: 'string', enum: ['all', 'Active', 'Inactive'] },
          },
        },
        Handler: async (params: Record<string, unknown>) => {
          // SAFETY BOUNDARY: Only updates local filter state; never modifies records.
          if (typeof params?.['status'] === 'string') {
            const rawStatus = params['status'];
            this.StatusFilter = (BRAND_KIT_STATUS_FILTERS as readonly string[]).includes(rawStatus)
              ? (rawStatus as BrandKitStatusFilter)
              : 'all';
            this.FilterValues['status'] = this.StatusFilter === 'all' ? null : this.StatusFilter;
          }
          if (typeof params?.['companyId'] === 'string') {
            this.CompanyFilter = params['companyId'].trim() || 'all';
            this.FilterValues['companyId'] =
              this.CompanyFilter === 'all' ? null : this.CompanyFilter;
          }
          this.applyFiltersAndSync(false);
          return { Success: true };
        },
      },
      {
        Name: 'ClearBrandKitFilters',
        Description: 'Reset all search and popover filters on the Brand Kits surface.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          // SAFETY BOUNDARY: Read-only filter reset.
          this.SearchText = '';
          this.ClearAllFilters();
          return { Success: true };
        },
      },
      {
        Name: 'OpenBrandKit',
        Description:
          'Open an existing Brand Kit record for viewing by its ID or Name. Does NOT create or mutate any record.',
        ParameterSchema: {
          type: 'object',
          properties: { brandKit: { type: 'string' } },
          required: ['brandKit'],
        },
        Handler: async (params: Record<string, unknown>) => {
          // SAFETY BOUNDARY: Opens the entity record for viewing via NavigationService; no writes.
          const resolved = ResolveVideoStudioItem(
            params?.['brandKit'],
            this.AllBrandKits,
            'brand kit',
          );
          if (!resolved.Ok) {
            return { Success: false, ErrorMessage: resolved.Error };
          }
          this.OpenBrandKit(resolved.Item);
          return { Success: true };
        },
      },
      {
        Name: 'RefreshBrandKits',
        Description: 'Reload Brand Kits from the server. Read-only operation.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          // SAFETY BOUNDARY: Read-only data reload.
          await this.Refresh();
          return { Success: true };
        },
      },
    ];
  }

  private mapKitToCard(kit: MJBrandKitEntity, engine: BrandKitEngine): BrandKitCardSnapshot {
    return MapBrandKitToCard(kit, engine.GetAssets(kit.ID));
  }

  private async mintLogoUrls(cards: BrandKitCardSnapshot[]): Promise<void> {
    if (!(this.ProviderToUse instanceof GraphQLDataProvider)) {
      return;
    }

    const client = new GraphQLFileStorageClient(this.ProviderToUse);
    const cardsWithLogos = cards.filter((c) => Boolean(c.PrimaryLogoFileID));
    if (cardsWithLogos.length === 0) {
      return;
    }

    await Promise.all(
      cardsWithLogos.map(async (card) => {
        if (!card.PrimaryLogoFileID) {
          return;
        }
        try {
          const token = await client.CreateMediaAccessToken(card.PrimaryLogoFileID);
          if (token.Success && token.Url) {
            card.PrimaryLogoUrl = token.Url;
          }
        } catch (err: unknown) {
          // Non-fatal: card renders fallback icon when logo token minting fails.
          LogError(err instanceof Error ? err.message : String(err));
        }
      }),
    );
    this.cdr.markForCheck();
  }

  private rebuildFilterFieldOptions(): void {
    const companies = new Map<string, string>();
    for (const item of this.AllBrandKits) {
      if (item.CompanyID) {
        companies.set(item.CompanyID, item.CompanyName || item.CompanyID);
      }
    }

    this.FilterFields = [
      {
        key: 'status',
        label: 'Status',
        type: 'dropdown',
        options: [
          { value: 'Active', text: 'Active' },
          { value: 'Inactive', text: 'Inactive' },
        ],
      },
      {
        key: 'companyId',
        label: 'Company scope',
        type: 'dropdown',
        options: [
          { value: 'org-wide', text: 'Workspace default' },
          ...Array.from(companies.entries())
            .sort((a, b) => a[1].localeCompare(b[1]))
            .map(([value, text]) => ({ value, text })),
        ],
      },
    ];
  }

  private currentFilterState(): BrandKitFilterState {
    return {
      SearchQuery: this.SearchText,
      Status: this.StatusFilter,
      CompanyID: this.CompanyFilter,
    };
  }

  private applyFiltersAndSync(syncUrl = true): void {
    this.FilteredBrandKits = FilterBrandKitCards(
      this.AllBrandKits,
      this.currentFilterState(),
    );
    if (syncUrl) {
      WriteUserJsonSettingDebounced(VideoStudioBrandKitsResourceComponent.PREFS_SETTING, {
        Status: this.StatusFilter,
        CompanyID: this.CompanyFilter,
      });
      if (this.getTabId()) {
        this.UpdateQueryParams({
          q: this.SearchText.trim() ? this.SearchText : null,
          status: this.StatusFilter === 'all' ? null : this.StatusFilter,
          company: this.CompanyFilter === 'all' ? null : this.CompanyFilter,
        });
      }
    }
    this.syncAgentContext();
    this.cdr.markForCheck();
  }

  private loadPreferences(): void {
    const prefs = ReadUserJsonSetting<{ Status?: BrandKitStatusFilter; CompanyID?: string }>(
      VideoStudioBrandKitsResourceComponent.PREFS_SETTING,
      {},
      (raw: unknown) => {
        if (!raw || typeof raw !== 'object') return {};
        const obj = raw as Record<string, unknown>;
        const out: { Status?: BrandKitStatusFilter; CompanyID?: string } = {};
        if (typeof obj['Status'] === 'string' && (BRAND_KIT_STATUS_FILTERS as readonly string[]).includes(obj['Status'])) {
          out.Status = obj['Status'] as BrandKitStatusFilter;
        }
        if (typeof obj['CompanyID'] === 'string' && obj['CompanyID'].length > 0) {
          out.CompanyID = obj['CompanyID'];
        }
        return out;
      },
    );
    if (prefs.Status) {
      this.StatusFilter = prefs.Status;
      this.FilterValues['status'] = prefs.Status === 'all' ? null : prefs.Status;
    }
    if (prefs.CompanyID) {
      this.CompanyFilter = prefs.CompanyID;
      this.FilterValues['companyId'] = prefs.CompanyID === 'all' ? null : prefs.CompanyID;
    }
  }

  private applyQueryParams(params: Record<string, string>): void {
    if ('q' in params) {
      this.SearchText = params['q'] ?? '';
    }
    if ('status' in params) {
      const s = params['status'];
      this.StatusFilter = (BRAND_KIT_STATUS_FILTERS as readonly string[]).includes(s)
        ? (s as BrandKitStatusFilter)
        : 'all';
      this.FilterValues['status'] = this.StatusFilter === 'all' ? null : this.StatusFilter;
    }
    if ('company' in params) {
      this.CompanyFilter = params['company']?.trim() || 'all';
      this.FilterValues['companyId'] = this.CompanyFilter === 'all' ? null : this.CompanyFilter;
    }
  }

  private buildBrandKitsContext(): Record<string, unknown> {
    const availableCompanies = Array.from(
      new Set(
        this.AllBrandKits.map((k) => k.CompanyName ?? '').filter((c) => Boolean(c)),
      ),
    );
    const matchingCompany = this.AllBrandKits.find(
      (k) => k.CompanyID && UUIDsEqual(k.CompanyID, this.CompanyFilter),
    );

    return BuildBrandKitsAgentContext({
      AllCards: this.AllBrandKits,
      FilteredCards: this.FilteredBrandKits,
      Filters: this.currentFilterState(),
      CompanyFilterName:
        this.CompanyFilter === 'org-wide'
          ? 'Org-wide'
          : (matchingCompany?.CompanyName ?? null),
      AvailableCompanyNames: availableCompanies,
      IsLoading: this.IsLoading,
    });
  }

  private syncAgentContext(): void {
    this.PageContext = this.buildBrandKitsContext();
    this.navigationService.SetAgentContext(this, this.PageContext);
  }
}
