import { MJNotificationService } from '@memberjunction/ng-notifications';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
  ViewChild,
  inject,
} from '@angular/core';
import { Subscription } from 'rxjs';
import { CompositeKey, type IMetadataProvider, LogError, RunView, UserInfo } from '@memberjunction/core';
import {
  BrandKitEngine,
  MJArtifactEntity,
  MJArtifactVersionEntity,
  MJBrandKitEntity,
  MJEnvironmentEntityExtended,
  ResourceData,
} from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
  GraphQLDataProvider,
  GraphQLFileStorageClient,
} from '@memberjunction/graphql-dataprovider';
import {
  FormatVideoTime,
  GetVideoStatusBadgeVariant,
  MEDIA_STUDIO_ARTIFACT_TYPE_IDS,
  ParseMediaStudioSpec,
  type MediaStudioGenerationRequestEvent,
  type MediaStudioPublishResult,
  type VideoBadgeVariant,
} from '@memberjunction/ng-artifacts';
import { ArtifactPermissionService } from '@memberjunction/ng-conversations';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';
import { FilterFieldConfig } from '@memberjunction/ng-ui-components';
import { VideoCaptionMode, VideoProductionStatus } from '@memberjunction/video-studio-core';
import { VSCopilotPanelComponent } from '../components/vs-copilot-panel.component';
import { VSProductionBriefStateSnapshot } from '../components/vs-production-brief.component';
import { VSStudioSlideInComponent } from '../components/vs-studio-slide-in.component';
import { VSStudioSlideInStateService } from '../services/vs-studio-slide-in-state.service';
import {
  ArchetypeCardSnapshot,
  BrandKitCardSnapshot,
  BuildProductionsAgentContext,
  CountActiveProductionPopoverFilters,
  FilterProductionCards,
  MapBrandKitToCard,
  ParseArchetypeDefaultFormats,
  ProductionCardSnapshot,
  ProductionCardStatus,
  ProductionFilterState,
  ProductionMediaKind,
  ResolveVideoStudioItem,
  StudioBriefClientToolDefinition,
} from '../video-studio-agent-context';

/**
 * Primary keys for the unified `Media` artifact family:
 * `Media`, `Video Production`, `Audio Production`, and `Image Production`.
 */
export const VIDEO_PRODUCTION_ARTIFACT_TYPE_ID = MEDIA_STUDIO_ARTIFACT_TYPE_IDS.VideoProduction;
export const MEDIA_PRODUCTION_ARTIFACT_TYPE_ID = MEDIA_STUDIO_ARTIFACT_TYPE_IDS.Media;
export const IMAGE_PRODUCTION_ARTIFACT_TYPE_ID = MEDIA_STUDIO_ARTIFACT_TYPE_IDS.ImageProduction;
export const AUDIO_PRODUCTION_ARTIFACT_TYPE_ID = MEDIA_STUDIO_ARTIFACT_TYPE_IDS.AudioProduction;
export const ALL_MEDIA_PRODUCTION_ARTIFACT_TYPE_IDS: readonly string[] = [
  MEDIA_PRODUCTION_ARTIFACT_TYPE_ID,
  VIDEO_PRODUCTION_ARTIFACT_TYPE_ID,
  AUDIO_PRODUCTION_ARTIFACT_TYPE_ID,
  IMAGE_PRODUCTION_ARTIFACT_TYPE_ID,
];

export type VideoProductionCardItem = ProductionCardSnapshot;

interface SimpleArtifactVersionRow {
  ID: string;
  ArtifactID: string;
  VersionNumber: number;
}

interface SimpleArtifactVersionAttributeRow {
  ArtifactVersionID: string;
  Name: string;
  Value: string | null;
}

interface SimpleCompanyRow {
  ID: string;
  Name: string;
}

const VALID_PRODUCTION_STATUSES: ReadonlySet<ProductionCardStatus> = new Set<ProductionCardStatus>([
  'Draft',
  'Briefing',
  'Styled',
  'Storyboarded',
  'Approved',
  'PreProduced',
  'Composed',
  'RoughCut',
  'Reviewed',
  'Rendered',
  'Ready',
  'Published',
  'Delivered',
  'Blocked',
]);

/**
 * Productions resource tab for the Video Studio application.
 *
 * Displays a responsive grid of `MJ: Video Production` artifacts readable by the
 * current user, enriched with extracted version attributes (`posterFileID`,
 * `status`, `archetype`, `brandKitID`, `companyID`, `durationSeconds`, `formats`, `name`) and
 * short-lived media access token poster URLs, alongside an artifact viewer detail
 * pane and URL query-param synchronization (`?production=<id>`).
 */
@RegisterClass(BaseResourceComponent, 'VideoStudioProductionsResource')
@Component({
  standalone: false,
  selector: 'mj-video-studio-productions-resource',
  templateUrl: './video-studio-productions-resource.component.html',
  styleUrls: ['./video-studio-productions-resource.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class VideoStudioProductionsResourceComponent
  extends BaseResourceComponent
  implements OnInit, OnDestroy
{
  private static readonly PREFS_SETTING = 'mj.videoStudio.productions.prefs.v1';

  public IsLoading = false;
  public LoadError: string | null = null;

  public AllProductions: ProductionCardSnapshot[] = [];
  public FilteredProductions: ProductionCardSnapshot[] = [];
  public SelectedProduction: ProductionCardSnapshot | null = null;

  public SearchText = '';
  public MediaKindFilter = '';
  public ArchetypeFilter = '';
  public StatusFilter = '';
  public BrandKitFilter = '';
  public CompanyFilter = '';
  private _dateFrom = '';
  private _dateTo = '';
  public DateFromDate: Date | null = null;
  public DateToDate: Date | null = null;

  public get DateFrom(): string {
    return this._dateFrom;
  }
  public set DateFrom(value: string) {
    const formatted = this.formatDateFilterInput(value);
    this._dateFrom = formatted;
    this.DateFromDate = this.parseLocalDateFilter(formatted);
  }

  public get DateTo(): string {
    return this._dateTo;
  }
  public set DateTo(value: string) {
    const formatted = this.formatDateFilterInput(value);
    this._dateTo = formatted;
    this.DateToDate = this.parseLocalDateFilter(formatted);
  }

  public FilterFields: FilterFieldConfig[] = [];
  public FilterValues: Record<string, unknown> = {
    mediaKind: null,
    archetype: null,
    status: null,
    brandKitId: null,
    companyId: null,
  };

  public CanShareSelected = false;
  public CanEditSelected = false;
  public IsShareModalOpen = false;
  public ShareTargetArtifact: MJArtifactEntity | null = null;

  private artifactsById = new Map<string, MJArtifactEntity>();
  private brandKitsById = new Map<string, MJBrandKitEntity>();
  private companiesById = new Map<string, string>();
  private pendingProductionIdFromRoute: string | null = null;
  private pendingOpenProduceCopilot = false;

  public readonly SlideInState = inject(VSStudioSlideInStateService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly artifactPermissionService = inject(ArtifactPermissionService);
  private slideInStateSub: Subscription | null = null;

  public PageContext: Record<string, unknown> = this.buildProductionsContext();
  public readonly PageTools: StudioBriefClientToolDefinition[] = this.buildProductionsClientTools();

  async ngOnInit(): Promise<void> {
    super.ngOnInit();
    this.loadPreferences();
    this.slideInStateSub = this.SlideInState.State$.subscribe(() => {
      this.CopilotAppContext = this.buildCopilotAppContext();
      this.cdr.markForCheck();
    });
    await this.LoadProductions(false);
    this.NotifyLoadComplete();
  }

  override ngOnDestroy(): void {
    void FlushPendingUserJsonSetting(VideoStudioProductionsResourceComponent.PREFS_SETTING);
    this.slideInStateSub?.unsubscribe();
    this.slideInStateSub = null;
    super.ngOnDestroy();
  }

  public async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return 'Productions';
  }

  public async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-clapperboard';
  }

  public get TotalCount(): number {
    return this.AllProductions.length;
  }

  public get FilteredCount(): number {
    return this.FilteredProductions.length;
  }

  public get ActivePopoverFilterCount(): number {
    return CountActiveProductionPopoverFilters(this.currentFilterState());
  }

  public get SelectedArtifactEntity(): MJArtifactEntity | null {
    if (!this.SelectedProduction) {
      return null;
    }
    return this.artifactsById.get(this.SelectedProduction.ID) ?? null;
  }

  public async Refresh(): Promise<void> {
    await this.LoadProductions(true);
  }

  public async LoadProductions(
    forceRefresh = false,
    options: { PreserveOpenSelection?: boolean } = {},
  ): Promise<void> {
    const preserveOpenSelection = Boolean(options.PreserveOpenSelection && this.SelectedProduction);
    const preservedProductionId = preserveOpenSelection ? this.SelectedProduction!.ID : null;
    this.IsLoading = true;
    if (!preserveOpenSelection) {
      this.LoadError = null;
    }
    this.cdr.markForCheck();

    const handleLoadFailure = (message: string): void => {
      if (preserveOpenSelection) {
        this.StudioSaveError = message;
        return;
      }
      this.LoadError = message;
      this.AllProductions = [];
      this.FilteredProductions = [];
    };

    try {
      const currentUser = this.ProviderToUse?.CurrentUser;
      if (!currentUser?.ID) {
        handleLoadFailure('Unable to load video productions: no current user context.');
        return;
      }

      const brandKitEngine = BrandKitEngine.GetProviderInstance<BrandKitEngine>(
        this.ProviderToUse,
        BrandKitEngine,
      ) as BrandKitEngine;
      await brandKitEngine.Config(forceRefresh, undefined, this.ProviderToUse);
      this.brandKitsById.clear();
      this.companiesById.clear();
      for (const kit of brandKitEngine.BrandKits) {
        this.brandKitsById.set(kit.ID, kit);
        if (kit.CompanyID && kit.Company) {
          this.companiesById.set(kit.CompanyID, kit.Company);
        }
      }

      this.artifactPermissionService.Provider = this.ProviderToUse;
      const readableFilter = await this.artifactPermissionService.GetReadableArtifactsFilter(
        currentUser.ID,
        currentUser,
      );
      if (!readableFilter) {
        handleLoadFailure('Unable to load video productions: permission filter unavailable.');
        return;
      }

      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const quotedTypeIds = ALL_MEDIA_PRODUCTION_ARTIFACT_TYPE_IDS
        .map((id) => `'${EscapeSQLString(id)}'`)
        .join(', ');
      const artifactsResult = await rv.RunView<MJArtifactEntity>({
        EntityName: 'MJ: Artifacts',
        ExtraFilter: `TypeID IN (${quotedTypeIds}) AND ${readableFilter}`,
        OrderBy: '__mj_UpdatedAt DESC',
        ResultType: 'entity_object',
      });

      if (!artifactsResult.Success) {
        handleLoadFailure(artifactsResult.ErrorMessage || 'Failed to load video productions.');
        return;
      }

      const artifacts = artifactsResult.Results ?? [];
      this.artifactsById.clear();
      for (const artifact of artifacts) {
        this.artifactsById.set(artifact.ID, artifact);
      }

      const versionByArtifactId = new Map<string, SimpleArtifactVersionRow>();
      const attrsByVersionId = new Map<string, Map<string, string>>();
      if (artifacts.length > 0) {
        const quotedIds = artifacts
          .map((a) => `'${EscapeSQLString(a.ID)}'`)
          .join(', ');
        const versionsResult = await rv.RunView<SimpleArtifactVersionRow>({
          EntityName: 'MJ: Artifact Versions',
          ExtraFilter: `ArtifactID IN (${quotedIds})`,
          OrderBy: 'ArtifactID ASC, VersionNumber DESC',
          Fields: ['ID', 'ArtifactID', 'VersionNumber'],
          ResultType: 'simple',
        });
        if (!versionsResult?.Success) {
          throw new Error(versionsResult?.ErrorMessage || 'Failed to load artifact versions.');
        }

        const latestVersionIds: string[] = [];
        for (const row of (versionsResult.Results ?? []) as SimpleArtifactVersionRow[]) {
          if (row?.ID && row?.ArtifactID) {
            const aKey = row.ArtifactID.toLowerCase();
            const existing = versionByArtifactId.get(aKey);
            if (!existing || row.VersionNumber > existing.VersionNumber) {
              versionByArtifactId.set(aKey, row);
            }
          }
        }
        for (const latest of versionByArtifactId.values()) {
          latestVersionIds.push(latest.ID);
        }

        const quotedLatestVersionIds = latestVersionIds
          .map((id) => `'${EscapeSQLString(id)}'`)
          .join(', ');
        const [attributesResult, companiesResult] = await rv.RunViews([
          ...(latestVersionIds.length > 0
            ? [
                {
                  EntityName: 'MJ: Artifact Version Attributes',
                  ExtraFilter: `ArtifactVersionID IN (${quotedLatestVersionIds})`,
                  Fields: ['ArtifactVersionID', 'Name', 'Value'],
                  ResultType: 'simple' as const,
                },
              ]
            : []),
          {
            EntityName: 'MJ: Companies',
            Fields: ['ID', 'Name'],
            ResultType: 'simple' as const,
          },
        ]);

        const effectiveAttrResult = latestVersionIds.length > 0
          ? attributesResult
          : { Success: true, Results: [], ErrorMessage: undefined as string | undefined };
        const effectiveCompaniesResult = latestVersionIds.length > 0 ? companiesResult : attributesResult;

        if (
          !effectiveAttrResult?.Success ||
          (effectiveCompaniesResult && !effectiveCompaniesResult.Success)
        ) {
          const errMessage =
            (!effectiveAttrResult?.Success ? effectiveAttrResult?.ErrorMessage : undefined) ||
            (effectiveCompaniesResult && !effectiveCompaniesResult.Success
              ? effectiveCompaniesResult.ErrorMessage
              : undefined) ||
            'Failed to load attribute or company details.';
          LogError(errMessage);
          handleLoadFailure(`Couldn't load production details: ${errMessage}`);
          return;
        }

        if (Array.isArray(effectiveAttrResult.Results)) {
          for (const row of effectiveAttrResult.Results as SimpleArtifactVersionAttributeRow[]) {
            if (!row?.ArtifactVersionID || !row.Name || row.Value == null) {
              continue;
            }
            const vKey = row.ArtifactVersionID.toLowerCase();
            let attrMap = attrsByVersionId.get(vKey);
            if (!attrMap) {
              attrMap = new Map<string, string>();
              attrsByVersionId.set(vKey, attrMap);
            }
            attrMap.set(row.Name, String(row.Value));
          }
        }

        if (effectiveCompaniesResult && Array.isArray(effectiveCompaniesResult.Results)) {
          for (const row of effectiveCompaniesResult.Results as SimpleCompanyRow[]) {
            if (row?.ID && row?.Name) {
              this.companiesById.set(row.ID, row.Name);
            }
          }
        }
      }

      this.AllProductions = this.buildCardItems(
        artifacts,
        versionByArtifactId,
        attrsByVersionId,
      );
      this.rebuildFilterFieldOptions();
      this.applyFiltersAndSync();
      if (preserveOpenSelection && preservedProductionId) {
        this.syncPreservedSelectionCard(preservedProductionId);
      } else {
        await this.restoreSelectionFromQueryParams();
      }
      await this.mintPosterUrls(this.AllProductions);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      LogError(msg);
      if (preserveOpenSelection) {
        this.StudioSaveError = msg;
      } else {
        this.LoadError = msg;
      }
    } finally {
      this.IsLoading = false;
      this.syncAgentContext();
      this.cdr.markForCheck();
    }
  }

  private syncPreservedSelectionCard(productionId: string): void {
    const refreshedCard = this.AllProductions.find((p) => UUIDsEqual(p.ID, productionId));
    if (!refreshedCard || !this.SelectedProduction || !UUIDsEqual(this.SelectedProduction.ID, productionId)) {
      return;
    }
    const activeVersion = this.SelectedVersionEntity;
    if (activeVersion && typeof activeVersion.VersionNumber === 'number') {
      if (activeVersion.VersionNumber > refreshedCard.VersionNumber) {
        refreshedCard.VersionNumber = activeVersion.VersionNumber;
        if (activeVersion.ID) {
          refreshedCard.VersionID = activeVersion.ID;
        }
      } else if (refreshedCard.VersionNumber > activeVersion.VersionNumber) {
        this.StudioSaveConflictVersionNumber = refreshedCard.VersionNumber;
        this.StudioSaveError = `A newer version (v${refreshedCard.VersionNumber}) exists than the loaded studio version (v${activeVersion.VersionNumber}). Reload before saving to avoid overwriting collaborator changes.`;
      }
    }
    this.SelectedProduction = refreshedCard;
  }

  public OnSearchChange(value: string): void {
    this.SearchText = value;
    this.applyFiltersAndSync();
  }

  public OnFilterValuesChange(values: Record<string, unknown>): void {
    this.FilterValues = { ...values };
    this.MediaKindFilter = typeof values['mediaKind'] === 'string' ? values['mediaKind'] : '';
    this.ArchetypeFilter = typeof values['archetype'] === 'string' ? values['archetype'] : '';
    this.StatusFilter = typeof values['status'] === 'string' ? values['status'] : '';
    this.BrandKitFilter = typeof values['brandKitId'] === 'string' ? values['brandKitId'] : '';
    this.CompanyFilter = typeof values['companyId'] === 'string' ? values['companyId'] : '';
    this.applyFiltersAndSync();
  }

  public OnDateFromChange(value: Date | string | null): void {
    this.DateFrom = this.formatDateFilterInput(value);
    this.applyFiltersAndSync();
  }

  public OnDateToChange(value: Date | string | null): void {
    this.DateTo = this.formatDateFilterInput(value);
    this.applyFiltersAndSync();
  }

  private formatDateFilterInput(value: Date | string | null | undefined): string {
    if (!value) {
      return '';
    }
    if (typeof value === 'string') {
      const parsed = this.parseLocalDateFilter(value.trim());
      if (parsed) {
        return this.formatDateFilterInput(parsed);
      }
      return value.trim();
    }
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
      const year = value.getFullYear();
      const month = String(value.getMonth() + 1).padStart(2, '0');
      const day = String(value.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
    }
    return '';
  }

  private parseLocalDateFilter(value: string | null | undefined): Date | null {
    const trimmed = (value ?? '').trim();
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (!match) {
      return null;
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(year, month - 1, day);
    if (
      Number.isNaN(date.getTime()) ||
      date.getFullYear() !== year ||
      date.getMonth() !== month - 1 ||
      date.getDate() !== day
    ) {
      return null;
    }
    return date;
  }

  public ClearAllFilters(): void {
    this.MediaKindFilter = '';
    this.ArchetypeFilter = '';
    this.StatusFilter = '';
    this.BrandKitFilter = '';
    this.CompanyFilter = '';
    this.DateFrom = '';
    this.DateTo = '';
    this.FilterValues = {
      mediaKind: null,
      archetype: null,
      status: null,
      brandKitId: null,
      companyId: null,
    };
    this.applyFiltersAndSync();
  }

  @ViewChild('studioSlideIn')
  public StudioSlideIn?: VSStudioSlideInComponent;

  public get CopilotPanel(): VSCopilotPanelComponent | undefined {
    return this.StudioSlideIn?.CopilotPanel;
  }

  public SelectedProductionConversationId: string | null = null;
  public SelectedVersionEntity: MJArtifactVersionEntity | null = null;
  public IsLoadingSelectedVersion = false;
  public VersionLoadError: string | null = null;
  public StudioSaveError: string | null = null;
  public StudioSaveConflictVersionNumber: number | null = null;
  public IsFullViewerMode = false;
  public ShowGridInFocusMode = false;

  private isSavingStudioContent = false;
  private studioSavePromise: Promise<void> | null = null;
  private pendingStudioSavesByArtifact = new Map<
    string,
    {
      Production: ProductionCardSnapshot;
      Provider: IMetadataProvider;
      CurrentUser: UserInfo;
      Content: string;
      Configuration: string | null;
      ExpectedBaseVersionNumber: number;
    }
  >();

  public get IsProductionFocusMode(): boolean {
    return this.SelectedProduction !== null && !this.ShowGridInFocusMode;
  }

  public get IsIterateFocusMode(): boolean {
    return this.IsProductionFocusMode;
  }

  public ShowAllProductions(): void {
    this.CloseDetailPane();
  }

  public OpenFullViewer(): void {
    this.IsFullViewerMode = true;
    this.cdr.markForCheck();
  }

  public BackToOverview(): void {
    this.IsFullViewerMode = false;
    this.cdr.markForCheck();
  }

  public get IsCopilotSlideInOpen(): boolean {
    return this.SlideInState.IsOpen;
  }
  public set IsCopilotSlideInOpen(value: boolean) {
    if (value) {
      this.SlideInState.Reopen();
    } else {
      this.SlideInState.Close();
    }
  }

  public get SlideInConversationId(): string | null {
    return this.SlideInState.ConversationId;
  }
  public set SlideInConversationId(value: string | null) {
    this.SlideInState.SetConversationId(value);
  }

  public get SlideInPendingArtifactId(): string | null {
    return this.SlideInState.PendingArtifactId;
  }
  public set SlideInPendingArtifactId(value: string | null) {
    this.SlideInState.PendingArtifactId = value;
  }

  public get SlideInPendingArtifactVersionNumber(): number | null {
    return this.SlideInState.PendingArtifactVersionNumber;
  }
  public set SlideInPendingArtifactVersionNumber(value: number | null) {
    this.SlideInState.PendingArtifactVersionNumber = value;
  }

  public get BriefSelectedArchetype(): ArchetypeCardSnapshot | null {
    return this.SlideInState.BriefSelectedArchetype;
  }
  public set BriefSelectedArchetype(value: ArchetypeCardSnapshot | null) {
    this.SlideInState.BriefSelectedArchetype = value;
  }

  public get BriefSelectedBrandKit(): BrandKitCardSnapshot | null {
    return this.SlideInState.BriefSelectedBrandKit;
  }
  public set BriefSelectedBrandKit(value: BrandKitCardSnapshot | null) {
    this.SlideInState.BriefSelectedBrandKit = value;
  }

  public get BriefSelectedFormats(): string[] {
    return this.SlideInState.BriefSelectedFormats;
  }
  public set BriefSelectedFormats(value: string[]) {
    this.SlideInState.BriefSelectedFormats = value;
  }

  public get BriefDurationSeconds(): number {
    return this.SlideInState.BriefDurationSeconds;
  }
  public set BriefDurationSeconds(value: number) {
    this.SlideInState.BriefDurationSeconds = value;
  }

  public get BriefTopic(): string {
    return this.SlideInState.BriefTopic;
  }
  public set BriefTopic(value: string) {
    this.SlideInState.BriefTopic = value;
  }

  public get NarrationEnabled(): boolean {
    return this.SlideInState.NarrationEnabled;
  }
  public set NarrationEnabled(value: boolean) {
    this.SlideInState.SetNarrationEnabled(value);
  }

  public get CaptionsMode(): VideoCaptionMode {
    return this.SlideInState.CaptionsMode;
  }
  public set CaptionsMode(value: VideoCaptionMode) {
    this.SlideInState.SetCaptionsMode(value);
  }

  public CopilotAppContext: Record<string, unknown> = this.buildCopilotAppContext();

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

  /**
   * Opens the single right slide-in on a brand-new conversation (`SlideInConversationId = null`),
   * displaying `<vs-production-brief>` in the chat area's `emptyState` slot.
   */
  public OpenNewProductionCopilot(): void {
    this.ShowGridInFocusMode = false;
    this.SlideInState.OpenNewProduction();
    this.CopilotAppContext = this.buildCopilotAppContext();
    this.syncAgentContext();
    this.cdr.markForCheck();
  }

  /**
   * Reopens the right slide-in from the right-edge strip, preserving any active
   * conversation or showing the brief if none is active.
   */
  public ReopenCopilotSlideIn(): void {
    this.ShowGridInFocusMode = false;
    this.SlideInState.Reopen();
    this.CopilotAppContext = this.buildCopilotAppContext();
    this.syncAgentContext();
    this.cdr.markForCheck();
  }

  public ToggleCopilotSlideIn(): void {
    if (this.IsCopilotSlideInOpen) {
      this.CloseCopilotSlideIn();
    } else {
      this.OpenNewProductionCopilot();
    }
  }

  public CloseCopilotSlideIn(): void {
    this.ShowGridInFocusMode = false;
    this.SlideInState.Close();
    this.syncAgentContext();
    this.cdr.markForCheck();
  }

  public OnSlideInOpenChange(isOpen: boolean): void {
    if (!isOpen) {
      this.ShowGridInFocusMode = false;
    }
    this.CopilotAppContext = this.buildCopilotAppContext();
    this.syncAgentContext();
    this.cdr.markForCheck();
  }

  public ToggleNarrationEnabled(): void {
    this.SlideInState.SetNarrationEnabled(!this.SlideInState.NarrationEnabled);
    this.CopilotAppContext = this.buildCopilotAppContext();
    this.cdr.markForCheck();
  }

  public SetCaptionsMode(mode: VideoCaptionMode): void {
    this.SlideInState.SetCaptionsMode(mode);
    this.CopilotAppContext = this.buildCopilotAppContext();
    this.cdr.markForCheck();
  }

  public OnBriefStateChange(snapshot: VSProductionBriefStateSnapshot): void {
    this.SlideInState.ApplyBriefSnapshot(snapshot);
    this.CopilotAppContext = this.buildCopilotAppContext();
    this.syncAgentContext();
    this.cdr.markForCheck();
  }

  public OnSlideInConversationCreated(event: { conversation: { ID: string } }): void {
    this.SlideInState.SetConversationId(event.conversation.ID);
    this.syncAgentContext();
    this.cdr.markForCheck();
  }

  public OnSlideInPendingArtifactConsumed(): void {
    this.SlideInState.ClearPendingArtifact();
    this.suppressDuplicateSlideInArtifactPanel();
    this.cdr.markForCheck();
  }

  private suppressDuplicateSlideInArtifactPanel(): void {
    const apply = () => {
      const chatArea = (
        this.CopilotPanel as unknown as {
          chatArea?: Record<string, unknown> & { cdr?: { markForCheck: () => void } };
        }
      )?.chatArea;
      if (!chatArea) {
        return;
      }
      const host = this;
      Object.defineProperty(chatArea, 'ShowArtifactPanel', {
        get(this: Record<string, unknown>) {
          return host.SelectedProduction ? false : Boolean(this['_vsShowArtifactPanel']);
        },
        set(this: Record<string, unknown>, value: boolean) {
          this['_vsShowArtifactPanel'] = value;
        },
        configurable: true,
      });
      chatArea.cdr?.markForCheck();
    };
    apply();
    queueMicrotask(apply);
    setTimeout(apply, 0);
  }

  public get FallbackBrandKitId(): string | null {
    return this.BrandKitFilter || (this.SelectedProduction?.BrandKitID ?? null);
  }

  private buildCopilotAppContext(): Record<string, unknown> {
    return this.SlideInState.BuildCombinedAppContext(
      this.buildProductionsContext(),
      this.FallbackBrandKitId,
    );
  }

  public async SelectProduction(
    item: ProductionCardSnapshot | null,
    updateUrl = true,
  ): Promise<void> {
    this.ShowGridInFocusMode = false;
    this.SelectedProduction = item;
    this.IsFullViewerMode = false;
    this.SelectedVersionEntity = null;
    this.VersionLoadError = null;
    this.StudioSaveError = null;
    this.StudioSaveConflictVersionNumber = null;
    this.IsLoadingSelectedVersion = Boolean(item?.VersionID);
    this.CanShareSelected = false;
    this.CanEditSelected = false;
    this.SelectedProductionConversationId = null;

    if (updateUrl) {
      this.UpdateQueryParams({ production: item ? item.ID : null });
    }

    if (item && this.ProviderToUse?.CurrentUser) {
      try {
        this.artifactPermissionService.Provider = this.ProviderToUse;
        const perms = await this.artifactPermissionService.GetUserPermissions(
          item.ID,
          this.ProviderToUse.CurrentUser,
        );
        if (this.SelectedProduction !== item) {
          return;
        }
        this.CanShareSelected = perms.canShare;
        this.CanEditSelected = perms.canEdit;
      } catch (err: unknown) {
        LogError(err instanceof Error ? err.message : String(err));
        if (this.SelectedProduction !== item) {
          return;
        }
        this.CanShareSelected = false;
        this.CanEditSelected = false;
      }
    }

    if (item) {
      const [convId] = await Promise.all([
        this.resolveProductionConversationId(item.ID),
        this.loadSelectedProductionVersion(item),
      ]);
      if (this.SelectedProduction !== item) {
        return;
      }
      this.SelectedProductionConversationId = convId;
    }

    this.CopilotAppContext = this.buildCopilotAppContext();
    this.syncAgentContext();
    this.cdr.markForCheck();
  }

  public async RetryLoadSelectedProductionVersion(): Promise<void> {
    if (!this.SelectedProduction) {
      return;
    }
    await this.loadSelectedProductionVersion(this.SelectedProduction);
  }

  private async loadSelectedProductionVersion(
    item: ProductionCardSnapshot,
  ): Promise<void> {
    const versionId = (item.VersionID ?? '').trim();
    if (!versionId) {
      if (this.SelectedProduction === item) {
        this.IsLoadingSelectedVersion = false;
        this.SelectedVersionEntity = null;
        this.VersionLoadError = "This production doesn't have a saved version yet.";
        this.cdr.markForCheck();
      }
      return;
    }

    this.IsLoadingSelectedVersion = true;
    this.VersionLoadError = null;
    this.SelectedVersionEntity = null;
    this.cdr.markForCheck();

    try {
      const versionEntity =
        await this.ProviderToUse.GetEntityObject<MJArtifactVersionEntity>(
          'MJ: Artifact Versions',
          this.ProviderToUse.CurrentUser,
        );
      const loaded = await versionEntity.Load(versionId);
      if (this.SelectedProduction !== item) {
        return;
      }
      if (!loaded) {
        const detail = versionEntity.LatestResult?.CompleteMessage?.trim();
        this.VersionLoadError = detail
          ? `Couldn't load production version: ${detail}`
          : "Couldn't load this production version.";
        this.SelectedVersionEntity = null;
        return;
      }
      this.SelectedVersionEntity = versionEntity;
      this.VersionLoadError = null;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      LogError(message);
      if (this.SelectedProduction !== item) {
        return;
      }
      this.VersionLoadError = `Couldn't load production version: ${message}`;
      this.SelectedVersionEntity = null;
    } finally {
      if (this.SelectedProduction === item) {
        this.IsLoadingSelectedVersion = false;
        this.cdr.markForCheck();
      }
    }
  }

  /**
   * Opens the single right slide-in on the selected production's existing conversation
   * with the production artifact attached for iteration.
   */
  public StartIterate(): void {
    if (!this.SelectedProduction || !this.SelectedProductionConversationId) {
      return;
    }
    this.ShowGridInFocusMode = false;
    this.SlideInState.OpenIterate(
      this.SelectedProductionConversationId,
      this.SelectedProduction.ID,
      this.SelectedProduction.VersionNumber,
    );
    this.suppressDuplicateSlideInArtifactPanel();
    this.syncAgentContext();
    this.cdr.markForCheck();
  }

  /**
   * Opens the Video Studio AI copilot slide-in for the currently selected production:
   * - If the production already has a linked conversation, opens it in Iterate mode.
   * - If the production was created outside a conversation (e.g., from Library), pre-populates
   *   the brief form and composer draft from the production's saved MediaProjectSpec so the user
   *   can immediately produce or iterate with the Video Studio agent.
   */
  public OpenProduceOrIterateCopilot(): void {
    if (!this.SelectedProduction) {
      return;
    }
    if (this.SelectedProductionConversationId) {
      this.StartIterate();
      return;
    }

    const production = this.SelectedProduction;
    const parsed = ParseMediaStudioSpec(this.SelectedVersionEntity?.Content, {
      ArtifactID: production.ID,
      Title: production.Name,
      ArtifactTypeName: production.ArtifactTypeName,
    });

    this.ShowGridInFocusMode = false;
    this.SlideInState.OpenNewProduction();

    const briefSummary = this.applySpecBriefToSlideIn(production, parsed?.Spec ?? null);
    const versionNum = this.SelectedVersionEntity?.VersionNumber ?? production.VersionNumber ?? 1;
    const draftLines = [
      `Produce and iterate on "${production.Name}" (ArtifactID ${production.ID}, Version ${versionNum}).`,
    ];
    if (briefSummary) {
      draftLines.push(`Creative Brief: ${briefSummary}`);
    }
    if (production.BrandKitName) {
      draftLines.push(`Brand Kit: ${production.BrandKitName}`);
    }
    const draftPrompt = draftLines.join('\n');

    if (this.StudioSlideIn) {
      this.StudioSlideIn.DispatchGenerationPrompt(draftPrompt);
    } else {
      this.SlideInState.QueueGenerationPrompt(draftPrompt);
    }
    this.CopilotAppContext = this.buildCopilotAppContext();
    this.syncAgentContext();
    this.cdr.markForCheck();
  }

  private applySpecBriefToSlideIn(
    production: ProductionCardSnapshot,
    spec: ReturnType<typeof ParseMediaStudioSpec> extends infer R
      ? R extends { Spec: infer S }
        ? S | null
        : never
      : never,
  ): string {
    const brandKitId = spec?.BrandKitID ?? production.BrandKitID ?? null;
    const matchedKit = this.findBrandKit(brandKitId);
    if (matchedKit) {
      this.SlideInState.BriefSelectedBrandKit = MapBrandKitToCard(matchedKit);
      this.SlideInState.BriefSelectedBrandKitExplicitNone = false;
    }

    if (spec?.MediaKind === 'video') {
      const brief = spec.Video.Brief;
      const summary = brief.OneSentence?.trim() || brief.Purpose?.trim() || production.Description || production.Name;
      this.SlideInState.BriefTopic = summary;
      if (Array.isArray(brief.Formats) && brief.Formats.length > 0) {
        this.SlideInState.BriefSelectedFormats = [...brief.Formats];
      }
      const tps = spec.TimebaseTicksPerSecond || 1000;
      if (typeof brief.TargetDurationTicks === 'number' && brief.TargetDurationTicks > 0) {
        this.SlideInState.BriefDurationSeconds = Math.max(5, Math.round(brief.TargetDurationTicks / tps));
      }
      return summary;
    }

    if (spec?.MediaKind === 'audio') {
      const summary = spec.Audio.Brief.Objective?.trim() || production.Description || production.Name;
      this.SlideInState.BriefTopic = summary;
      return summary;
    }

    if (spec?.MediaKind === 'image') {
      const summary =
        spec.Image.CreativeBrief.Objective?.trim() ||
        spec.Image.CreativeBrief.Subject?.trim() ||
        production.Description ||
        production.Name;
      this.SlideInState.BriefTopic = summary;
      return summary;
    }

    const fallback = production.Description?.trim() || production.Name;
    this.SlideInState.BriefTopic = fallback;
    return fallback;
  }

  private async resolveProductionConversationId(
    artifactId: string,
  ): Promise<string | null> {
    const trimmedId = (artifactId ?? '').trim();
    if (!trimmedId) {
      return null;
    }
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const escapedId = EscapeSQLString(trimmedId);
      const versionsRes = await rv.RunView<{ ID?: string | null }>({
        EntityName: 'MJ: Artifact Versions',
        ExtraFilter: `ArtifactID = '${escapedId}'`,
        Fields: ['ID'],
        ResultType: 'simple',
      });
      const versionIds = Array.from(
        new Set(
          (versionsRes.Success && versionsRes.Results ? versionsRes.Results : [])
            .map((v) => (v.ID ?? '').trim())
            .filter((id) => id.length > 0),
        ),
      );
      if (versionIds.length === 0) {
        return null;
      }

      const quotedVersionIds = versionIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      const detailArtifactResult = await rv.RunView<{
        ConversationDetailID?: string | null;
      }>({
        EntityName: 'MJ: Conversation Detail Artifacts',
        ExtraFilter: `ArtifactVersionID IN (${quotedVersionIds}) AND Direction = 'Output'`,
        OrderBy: '__mj_CreatedAt DESC',
        Fields: ['ConversationDetailID'],
        MaxRows: 1,
        ResultType: 'simple',
      });

      const detailId =
        detailArtifactResult.Success &&
        Array.isArray(detailArtifactResult.Results) &&
        detailArtifactResult.Results.length > 0
          ? (detailArtifactResult.Results[0].ConversationDetailID ?? '').trim()
          : '';
      if (!detailId) {
        return null;
      }

      const escapedDetailId = EscapeSQLString(detailId);
      const detailResult = await rv.RunView<{ ConversationID?: string | null }>({
        EntityName: 'MJ: Conversation Details',
        ExtraFilter: `ID = '${escapedDetailId}'`,
        Fields: ['ConversationID'],
        MaxRows: 1,
        ResultType: 'simple',
      });

      const conversationId =
        detailResult.Success &&
        Array.isArray(detailResult.Results) &&
        detailResult.Results.length > 0
          ? (detailResult.Results[0].ConversationID ?? '').trim()
          : '';

      return conversationId.length > 0 ? conversationId : null;
    } catch (err: unknown) {
      LogError(err instanceof Error ? err.message : String(err));
      return null;
    }
  }

  public CloseDetailPane(): void {
    void this.SelectProduction(null, true);
  }

  public OpenShareModal(artifactIdOrEntity?: string | MJArtifactEntity): void {
    if (typeof artifactIdOrEntity === 'string') {
      this.ShareTargetArtifact =
        this.artifactsById.get(artifactIdOrEntity) ?? this.SelectedArtifactEntity;
    } else {
      this.ShareTargetArtifact = artifactIdOrEntity ?? this.SelectedArtifactEntity;
    }
    if (this.ShareTargetArtifact) {
      this.IsShareModalOpen = true;
      this.cdr.markForCheck();
    }
  }

  public CloseShareModal(): void {
    this.IsShareModalOpen = false;
    this.ShareTargetArtifact = null;
    this.cdr.markForCheck();
  }

  public async OnShareSaved(): Promise<void> {
    this.CloseShareModal();
    await this.Refresh();
  }

  public OnNavigateToArtifactLink(event: {
    type: 'conversation' | 'collection';
    id: string;
  }): void {
    const entityName =
      event.type === 'conversation' ? 'MJ: Conversations' : 'MJ: Collections';
    this.navigationService.OpenEntityRecord(
      entityName,
      CompositeKey.FromID(event.id),
    );
  }

  public OpenBrandKitRecord(brandKitId: string | null, event?: Event): void {
    event?.stopPropagation();
    if (!brandKitId) {
      return;
    }
    this.navigationService.OpenEntityRecord(
      'MJ: Brand Kits',
      CompositeKey.FromID(brandKitId),
    );
  }

  public FormatDuration(seconds: number | null): string {
    if (seconds == null || !Number.isFinite(seconds) || seconds < 0) {
      return '—';
    }
    return FormatVideoTime(seconds);
  }

  public ParseFormats(aspectRatio: string): string[] {
    if (!aspectRatio || !aspectRatio.trim()) {
      return [];
    }
    return ParseArchetypeDefaultFormats(aspectRatio);
  }

  public ResetFiltersAndSearch(): void {
    this.ClearAllFilters();
    this.OnSearchChange('');
  }

  public StatusBadgeVariant(status: ProductionCardStatus | string): VideoBadgeVariant {
    return GetVideoStatusBadgeVariant(status);
  }

  public MediaKindLabel(kind: ProductionMediaKind | undefined): string {
    if (kind === 'image') {
      return 'Image';
    }
    if (kind === 'audio') {
      return 'Audio';
    }
    return 'Video';
  }

  public MediaKindIcon(kind: ProductionMediaKind | undefined): string {
    if (kind === 'image') {
      return 'fa-solid fa-wand-magic-sparkles';
    }
    if (kind === 'audio') {
      return 'fa-solid fa-microphone-lines';
    }
    return 'fa-solid fa-clapperboard';
  }

  public get CanRunStudioGeneration(): boolean {
    return Boolean(this.SelectedProduction && this.CanEditSelected && this.ProviderToUse?.CurrentUser);
  }

  public async OnStudioContentCommitted(serializedContent: string): Promise<void> {
    const production = this.SelectedProduction;
    const provider = this.ProviderToUse;
    const currentUser = provider?.CurrentUser;
    if (!production || !this.CanEditSelected || !provider || !currentUser) {
      return;
    }

    const artifactKey = production.ID.trim().toLowerCase();
    const capturedConfig = this.SelectedVersionEntity?.Configuration ?? null;
    this.pendingStudioSavesByArtifact.set(artifactKey, {
      Production: production,
      Provider: provider,
      CurrentUser: currentUser,
      Content: serializedContent,
      Configuration: capturedConfig,
      ExpectedBaseVersionNumber: this.SelectedVersionEntity?.VersionNumber ?? production.VersionNumber ?? 0,
    });

    if (this.isSavingStudioContent && this.studioSavePromise) {
      return this.studioSavePromise;
    }

    this.isSavingStudioContent = true;
    this.studioSavePromise = this.drainStudioSaveQueue();
    return this.studioSavePromise;
  }

  private async drainStudioSaveQueue(): Promise<void> {
    try {
      while (this.pendingStudioSavesByArtifact.size > 0) {
        const iterator = this.pendingStudioSavesByArtifact.entries().next();
        if (iterator.done) {
          break;
        }
        const [artifactKey, item] = iterator.value;
        this.pendingStudioSavesByArtifact.delete(artifactKey);
        await this.executeSerializedStudioSave(item);
      }
    } finally {
      this.isSavingStudioContent = false;
      this.studioSavePromise = null;
    }
  }

  public async ReloadAfterStudioSaveConflict(): Promise<void> {
    const selected = this.SelectedProduction;
    if (!selected) {
      return;
    }
    this.StudioSaveError = null;
    this.StudioSaveConflictVersionNumber = null;
    this.SelectedVersionEntity = null;
    this.cdr.markForCheck();
    await this.LoadProductions(true, { PreserveOpenSelection: true });
    if (this.SelectedProduction && UUIDsEqual(this.SelectedProduction.ID, selected.ID)) {
      await this.loadSelectedProductionVersion(this.SelectedProduction);
    }
  }

  private async executeSerializedStudioSave(item: {
    Production: ProductionCardSnapshot;
    Provider: IMetadataProvider;
    CurrentUser: UserInfo;
    Content: string;
    Configuration: string | null;
    ExpectedBaseVersionNumber: number;
  }): Promise<void> {
    const isStillSelected = (): boolean =>
      this.SelectedProduction !== null &&
      UUIDsEqual(this.SelectedProduction.ID, item.Production.ID);

    try {
      const rv = RunView.FromMetadataProvider(item.Provider);
      const maxRes = await rv.RunView<{ ID: string; VersionNumber: number; Content?: string | null }>(
        {
          EntityName: 'MJ: Artifact Versions',
          ExtraFilter: `ArtifactID = '${EscapeSQLString(item.Production.ID)}'`,
          OrderBy: 'VersionNumber DESC',
          Fields: ['ID', 'VersionNumber', 'Content'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        item.CurrentUser,
      );
      if (!maxRes.Success) {
        const errMsg =
          maxRes.ErrorMessage || 'Failed to determine next artifact version number.';
        LogError(errMsg);
        if (isStillSelected()) {
          this.StudioSaveError = errMsg;
          this.StudioSaveConflictVersionNumber = null;
          this.cdr.markForCheck();
        } else {
          MJNotificationService.Instance.CreateSimpleNotification(`"${item.Production.Name}": ${errMsg}`, 'error', 7000);
        }
        return;
      }

      const expectedBaseVersion = (isStillSelected() ? this.SelectedVersionEntity?.VersionNumber : undefined) ?? item.ExpectedBaseVersionNumber ?? 0;
      const latestDbRow = maxRes.Results?.[0] ?? null;
      const latestDbVersionNumber = latestDbRow?.VersionNumber ?? 0;

      // Optimistic base-version check: if a newer version exists in the DB than the version
      // this studio session edited from, only adopt it if its content matches verbatim; otherwise
      // report a conflict instead of silently clobbering an agent or collaborator version.
      if (latestDbRow && latestDbVersionNumber > expectedBaseVersion) {
        let latestContent: string | null =
          typeof latestDbRow.Content === 'string' ? latestDbRow.Content : null;
        let loadedLatestEntity: MJArtifactVersionEntity | null = null;
        if (latestContent === null && latestDbRow.ID) {
          try {
            const candidate = await item.Provider.GetEntityObject<MJArtifactVersionEntity>(
              'MJ: Artifact Versions',
              item.CurrentUser,
            );
            const loaded = await candidate.Load(latestDbRow.ID);
            if (loaded) {
              loadedLatestEntity = candidate;
              latestContent = typeof candidate.Content === 'string' ? candidate.Content : null;
            }
          } catch (loadErr: unknown) {
            LogError(loadErr instanceof Error ? loadErr.message : String(loadErr));
          }
        }

        if (latestContent !== null && latestContent === item.Content) {
          item.Production.VersionID = latestDbRow.ID;
          item.Production.VersionNumber = latestDbVersionNumber;
          const adoptPendingKey = item.Production.ID.trim().toLowerCase();
          const queuedAfterAdopt = this.pendingStudioSavesByArtifact.get(adoptPendingKey);
          if (queuedAfterAdopt && queuedAfterAdopt.ExpectedBaseVersionNumber < latestDbVersionNumber) {
            queuedAfterAdopt.ExpectedBaseVersionNumber = latestDbVersionNumber;
          }
          if (isStillSelected()) {
            this.StudioSaveError = null;
            this.StudioSaveConflictVersionNumber = null;
            if (loadedLatestEntity) {
              this.SelectedVersionEntity = loadedLatestEntity;
            }
            this.cdr.markForCheck();
          }
          return;
        }

        this.pendingStudioSavesByArtifact.delete(item.Production.ID.trim().toLowerCase());
        const conflictMsg = `A newer version (v${latestDbVersionNumber}) was created while you were editing. Your edit was not saved so v${latestDbVersionNumber} isn't overwritten. Reload the latest version to review changes before re-applying.`;
        if (isStillSelected()) {
          this.StudioSaveError = conflictMsg;
          this.StudioSaveConflictVersionNumber = latestDbVersionNumber;
          this.cdr.markForCheck();
        } else {
          LogError(`[VideoStudio] Save conflict for "${item.Production.Name}": ${conflictMsg}`);
          MJNotificationService.Instance.CreateSimpleNotification(`"${item.Production.Name}": ${conflictMsg}`, 'warning', 7000);
        }
        return;
      }

      const dbMaxVersion = Math.max(expectedBaseVersion, latestDbVersionNumber);
      const nextVersionNumber = dbMaxVersion + 1;

      const nextVersion = await item.Provider.GetEntityObject<MJArtifactVersionEntity>(
        'MJ: Artifact Versions',
        item.CurrentUser,
      );
      nextVersion.NewRecord();
      nextVersion.ArtifactID = item.Production.ID;
      nextVersion.VersionNumber = nextVersionNumber;
      nextVersion.Name = item.Production.Name;
      nextVersion.UserID = item.CurrentUser.ID;
      nextVersion.ContentMode = 'Text';
      nextVersion.Content = item.Content;
      if (item.Configuration !== null) {
        nextVersion.Configuration = item.Configuration;
      }

      const saved = await nextVersion.Save();
      if (saved) {
        item.Production.VersionID = nextVersion.ID;
        item.Production.VersionNumber = nextVersion.VersionNumber;
        const pendingKey = item.Production.ID.trim().toLowerCase();
        const queuedFollowUp = this.pendingStudioSavesByArtifact.get(pendingKey);
        if (queuedFollowUp && queuedFollowUp.ExpectedBaseVersionNumber < nextVersion.VersionNumber) {
          queuedFollowUp.ExpectedBaseVersionNumber = nextVersion.VersionNumber;
        }
        if (isStillSelected()) {
          this.StudioSaveError = null;
          this.StudioSaveConflictVersionNumber = null;
          this.SelectedVersionEntity = nextVersion;
          this.cdr.markForCheck();
        }
      } else {
        const errMsg =
          nextVersion.LatestResult?.CompleteMessage || 'Failed to save Media Studio edit.';
        LogError(errMsg);
        if (isStillSelected()) {
          this.StudioSaveError = errMsg;
          this.StudioSaveConflictVersionNumber = null;
          this.cdr.markForCheck();
        } else {
          MJNotificationService.Instance.CreateSimpleNotification(`"${item.Production.Name}": ${errMsg}`, 'error', 7000);
        }
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      LogError(errMsg);
      if (isStillSelected()) {
        this.StudioSaveError = errMsg;
        this.StudioSaveConflictVersionNumber = null;
        this.cdr.markForCheck();
      } else {
        MJNotificationService.Instance.CreateSimpleNotification(`"${item.Production.Name}": ${errMsg}`, 'error', 7000);
      }
    }
  }

  public async OnStudioGenerationRequested(event: MediaStudioGenerationRequestEvent): Promise<void> {
    const production = this.SelectedProduction;
    if (!production || !this.CanEditSelected) {
      return;
    }

    let awaitedSave = false;
    while (this.studioSavePromise) {
      awaitedSave = true;
      await this.studioSavePromise;
    }
    if (
      !this.SelectedProduction ||
      !UUIDsEqual(this.SelectedProduction.ID, production.ID) ||
      this.StudioSaveConflictVersionNumber !== null ||
      (awaitedSave && this.StudioSaveError)
    ) {
      this.cdr.markForCheck();
      return;
    }

    const savedVersionNumber =
      this.SelectedVersionEntity?.VersionNumber ?? this.SelectedProduction.VersionNumber;
    const agentPrompt = this.buildStudioGenerationPrompt(production, savedVersionNumber, event);

    this.ShowGridInFocusMode = false;
    if (this.SelectedProductionConversationId) {
      this.SlideInState.OpenIterate(
        this.SelectedProductionConversationId,
        production.ID,
        savedVersionNumber,
      );
      this.suppressDuplicateSlideInArtifactPanel();
    } else {
      this.SlideInState.OpenNewProduction();
      if (event.MediaKind === 'video' || event.MediaKind === 'audio') {
        const parsed = ParseMediaStudioSpec(this.SelectedVersionEntity?.Content, {
          ArtifactID: production.ID,
          Title: production.Name,
          ArtifactTypeName: production.ArtifactTypeName,
        });
        this.applySpecBriefToSlideIn(production, parsed?.Spec ?? null);
      } else {
        this.SlideInState.BriefTopic = event.Prompt;
      }
    }

    const dispatched = this.StudioSlideIn
      ? this.StudioSlideIn.DispatchGenerationPrompt(agentPrompt)
      : this.SlideInState.QueueGenerationPrompt(agentPrompt);
    if (!dispatched) {
      this.StudioSaveError = 'Could not dispatch media generation prompt to the Media Studio panel.';
    }
    this.syncAgentContext();
    this.cdr.markForCheck();
  }

  private buildStudioGenerationPrompt(
    production: ProductionCardSnapshot,
    savedVersionNumber: number,
    event: MediaStudioGenerationRequestEvent,
  ): string {
    const promptParts: string[] =
      event.MediaKind === 'image'
        ? [
            `Run ${event.EditMode} image generation for "${production.Name}" (ArtifactID ${production.ID}, Version ${savedVersionNumber}, Iteration ${event.IterationID}):`,
            event.Prompt,
          ]
        : [
            `Render ${event.MediaKind} cut for "${production.Name}" (ArtifactID ${production.ID}, Version ${savedVersionNumber}, Request ${event.IterationID}):`,
            event.Prompt,
          ];
    if (event.NegativePrompt) {
      promptParts.push(`Avoid: ${event.NegativePrompt}`);
    }
    if (event.SourceVariantID) {
      promptParts.push(`Source Variant: ${event.SourceVariantID}`);
    }
    if (event.BrandKitID) {
      promptParts.push(`Brand Kit ID: ${event.BrandKitID}`);
    }
    return promptParts.join('\n');
  }

  public async OnStudioPublished(result: MediaStudioPublishResult): Promise<void> {
    if (!result.Success) {
      return;
    }
    while (this.studioSavePromise) {
      await this.studioSavePromise;
    }
    await this.LoadProductions(true, { PreserveOpenSelection: true });
  }

  protected override OnQueryParamsChanged(
    params: Record<string, string>,
    _source: 'popstate' | 'deeplink',
  ): void {
    const targetId = params['production'] ?? null;
    const wantProduce = params['produce'] === '1' || params['produce'] === 'true';
    if (!targetId) {
      this.pendingProductionIdFromRoute = null;
      this.pendingOpenProduceCopilot = false;
      if (this.SelectedProduction) {
        void this.SelectProduction(null, false);
      }
      return;
    }

    const resolution = ResolveVideoStudioItem(targetId, this.AllProductions, 'production');
    if (resolution.Ok) {
      this.pendingProductionIdFromRoute = null;
      this.pendingOpenProduceCopilot = false;
      void this.selectResolvedProductionFromRoute(resolution.Item, wantProduce);
      return;
    }

    // Target production isn't in AllProductions yet (either initial load is in flight or
    // this cached tab hasn't seen a newly created production from Library). Refresh and open it.
    this.pendingProductionIdFromRoute = targetId;
    this.pendingOpenProduceCopilot = wantProduce;
    if (!this.IsLoading) {
      void this.LoadProductions(true);
    }
  }

  private async selectResolvedProductionFromRoute(
    item: ProductionCardSnapshot,
    wantProduce: boolean,
  ): Promise<void> {
    if (!this.SelectedProduction || !UUIDsEqual(this.SelectedProduction.ID, item.ID)) {
      await this.SelectProduction(item, false);
    }
    if (wantProduce && this.SelectedProduction && UUIDsEqual(this.SelectedProduction.ID, item.ID)) {
      this.OpenProduceOrIterateCopilot();
    }
  }

  // ============================================================================
  // AI Agent Client Tools
  //
  // SAFETY BOUNDARY: The Productions surface exposes ONLY read, search, filter,
  // select/open-for-viewing, refresh, and in-memory brief form-fill tools
  // (`SelectStudioArchetype`, `SelectStudioBrandKit`, `SetStudioFormats`,
  // `SetStudioTopic`) to the AI agent. No create, edit, clone, share, or delete
  // tools are exposed (`ArtifactShareModal` and `StartProduction` are strictly
  // user-confirm-only).
  // ============================================================================

  private buildProductionsClientTools(): StudioBriefClientToolDefinition[] {
    // SAFETY BOUNDARY: Read-only navigation/filter/select/refresh tools only; brief tools are registered by vs-studio-slide-in.
    return [
      {
        Name: 'SearchProductions',
        Description:
          'Search video productions by title, description, archetype, brand kit, company, or status. Read-only filter operation.',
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
        Name: 'FilterProductions',
        Description:
          'Filter media productions by mediaKind (video, audio, image), archetype, brandKitId, companyId, status, fromDate (YYYY-MM-DD), or toDate (YYYY-MM-DD). Read-only filter operation.',
        ParameterSchema: {
          type: 'object',
          properties: {
            mediaKind: { type: 'string' },
            archetype: { type: 'string' },
            brandKitId: { type: 'string' },
            companyId: { type: 'string' },
            status: { type: 'string' },
            fromDate: { type: 'string' },
            toDate: { type: 'string' },
          },
        },
        Handler: async (params: Record<string, unknown>) => {
          // SAFETY BOUNDARY: Only updates local filter state; never mutates artifacts.
          if (typeof params?.['mediaKind'] === 'string') {
            this.MediaKindFilter = params['mediaKind'] === 'all' ? '' : params['mediaKind'];
            this.FilterValues['mediaKind'] = this.MediaKindFilter || null;
          }
          if (typeof params?.['archetype'] === 'string') {
            this.ArchetypeFilter = params['archetype'] === 'all' ? '' : params['archetype'];
            this.FilterValues['archetype'] = this.ArchetypeFilter || null;
          }
          if (typeof params?.['brandKitId'] === 'string') {
            this.BrandKitFilter = params['brandKitId'] === 'all' ? '' : params['brandKitId'];
            this.FilterValues['brandKitId'] = this.BrandKitFilter || null;
          }
          if (typeof params?.['companyId'] === 'string') {
            this.CompanyFilter = params['companyId'] === 'all' ? '' : params['companyId'];
            this.FilterValues['companyId'] = this.CompanyFilter || null;
          }
          if (typeof params?.['status'] === 'string') {
            this.StatusFilter = params['status'] === 'all' ? '' : params['status'];
            this.FilterValues['status'] = this.StatusFilter || null;
          }
          if (typeof params?.['fromDate'] === 'string') {
            this.DateFrom = params['fromDate'];
          }
          if (typeof params?.['toDate'] === 'string') {
            this.DateTo = params['toDate'];
          }
          this.applyFiltersAndSync();
          return { Success: true };
        },
      },
      {
        Name: 'ClearProductionFilters',
        Description: 'Reset all search and popover filters on the Productions surface.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          // SAFETY BOUNDARY: Read-only filter reset.
          this.SearchText = '';
          this.ClearAllFilters();
          return { Success: true };
        },
      },
      {
        Name: 'SelectProduction',
        Description:
          'Select and open a video production in the viewer panel by its ID or Name. Read-only viewing operation.',
        ParameterSchema: {
          type: 'object',
          properties: { production: { type: 'string' } },
          required: ['production'],
        },
        Handler: async (params: Record<string, unknown>) => {
          // SAFETY BOUNDARY: Opens the production in the read-only viewer panel only.
          const resolved = ResolveVideoStudioItem(
            params?.['production'],
            this.AllProductions,
            'production',
          );
          if (!resolved.Ok) {
            return { Success: false, ErrorMessage: resolved.Error };
          }
          await this.SelectProduction(resolved.Item, true);
          return { Success: true };
        },
      },
      {
        Name: 'RefreshProductions',
        Description: 'Reload the Video Productions gallery from the server. Read-only operation.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          // SAFETY BOUNDARY: Read-only data reload.
          await this.Refresh();
          return { Success: true };
        },
      },
    ];
  }

  private async restoreSelectionFromQueryParams(): Promise<void> {
    const params = this.GetQueryParams();
    const targetId = this.pendingProductionIdFromRoute ?? params['production'] ?? null;
    const wantProduce =
      this.pendingOpenProduceCopilot ||
      params['produce'] === '1' ||
      params['produce'] === 'true';
    this.pendingProductionIdFromRoute = null;
    this.pendingOpenProduceCopilot = false;

    if (!targetId) {
      return;
    }
    const resolution = ResolveVideoStudioItem(targetId, this.AllProductions, 'production');
    if (resolution.Ok) {
      await this.selectResolvedProductionFromRoute(resolution.Item, wantProduce);
    }
  }

  private buildCardItems(
    artifacts: MJArtifactEntity[],
    versionByArtifactId: Map<string, SimpleArtifactVersionRow>,
    attrsByVersionId: Map<string, Map<string, string>>,
  ): ProductionCardSnapshot[] {
    return artifacts.map((artifact) => {
      const versionRow = versionByArtifactId.get(artifact.ID.toLowerCase()) ?? null;
      const attrMap =
        (versionRow ? attrsByVersionId.get(versionRow.ID.toLowerCase()) : undefined) ??
        new Map<string, string>();

      const statusAttr = this.cleanAttributeValue(attrMap.get('status'));
      const status: ProductionCardStatus =
        statusAttr && VALID_PRODUCTION_STATUSES.has(statusAttr as ProductionCardStatus)
          ? (statusAttr as ProductionCardStatus)
          : 'Unknown';
      const archetype = this.cleanAttributeValue(attrMap.get('archetype')) || '';
      const rawPosterFileId = this.cleanAttributeValue(attrMap.get('posterFileID'));
      const posterFileId =
        rawPosterFileId && !rawPosterFileId.startsWith('inline:') ? rawPosterFileId : null;
      const brandKitId = this.cleanAttributeValue(attrMap.get('brandKitID'));
      const companyId = this.cleanAttributeValue(attrMap.get('companyID'));
      const durationRaw = this.cleanAttributeValue(attrMap.get('durationSeconds'));
      const durationParsed = durationRaw ? Number(durationRaw) : NaN;
      const format =
        this.cleanAttributeValue(attrMap.get('format')) ??
        this.cleanAttributeValue(attrMap.get('formats'));
      const extractedTitle =
        this.cleanAttributeValue(attrMap.get('title')) ??
        this.cleanAttributeValue(attrMap.get('name'));

      const brandKit = this.findBrandKit(brandKitId);
      const resolvedCompanyId = companyId ?? brandKit?.CompanyID ?? null;
      const resolvedCompanyName = this.findCompanyName(resolvedCompanyId);
      const rawUpdated = artifact.__mj_UpdatedAt ?? artifact.__mj_CreatedAt;
      const updatedDate =
        rawUpdated instanceof Date && !Number.isNaN(rawUpdated.getTime())
          ? rawUpdated
          : typeof rawUpdated === 'string' && !Number.isNaN(Date.parse(rawUpdated))
            ? new Date(rawUpdated)
            : new Date(0);

      const resolvedMedia = this.resolveCardMediaKind(artifact, attrMap);

      return {
        ID: artifact.ID,
        Name: extractedTitle || artifact.Name || 'Untitled Production',
        Description: artifact.Description ?? '',
        MediaKind: resolvedMedia.MediaKind,
        ArtifactTypeName: resolvedMedia.ArtifactTypeName,
        VersionID: versionRow?.ID ?? null,
        VersionNumber: typeof versionRow?.VersionNumber === 'number' ? versionRow.VersionNumber : 0,
        PosterFileID: posterFileId,
        PosterUrl: null,
        Status: status,
        Archetype: archetype,
        BrandKitID: brandKit?.ID ?? brandKitId,
        BrandKitName: brandKit?.Name ?? null,
        CompanyID: resolvedCompanyId,
        CompanyName: resolvedCompanyName,
        DurationSeconds: Number.isFinite(durationParsed) ? durationParsed : null,
        AspectRatio: format,
        SceneCount: null,
        UpdatedAt: updatedDate,
      };
    });
  }

  private resolveCardMediaKind(
    artifact: MJArtifactEntity,
    attrMap: Map<string, string>,
  ): { MediaKind: ProductionMediaKind; ArtifactTypeName: string } {
    if (artifact.TypeID && UUIDsEqual(artifact.TypeID, IMAGE_PRODUCTION_ARTIFACT_TYPE_ID)) {
      return { MediaKind: 'image', ArtifactTypeName: 'Image Production' };
    }
    if (artifact.TypeID && UUIDsEqual(artifact.TypeID, AUDIO_PRODUCTION_ARTIFACT_TYPE_ID)) {
      return { MediaKind: 'audio', ArtifactTypeName: 'Audio Production' };
    }
    const typeLower = (artifact.Type ?? '').trim().toLowerCase();
    if (typeLower === 'image production') {
      return { MediaKind: 'image', ArtifactTypeName: 'Image Production' };
    }
    if (typeLower === 'audio production') {
      return { MediaKind: 'audio', ArtifactTypeName: 'Audio Production' };
    }
    const attrKind = (this.cleanAttributeValue(attrMap.get('mediaKind')) ?? '').toLowerCase();
    if (attrKind === 'image') {
      return { MediaKind: 'image', ArtifactTypeName: 'Image Production' };
    }
    if (attrKind === 'audio') {
      return { MediaKind: 'audio', ArtifactTypeName: 'Audio Production' };
    }
    return {
      MediaKind: 'video',
      ArtifactTypeName: artifact.Type?.trim() || 'Video Production',
    };
  }

  private cleanAttributeValue(raw: string | undefined): string | null {
    if (!raw) {
      return null;
    }
    const trimmed = raw.trim();
    if (!trimmed || trimmed === 'null' || trimmed === 'undefined') {
      return null;
    }
    if (
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'"))
    ) {
      const unquoted = trimmed.slice(1, -1).trim();
      return unquoted.length > 0 ? unquoted : null;
    }
    return trimmed;
  }

  private findBrandKit(brandKitId: string | null): MJBrandKitEntity | null {
    if (!brandKitId) {
      return null;
    }
    const direct = this.brandKitsById.get(brandKitId);
    if (direct) {
      return direct;
    }
    for (const kit of this.brandKitsById.values()) {
      if (UUIDsEqual(kit.ID, brandKitId)) {
        return kit;
      }
    }
    return null;
  }

  private findCompanyName(companyId: string | null): string | null {
    if (!companyId) {
      return null;
    }
    const direct = this.companiesById.get(companyId);
    if (direct) {
      return direct;
    }
    for (const [id, name] of this.companiesById.entries()) {
      if (UUIDsEqual(id, companyId)) {
        return name;
      }
    }
    return null;
  }

  private async mintPosterUrls(items: ProductionCardSnapshot[]): Promise<void> {
    if (!(this.ProviderToUse instanceof GraphQLDataProvider)) {
      return;
    }

    const client = new GraphQLFileStorageClient(this.ProviderToUse);
    const itemsWithPosters = items.filter(
      (item) => Boolean(item.PosterFileID && !item.PosterFileID.startsWith('inline:')),
    );
    if (itemsWithPosters.length === 0) {
      return;
    }

    await Promise.all(
      itemsWithPosters.map(async (item) => {
        if (!item.PosterFileID || item.PosterFileID.startsWith('inline:')) {
          return;
        }
        try {
          const token = await client.CreateMediaAccessToken(item.PosterFileID);
          if (token.Success && token.Url) {
            item.PosterUrl = token.Url;
          }
        } catch (err: unknown) {
          LogError(err instanceof Error ? err.message : String(err));
        }
      }),
    );
    this.cdr.markForCheck();
  }

  private rebuildFilterFieldOptions(): void {
    const archetypes = new Set<string>();
    const statuses = new Set<string>();
    const brandKitOptions = new Map<string, string>();
    const companyOptions = new Map<string, string>();

    for (const kit of this.brandKitsById.values()) {
      brandKitOptions.set(kit.ID, kit.Name);
      if (kit.CompanyID) {
        companyOptions.set(
          kit.CompanyID,
          this.findCompanyName(kit.CompanyID) || kit.Company || kit.CompanyID,
        );
      }
    }

    for (const item of this.AllProductions) {
      if (item.Archetype) {
        archetypes.add(item.Archetype);
      }
      if (item.Status) {
        statuses.add(item.Status);
      }
      if (item.BrandKitID) {
        brandKitOptions.set(item.BrandKitID, item.BrandKitName || item.BrandKitID);
      }
      if (item.CompanyID) {
        companyOptions.set(
          item.CompanyID,
          this.findCompanyName(item.CompanyID) || item.CompanyName || item.CompanyID,
        );
      }
    }

    this.FilterFields = [
      {
        key: 'mediaKind',
        label: 'Media Type',
        type: 'dropdown',
        options: [
          { value: 'video', text: 'Video Production' },
          { value: 'audio', text: 'Audio Production' },
          { value: 'image', text: 'Image Production' },
        ],
      },
      {
        key: 'archetype',
        label: 'Archetype',
        type: 'dropdown',
        options: Array.from(archetypes)
          .sort((a, b) => a.localeCompare(b))
          .map((value) => ({ value, text: value })),
      },
      {
        key: 'status',
        label: 'Status',
        type: 'dropdown',
        options: Array.from(statuses)
          .sort((a, b) => a.localeCompare(b))
          .map((value) => ({ value, text: value })),
      },
      {
        key: 'brandKitId',
        label: 'Brand Kit',
        type: 'dropdown',
        options: Array.from(brandKitOptions.entries())
          .sort((a, b) => a[1].localeCompare(b[1]))
          .map(([value, text]) => ({ value, text })),
      },
      {
        key: 'companyId',
        label: 'Company',
        type: 'dropdown',
        options: Array.from(companyOptions.entries())
          .sort((a, b) => a[1].localeCompare(b[1]))
          .map(([value, text]) => ({ value, text })),
      },
    ];
  }

  private currentFilterState(): ProductionFilterState {
    return {
      SearchQuery: this.SearchText,
      MediaKind: this.MediaKindFilter,
      Archetype: this.ArchetypeFilter,
      Status: this.StatusFilter,
      BrandKitID: this.BrandKitFilter,
      CompanyID: this.CompanyFilter,
      FromDate: this.DateFrom,
      ToDate: this.DateTo,
    };
  }

  private applyFiltersAndSync(): void {
    this.FilteredProductions = FilterProductionCards(
      this.AllProductions,
      this.currentFilterState(),
    );
    WriteUserJsonSettingDebounced(VideoStudioProductionsResourceComponent.PREFS_SETTING, {
      MediaKindFilter: this.MediaKindFilter,
      ArchetypeFilter: this.ArchetypeFilter,
      StatusFilter: this.StatusFilter,
      BrandKitFilter: this.BrandKitFilter,
      CompanyFilter: this.CompanyFilter,
    });
    this.syncAgentContext();
    this.cdr.markForCheck();
  }

  private loadPreferences(): void {
    const prefs = ReadUserJsonSetting<{
      MediaKindFilter?: string;
      ArchetypeFilter?: string;
      StatusFilter?: string;
      BrandKitFilter?: string;
      CompanyFilter?: string;
    }>(
      VideoStudioProductionsResourceComponent.PREFS_SETTING,
      {},
      (obj) => {
        return {
          ...(typeof obj['MediaKindFilter'] === 'string' ? { MediaKindFilter: obj['MediaKindFilter'] } : {}),
          ...(typeof obj['ArchetypeFilter'] === 'string' ? { ArchetypeFilter: obj['ArchetypeFilter'] } : {}),
          ...(typeof obj['StatusFilter'] === 'string' ? { StatusFilter: obj['StatusFilter'] } : {}),
          ...(typeof obj['BrandKitFilter'] === 'string' ? { BrandKitFilter: obj['BrandKitFilter'] } : {}),
          ...(typeof obj['CompanyFilter'] === 'string' ? { CompanyFilter: obj['CompanyFilter'] } : {}),
        };
      },
    );
    if (prefs.MediaKindFilter) {
      this.MediaKindFilter = prefs.MediaKindFilter;
      this.FilterValues['mediaKind'] = prefs.MediaKindFilter;
    }
    if (prefs.ArchetypeFilter) {
      this.ArchetypeFilter = prefs.ArchetypeFilter;
      this.FilterValues['archetype'] = prefs.ArchetypeFilter;
    }
    if (prefs.StatusFilter) {
      this.StatusFilter = prefs.StatusFilter;
      this.FilterValues['status'] = prefs.StatusFilter;
    }
    if (prefs.BrandKitFilter) {
      this.BrandKitFilter = prefs.BrandKitFilter;
      this.FilterValues['brandKitId'] = prefs.BrandKitFilter;
    }
    if (prefs.CompanyFilter) {
      this.CompanyFilter = prefs.CompanyFilter;
      this.FilterValues['companyId'] = prefs.CompanyFilter;
    }
  }

  private buildProductionsContext(): Record<string, unknown> {
    const availableArchetypes = Array.from(
      new Set(this.AllProductions.map((p) => p.Archetype).filter((a) => Boolean(a))),
    );
    const availableBrandKitNames = Array.from(
      new Set(
        Array.from(this.brandKitsById.values())
          .map((k) => k.Name)
          .filter((n) => Boolean(n)),
      ),
    );
    const availableCompanyNames = Array.from(
      new Set(
        this.AllProductions.map((p) => p.CompanyName ?? '').filter((c) => Boolean(c)),
      ),
    );

    const activeBrandKit = this.findBrandKit(this.BrandKitFilter || null);
    const activeCompanyName =
      this.findCompanyName(this.CompanyFilter || null) ??
      this.AllProductions.find(
        (p) => p.CompanyID && UUIDsEqual(p.CompanyID, this.CompanyFilter),
      )?.CompanyName ??
      null;

    return BuildProductionsAgentContext({
      TotalCount: this.AllProductions.length,
      FilteredCards: this.FilteredProductions,
      Filters: this.currentFilterState(),
      BrandKitFilterName: activeBrandKit?.Name ?? null,
      CompanyFilterName: activeCompanyName,
      SelectedProduction: this.SelectedProduction,
      AvailableArchetypes: availableArchetypes,
      AvailableBrandKitNames: availableBrandKitNames,
      AvailableCompanyNames: availableCompanyNames,
      IsLoading: this.IsLoading,
    });
  }

  private syncAgentContext(): void {
    this.PageContext = this.buildProductionsContext();
    this.CopilotAppContext = this.buildCopilotAppContext();
    this.navigationService.SetAgentContext(this, this.PageContext);
  }
}

