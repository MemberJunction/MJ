import { RegisterAgentComponent } from '@memberjunction/ui-primitives-core/angular';
import { RecordFormAgent, VisibleFieldCaptions } from './record-form-agent';
import {
  Component, Input, Output, EventEmitter, HostListener,
  ChangeDetectionStrategy, ChangeDetectorRef, inject, NgZone,
  ContentChildren, QueryList, AfterContentInit, DoCheck, OnDestroy,
  ViewChild, ViewEncapsulation, ElementRef, Injector
} from '@angular/core';
import { BaseEntity, BaseEntityEvent, CompositeKey, EncryptedFieldNamesIncludingInherited, EntityField, EntityInfo, KeyValuePair, LogError, RunView, type EntityRelationshipInfo, type FormChromeRule, type FormInclusion } from '@memberjunction/core';
import { ENCRYPTED_SENTINEL, ENCRYPTION_MARKER, EscapeSQLString, MJGlobal, UUIDsEqual, type ValidationErrorInfo } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { UserInfoEngine, MJRecordChangeEntity } from '@memberjunction/core-entities';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { FormToolbarConfig, DEFAULT_TOOLBAR_CONFIG } from '../types/toolbar-config';
import { FormToolbarItemConfig, FormToolbarItemClickEventArgs } from '../types/form-toolbar-item';
import { ResolveFormShowToolbar, ResolveFormToolbarConfig } from '../types/entity-form-config';
import { FormNavigationEvent } from '../types/navigation-events';
import { FormWidthMode, FormModeSwitch, FormContext } from '../types/form-types';
import { FormStateService } from '../form-state.service';
import { MjCollapsiblePanelComponent } from '../panel/collapsible-panel.component';
import { SectionManagerItem, ChromeMembershipChange } from '../section-manager/section-manager.component';
import {
  BeforeSaveEventArgs,
  BeforeDeleteEventArgs,
  BeforeRefreshEventArgs,
  BeforeCancelEventArgs,
  BeforeHistoryViewEventArgs,
  BeforeListManagementEventArgs,
  CustomToolbarButtonClickEventArgs,
  BeforeLayoutResolveEventArgs,
  AfterLayoutResolvedEventArgs,
  BeforeSectionActivateEventArgs,
  AfterSectionActivatedEventArgs,
} from '../types/form-events';
import { BaseFormComponent } from '../base-form-component';
import { RestoreVersionEvent, RecordChangesComponent } from '@memberjunction/ng-record-changes';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { ListManagementResult } from '@memberjunction/ng-list-management';
import { FormSlotCoordinator } from '../panel-slot/form-slot-coordinator.service';
import { BuildFormCompositionSnapshot, type FormAgentLinksSummary, type FormAgentRecordState } from '../chrome/form-composition-snapshot';
import { FormCompositionRegistry } from '../chrome/form-composition-registry';
import { FormPanelAdminService } from '../panel-manager/form-panel-admin.service';
import { MjRecordLinksComponent } from '../links/record-links.component';
import { TOOLBAR_PINS_SETTING_KEY, DEFAULT_PINNED_TOOLBAR_ACTIONS } from '../toolbar/form-toolbar.component';
import {
  BaseFormToolbarAction,
  type FormToolbarActionLifecycleContext,
  ResolveFormToolbarActionsForEntity,
} from '../toolbar/base-form-toolbar-action';
import { RecordLinksToolbarAction } from '../toolbar/actions/record-links-toolbar-action';
import { RecordCommentsToolbarAction } from '../toolbar/actions/record-comments-toolbar-action';
import {
  FormRecordCommentsCoordinatorService,
  type FormCommentAnchorNavigationRequest,
  type RecordCommentDeepLink,
} from '../comments/form-record-comments-coordinator.service';
import {
  type FormAnchorHostAdapter,
  type FormAnchorTargetRequest,
  NavigateToFormAnchor,
  RegisterFormAnchorContainer,
  UnregisterFormAnchorContainer,
} from './form-anchor-navigator';
import {
  FormRecordMetadataOverridesCoordinatorService,
  type DirectEditOverrideResolution,
  type DirtyOverriddenFieldItem,
} from '../metadata-overrides/form-record-metadata-overrides-coordinator.service';

// Ensure built-in toolbar actions are never tree-shaken before ClassFactory registration
const _BUILTIN_TOOLBAR_ACTIONS = [RecordLinksToolbarAction, RecordCommentsToolbarAction];
void _BUILTIN_TOOLBAR_ACTIONS;
import type { FormChromeSpec } from '../chrome/form-chrome';
import { FormChromeCoordinator } from '../chrome/form-chrome-coordinator.service';
import { IsPhoneViewport, WatchPhoneViewport } from '../chrome/phone-viewport';
import { ResolveFormChrome, ResolveInitialChromeActiveGroupKey, EmptyRelatedGroupKeys, GatherEmptyRelatedGroups, OrderChromeGroups, MoveChromeGroupInSectionOrder, OverlayChromeSectionOrder } from '../chrome/resolve-form-chrome';
import { LoadFormChromeRules } from '../chrome/load-form-chrome-rules';
import { MORE_SECTION_KEY, HumanizeEntityTitle, IsAlwaysMoreSection, IsDetailsSectionKey, DetailsCardEdges, ReplacedSectionChromeGroup, RailGroupSectionKeys, DefaultContributionChromeGroup, SectionDrawingAnyField } from '../chrome/form-chrome';
import type { FormChromeGroup, FormChromePanelSnapshot } from '../chrome/form-chrome';
import {
  BuildRelationshipBySectionKeyMap,
  MatchesMoreRailFilter,
  OrderMoreRailItems,
  OrganizeMoreRailItems,
  ResolveMoreRailItem,
  type MoreRailItem,
  type OrganizedMoreRail,
} from '../chrome/more-rail-items';
import {
  ClampRailWidth,
  FORM_CHROME_HIDE_EMPTY_DEFAULT,
  FORM_CHROME_RAIL_PINNED_DEFAULT,
  FORM_CHROME_RAIL_WIDTH_DEFAULT,
  FORM_CHROME_RAIL_WIDTH_MAX,
  FORM_CHROME_RAIL_WIDTH_MIN,
  ParseRailHideEmptySetting,
  ParseRailPinnedSetting,
  ParseRailWidthSetting,
  SerializeRailHideEmptySetting,
  SerializeRailPinnedSetting,
  SerializeRailWidthSetting,
  ShouldPersistChromeActiveGroup,
  UnsavedLeadGroupKey,
} from '../chrome/form-chrome-rail-pref';
import { ApplyClippedTitle } from '../chrome/clipped-title';
import { DETAILS_SECTION_KEY } from '../chrome/form-chrome';
import { CollectFormContributionRegistrations } from '../panel-slot/collect-form-contribution-registrations';
import { HiddenPanelKeys, PanelHideKey } from '../panel-slot/panel-hides';
import { FORM_PLACEMENT_PREVIEW } from '../panel-slot/placement-preview';
import type { FormPanelRegistrationMetadata } from '../panel-slot/base-form-panel';
import {
    RegistrationsForRecordState,
  ContributionDrawsInSection,
  ContributionHiddenSectionKeys,
  CreateRelatedEntitySectionKeyResolver,
  IsWildcardPlaceClaim,
  PlacedInSectionKey,
  ReplacedSectionKeys,
  ResolveContributionKey,
  ResolveFormContributionWinners,
  ResolveFormContributions,
  StripJoinFieldBrackets,
  type FormContributionRegistration,
  type ResolvedFormContributions,
} from '../panel-slot/form-contribution';
import type { FormPanelCompiledRow, FormPanelStockGridRow } from '../panel-manager/form-panel-inventory';
import type { FormPlacementRelated } from '../apply/form-placement';
import { IsFormSectionHidden } from '../types/entity-form-config';
import {
  ApplyFormCountResults,
  BuildFormCountPlan,
  FormCountPlanParams,
  ResolveEmptySectionBehavior,
  type FormCountContribution,
  type FormCountPhase,
  type FormCountPlan,
  type FormCountResults,
} from '../section-counts/form-section-counts';
import {
   FormRecordRefreshCoordinator,
  type FormFieldConflict,
  type FormVersionPreviewState,
  type FormVersionPreviewFieldDiff,
  type FormSingleFieldRestoreRequest,
} from '../form-record-refresh.coordinator';
import { FormFieldEditCoordinator } from '../form-field-edit.coordinator';
import type { DuplicateEntryCandidate } from '@memberjunction/graphql-dataprovider';
import { FormSectionIndicatorCoordinator } from '../section-indicators/form-section-indicator-coordinator.service';
import {
  DescribeSectionComments,
  DescribeSectionDirty,
  DescribeSectionErrors,
  DescribeSectionWarnings,
  SumSectionIndicators,
  TallyValidationErrors,
  type FormSectionIndicators,
} from '../section-indicators/form-section-indicators';

/**
 * Display shape for the variant picker. Kept minimal so the Generic
 * container doesn't pull in resolver types; the Explorer-level component
 * that owns the resolver shapes its rows into this.
 */
export interface VariantPickerItem {
    ID: string;
    Label: string;
    Scope: 'User' | 'Role' | 'Global';
    Status: 'Active' | 'Pending' | 'Inactive';
}

/**
 * Top-level container that composes the toolbar, content slots, and sticky behavior.
 *
 * **Two usage modes:**
 *
 * 1. **With FormComponent** (generated forms): Pass `[FormComponent]="this"` and the
 *    container derives all state from the BaseFormComponent instance. Save/Cancel/Edit
 *    are handled internally by calling FormComponent methods.
 *
 * 2. **Standalone**: Pass individual @Input properties and handle all @Output events.
 *
 * @example Generated form usage:
 * ```html
 * <mj-record-form-container [Record]="record" [FormComponent]="this"
 *   (Navigate)="OnFormNavigate($event)"
 *   (DeleteRequested)="OnDeleteRequested()"
 *   (FavoriteToggled)="OnFavoriteToggled()"
 *   (HistoryRequested)="OnHistoryRequested()"
 *   (ListManagementRequested)="OnListManagementRequested()">
 *
 *   <mj-collapsible-panel SectionKey="details" ...>
 *     <mj-form-field ...></mj-form-field>
 *   </mj-collapsible-panel>
 *
 *   <mj-collapsible-panel SectionKey="relatedOrders" Variant="related-entity" ...>
 *     <!-- related entity grid -->
 *   </mj-collapsible-panel>
 * </mj-record-form-container>
 * ```
 */
@Component({
  standalone: false,
  selector: 'mj-record-form-container',
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  templateUrl: './record-form-container.component.html',
  styleUrls: ['./record-form-container.component.css'],
  host: {
    '[attr.data-mj-form-entity]': 'EffectiveEntityInfo?.Name ?? null',
  },
  // FormSlotCoordinator + FormChromeCoordinator + FormRecordRefreshCoordinator +
  // FormSectionIndicatorCoordinator scoped per-container. `providers` (not
  // viewProviders) so projected related-entity grids and slot-mounted panels
  // can inject them.
  // FormFieldEditCoordinator likewise, so every mj-form-field in the form reports its edits.
  providers: [
    FormSlotCoordinator,
    FormChromeCoordinator,
    FormRecordRefreshCoordinator,
    FormSectionIndicatorCoordinator,
    FormFieldEditCoordinator,
    FormRecordCommentsCoordinatorService,
    FormRecordMetadataOverridesCoordinatorService,
  ],
})
export class MjRecordFormContainerComponent extends BaseAngularComponent implements AfterContentInit, DoCheck, OnDestroy  {
  private cdr = inject(ChangeDetectorRef);
  private ngZone = inject(NgZone);
  private injector = inject(Injector);
  private notificationService = inject(MJNotificationService);
  private chrome = inject(FormChromeCoordinator);
  private sectionIndicators = inject(FormSectionIndicatorCoordinator);
  private slots = inject(FormSlotCoordinator);
  public readonly CommentsCoordinator = inject(FormRecordCommentsCoordinatorService);
  public readonly MetadataOverridesCoordinator = inject(FormRecordMetadataOverridesCoordinatorService);
  public PendingDirectEditOverrides: DirtyOverriddenFieldItem[] = [];
  public DirectEditOverrideError: string | null = null;
  public IsResolvingDirectEditOverride = false;
  private registeredInterceptorForm: BaseFormComponent | null = null;
  private readonly beforeSaveInterceptor = (): boolean => this.interceptBeforeSave();
  private removeDirectEditEscapeListener: (() => void) | null = null;
  private panelAdmin = inject(FormPanelAdminService);
  private recordRefresh = inject(FormRecordRefreshCoordinator);
  private fieldEdits = inject(FormFieldEditCoordinator);
  private formStateService = inject(FormStateService);
  private host = inject(ElementRef<HTMLElement>);
  private readonly agentRegistration = RegisterAgentComponent(RecordFormAgent(this, () => this.agentFieldCaptions()));

  private agentFieldCaptions(): string[] {
    const entity = this.EffectiveEntityInfo;
    const user = this.ProviderToUse?.CurrentUser;
    if (!entity || !user) return [];
    return VisibleFieldCaptions(this.host.nativeElement, name => {
      const field = entity.Fields.find(f => f.Name === name);
      if (!field || !entity.IsFieldReadableByUser(name, user) || !this.EffectiveRecord.IsFieldReadableByActiveUser(name)) {
        return null;
      }
      return field.DisplayNameOrName;
    });
  }

  /** True once the user explicitly clicks a rail tab in this container session. */
  private userSelectedActiveGroup = false;
  /** Persisted active group restored from UserInfoEngine for saved records. */
  private persistedActiveGroupKey: string | null = null;
  /** The placement dialog's unsaved panel, when this form is the dialog's preview. */
  private placementPreview = inject(FORM_PLACEMENT_PREVIEW, { optional: true });
  private compositionRegistry = inject(FormCompositionRegistry);
  /** The last snapshot published, as JSON, and the form it was published on. */
  private lastComposition: { Form: BaseFormComponent; Json: string } | null = null;
  /** Set in ngOnDestroy, so a late async result schedules nothing and draws nothing. */
  private destroyed = false;
  private destroy$ = new Subject<void>();
  private panelNavReset$ = new Subject<void>();
  private chromeResolveTimer: ReturnType<typeof setTimeout> | null = null;
  /** Last values `ngDoCheck` resolved the rail for — see that method. */
  private lastRailEditMode = false;
  private lastRailShowEmptyFields = false;
  private lastRailSearchFilter = '';
  private chromeRules: FormChromeRule[] = [];
  private chromeRulesForEntityId: string | null = null;
  /** True once the chrome rules for the current entity have loaded (or there are none to load). */
  private chromeRulesLoaded = false;
  /** Fingerprint of the suppression state last pushed to the form, so it is pushed on change only. */
  private lastPushedSuppression: string | null = null;
  /** The form whose duplicate-check answers this container already re-renders on. */
  private duplicateNoticeWiredFor: BaseFormComponent | null = null;

  // ---- Cross-tab / remote live update state ----
  public RemoteUpdatePill: {
    Kind: 'refreshed' | 'stale-while-editing';
    Summary: string;
    ChangedFields: string[];
  } | null = null;
  private remoteUpdatePillTimer: ReturnType<typeof setTimeout> | null = null;
  private remoteRefreshInFlight = false;
  private lastLocalSaveAt = 0;
  private localSaveEpoch = 0;

  // ---- Internal State ----

  /** Reference to the record changes drawer (when visible) for triggering refresh after save */
  @ViewChild(RecordChangesComponent) private recordChangesDrawer?: RecordChangesComponent;

  /** Controls visibility of record changes drawer */
  ShowRecordChanges = false;

  /** Controls visibility of tags panel */
  ShowTagsPanel = false;

  /** Persisted tags panel width */
  TagsPanelWidth = 0;
  private static readonly TAGS_WIDTH_KEY = 'MJ_TagsPanel_Width';

  /** Number of tags on this record */
  TagCount = 0;

  /** Controls visibility of links slide-in drawer */
  ShowRecordLinks = false;

  /** Number of linked records on this record */
  LinkCount = 0;

  /** Structured summary of outgoing + incoming links for the AI agent context */
  LinksSummary: FormAgentLinksSummary | null = null;

  /** Controls visibility of anchored record comments slide-in drawer */
  ShowRecordComments = false;

  /** Persisted comments panel width */
  CommentsPanelWidth = 0;
  private static readonly COMMENTS_WIDTH_KEY = 'MJ_CommentsPanel_Width';

  /** Number of open anchored comment threads on this record */
  CommentCount = 0;

  /** Active historical version being previewed inline across form fields (Time-Travel Preview) */
  ActiveVersionPreview: FormVersionPreviewState | null = null;
  private activePreviewSourceChange: MJRecordChangeEntity | null = null;
  private liveRecordPreviewStash: Map<string, { value: unknown; oldValue: unknown }> | null = null;
  private pendingRemoteRefreshRecord: BaseEntity | null = null;
  private previewableChangesCache: MJRecordChangeEntity[] = [];

  /** Unique list of field diffs for the active version preview banner chips */
  PreviewChangedFieldChips: FormVersionPreviewFieldDiff[] = [];

  /** Number of active field conflicts during edit mode */
  ConflictCount = 0;

  /** Controls visibility of attachments slide panel */
  ShowAttachmentsPanel = false;

  /** Number of attachments linked to this record */
  AttachmentCount = 0;

  /** Number of tracked record change versions for this record */
  VersionCount = 0;

  // ---- Section counts (one batched round trip per saved record) ----
  /** What was requested for the current record; null until a saved record loads. */
  private countPlan: FormCountPlan | null = null;
  private countPhase: FormCountPhase = 'none';
  /** Bumped per request so a slow response for a previous record is ignored. */
  private countRequestToken = 0;
  /** Sections seen with rows this session — never hidden or moved when they empty out (no yank). */
  private stickySectionKeys = new Set<string>();
  /** Last resolved `whenEmpty` outcome, applied by chrome + DOM visibility. */
  private emptySectionBehavior = new Map<string, 'hide' | 'more'>();

  /** Controls visibility of list management dialog */
  ShowListManagement = false;

  /** Controls visibility of section manager drawer */
  ShowSectionManager = false;

  /** When true (default), hides known 0-count related-entity / collection sections across the entire left rail. */
  public HideEmptySections = FORM_CHROME_HIDE_EMPTY_DEFAULT;

  /** Fallback section search filter when FormComponent is absent or has no searchFilter property. */
  private fallbackSearchFilter = '';

  /**
   * Persisted per entity. Pinned (default) keeps the left rail open.
   * Unpinned auto-collapses after the user picks another section.
   */
  ChromeRailPinned = FORM_CHROME_RAIL_PINNED_DEFAULT;

  /** Session-only: the rail is showing its items. Follows pin on load. */
  private chromeRailExpanded = FORM_CHROME_RAIL_PINNED_DEFAULT;

  /** Expanded rail width in px. Persisted per entity. */
  ChromeRailWidthPx = FORM_CHROME_RAIL_WIDTH_DEFAULT;
  readonly RailWidthMin = FORM_CHROME_RAIL_WIDTH_MIN;
  readonly RailWidthMax = FORM_CHROME_RAIL_WIDTH_MAX;
  RailResizing = false;
  private railResizeStartX = 0;
  private railResizeStartWidth = FORM_CHROME_RAIL_WIDTH_DEFAULT;

  // ---- Primary Inputs ----

  /** The entity record being displayed/edited */
  @Input() Record!: BaseEntity;

  /**
   * Reference to the parent form component (e.g. BaseFormComponent subclass).
   * When provided, the container derives toolbar state from this reference and
   * handles Save/Cancel/Edit internally by calling its methods.
   */
  private formComponentInput: BaseFormComponent | null = null;
  @Input()
  public get FormComponent(): BaseFormComponent | null {
    return this.formComponentInput;
  }
  public set FormComponent(value: BaseFormComponent | null) {
    if (this.formComponentInput === value) {
      return;
    }
    this.formComponentInput = value;
    this.syncBeforeSaveInterceptor(value);
    // Before the form's grids and panels bind: they are later in its template than this
    // container, so the pending state reaches IsSectionExpanded before any of them asks.
    this.lastPushedSuppression = null;
    this.pushChromeSuppression();
    const hostedLink = (value as (BaseFormComponent & { CommentDeepLink?: RecordCommentDeepLink | null }) | null)?.CommentDeepLink ?? null;
    if (hostedLink) {
      this.CommentDeepLink = hostedLink;
    }
  }

  private _commentDeepLink: RecordCommentDeepLink | null = null;
  private _lastAppliedDeepLinkKey: string | null = null;
  /** Optional deep-link targeting a specific comment thread, message, suggestion, or anchor. */
  @Input()
  public set CommentDeepLink(value: RecordCommentDeepLink | null) {
    this._commentDeepLink = value ?? null;
    this.applyCommentDeepLinkIfReady(this._commentDeepLink);
  }
  public get CommentDeepLink(): RecordCommentDeepLink | null {
    return this._commentDeepLink;
  }

  @HostListener('mj-comment-deep-link', ['$event'])
  public OnForwardedCommentDeepLink(event: Event): void {
    const customEvent = event as CustomEvent<RecordCommentDeepLink | null>;
    this.CommentDeepLink = customEvent.detail ?? null;
  }

  private applyCommentDeepLinkIfReady(link: RecordCommentDeepLink | null): void {
    if (!link) {
      this._lastAppliedDeepLinkKey = null;
      return;
    }
    const key = `${link.ConversationID ?? ''}::${link.ConversationDetailID ?? ''}::${link.SuggestionID ?? ''}::${link.AnchorType ?? ''}::${link.AnchorKey ?? ''}`;
    if (key === this._lastAppliedDeepLinkKey) {
      return;
    }
    this._lastAppliedDeepLinkKey = key;
    this.ShowRecordComments = true;
    this.CommentsCoordinator.OpenAndFocusDeepLink(link);
    this.cdr.markForCheck();
  }

  // ---- Fallback Inputs (used when FormComponent is NOT provided) ----

  @Input() EntityInfo: EntityInfo | null = null;
  @Input() EditMode = false;
  @Input() UserCanEdit = false;
  @Input() UserCanDelete = false;
  @Input() IsFavorite = false;
  @Input() FavoriteInitDone = false;
  @Input() IsDirty = false;
  @Input() DirtyFieldNames: string[] = [];
  @Input() ListCount = 0;
  @Input() IsSaving = false;
  @Input() IsRefreshing = false;
  @Input() ToolbarConfig: FormToolbarConfig = DEFAULT_TOOLBAR_CONFIG;
  @Input() RegisteredToolbarItems: FormToolbarItemConfig[] = [];
  @Input() ToolbarItemOverrides: ReadonlyMap<string, Partial<FormToolbarItemConfig>> | null = null;
  private widthModeInput: FormWidthMode | null = null;
  @Input()
  set WidthMode(value: FormWidthMode) {
    this.widthModeInput = value;
  }
  get WidthMode(): FormWidthMode {
    return this.widthModeInput ?? 'centered';
  }

  /**
   * Variants available for this entity record. When more than one variant is
   * provided, a compact picker appears between the toolbar and the form body
   * letting the user switch which form is rendered. Empty / single-variant
   * lists hide the picker entirely.
   *
   * Each item is a plain object — we don't take a hard dep on the resolver's
   * row type from here (this is a Generic component; the Explorer-level
   * single-record component shapes the resolver row into this minimal form).
   */
  @Input() Variants: VariantPickerItem[] = [];

  /**
   * Override ID currently rendered. The picker highlights this entry. May be
   * null when the active form is a class-based @RegisterClass form (no
   * override is currently active) — in that case the picker still appears
   * with "Default form" as the leading row.
   */
  @Input() CurrentVariantID: string | null = null;

  // ---- Outputs ----

  /** Emitted for all navigation actions (the host app maps these to its routing) */
  @Output() Navigate = new EventEmitter<FormNavigationEvent>();

  /** Emitted when edit mode changes (only in standalone mode; FormComponent mode handled internally) */
  @Output() EditModeChange = new EventEmitter<boolean>();

  /** Emitted BEFORE save - can be cancelled by setting event.Cancel = true */
  @Output() BeforeSave = new EventEmitter<BeforeSaveEventArgs>();

  /** Emitted when save is requested (only in standalone mode) */
  @Output() SaveRequested = new EventEmitter<void>();

  /** Emitted BEFORE cancel - can be cancelled by setting event.Cancel = true */
  @Output() BeforeCancel = new EventEmitter<BeforeCancelEventArgs>();

  /** Emitted when cancel is requested (only in standalone mode) */
  @Output() CancelRequested = new EventEmitter<void>();

  /** Emitted BEFORE delete - can be cancelled by setting event.Cancel = true */
  @Output() BeforeDelete = new EventEmitter<BeforeDeleteEventArgs>();

  /** Emitted when delete is confirmed (host app handles actual deletion) */
  @Output() DeleteRequested = new EventEmitter<void>();

  /** Emitted BEFORE refresh - can be cancelled by setting event.Cancel = true */
  @Output() BeforeRefresh = new EventEmitter<BeforeRefreshEventArgs>();

  /** Emitted when refresh is requested (only in standalone mode) */
  @Output() RefreshRequested = new EventEmitter<void>();

  /** Emitted when favorite toggle is requested */
  @Output() FavoriteToggled = new EventEmitter<void>();

  /** Emitted BEFORE history view - can be cancelled by setting event.Cancel = true */
  @Output() BeforeHistoryView = new EventEmitter<BeforeHistoryViewEventArgs>();

  /** Emitted when history view is requested */
  @Output() HistoryRequested = new EventEmitter<void>();

  /** Emitted BEFORE list management - can be cancelled by setting event.Cancel = true */
  @Output() BeforeListManagement = new EventEmitter<BeforeListManagementEventArgs>();

  /** Emitted when list management is requested */
  @Output() ListManagementRequested = new EventEmitter<void>();

  /** Emitted when show-changes is requested */
  @Output() ShowChangesRequested = new EventEmitter<void>();

  /** Emitted when a custom toolbar button is clicked */
  @Output() CustomButtonClick = new EventEmitter<CustomToolbarButtonClickEventArgs>();

  /** Emitted when any toolbar item (standard or custom) is clicked */
  @Output() ToolbarItemClick = new EventEmitter<FormToolbarItemClickEventArgs>();

  /**
   * Emitted when the user chooses a different form variant from the picker.
   * Carries the selected variant's override ID, or null when the user picks
   * the "Default form" row. The host is responsible for persisting the choice
   * (via FormResolverService.SetSelectedVariant) and reloading the record so
   * the new form mounts.
   */
  @Output() VariantChange = new EventEmitter<string | null>();

  @Output() BeforeLayoutResolve = new EventEmitter<BeforeLayoutResolveEventArgs>();
  @Output() AfterLayoutResolved = new EventEmitter<AfterLayoutResolvedEventArgs>();
  @Output() BeforeSectionActivate = new EventEmitter<BeforeSectionActivateEventArgs>();
  @Output() AfterSectionActivated = new EventEmitter<AfterSectionActivatedEventArgs>();

  /** Emitted when the user clicks "Ask AI" in the form toolbar to open the AI overlay with record context */
  @Output() AskAIRequested = new EventEmitter<void>();

  // ---- Content Children ----

  @ContentChildren(MjCollapsiblePanelComponent, { descendants: true })
  Panels!: QueryList<MjCollapsiblePanelComponent>;

  // ---- FormComponent accessor ----

  /** Typed accessor for the form component reference */
  public get Fc(): BaseFormComponent | null {
    return this.FormComponent;
  }

  /** @deprecated Use {@link Fc}. */
  public get fc(): BaseFormComponent | null {
    return this.Fc;
  }

  // ---- Effective state (bridges FormComponent → toolbar inputs) ----

  get EffectiveRecord(): BaseEntity {
    return this.Fc?.record ?? this.Record;
  }

  get EffectiveEditMode(): boolean {
    return this.Fc?.EditMode ?? this.EditMode;
  }

  get EffectiveUserCanEdit(): boolean {
    return this.Fc?.UserCanEdit ?? this.UserCanEdit;
  }

  get EffectiveUserCanDelete(): boolean {
    return this.Fc?.UserCanDelete ?? this.UserCanDelete;
  }

  get EffectiveIsFavorite(): boolean {
    return this.Fc?.IsFavorite ?? this.IsFavorite;
  }

  get EffectiveFavoriteInitDone(): boolean {
    return this.Fc?.FavoriteInitDone ?? this.FavoriteInitDone;
  }

  get EffectiveEntityInfo(): EntityInfo | null {
    return (this.Fc?.EntityInfo as EntityInfo) ?? this.EntityInfo;
  }

  get EffectiveIsDirty(): boolean {
    if (this.Fc) {
      // OR'd with the form's own extra state: a section that owns an editor (a flow canvas, a
      // designer) holds edits no entity field reflects, and reporting the record clean would let
      // the navigate-away guard discard them without asking.
      return (
        (this.Fc.record?.Dirty ?? false) ||
        this.Fc.IsFoldedSubtypeDirty ||
        this.Fc.HasAdditionalUnsavedChanges
      );
    }
    return this.IsDirty;
  }

  get EffectiveDirtyFieldNames(): string[] {
    if (this.Fc?.record?.Fields) {
      const ownDirty = this.Fc.record.Fields.filter(f => f.Dirty).map(f => f.Name);
      const foldedDirty = this.Fc.FoldedSubtypeDirtyFieldNames;
      return foldedDirty.length > 0 ? [...ownDirty, ...foldedDirty] : ownDirty;
    }
    return this.DirtyFieldNames;
  }

  get EffectiveIsSaving(): boolean {
    return this.IsSaving;
  }

  get EffectiveIsRefreshing(): boolean {
    return this.Fc?.IsRefreshing ?? this.IsRefreshing;
  }

  get EffectiveWidthMode(): FormWidthMode {
    if (this.Fc?.getFormWidthMode) {
      return this.Fc.getFormWidthMode();
    }
    const entityName = this.EffectiveEntityInfo?.Name;
    if (entityName && this.formStateService.HasExplicitWidthMode(entityName)) {
      return this.formStateService.GetWidthMode(entityName);
    }
    return this.EffectiveEntityInfo?.ConfigurationObject?.UI?.Form?.DefaultWidthMode
      ?? this.Fc?.DefaultWidthMode
      ?? this.widthModeInput
      ?? 'centered';
  }

  get EffectiveFormContext(): FormContext | undefined {
    return this.Fc?.formContext;
  }

  /**
   * Whether the in-form toolbar renders at all. Driven by the form's
   * `Config.Toolbar`: an explicit `null` (the dialog/slide-in default) hides
   * the entire toolbar so the surrounding chrome can own Save/Cancel/title.
   * Any other value (undefined or a partial config) keeps the toolbar.
   */
  get EffectiveShowToolbar(): boolean {
    return ResolveFormShowToolbar(this.Fc?.Config);
  }

  /**
   * Effective toolbar config: the bound `ToolbarConfig` (or the default)
   * with the form's `Config.Toolbar` partial merged on top. This is the
   * no-regeneration bridge — generated templates never bind `[Config]`,
   * yet per-instance toolbar tweaks still take effect through `fc.Config`.
   */
  get EffectiveToolbarConfig(): FormToolbarConfig {
    return ResolveFormToolbarConfig(this.ToolbarConfig ?? DEFAULT_TOOLBAR_CONFIG, this.Fc?.Config);
  }

  get EffectiveRegisteredToolbarItems(): FormToolbarItemConfig[] {
    const registered = this.Fc?.RegisteredToolbarItems && this.Fc.RegisteredToolbarItems.length > 0
      ? this.Fc.RegisteredToolbarItems
      : this.RegisteredToolbarItems;
    const pluggable = this.pluggableToolbarItemConfigs(registered);
    const manage = this.managePanelsToolbarItem();
    return [
      ...pluggable,
      ...registered,
      ...(manage ? [manage] : []),
    ];
  }

  /** Memoised so the toolbar's identity check does not see a new object every pass. */
  private managePanelsItem: FormToolbarItemConfig | null = null;

  /**
   * The way back out of applying a panel.
   *
   * Offered only when the form carries a contribution someone could switch or remove.
   * Registering it as an overflow toolbar item rather than adding a button to the toolbar
   * keeps the toolbar's own list of actions unchanged, and a form that declares its own
   * items keeps them — this is appended, never substituted.
   */
  private managePanelsToolbarItem(): FormToolbarItemConfig | null {
    if (!this.HasManageablePanels) return null;
    if (!this.managePanelsItem) {
      this.managePanelsItem = {
        Key: 'manage-form-panels',
        Text: 'Manage this form',
        Description: 'Choose your form, hide panels you do not need, and manage the ones you added',
        Icon: 'fa-solid fa-layer-group',
        // Beside the section controls: this acts on the form's chrome, not on the record.
        Placement: 'right',
        Mode: 'both',
        Order: 80,
        OnClick: () => this.OnManagePanels(),
      };
    }
    return this.managePanelsItem;
  }

  get EffectiveToolbarItemOverrides(): ReadonlyMap<string, Partial<FormToolbarItemConfig>> | null {
    if (this.Fc?.ToolbarItemOverrides && this.Fc.ToolbarItemOverrides.size > 0) {
      return this.Fc.ToolbarItemOverrides;
    }
    return this.ToolbarItemOverrides;
  }

  get EffectiveSearchFilter(): string {
    if (this.Fc && typeof this.Fc.searchFilter === 'string') {
      return this.Fc.searchFilter;
    }
    return this.fallbackSearchFilter ?? '';
  }

  /** True when the unified section search filter has non-whitespace text. */
  get HasActiveSearchFilter(): boolean {
    return this.EffectiveSearchFilter.trim().length > 0;
  }

  get EffectiveShowEmptyFields(): boolean {
    return this.Fc?.showEmptyFields ?? false;
  }

  get EffectiveHasCustomSectionOrder(): boolean {
    if (this.Fc?.hasCustomSectionOrder) {
      return this.Fc.hasCustomSectionOrder();
    }
    return false;
  }

  // ---- Section counts ----

  get TotalSectionCount(): number {
    if (this.Fc?.getTotalSectionCount) {
      return this.Fc.getTotalSectionCount();
    }
    return this.Panels?.length ?? 0;
  }

  get VisibleSectionCount(): number {
    const filter = this.EffectiveSearchFilter.toLowerCase().trim();
    if (filter) {
      const fromPanels = this.allChromePanels().filter((p) => p.MatchesSearch(filter)).length;
      const fromRail = this.ChromeFirstClassGroups.length + this.ChromeMoreItems.length;
      return Math.max(fromPanels, fromRail);
    }
    if (this.Fc?.getVisibleSectionCount) {
      return this.Fc.getVisibleSectionCount();
    }
    return this.Panels?.filter((p) => p.IsVisible).length ?? 0;
  }

  /** True when the current section search matches nothing in this layout. */
  get SearchHasNoMatches(): boolean {
    const filter = this.EffectiveSearchFilter.toLowerCase().trim();
    if (!filter) return false;
    return this.ChromeFirstClassGroups.length === 0 && this.ChromeMoreItems.length === 0
      && this.allChromePanels().every((p) => !p.MatchesSearch(filter));
  }

  /** Left-nav rail stays up while searching even if zero items match so the user sees the filter chip & clear action. */
  get ShowChromeRail(): boolean {
    if (this.ChromeLayout !== 'left-nav') return false;
    return this.chrome.Spec.Groups.length > 1;
  }

  /**
   * SectionKeys of related-entity panels projected into the container
   * (CodeGen-baked or hand-written). View-children we mount as fill-ins are
   * not in this ContentChildren list.
   */
  get BakedRelatedSectionKeys(): string[] {
    if (!this.Panels) return [];
    return this.Panels
      .filter((panel) => panel.Variant === 'related-entity' && !!panel.SectionKey)
      .map((panel) => panel.SectionKey);
  }

  get EffectiveShowRelatedEntities(): boolean {
    if (this.Fc?.OwnsEntireFormBody) return false;
    return this.Fc?.Config?.ShowRelatedEntities !== false;
  }

  get ChromeLayout(): 'accordion' | 'left-nav' {
    return this.chrome.Spec.Layout;
  }

  get ChromeGroups(): FormChromeGroup[] {
    const firstClass = this.ChromeFirstClassGroups;
    const more = this.ChromeMoreFolder;
    return more ? [...firstClass, more] : firstClass;
  }

  get ChromeFirstClassGroups(): FormChromeGroup[] {
    const ordered = OrderChromeGroups(this.chrome.Spec.Groups, this.chromeRailOrder)
      .filter((group) => !group.IsMore);
    const filter = this.EffectiveSearchFilter.toLowerCase().trim();
    if (filter) {
      // Smart search-through-empty: search ALL sections including 0-count ones even when HideEmptySections is true.
      return ordered.filter((group) => this.groupMatchesSearch(group, filter));
    }
    if (!this.HideEmptySections) {
      return ordered;
    }
    const ctx = this.buildMoreItemContext();
    return ordered.filter((group) => !this.isHideableEmptyFirstClassGroup(group, ctx));
  }

  get ChromeMoreFolder(): FormChromeGroup | null {
    const rawMore = this.chrome.Spec.Groups.find((group) => group.IsMore) ?? null;
    if (!rawMore || rawMore.SectionKeys.length === 0) return null;
    if (this.ChromeMoreItems.length === 0) return null;
    return rawMore;
  }

  get ChromeMoreItems(): MoreRailItem[] {
    const rawMore = this.chrome.Spec.Groups.find((group) => group.IsMore) ?? null;
    if (!rawMore || rawMore.SectionKeys.length === 0) return [];
    const ctx = this.buildMoreItemContext();
    const resolved = rawMore.SectionKeys.map((key) => this.resolveMoreItem(key, ctx));
    const ordered = OrderMoreRailItems(resolved, {
      HasCustomOrder: this.EffectiveHasCustomSectionOrder,
      CustomSectionOrder: this.chromeRailOrder,
    });
    const filter = this.EffectiveSearchFilter.toLowerCase().trim();
    if (filter) {
      // Smart search-through-empty: search ALL More items including 0-count ones even when HideEmptySections is true.
      return ordered.filter((item) => this.moreItemMatchesSearch(item, filter));
    }
    if (!this.HideEmptySections) {
      return ordered;
    }
    const activeKey = this.ChromeActiveGroupKey;
    return ordered.filter((item) => !(item.IsKnownEmpty && !item.IsAlwaysMore && item.Key !== activeKey));
  }

  /** Organized More rail view-model for the expanded desktop tree. */
  get OrganizedMoreRail(): OrganizedMoreRail {
    return OrganizeMoreRailItems({
      Items: this.ChromeMoreItems,
      HasCustomOrder: this.EffectiveHasCustomSectionOrder,
      CustomSectionOrder: this.chromeRailOrder,
      InlineFilter: '',
      HideEmpty: false,
      ActiveGroupKey: this.ChromeActiveGroupKey,
    });
  }

  /**
   * Total count of hideable known-empty (0-count) sections across the entire left rail
   * (both top-level groups and More items), excluding active, always-more, and field panels.
   */
  public get TotalHideableEmptyCount(): number {
    if (this.ChromeLayout !== 'left-nav') return 0;
    const ctx = this.buildMoreItemContext();
    const activeKey = this.ChromeActiveGroupKey;
    let count = 0;
    for (const group of this.chrome.Spec.Groups) {
      if (group.IsMore) {
        for (const key of group.SectionKeys) {
          const item = this.resolveMoreItem(key, ctx);
          if (item.IsKnownEmpty && !item.IsAlwaysMore && item.Key !== activeKey) {
            count++;
          }
        }
      } else if (this.isHideableEmptyFirstClassGroup(group, ctx)) {
        count++;
      }
    }
    return count;
  }

  /** True when a top-level rail group is a known 0-count related-entity / collection section. */
  public IsFirstClassGroupKnownEmpty(group: FormChromeGroup): boolean {
    if (group.IsMore || group.Key === DETAILS_SECTION_KEY || IsAlwaysMoreSection(group.Key, group.Title)) {
      return false;
    }
    const rowCount = this.ChromeGroupRowCount(group);
    if (rowCount !== 0) return false;
    return this.isFirstClassGroupRelatedOrCollection(group, this.buildMoreItemContext());
  }

  /** Hover tooltip for a row in the phone section sheet. */
  public SheetRowTitle(group: FormChromeGroup): string {
    return 'Tooltip' in group && typeof group.Tooltip === 'string' && group.Tooltip
      ? group.Tooltip
      : group.Title;
  }

  /** True when a row in the phone section sheet is a known-empty More section. */
  public IsSheetRowEmpty(group: FormChromeGroup): boolean {
    return 'IsKnownEmpty' in group && group.IsKnownEmpty === true;
  }

  get ChromeActiveGroupKey(): string | null {
    return this.chrome.ActiveGroupKey;
  }

  get ChromeActiveGroup(): FormChromeGroup | null {
    const key = this.ChromeActiveGroupKey;
    if (!key) {
      return null;
    }
    return this.ChromeFirstClassGroups.find((group) => group.Key === key)
      ?? this.ChromeMoreItems.find((item) => item.Key === key)
      ?? this.chrome.Spec.Groups.find((group) => !group.IsMore && group.Key === key)
      ?? (this.chrome.Spec.MoreSectionKeys.includes(key) ? this.moreItemFromKey(key) : null);
  }

  get ChromeActiveTitle(): string {
    return this.ChromeActiveGroup?.Title || 'Sections';
  }

  /**
   * The phone picker's accessible name. An aria-label replaces the button's content for screen
   * readers, so the indicator spans inside it are never announced: the name carries the active
   * section's status itself, in the order the indicators appear (unsaved, then error or warning).
   */
  get SectionPickerLabel(): string {
    const parts = [this.ChromeActiveTitle];
    const group = this.ChromeActiveGroup;
    if (group) {
      const { DirtyCount: dirty, ErrorCount: errors, WarningCount: warnings } = this.ChromeGroupIndicators(group);
      if (dirty > 0) parts.push(`${dirty} unsaved ${dirty === 1 ? 'change' : 'changes'}`);
      if (errors > 0) parts.push(`${errors} ${errors === 1 ? 'error' : 'errors'}`);
      else if (warnings > 0) parts.push(`${warnings} ${warnings === 1 ? 'warning' : 'warnings'}`);
    }
    return 'Change section — ' + parts.join(', ');
  }

  get ChromeActiveIcon(): string {
    return this.ChromeActiveGroup?.Icon || 'fa-solid fa-list';
  }

  /**
   * True when the rail is the thin rotated strip. Search keeps the full
   * list visible so matches stay clickable.
   */
  get ChromeRailCollapsed(): boolean {
    if (!this.ShowChromeRail) {
      return false;
    }
    if (this.EffectiveSearchFilter.trim()) {
      return false;
    }
    return !this.chromeRailExpanded;
  }

  get IsChromeMoreActive(): boolean {
    return this.chrome.IsMoreActive;
  }

  get ChromeReorderAllowed(): boolean {
    return this.Fc?.formContext?.allowSectionReorder !== false;
  }

  get ShowMoreToggle(): boolean {
    return this.chrome.Spec.Layout === 'accordion' && this.ChromeMoreItems.length > 0;
  }

  get MoreExpanded(): boolean {
    return this.chrome.MoreExpanded;
  }

  /**
   * Visual expanded state of the More tree: honors the user's persisted `MoreExpanded`
   * preference and auto-expands whenever a non-empty search filter matches More items,
   * without mutating or overwriting `this.chrome.MoreExpanded`.
   */
  get EffectiveMoreExpanded(): boolean {
    return this.chrome.MoreExpanded || (this.HasActiveSearchFilter && this.ChromeMoreItems.length > 0);
  }

  get MorePreview(): string {
    return this.ChromeMoreItems.map((item) => item.Title).join(' · ');
  }

  get ExpandedSectionCount(): number {
    if (this.Fc?.getExpandedCount) {
      return this.Fc.getExpandedCount();
    }
    if (!this.Panels) return 0;
    return this.Panels.filter(p => p.Expanded && p.IsVisible).length;
  }

  // ---- IS-A Related Panel ----

  /** Whether the current record has IS-A related items to display in the side panel */
  get HasIsaRelatedItems(): boolean {
    const record = this.EffectiveRecord;
    if (!record?.EntityInfo) return false;

    const entityInfo = record.EntityInfo;

    // Child entity with overlapping parent — may have siblings
    if (entityInfo.IsChildType && entityInfo.ParentEntityInfo?.AllowMultipleSubtypes) {
      const parent = record.ISAParent;
      if (parent?.ISAChildren && parent.ISAChildren.length > 1) return true;
    }

    // Parent entity with children
    if (entityInfo.IsParentType) {
      if (entityInfo.AllowMultipleSubtypes && record.ISAChildren && record.ISAChildren.length > 0) return true;
      if (!entityInfo.AllowMultipleSubtypes && record.ISAChild) return true;
    }

    return false;
  }

  // ---- Section Manager ----

  /** Builds section info array for the section manager drawer with resolved display names and icons. */
  get SectionManagerItems(): SectionManagerItem[] {
    const snapshots = this.chromePanelSnapshots();
    const ctx = this.buildMoreItemContext();
    const seen = new Set<string>();
    const items: SectionManagerItem[] = [];

    for (const p of snapshots) {
      seen.add(p.SectionKey);
      const resolved = this.resolveMoreItem(p.SectionKey, ctx);
      items.push({
        SectionKey: p.SectionKey,
        SectionName: resolved.Title,
        Variant: (p.Variant || 'default') as SectionManagerItem['Variant'],
        Icon: resolved.Icon,
      });
    }

    for (const key of this.chrome.Spec.MoreSectionKeys) {
      if (seen.has(key)) continue;
      seen.add(key);
      const resolved = this.resolveMoreItem(key, ctx);
      items.push({
        SectionKey: key,
        SectionName: resolved.Title,
        Variant: resolved.IsAlwaysMore ? 'default' : 'related-entity',
        Icon: resolved.Icon,
      });
    }

    return items;
  }

  get SectionManagerMoreKeys(): string[] {
    return this.chrome.Spec.MoreSectionKeys;
  }

  get SectionManagerLockedMoreKeys(): string[] {
    return this.SectionManagerItems
      .filter((item) => IsAlwaysMoreSection(item.SectionKey, item.SectionName))
      .map((item) => item.SectionKey);
  }

  /** Current section order from the form component */
  get SectionManagerOrder(): string[] {
    if (this.Fc?.getSectionOrder) {
      return this.Fc.getSectionOrder();
    }
    return [];
  }

  /**
   * Rail display order. `getSectionOrder()` falls back to generated
   * `form.sections` — those keys match Details + baked related grids, not
   * slot-mounted leads — so using that fallback parked Overview after
   * Payments. Only a user-persisted custom order may override the resolver.
   */
  private get chromeRailOrder(): string[] {
    return this.EffectiveHasCustomSectionOrder ? this.SectionManagerOrder : [];
  }

  // ---- Lifecycle ----

  ngAfterContentInit(): void {
    // Load saved tags and comments panel widths
    const savedWidth = UserInfoEngine.Instance.GetSetting(MjRecordFormContainerComponent.TAGS_WIDTH_KEY);
    if (savedWidth) this.TagsPanelWidth = parseInt(savedWidth, 10) || 0;
    const savedCommentsWidth = UserInfoEngine.Instance.GetSetting(MjRecordFormContainerComponent.COMMENTS_WIDTH_KEY);
    if (savedCommentsWidth) this.CommentsPanelWidth = parseInt(savedCommentsWidth, 10) || 0;

    // Subscribe to panel Navigate events and relay them
    this.subscribeToPanelNavigateEvents();

    // Watch for panel changes to update counts and re-subscribe
    this.Panels.changes.pipe(takeUntil(this.destroy$)).subscribe(() => {
      this.subscribeToPanelNavigateEvents();
      this.scheduleChromeResolve();
      this.cdr.markForCheck();
    });

    // Slot remounts land after content init and are not ContentChildren —
    // rebuild the rail from the live DOM once they exist.
    this.slots.changes.pipe(takeUntil(this.destroy$)).subscribe(() => {
      this.scheduleChromeResolve();
    });

    // The placement dialog's preview re-mounts its panel in a slot without any of the
    // triggers above firing. On a railed form the panel shows only on the tab its key
    // belongs to, so the rail is worked out again or the panel belongs to none.
    this.placementPreview?.Changed$.pipe(takeUntil(this.destroy$)).subscribe(() => {
      this.scheduleChromeResolve();
    });

    // A section registering / leaving, or reporting an edit, changes what the rail
    // shows; the container is OnPush, so re-read on the next pass rather than on the
    // 200ms dirty poll below.
    this.sectionIndicators.Changes.pipe(takeUntil(this.destroy$)).subscribe(() => {
      this.cdr.markForCheck();
    });

    // A section that draws itself only once its data has loaded mounts inside a slot
    // after `slots.changes` fired, so none of the triggers above see it. The rail is
    // worked out from the sections on the page: file the newcomer (or drop the leaver).
    this.chrome.SectionsChanged.pipe(takeUntil(this.destroy$)).subscribe(() => {
      this.scheduleChromeResolve();
    });

    this.restoreChromePrefs();
    const stateEntityName = this.EffectiveEntityInfo?.Name;
    if (stateEntityName) {
      this.formStateService.Provider = this.ProviderToUse;
      this.formStateService.GetState$(stateEntityName)
        .pipe(takeUntil(this.destroy$))
        .subscribe(() => this.cdr.markForCheck());
    }
    this.scheduleChromeResolve();
    this.stopWatchingPhoneViewport = WatchPhoneViewport(() => {
      this.SectionSheetOpen = false;
      this.cdr.markForCheck();
    });

    // Watch for changes to record dirty state
    this.watchRecordChanges();

    this.wireDuplicateEntryCheck();
    this.wireRemoteRecordInvalidation();
    this.recordRefresh.ConflictsChanged$.pipe(takeUntil(this.destroy$)).subscribe((conflicts) => {
      this.ConflictCount = conflicts.size;
      this.cdr.markForCheck();
    });
    this.recordRefresh.VersionPreviewChanged$.pipe(takeUntil(this.destroy$)).subscribe((preview) => {
      this.ActiveVersionPreview = preview;
      this.cdr.markForCheck();
    });
    this.recordRefresh.SingleFieldRestoreRequested$.pipe(takeUntil(this.destroy$)).subscribe((req) => {
      void this.onSingleFieldRestoreRequested(req);
    });
    this.CommentsCoordinator.BindRefreshCoordinator(this.recordRefresh);
    this.CommentsCoordinator.Changed$.pipe(takeUntil(this.destroy$)).subscribe(() => {
      this.ShowRecordComments = this.CommentsCoordinator.IsDrawerOpen;
      this.CommentCount = this.CommentsCoordinator.Rollup.TotalOpenCount;
      this.cdr.markForCheck();
    });
    this.CommentsCoordinator.NavigateToAnchor$.pipe(takeUntil(this.destroy$)).subscribe((req) => {
      this.OnNavigateToCommentAnchor(req);
    });
    if (this.host?.nativeElement) {
      const container = this;
      RegisterFormAnchorContainer(this.host.nativeElement, {
        get EntityName(): string | null {
          return container.EffectiveEntityInfo?.Name ?? null;
        },
        NavigateToTourAnchor: (req) => container.NavigateToTourAnchor(req),
      });
    }
  }

  /**
   * Edit mode and Show Empty Fields both flip `mj-panel-empty` on a panel whose
   * fields are all blank (see `MjFormFieldComponent.ShouldHideField`), and
   * `domPanelSnapshots()` drops those panels from the rail. The panel itself
   * recomputes live, but the rail is only resolved on structural changes — so
   * without this the nav entry never comes back on switching to edit.
   *
   * Watched here rather than in `OnEditModeChange` because the toolbar is not
   * the only writer: `SaveRecord()` and `CancelEdit()` call `EndEditMode()` on
   * the form component directly, bypassing that handler entirely.
   */
  ngDoCheck(): void {
    this.watchRecordSavedState();
    const editMode = this.EffectiveEditMode;
    const showEmptyFields = this.EffectiveShowEmptyFields;
    // The section filter hides panels through their own host class, which is
    // applied during change detection — after OnFilterChange's synchronous
    // re-apply. Watching it here re-runs the chrome pass (setTimeout 0) once
    // those classes are current, so the Details card edges skip hidden panels.
    const searchFilter = this.EffectiveSearchFilter;
    const currentDirty = this.EffectiveIsDirty;
    if (currentDirty !== this.lastWatchedDirty) {
      this.lastWatchedDirty = currentDirty;
      this.cdr.markForCheck();
    }
    if (
      editMode === this.lastRailEditMode
      && showEmptyFields === this.lastRailShowEmptyFields
      && searchFilter === this.lastRailSearchFilter
    ) return;
    this.lastRailEditMode = editMode;
    this.lastRailShowEmptyFields = showEmptyFields;
    this.lastRailSearchFilter = searchFilter;
    this.scheduleChromeResolve();
  }

  /** Last seen `IsSaved` of the record, or null before the first check. */
  private lastRecordIsSaved: boolean | null = null;

  /**
   * Contributions can apply to one record state only (`visibleWhen`), so the first save changes
   * which ones the rail lists and the slots mount. Re-resolve the rail and remount the slots when
   * the record's saved state flips (or a different record arrives in another state).
   */
  private watchRecordSavedState(): void {
    const isSaved = !!this.EffectiveRecord?.IsSaved;
    if (this.lastRecordIsSaved == null) {
      this.lastRecordIsSaved = isSaved;
      return;
    }
    if (isSaved === this.lastRecordIsSaved) return;
    this.lastRecordIsSaved = isSaved;
    this.scheduleChromeResolve();
    this.slots.NotifyPanelsChanged();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    if (this.host?.nativeElement) {
      UnregisterFormAnchorContainer(this.host.nativeElement);
    }
    this.syncBeforeSaveInterceptor(null);
    this.detachDirectEditEscapeListener();
    this.stopWatchingPhoneViewport?.();
    this.stopWatchingPhoneViewport = null;
    this.destroyToolbarActions();
    // A count or chrome-rule result still in flight then matches nothing and is dropped.
    this.countRequestToken++;
    this.chromeRulesForEntityId = null;
    this.compositionRegistry.Remove(this);
    if (this.chromeResolveTimer) {
      clearTimeout(this.chromeResolveTimer);
      this.chromeResolveTimer = null;
    }
    if (this.remoteUpdatePillTimer) {
      clearTimeout(this.remoteUpdatePillTimer);
      this.remoteUpdatePillTimer = null;
    }
    this.panelNavReset$.next();
    this.panelNavReset$.complete();
    this.destroy$.next();
    this.destroy$.complete();
  }

  public OnMoreFolderToggle(): void {
    this.chrome.ToggleMoreFolder();
    this.persistChromePrefs();
    this.cdr.detectChanges();
  }

  public OnToggleHideEmptySections(event?: Event): void {
    event?.stopPropagation();
    this.HideEmptySections = !this.HideEmptySections;
    this.persistChromePrefs();
    this.cdr.markForCheck();
  }

  public OnHideEmptySectionsChange(hide: boolean): void {
    if (this.HideEmptySections === hide) return;
    this.HideEmptySections = hide;
    this.persistChromePrefs();
    this.cdr.markForCheck();
  }

  /**
   * Accessible label and hover tooltip for the rail-header Hide/Show empty
   * sections eye icon toggle.
   */
  public HideEmptyToggleLabel(emptyCount: number): string {
    const verb = this.HideEmptySections ? 'Show' : 'Hide';
    const noun = emptyCount === 1 ? 'section' : 'sections';
    return `${verb} ${emptyCount} empty ${noun}`;
  }

  /**
   * Resets all per-entity form chrome and layout preferences back to defaults
   * and persists the reset values via UserInfoEngine.
   */
  public OnResetViewToDefaults(): void {
    this.ChromeRailWidthPx = FORM_CHROME_RAIL_WIDTH_DEFAULT;
    this.ChromeRailPinned = FORM_CHROME_RAIL_PINNED_DEFAULT;
    this.chromeRailExpanded = FORM_CHROME_RAIL_PINNED_DEFAULT;
    this.chrome.MoreExpanded = false;
    this.HideEmptySections = FORM_CHROME_HIDE_EMPTY_DEFAULT;
    this.fallbackSearchFilter = '';
    if (this.Fc) {
      this.Fc.searchFilter = '';
      this.Fc.onFilterChange?.('');
    }
    this.OnResetSectionOrder();
    this.OnWidthModeChange('centered');
    this.persistChromePrefs();
    this.ensureActiveGroupVisible();
    this.applyChromeVisibility();
    this.cdr.markForCheck();
  }

  // ---- Section indicators on the rail ----

  /**
   * Unsaved-edit / invalid-field / warning counts for a rail group — summed over the
   * section keys it fronts, since one group (notably `Details`) fronts many panels.
   * Read live from each panel through {@link FormSectionIndicatorCoordinator}, so the
   * rail can never disagree with the fields' own dot and underline.
   */
  public ChromeGroupIndicators(group: FormChromeGroup): FormSectionIndicators {
    return this.sectionIndicators.IndicatorsForKeys(group.SectionKeys);
  }

  /**
   * Whole-form totals — what the COLLAPSED rail spine shows, since no individual
   * rail item is visible there. The expanded rail shows the same unrouted failures
   * on their own row (see the template), so neither state hides a refused save. Summed over the RAIL GROUPS (first-class + More), not
   * over every registered panel: a panel the chrome dropped from the rail (System
   * Metadata in left-nav, a claimed baked grid) is not something the user can reach
   * from the rail, so the spine must add up to exactly what the expanded rail shows.
   * Includes form-level validation failures no section claims, so a rejected save
   * never leaves the user with a clean-looking rail.
   */
  public get FormIndicators(): FormSectionIndicators {
    return SumSectionIndicators(
      ...this.ChromeGroups.map((group) => this.ChromeGroupIndicators(group)),
      TallyValidationErrors(this.unroutedValidationErrors()),
    );
  }

  /** Failures no registered section claims — kept visible on the spine total. */
  public get UnroutedValidationErrorCount(): number {
    return TallyValidationErrors(this.unroutedValidationErrors()).ErrorCount;
  }

  private unroutedValidationErrors(): ValidationErrorInfo[] {
    const ctx = this.Fc?.formContext;
    if (!ctx?.showValidation || !ctx.validationErrors?.length) return [];
    // Only a section with a rail item may claim: a registered section the chrome dropped
    // (hidden by config, in no group) has no badge anywhere, so its failures must stay
    // in the whole-form total rather than disappear.
    const reachable = new Set(this.ChromeGroups.flatMap((group) => group.SectionKeys));
    return this.sectionIndicators.UnroutedValidationErrors(ctx.validationErrors, reachable);
  }

  /**
   * One sentence for the persistent polite live region. The badges themselves are
   * plain indicators (`role="img"`): they are inserted together with their text, which
   * screen readers announce unreliably, and one edit can add three at once. A single
   * region that exists from the start and changes its text announces once, reliably.
   */
  public get FormIndicatorsAnnouncement(): string {
    const totals = this.FormIndicators;
    const parts: string[] = [];
    if (totals.ErrorCount > 0) parts.push(DescribeSectionErrors(totals.ErrorCount, 'this record'));
    else if (totals.WarningCount > 0) parts.push(DescribeSectionWarnings(totals.WarningCount, 'this record'));
    if (totals.DirtyCount > 0) parts.push(DescribeSectionDirty(totals.DirtyCount, 'this record'));
    return parts.join('. ');
  }

  public RailDirtyTitle(count: number, where: string): string {
    return DescribeSectionDirty(count, where);
  }

  public RailErrorTitle(count: number, where: string): string {
    return DescribeSectionErrors(count, where);
  }

  /** Tooltip / screen-reader text for the rail row that holds failures no section owns. */
  public RailUnroutedErrorTitle(count: number): string {
    if (count <= 0) return '';
    return count === 1
      ? '1 problem is not in any section shown here'
      : `${count} problems are not in any section shown here`;
  }

  public RailWarningTitle(count: number, where: string): string {
    return DescribeSectionWarnings(count, where);
  }

  public RailCommentTitle(count: number, where: string): string {
    return DescribeSectionComments(count, where);
  }

  /** Sum of the row counts of every section in More (shown on the collapsed folder). */
  public get ChromeMoreRowCount(): number | undefined {
    const keys = this.chrome.Spec.MoreSectionKeys;
    if (keys.length === 0) return undefined;
    return this.ChromeGroupRowCount({ Key: MORE_SECTION_KEY, Title: 'More', Icon: '', SectionKeys: keys, IsMore: true });
  }

  public ChromeGroupRowCount(group: FormChromeGroup): number | undefined {
    if (!this.Fc?.GetSectionRowCount) return undefined;
    let total = 0;
    let any = false;
    for (const key of group.SectionKeys) {
      const count = this.Fc.GetSectionRowCount(key);
      if (count !== undefined) {
        total += count;
        any = true;
      }
    }
    return any ? total : undefined;
  }

  public OnChromeGroupActivate(groupKey: string): void {
    const before = new BeforeSectionActivateEventArgs(groupKey);
    this.BeforeSectionActivate.emit(before);
    if (before.Cancel) return;
    this.userSelectedActiveGroup = true;
    const previous = this.chrome.ActiveGroupKey;
    this.chrome.SetActiveGroup(groupKey);
    this.expandActiveGroupSections(groupKey);
    this.applyChromeVisibility();
    if (!this.ChromeRailPinned && previous !== groupKey && !this.isMobileRailViewport()) {
      this.chromeRailExpanded = false;
    }
    this.persistChromePrefs();
    this.AfterSectionActivated.emit(new AfterSectionActivatedEventArgs(groupKey));
    this.cdr.detectChanges();
  }

  private isMobileRailViewport(): boolean {
    return IsPhoneViewport();
  }

  /** Template-facing: on a phone, the rail renders the single section picker and bottom sheet. */
  public get IsPhoneRail(): boolean {
    return this.isMobileRailViewport();
  }

  // ---- Phone Section sheet ----

  /** Whether the phone's Sections bottom sheet (first-class + More sections) is open. */
  public SectionSheetOpen = false;

  private stopWatchingPhoneViewport: (() => void) | null = null;

  public OpenSectionSheet(): void {
    this.SectionSheetOpen = true;
    this.cdr.detectChanges();
  }

  /**
   * The sheet opened or closed from its own controls (scrim, Escape). Closing clears the sheet's
   * search the same way picking a row does: it was a way to find a row, not a standing filter.
   */
  public OnSectionSheetVisibleChange(visible: boolean): void {
    this.SectionSheetOpen = visible;
    if (!visible && this.EffectiveSearchFilter.trim()) this.OnFilterChange('');
    this.cdr.markForCheck();
  }

  /**
   * A row in the phone's Sections sheet was tapped: go there and put the sheet away. The sheet's
   * search was a way to find the row, not a standing filter, so it is cleared too.
   */
  public OnSectionSheetSelect(groupKey: string): void {
    this.SectionSheetOpen = false;
    if (this.EffectiveSearchFilter.trim()) this.OnFilterChange('');
    this.OnChromeGroupActivate(groupKey);
  }

  public OnSectionSheetSearch(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    this.OnFilterChange(input?.value ?? '');
  }

  public OnChromeRailExpand(): void {
    this.chromeRailExpanded = true;
    this.cdr.detectChanges();
  }

  public OnChromeRailCollapse(): void {
    this.chromeRailExpanded = false;
    this.cdr.detectChanges();
  }

  public OnChromeRailPinToggle(): void {
    this.ChromeRailPinned = !this.ChromeRailPinned;
    if (this.ChromeRailPinned) {
      this.chromeRailExpanded = true;
    }
    this.persistChromePrefs();
    this.cdr.detectChanges();
  }

  public OnRailResizeStart(event: PointerEvent): void {
    if (this.ChromeRailCollapsed) return;
    event.preventDefault();
    event.stopPropagation();
    this.RailResizing = true;
    this.railResizeStartX = event.clientX;
    this.railResizeStartWidth = this.ChromeRailWidthPx;
    (event.target as HTMLElement).setPointerCapture(event.pointerId);
  }

  public OnRailResizeMove(event: PointerEvent): void {
    if (!this.RailResizing) return;
    const delta = event.clientX - this.railResizeStartX;
    const signed = this.ChromeLayout === 'left-nav' ? delta : -delta;
    this.ChromeRailWidthPx = ClampRailWidth(this.railResizeStartWidth + signed);
    this.cdr.markForCheck();
  }

  public OnRailResizeEnd(): void {
    if (!this.RailResizing) return;
    this.RailResizing = false;
    this.persistChromePrefs();
    this.cdr.detectChanges();
  }

  public OnRailLabelHover(event: MouseEvent, text: string): void {
    ApplyClippedTitle(event.currentTarget as HTMLElement, text);
  }

  public RailDragOverKey: string | null = null;

  public OnRailDragStart(event: DragEvent, groupKey: string): void {
    if (!this.ChromeReorderAllowed) return;
    event.stopPropagation();
    event.dataTransfer?.setData('text/plain', groupKey);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  }

  public OnRailDragEnd(): void {
    this.RailDragOverKey = null;
    this.cdr.markForCheck();
  }

  public OnRailDragOver(event: DragEvent, groupKey: string): void {
    if (!this.ChromeReorderAllowed) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    if (this.RailDragOverKey !== groupKey) {
      this.RailDragOverKey = groupKey;
      this.cdr.markForCheck();
    }
  }

  public OnRailDragLeave(_event: DragEvent, groupKey: string): void {
    if (this.RailDragOverKey === groupKey) {
      this.RailDragOverKey = null;
      this.cdr.markForCheck();
    }
  }

  public OnRailDrop(event: DragEvent, targetKey: string): void {
    if (!this.ChromeReorderAllowed) return;
    event.preventDefault();
    this.RailDragOverKey = null;
    const draggedKey = event.dataTransfer?.getData('text/plain');
    if (!draggedKey || draggedKey === targetKey) return;
    const groups = this.ChromeGroups;
    const moreItems = this.ChromeMoreItems;
    const draggedMore = moreItems.find((item) => item.Key === draggedKey);
    const targetMore = moreItems.find((item) => item.Key === targetKey);
    const dragged = draggedMore ?? groups.find((g) => g.Key === draggedKey);
    const target = targetMore ?? groups.find((g) => g.Key === targetKey);
    if (!dragged || !target) return;
    if (!draggedMore && (dragged.IsMore || target.IsMore)) return;
    if (!!draggedMore !== !!targetMore) return;
    const defaultKeys = [
      ...groups.filter((g) => !g.IsMore).flatMap((g) => g.SectionKeys),
      ...moreItems.flatMap((g) => g.SectionKeys),
    ];
    const current = OverlayChromeSectionOrder(
      defaultKeys,
      this.EffectiveHasCustomSectionOrder ? this.SectionManagerOrder : [],
    );
    const next = MoveChromeGroupInSectionOrder(current, dragged, target);
    if (this.Fc?.setSectionOrder) {
      this.Fc.setSectionOrder(next);
      this.cdr.detectChanges();
    }
  }

  public OnMoreToggle(): void {
    const next = !this.chrome.MoreExpanded;
    const before = new BeforeSectionActivateEventArgs(MORE_SECTION_KEY);
    this.BeforeSectionActivate.emit(before);
    if (before.Cancel) return;
    this.chrome.ToggleMore(next);
    this.applyChromeVisibility();
    this.persistChromePrefs();
    this.AfterSectionActivated.emit(new AfterSectionActivatedEventArgs(MORE_SECTION_KEY));
    this.cdr.detectChanges();
  }

  private scheduleChromeResolve(): void {
    if (this.destroyed) return;
    if (this.chromeResolveTimer) {
      clearTimeout(this.chromeResolveTimer);
    }
    this.chromeResolveTimer = setTimeout(() => {
      this.chromeResolveTimer = null;
      this.resolveChrome();
      this.applyChromeVisibility();
      this.showPreviewedPanelTab();
      this.cdr.markForCheck();
    }, 0);
  }

  /**
   * On the placement dialog's preview, show the tab where the previewed panel can be seen.
   *
   * The preview is read-only and exists to show that panel, so the tab it opens on — the user's
   * saved tab for the real form — is the wrong one whenever the panel lives elsewhere. Which tab
   * holds what is this container's own decision, so it is answered here rather than guessed at
   * from outside. A More child is its own rail item, so it is shown by its key.
   */
  private showPreviewedPanelTab(): void {
    if (!this.placementPreview?.Registration || this.chrome.Spec.Layout !== 'left-nav') return;
    const groups = this.chrome.Spec.Groups;
    const key = this.previewedPanelSectionKey();
    const group = key ? groups.find((g) => g.Key === key || g.SectionKeys.includes(key)) : undefined;
    const target = group
      ? (group.IsMore ? key! : group.Key)
      : (groups.find((g) => g.Key === DETAILS_SECTION_KEY) ?? groups.find((g) => !g.IsMore))?.Key;
    if (target && target !== this.chrome.ActiveGroupKey) this.OnChromeGroupActivate(target);
  }

  /**
   * The section whose tab shows the previewed panel.
   *
   * A panel that stands in for fields draws inside the section holding them. A panel draws as
   * its own section. A bare strip draws no section, so the one it replaces is where its effect
   * shows; with nothing replaced it sits above every tab and there is no section to name.
   */
  private previewedPanelSectionKey(): string | null {
    const reg = this.placementPreview?.Registration;
    if (!reg) return null;
    const mark = (this.host.nativeElement as HTMLElement).querySelector('[data-placement-preview]');
    const inSection = mark?.parentElement?.closest('mj-collapsible-panel[data-section-key]');
    if (inSection) return inSection.getAttribute('data-section-key');
    const bare = (reg.Presentation ?? reg.Metadata.presentation) === 'bare';
    // A bare strip that replaces blocks is a member of their tab under its own key; one that
    // replaces nothing sits above every tab and names no section.
    if (!bare || ReplacedSectionKeys(reg.Metadata).length > 0) return reg.Metadata.contributionKey ?? null;
    return null;
  }

  private loadChromeRulesIfNeeded(): void {
    const entityId = this.EffectiveEntityInfo?.ID ?? null;
    if (!entityId) {
      // No entity ID, no rules to load: nothing is suppressed, and nothing waits on rules.
      this.chromeRulesLoaded = true;
      return;
    }
    if (this.chromeRulesForEntityId === entityId) return;
    this.chromeRulesForEntityId = entityId;
    // A different entity: its rules are unknown until they load, so lazy sections wait again.
    this.chromeRulesLoaded = false;
    this.chrome.ResetSuppression();
    this.pushChromeSuppression();
    void this.loadChromeRules(entityId);
  }

  private async loadChromeRules(entityId: string): Promise<void> {
    let rules: FormChromeRule[] = [];
    try {
      rules = await LoadFormChromeRules(entityId, this.ProviderToUse);
    } catch (e) {
      // A failed read must not hold lazily loaded sections closed for the life of the form.
      LogError(`Form chrome rules failed to load for entity ${entityId}: ${e instanceof Error ? e.message : String(e)}`);
    }
    // Also false once the container is destroyed (ngOnDestroy clears the id).
    if (this.chromeRulesForEntityId !== entityId) return;
    this.chromeRules = rules;
    this.chromeRulesLoaded = true;
    this.scheduleChromeResolve();
  }

  /**
   * Hands the chrome suppression state to the form, whose `IsSectionExpanded` is what every lazy
   * loader asks. The coordinator is provided by this container, so the form (its parent) cannot
   * inject it and is told instead. Pushed only when the state changes.
   */
  private pushChromeSuppression(): void {
    const form = this.formComponentInput;
    if (!form) return;
    const state = this.chrome.Suppression;
    const fingerprint = `${state.RulesResolved ? 1 : 0}|${[...state.SuppressedSectionKeys].sort().join('\0')}`;
    if (fingerprint === this.lastPushedSuppression) return;
    this.lastPushedSuppression = fingerprint;
    form.SetChromeSuppression?.(state);
  }

  private resolveChrome(): void {
    const entity = this.EffectiveEntityInfo;
    if (!entity) return;
    this.loadChromeRulesIfNeeded();

    // Read once for this resolve; every step below uses the same hidden sections and panels.
    const hidden = this.contributionHiddenSectionKeys();
    const panels = this.chromePanelSnapshots(hidden);
    const result = ResolveFormChrome({
      Entity: entity,
      Panels: panels,
      RelatedSchemaByEntityId: this.buildRelatedSchemaMap(entity),
      InboundRelationshipCountByEntityId: this.buildInboundRelationshipCounts(),
      HiddenSectionKeys: [...hidden],
      ContributionSectionKeys: this.contributionSectionKeys(),
      ContributionChromeGroupByKey: this.contributionChromeGroupByKey(panels),
      ContributionInclusionByKey: this.contributionInclusionByKey(),
      ContributionSortKeyByKey: this.contributionSortKeyByKey(),
      ChromeRules: this.chromeRules,
      IncludeUnbakedRelated: this.EffectiveShowRelatedEntities,
      EmptySectionBehavior: this.refreshEmptySectionBehavior(),
      Membership: {
        moreSectionKeys: this.Fc?.getMoreSectionKeys?.() ?? [],
        firstClassSectionKeys: this.Fc?.getFirstClassSectionKeys?.() ?? [],
      },
    });

    // Suppression is about data, not layout, so it is applied even when a handler cancels the
    // layout below. Set before Apply so panels re-reading on Changes see it.
    if (this.chromeRulesLoaded) {
      this.chrome.SetSuppressed(result.SuppressedSectionKeys);
      this.pushChromeSuppression();
    }

    const reordered = this.applyPopulatedFirst(result.Spec);

    const before = new BeforeLayoutResolveEventArgs(result.Spec.Layout);
    this.BeforeLayoutResolve.emit(before);
    if (before.Cancel) return;

    this.chrome.Apply(result.Spec, { Reordered: reordered });
    this.ensureActiveGroupVisible();
    if (this.chrome.ActiveGroupKey) {
      this.expandActiveGroupSections(this.chrome.ActiveGroupKey);
    }
    this.AfterLayoutResolved.emit(new AfterLayoutResolvedEventArgs(result.Spec.Layout));

    if (this.Fc) this.Fc.ChromeLayout = result.Spec.Layout;
    this.warnUnmatchedReplaceKeys();
    this.warnUnmatchedFieldClaims();
    this.publishCompositionSnapshot(result.Spec, panels);
  }

  /**
   * The populated-first decision for the record on the form: which related groups were empty
   * when every count first became known. Kept per record so the rail is reordered once and does
   * not move again as counts change (a row added, a refresh).
   */
  private relatedOrderLatch: { RecordKey: string; EmptyGroupKeys: ReadonlySet<string> } | null = null;

  /**
   * Populated-first related sections, for a form that opts in
   * ({@link BaseFormComponent.PopulatedRelatedSectionsFirst}) on a left-nav layout. Waits until
   * the counts have loaded, then gathers the empty related groups into one "No records" group
   * after the populated ones. The group the user is on stays where it is.
   *
   * @returns true only on the resolve that first applies the reorder, so the coordinator does
   * not restore the previous order over it.
   */
  private applyPopulatedFirst(spec: FormChromeSpec): boolean {
    const record = this.EffectiveRecord;
    if (!this.Fc?.PopulatedRelatedSectionsFirst || spec.Layout !== 'left-nav' || !record?.IsSaved) {
      this.relatedOrderLatch = null;
      return false;
    }
    const recordKey = `${record.EntityInfo?.Name ?? ''}|${record.PrimaryKey.ToURLSegment()}`;
    const latch = this.relatedOrderLatch;
    if (latch && latch.RecordKey === recordKey) {
      GatherEmptyRelatedGroups(spec, latch.EmptyGroupKeys);
      return false;
    }
    if (this.countPhase !== 'loaded') return false;
    const keep = new Set(this.chrome.ActiveGroupKey ? [this.chrome.ActiveGroupKey] : []);
    const empty = new Set(EmptyRelatedGroupKeys(spec, (key) => this.Fc?.PeekSectionRowCount(key), keep));
    this.relatedOrderLatch = { RecordKey: recordKey, EmptyGroupKeys: empty };
    GatherEmptyRelatedGroups(spec, empty);
    return empty.size > 0;
  }

  private warnedReplaceKeys = new Set<string>();
  private warnedFieldClaims = new Set<string>();

  /**
   * Contributions that may act on this form. Empty when the form suppresses them — a
   * full custom entity form owns its body, so nothing may mount on it, claim one of its
   * sections, or hide a related grid it would otherwise show.
   */
  private formContributionRegistrations(): FormContributionRegistration[] {
    if (this.Fc?.OwnsEntireFormBody) return [];
    // A contribution whose `visibleWhen` does not match the record's state gets no rail item.
    return RegistrationsForRecordState(
      CollectFormContributionRegistrations(this.EffectiveEntityInfo, this.ProviderToUse, { Preview: this.placementPreview }),
      this.EffectiveRecord?.IsSaved,
    );
  }

  /**
   * This form's contributions after the one collapse every renderer shares: the winner per key,
   * and the winners the rail files. The rail, the counts, the chrome groups and the warnings all
   * read this value, so they agree with the slots about which panel holds a key.
   */
  private resolvedContributions(): ResolvedFormContributions {
    const entityName = this.EffectiveEntityInfo?.Name;
    return entityName
      ? ResolveFormContributionWinners(entityName, this.formContributionRegistrations())
      : NO_RESOLVED_CONTRIBUTIONS;
  }

  /**
   * A section a winner stands in for that this form does not draw hides nothing, and the
   * contribution mounts beside the section it meant to replace. Section keys are not a
   * closed set (custom forms invent their own), so this is validated and reported rather
   * than restricted. A rail tab's key is a tab claim, and matches when the tab has sections.
   * Wildcard panels are skipped: they act on every form, so most forms lack what they name.
   */
  private warnUnmatchedReplaceKeys(): void {
    const entity = this.EffectiveEntityInfo;
    if (!entity) return;
    const present = this.presentSectionKeys();
    const tabMembers = this.railTabMembership();
    for (const reg of this.resolvedContributions().Winners) {
      if (reg.Metadata.entity === '*') continue;
      const tabKey = reg.Metadata.replacesSectionKey?.trim();
      for (const key of ReplacedSectionKeys(reg.Metadata)) {
        if (present.has(key) || this.warnedReplaceKeys.has(key)) continue;
        if (key === tabKey && tabMembers(key).length > 0) continue;
        this.warnedReplaceKeys.add(key);
        const id = ResolveContributionKey(reg.Metadata) || reg.RowID || 'unknown';
        console.warn(
          `[mj-record-form-container] contribution ${id} replaces section "${key}", but the ` +
          `${entity.Name} form has no section or tab with that key. Nothing was hidden.`,
        );
      }
    }
  }

  /**
   * A winner drawn inside a section that no section on this form hosts renders nowhere at all.
   *
   * Unlike a section claim, which still mounts beside the section it meant to replace, such a
   * panel is mounted by the section named by its `inSectionKey` or drawing one of its claimed
   * fields — so when there is none, the panel is simply absent. That is a worse silence than a
   * misplaced panel, which is why it is reported separately. Wildcard panels are skipped.
   */
  private warnUnmatchedFieldClaims(): void {
    const entity = this.EffectiveEntityInfo;
    if (!entity) return;
    const drawn = new Set<string>();
    for (const panel of this.allChromePanels()) {
      for (const field of panel.ClaimableFields) drawn.add(field.Name);
    }
    const sections = this.presentSectionKeys();
    if (drawn.size === 0 && sections.size === 0) return;
    for (const reg of this.resolvedContributions().Winners) {
      if (reg.Metadata.entity === '*') continue;
      const reason = unhostedSectionClaim(reg.Metadata, sections, drawn);
      if (!reason) continue;
      const id = ResolveContributionKey(reg.Metadata) || reg.RowID || 'unknown';
      if (this.warnedFieldClaims.has(id)) continue;
      this.warnedFieldClaims.add(id);
      console.warn(
        `[mj-record-form-container] contribution ${id} ${reason.Claim}, but the ${entity.Name} form ` +
        `${reason.Missing}. The panel has no section to render in.`,
      );
    }
  }

  /** Section keys of every panel on the form: the projected ones and the slot-mounted ones. */
  private presentSectionKeys(): Set<string> {
    return new Set([
      ...this.allChromePanels().map((p) => p.SectionKey),
      ...this.domPanelSnapshots().map((p) => p.SectionKey),
    ]);
  }

  /**
   * Publish what is actually on this form: through `CompositionChanged`, which the record tab
   * turns into the agent's compact form context, and into the {@link FormCompositionRegistry},
   * where the apply flow reads the whole snapshot. Every section is listed; the ones the form
   * does not show are marked hidden. A snapshot equal to the last one published on the same
   * form is not published again. The placement dialog's preview is not registered: it is not a
   * form the user has open.
   *
   * @param shown The sections the form shows, as the chrome resolve used them.
   */
  private publishCompositionSnapshot(spec: FormChromeSpec, shown: FormChromePanelSnapshot[] = this.chromePanelSnapshots()): void {
    const entity = this.EffectiveEntityInfo;
    const form = this.Fc;
    if (!entity || !form) return;
    const shownKeys = new Set(shown.map((p) => p.SectionKey));
    const panels = this.chromePanelSnapshots(new Set(), true);
    const hiddenSectionKeys = new Set(panels.map((p) => p.SectionKey).filter((key) => !shownKeys.has(key)));
    const hiddenContributionKeys = new Set(
      [...this.contributionInclusionByKey()].filter(([, inclusion]) => inclusion === 'None').map(([key]) => key),
    );
    // With the panels this user hid, marked hidden: the apply flow reads a key's holder from
    // here, and a hidden panel still holds its key.
    const registrations = this.Fc?.OwnsEntireFormBody
      ? []
      : CollectFormContributionRegistrations(entity, this.ProviderToUse, { IncludeHidden: true, Preview: this.placementPreview });
    const record = form.record;
    const snapshot = BuildFormCompositionSnapshot({
      EntityName: entity.Name,
      RecordPrimaryKey: record?.IsSaved ? record.PrimaryKey.ToURLSegment() : null,
      FormChoice: {
        FullCustomForm: form.OwnsEntireFormBody === true,
        OverrideID: this.EffectiveCurrentVariantID,
        Label: this.CurrentVariantLabel,
      },
      Layout: spec.Layout,
      Groups: spec.Groups,
      Panels: panels,
      HiddenSectionKeys: hiddenSectionKeys,
      RelatedEntities: this.Fc?.OwnsEntireFormBody ? [] : (entity.RelatedEntities ?? []),
      IsaChildEntityIDs: (entity.ChildEntities ?? []).map((c) => c.ID),
      BakedSectionKeys: this.BakedRelatedSectionKeys,
      Registrations: registrations,
      HiddenPanelKeys: HiddenPanelKeys(entity.Name),
      RelatedRoles: spec.RelatedRoles,
      HiddenContributionKeys: hiddenContributionKeys,
      SlotsPresent: this.Fc?.OwnsEntireFormBody ? [] : this.slots.PresentSlots,
      ChromeRuleCount: this.chromeRules.length,
      RecordState: this.buildAgentRecordState(record),
      Links: this.LinksSummary ?? undefined,
    });
    // The builder emits a fixed key order, so equal snapshots have equal JSON.
    const json = JSON.stringify(snapshot);
    const last = this.lastComposition;
    if (last && last.Form === form && last.Json === json) return;
    this.lastComposition = { Form: form, Json: json };
    form.CompositionSnapshot = snapshot;
    if (!this.placementPreview) this.compositionRegistry.Publish(this, snapshot);
    form.CompositionChanged.emit(snapshot);
  }

  private expandActiveGroupSections(groupKey: string): void {
    if (groupKey === MORE_SECTION_KEY) return;
    const group = this.chrome.Spec.Groups.find((g) => g.Key === groupKey);
    const keys = group && !group.IsMore ? group.SectionKeys : [groupKey];
    const form = this.Fc as { SetSectionExpanded?: (key: string, expanded: boolean) => void } | null;
    if (!form?.SetSectionExpanded) return;
    for (const key of keys) {
      form.SetSectionExpanded(key, true);
    }
  }

  private ensureActiveGroupVisible(): void {
    // Filtering the rail narrows visible nav items without hijacking the active section or MoreExpanded.
    if (this.HasActiveSearchFilter) return;
    const firstClass = this.ChromeFirstClassGroups;
    const moreItems = this.ChromeMoreItems;
    const nextKey = ResolveInitialChromeActiveGroupKey({
      Groups: firstClass,
      MoreSectionKeys: moreItems.map((item) => item.Key),
      IsSaved: this.EffectiveRecord?.IsSaved,
      PersistedActiveGroupKey: this.persistedActiveGroupKey,
      UnsavedLeadGroupKey: this.EffectiveRecord?.IsSaved ? null : this.unsavedLeadGroupKey(),
      CurrentActiveGroupKey: this.chrome.ActiveGroupKey,
      UserSelectedActiveGroup: this.userSelectedActiveGroup,
    });
    if (nextKey && moreItems.some((item) => item.Key === nextKey)) {
      this.chrome.MoreExpanded = true;
    }
    if (nextKey && nextKey !== this.chrome.ActiveGroupKey) {
      this.chrome.SetActiveGroup(nextKey);
    }
  }

  private isHideableEmptyFirstClassGroup(group: FormChromeGroup, ctx: MoreItemResolutionContext): boolean {
    if (group.IsMore) return false;
    if (group.Key === this.ChromeActiveGroupKey) return false;
    if (group.Key === DETAILS_SECTION_KEY) return false;
    if (IsAlwaysMoreSection(group.Key, group.Title)) return false;

    const rowCount = this.ChromeGroupRowCount(group);
    if (rowCount !== 0) return false;
    return this.isFirstClassGroupRelatedOrCollection(group, ctx);
  }

  private isFirstClassGroupRelatedOrCollection(group: FormChromeGroup, ctx: MoreItemResolutionContext): boolean {
    for (const key of group.SectionKeys) {
      if (IsAlwaysMoreSection(key, group.Title)) return false;
      const projected = ctx.projectedByKey.get(key);
      const dom = ctx.domByKey.get(key);
      const variant = projected?.Variant ?? dom?.Variant;
      if (variant === 'default') return false;
    }
    if (group.IsLead) {
      const hasRelatedOrCount = group.SectionKeys.some((key) => {
        if (this.chrome.Spec.RelatedRoles.has(key) || ctx.relByKey.has(key)) return true;
        const contrib = ctx.contribByKey.get(key);
        return !!(contrib?.Metadata?.relatedEntity || contrib?.Metadata?.count);
      });
      if (!hasRelatedOrCount) return false;
    }
    return true;
  }

  private groupMatchesSearch(group: FormChromeGroup, filter: string): boolean {
    if (!filter) return true;
    if (group.Title.toLowerCase().includes(filter)) return true;
    const ctx = this.buildMoreItemContext();
    if (group.IsMore) {
      return group.SectionKeys.some((key) => {
        const item = this.resolveMoreItem(key, ctx);
        return this.moreItemMatchesSearch(item, filter);
      });
    }
    if (group.Key.toLowerCase().includes(filter)) return true;
    return group.SectionKeys.some((key) => {
      const panel = ctx.projectedByKey.get(key);
      if (panel?.MatchesSearch(filter)) return true;
      const item = this.resolveMoreItem(key, ctx);
      return MatchesMoreRailFilter(item, filter);
    });
  }

  private moreItemMatchesSearch(item: MoreRailItem, filter: string): boolean {
    if (MatchesMoreRailFilter(item, filter)) return true;
    const panel = this.allChromePanels().find((p) => p.SectionKey === item.Key);
    return panel ? panel.MatchesSearch(filter) : false;
  }

  private moreItemFromKey(key: string): MoreRailItem {
    return this.resolveMoreItem(key, this.buildMoreItemContext());
  }

  private buildMoreItemContext(): MoreItemResolutionContext {
    const projectedByKey = new Map<string, MjCollapsiblePanelComponent>();
    for (const panel of this.allChromePanels()) {
      if (panel.SectionKey && !projectedByKey.has(panel.SectionKey)) {
        projectedByKey.set(panel.SectionKey, panel);
      }
    }
    const domByKey = new Map<string, FormChromePanelSnapshot>();
    for (const snapshot of this.domPanelSnapshots()) {
      if (snapshot.SectionKey && !domByKey.has(snapshot.SectionKey)) {
        domByKey.set(snapshot.SectionKey, snapshot);
      }
    }
    const contribByKey = new Map<string, FormContributionRegistration>();
    for (const [key, reg] of this.resolvedContributions().RailItems) {
      if (key && !contribByKey.has(key)) contribByKey.set(key, reg);
      const sectionKey = reg.Metadata.sectionKey?.trim();
      if (sectionKey && !contribByKey.has(sectionKey)) contribByKey.set(sectionKey, reg);
      const contribKey = reg.Metadata.contributionKey?.trim();
      if (contribKey && !contribByKey.has(contribKey)) contribByKey.set(contribKey, reg);
    }
    return {
      projectedByKey,
      domByKey,
      contribByKey,
      relByKey: BuildRelationshipBySectionKeyMap(this.EffectiveEntityInfo),
    };
  }

  private resolveMoreItem(key: string, ctx: MoreItemResolutionContext): MoreRailItem {
    return ResolveMoreRailItem({
      SectionKey: key,
      TitleOverride: this.chrome.Spec.TitleBySectionKey?.get(key),
      ProjectedPanel: ctx.projectedByKey.get(key) ?? null,
      DomPanel: ctx.domByKey.get(key) ?? null,
      Contribution: ctx.contribByKey.get(key) ?? null,
      Relationship: ctx.relByKey.get(key) ?? null,
      Provider: this.ProviderToUse,
      RowCount: this.sectionKnownRowCount(key),
    });
  }

  private sectionKnownRowCount(key: string): number | undefined {
    if (this.Fc?.PeekSectionRowCount) {
      const peeked = this.Fc.PeekSectionRowCount(key);
      if (peeked !== undefined) return peeked;
    }
    return this.Fc?.GetSectionRowCount?.(key);
  }

  private allChromePanels(): MjCollapsiblePanelComponent[] {
    const seen = new Set<MjCollapsiblePanelComponent>();
    const out: MjCollapsiblePanelComponent[] = [];
    const add = (list?: QueryList<MjCollapsiblePanelComponent>) => {
      list?.forEach((panel) => {
        if (!seen.has(panel)) {
          seen.add(panel);
          out.push(panel);
        }
      });
    };
    add(this.Panels);
    return out;
  }

  private applyChromeVisibility(): void {
    const layout = this.chrome.Spec.Layout;
    const claimed = this.contributionHiddenSectionKeys();
    for (const panel of this.allChromePanels()) {
      if (panel.SectionName) {
        const human = HumanizeEntityTitle(panel.SectionName);
        if (human !== panel.SectionName) {
          panel.SectionName = human;
        }
      }
      const titled = this.chrome.Spec.Groups.find(
        (g) => !g.IsMore && g.SectionKeys.length === 1 && g.SectionKeys[0] === panel.SectionKey,
      );
      const override = this.chrome.Spec.TitleBySectionKey?.get(panel.SectionKey);
      if (override) {
        panel.SectionName = override;
      } else if (titled?.Title) {
        panel.SectionName = titled.Title;
      }
      if (claimed.has(panel.SectionKey)) {
        panel.Hidden = true;
        continue;
      }
      if (layout === 'left-nav') {
        if (panel.Variant === 'related-entity') {
          panel.Hidden = !this.chrome.IsRelatedSectionVisible(panel.SectionKey);
        } else {
          panel.Hidden = !this.chrome.IsFirstClassSectionVisible(panel.SectionKey);
        }
      } else {
        panel.Hidden = !this.chrome.IsAccordionSectionVisible(panel.SectionKey);
      }
    }
    this.applyChromeDomVisibility(claimed);
  }

  /**
   * Slot-mounted panels are view children of the slot, not ContentChildren
   * of this container, and they cannot inject the container-provided
   * coordinator. Toggle host classes on every `mj-collapsible-panel` in
   * the live DOM so left-nav hide/show still reaches them.
   */
  private applyChromeDomVisibility(claimed: ReadonlySet<string>): void {
    const host = this.host.nativeElement;
    if (!host) return;
    const layout = this.chrome.Spec.Layout;
    const detailsKeys: string[] = [];
    const detailsOrder = new Map<string, number>();
    // A bare strip that replaces blocks shows only on the tab it belongs to. It is hidden by
    // its own style because it lives in another component's view, out of this one's CSS.
    // Header slot panels stay persistently visible above .mj-forms-layout-row across rail switches.
    host.querySelectorAll('[data-bare-section-key]').forEach((node: Element) => {
      if (node.closest('[data-form-slot="header"]')) return;
      const key = node.getAttribute('data-bare-section-key') ?? '';
      (node as HTMLElement).style.display = !key || this.isChromeKeyVisible(key, 'default', claimed) ? '' : 'none';
    });
    host.querySelectorAll('mj-collapsible-panel').forEach((node: Element) => {
      if (node.closest('[data-form-slot="header"]')) return;
      const key = node.getAttribute('data-section-key') ?? '';
      const variant = node.getAttribute('data-variant') ?? 'default';
      const visible = this.isChromeKeyVisible(key, variant, claimed);
      const inMore = this.chrome.Spec.MoreSectionKeys.includes(key);
      node.classList.toggle('mj-chrome-show', layout === 'left-nav' && visible);
      node.classList.toggle('mj-chrome-hidden', !visible);
      node.classList.toggle('mj-form-role-more', inMore);
      // Details shows several panels under one rail item; its FIELD panels
      // render as ONE card (see the left-nav rules in the component CSS). A
      // related grid pinned into Details (`ChromeGroup: 'details'`) keeps the
      // chrome-less grid treatment and sits outside the card — the segment
      // padding is sized for field rows, not for AG Grid.
      const isDetails = layout === 'left-nav' && visible
        && variant !== 'related-entity'
        && IsDetailsSectionKey(this.chrome.Spec, key);
      node.classList.toggle('mj-chrome-details', isDetails);
      // A panel that hid ITSELF (`mj-search-hidden`: the section filter
      // excludes it, or it has no renderable content while empty fields are
      // hidden) is display: none — it must not hold a card edge, or the
      // visible card loses that border, radius and edge padding.
      if (isDetails && !node.classList.contains('mj-search-hidden')) {
        detailsKeys.push(key);
        detailsOrder.set(key, this.visualOrderOf(node, key));
      }
    });
    // The card's top and bottom edges follow the VISUAL order — the CSS `order` each
    // panel actually carries, not what the form's section list would have given it. A
    // contribution is in no such list, so asking the form would place every one of them
    // last and draw the card's top edge under the panel instead of above it.
    const edges = DetailsCardEdges(detailsKeys, (k) => detailsOrder.get(k) ?? 0);
    host.querySelectorAll('mj-collapsible-panel.mj-chrome-details').forEach((node: Element) => {
      const key = node.getAttribute('data-section-key') ?? '';
      node.classList.toggle('mj-chrome-details-first', key === edges.First);
      node.classList.toggle('mj-chrome-details-last', key === edges.Last);
    });
    host.querySelectorAll('mj-collapsible-panel:not(.mj-chrome-details)').forEach((node: Element) => {
      node.classList.remove('mj-chrome-details-first', 'mj-chrome-details-last');
    });
  }

  /**
   * The CSS `order` a panel is laid out with.
   *
   * Read from the element, because a panel sets its own: a slot-mounted contribution
   * orders itself by its slot band, and only the panel knows which. The form's section
   * list is the fallback for anything that has not bound an order yet.
   */
  private visualOrderOf(node: Element, sectionKey: string): number {
    const inline = (node as HTMLElement).style?.order;
    const parsed = inline ? Number(inline) : Number.NaN;
    if (Number.isFinite(parsed)) return parsed;
    return this.FormComponent?.getSectionDisplayOrder(sectionKey) ?? 0;
  }

  private isChromeKeyVisible(sectionKey: string, variant: string, claimed: ReadonlySet<string>): boolean {
    if (claimed.has(sectionKey)) return false;
    if (this.emptySectionBehavior.get(sectionKey) === 'hide') return false;
    if (this.chrome.Spec.Layout === 'accordion') {
      return this.chrome.IsAccordionSectionVisible(sectionKey);
    }
    if (variant === 'related-entity') {
      return this.chrome.IsRelatedSectionVisible(sectionKey);
    }
    return this.chrome.IsFirstClassSectionVisible(sectionKey);
  }

  /** The section keys the rail files contributions by. */
  private contributionSectionKeys(): string[] {
    return [...this.resolvedContributions().RailItems.keys()];
  }

  /**
   * The sections a contribution has claimed a whole rail tab from, across every such claim.
   *
   * A rail tab is assembled at render time, so it has no panel a contribution could name
   * one-to-one. A contribution naming a TAB's key instead means "stand in for that tab",
   * and this expands it to the sections that tab is made of. Its own panel is left alone,
   * and so is every other tab on the form.
   *
   * No tab is privileged: Details is one key among the rail's, and a contribution may name
   * any of them.
   */
  private railTabSectionKeys(): string[] {
    const claimed = this.claimedRailTabKeys();
    if (claimed.length === 0) return [];
    const membersOf = this.railTabMembership();
    const keys = new Set<string>();
    for (const tab of claimed) {
      for (const key of membersOf(tab)) keys.add(key);
    }
    return [...keys];
  }

  /**
   * The sections a rail tab is made of, other than contributions' own, for any tab key. Read
   * from the live panels rather than the resolved chrome spec, because the spec is computed
   * FROM the sections a tab claim hides — asking it here would be circular.
   */
  private railTabMembership(): (tab: string) => string[] {
    const mine = this.contributionSectionKeys();
    const panels = this.allChromePanels()
      .filter((panel) => !!panel.SectionKey)
      .map((panel) => ({
        SectionKey: panel.SectionKey,
        SectionName: panel.SectionName,
        Variant: panel.Variant,
      }));
    return (tab) => RailGroupSectionKeys(panels, mine, tab).filter((key) => !mine.includes(key));
  }

  /**
   * Rail tab keys named by a winning contribution's `replacesSectionKey`.
   *
   * A key that matches a panel on the form is that panel, not a tab, and is handled by the
   * ordinary single-section claim. Only a key matching no panel can be a tab's. A wildcard
   * panel's claim is ignored, as the composer ignores it.
   */
  private claimedRailTabKeys(): string[] {
    const panelKeys = new Set(this.allChromePanels().map((panel) => panel.SectionKey));
    const out: string[] = [];
    for (const reg of this.resolvedContributions().Winners) {
      if (IsWildcardPlaceClaim(reg.Metadata)) continue;
      const key = reg.Metadata.replacesSectionKey?.trim();
      if (!key) continue;
      if (key === DETAILS_SECTION_KEY || key === MORE_SECTION_KEY || !panelKeys.has(key)) out.push(key);
    }
    return out;
  }

  /**
   * Which rail item each contribution belongs to.
   *
   * An explicit `chromeGroup` wins. Otherwise a contribution that replaces a section
   * inherits that section's group, because replacing something means standing where it
   * stood: a panel put in place of a field section belongs in the Details tab that section
   * was part of, not in a rail item of its own beside it. Without this the replaced section
   * disappears and the panel surfaces somewhere else, so the form loses a section and gains
   * a tab and neither is what was asked for. A panel drawn inside a section belongs to that
   * section's rail item the same way. Anything else goes to the item its slot sits in, unless it
   * declared an `inclusion` — that is more specific than the slot (see DefaultContributionChromeGroup).
   *
   * Derived here rather than written to the row, because which rail item a section belongs
   * to is a property of the rendered form. The same contribution on an accordion form, or
   * on a form whose layout later changes, would need a different answer.
   */
  private contributionChromeGroupByKey(panels: readonly FormChromePanelSnapshot[]): Map<string, 'details' | 'more'> {
    const map = new Map<string, 'details' | 'more'>();
    for (const [key, reg] of this.resolvedContributions().RailItems) {
      const meta = reg.Metadata;
      if (meta.chromeGroup === 'details' || meta.chromeGroup === 'more') {
        map.set(key, meta.chromeGroup);
        continue;
      }
      const hostSection = ContributionDrawsInSection(meta)
        ? PlacedInSectionKey(meta) || SectionDrawingAnyField(panels, meta.replacesFieldNames ?? [])
        : undefined;
      const group = this.groupOfReplacedSection(ReplacedSectionKeys(meta)[0])
        ?? this.groupOfReplacedSection(hostSection)
        ?? DefaultContributionChromeGroup(meta.slot, ReadRegisteredInclusion(meta.inclusion) !== null);
      if (group) map.set(key, group);
    }
    return map;
  }

  /**
   * The rail item a replaced section sat in. Read from the live panels, and from the
   * slot-mounted ones in the DOM, because a replaced panel is hidden and so is already
   * out of the resolved chrome spec by the time this is asked.
   */
  private groupOfReplacedSection(sectionKey: string | undefined): 'details' | 'more' | null {
    if (!sectionKey) return null;
    const panel = this.allChromePanels().find((p) => p.SectionKey === sectionKey)
      ?? this.domPanelSnapshots().find((p) => p.SectionKey === sectionKey);
    return ReplacedSectionChromeGroup(sectionKey, panel);
  }

  private contributionInclusionByKey(): Map<string, FormInclusion> {
    const map = new Map<string, FormInclusion>();
    for (const [key, reg] of this.resolvedContributions().RailItems) {
      const inclusion = ReadRegisteredInclusion(reg.Metadata.inclusion);
      if (inclusion) map.set(key, inclusion);
    }
    return map;
  }

  private contributionSortKeyByKey(): Map<string, number> {
    const map = new Map<string, number>();
    for (const [key, reg] of this.resolvedContributions().RailItems) {
      const sortKey = reg.Metadata.sortKey;
      if (typeof sortKey === 'number' && Number.isFinite(sortKey)) map.set(key, sortKey);
    }
    return map;
  }

  private contributionHiddenSectionKeys(): Set<string> {
    const hidden = this.hiddenChromeSectionKeys();
    const entity = this.EffectiveEntityInfo;
    if (!entity) return hidden;
    const claimed = ContributionHiddenSectionKeys(
      entity.Name,
      entity.RelatedEntities ?? [],
      (entity.ChildEntities ?? []).map((child) => child.ID),
      this.formContributionRegistrations(),
    );
    for (const key of claimed) hidden.add(key);
    for (const key of this.railTabSectionKeys()) hidden.add(key);
    for (const key of this.unreadableRelatedSectionKeys(entity)) hidden.add(key);
    return hidden;
  }

  /**
   * Section keys of DisplayInForm related entities that the current user cannot read.
   * Failing open when user context or `GetUserPermisions` is unavailable avoids hiding
   * sections in partial/offline metadata environments.
   */
  private unreadableRelatedSectionKeys(entity: EntityInfo): string[] {
    const provider = this.ProviderToUse;
    const currentUser = provider?.CurrentUser;
    if (!currentUser || !Array.isArray(currentUser.UserRoles)) return [];
    const displayInForm = (entity.RelatedEntities ?? []).filter((rel) => rel.DisplayInForm);
    if (displayInForm.length === 0) return [];
    const sectionKeyOf = CreateRelatedEntitySectionKeyResolver(displayInForm);
    const hiddenKeys: string[] = [];
    for (const rel of displayInForm) {
      const related = provider.EntityByID(rel.RelatedEntityID)
        ?? (rel.RelatedEntity ? provider.EntityByName(rel.RelatedEntity) : undefined);
      if (!related || typeof related.GetUserPermisions !== 'function') continue;
      if (related.GetUserPermisions(currentUser)?.CanRead === false) {
        hiddenKeys.push(sectionKeyOf(rel));
      }
    }
    return hiddenKeys;
  }

  /**
   * The sections on the form, once each, in panel order.
   *
   * @param skip Section keys to leave out.
   * @param keepHidden Keep the sections the form's own config hides too, rather than leaving
   *   them out.
   */
  private chromePanelSnapshots(skip: ReadonlySet<string> = this.contributionHiddenSectionKeys(), keepHidden = false): FormChromePanelSnapshot[] {
    const ctx = this.Fc?.formContext;
    const byKey = new Map<string, FormChromePanelSnapshot>();
    const add = (snapshot: FormChromePanelSnapshot) => {
      if (!snapshot.SectionKey || skip.has(snapshot.SectionKey)) return;
      if (!keepHidden && IsFormSectionHidden(ctx, snapshot.SectionKey, snapshot.Variant)) return;
      if (!byKey.has(snapshot.SectionKey)) {
        byKey.set(snapshot.SectionKey, snapshot);
      }
    };
    for (const panel of this.allChromePanels()) {
      // Include hidden field panels so Details still groups them. Left-nav
      // otherwise drops ungrouped leftovers and the Details rail looks empty.
      add({
        SectionKey: panel.SectionKey,
        SectionName: panel.SectionName,
        Variant: panel.Variant,
        Icon: panel.Icon,
        Fields: panel.ClaimableFields,
      });
    }
    for (const snapshot of this.domPanelSnapshots()) {
      add(snapshot);
    }
    return [...byKey.values()];
  }

  private domPanelSnapshots(): FormChromePanelSnapshot[] {
    const host = this.host.nativeElement;
    if (!host) return [];
    const out: FormChromePanelSnapshot[] = [];
    host.querySelectorAll('mj-collapsible-panel').forEach((node: Element) => {
      if (node.closest('[data-form-slot="header"]')) return;
      const sectionKey = node.getAttribute('data-section-key') ?? '';
      if (!sectionKey) return;
      if (node.classList.contains('mj-panel-empty')) return;
      const title = node.getAttribute('data-section-name')?.trim()
        || node.querySelector('.mj-forms-panel-title span')?.textContent?.trim();
      out.push({
        SectionKey: sectionKey,
        SectionName: title || sectionKey,
        Variant: node.getAttribute('data-variant') || 'default',
        Icon: node.getAttribute('data-icon') || undefined,
      });
    });
    // A bare strip that replaces blocks belongs to their tab. It draws no collapsible panel, so
    // it marks itself; counted here, it keeps a tab whose every block it replaced.
    // Header slot panels are persistent above the layout row and never belong to a rail tab.
    host.querySelectorAll('[data-bare-section-key]').forEach((node: Element) => {
      if (node.closest('[data-form-slot="header"]')) return;
      const sectionKey = node.getAttribute('data-bare-section-key') ?? '';
      if (!sectionKey) return;
      out.push({ SectionKey: sectionKey, SectionName: node.getAttribute('data-bare-title') || sectionKey, Variant: 'default' });
    });
    return out;
  }

  private hiddenChromeSectionKeys(): Set<string> {
    const entity = this.EffectiveEntityInfo;
    if (!entity) return new Set();
    const resolved = ResolveFormContributions({
      EntityName: entity.Name,
      RelatedEntities: entity.RelatedEntities ?? [],
      IsaChildEntityIDs: (entity.ChildEntities ?? []).map((child) => child.ID),
      Registrations: this.formContributionRegistrations(),
      BakedSectionKeys: this.BakedRelatedSectionKeys,
      ShowRelatedEntities: this.EffectiveShowRelatedEntities,
    });
    return new Set(resolved.HiddenBakedSectionKeys);
  }

  private buildRelatedSchemaMap(entity: EntityInfo): Map<string, string> {
    const map = new Map<string, string>();
    const provider = this.ProviderToUse;
    for (const rel of entity.RelatedEntities) {
      const related = provider.EntityByID(rel.RelatedEntityID);
      if (related?.SchemaName) {
        map.set((rel.RelatedEntityID ?? '').toLowerCase(), related.SchemaName);
      }
    }
    return map;
  }

  private buildInboundRelationshipCounts(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const entity of this.ProviderToUse.Entities ?? []) {
      for (const rel of entity.RelatedEntities ?? []) {
        const id = (rel.RelatedEntityID ?? '').toLowerCase();
        if (!id) continue;
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return counts;
  }

  private chromePrefKey(suffix: string): string {
    const name = (this.EffectiveEntityInfo?.Name ?? 'entity').trim().toLowerCase();
    return `mj.formChrome.${name}.${suffix}`;
  }

  /** Delegates to the pure decision in `form-chrome-rail-pref`, supplying this form's registrations. */
  private unsavedLeadGroupKey(): string | null {
    const railItems = this.resolvedContributions().RailItems;
    const keyByMetadata = new Map([...railItems].map(([key, reg]) => [reg.Metadata, key]));
    return UnsavedLeadGroupKey(
      this.EffectiveEntityInfo?.Name,
      [...railItems.values()],
      (meta) => keyByMetadata.get(meta) ?? null,
    );
  }

  private restoreChromePrefs(): void {
    if (ShouldPersistChromeActiveGroup(this.EffectiveRecord?.IsSaved)) {
      const group = UserInfoEngine.Instance.GetSetting(this.chromePrefKey('activeGroup'));
      if (group) {
        this.persistedActiveGroupKey = group;
        this.chrome.ActiveGroupKey = group;
      }
    } else {
      // A new record has no stored position to restore, so without this it opens on the lead
      // group -- which is usually a summary, and a summary of a record with no data is a page of
      // blanks. A contribution can opt out of that by declaring `leadsWhenUnsaved`.
      this.persistedActiveGroupKey = null;
      const lead = this.unsavedLeadGroupKey();
      if (lead) this.chrome.ActiveGroupKey = lead;
    }
    const more = UserInfoEngine.Instance.GetSetting(this.chromePrefKey('moreExpanded'));
    if (more === '1') this.chrome.MoreExpanded = true;
    if (more === '0') this.chrome.MoreExpanded = false;
    this.ChromeRailPinned = ParseRailPinnedSetting(
      UserInfoEngine.Instance.GetSetting(this.chromePrefKey('railPinned')),
    );
    this.ChromeRailWidthPx = ParseRailWidthSetting(
      UserInfoEngine.Instance.GetSetting(this.chromePrefKey('railWidth')),
    );
    this.HideEmptySections = ParseRailHideEmptySetting(
      UserInfoEngine.Instance.GetSetting(this.chromePrefKey('hideEmpty')),
    );
    const savedFilter = (UserInfoEngine.Instance.GetSetting(this.chromePrefKey('railFilter')) ?? '').trim();
    if (savedFilter) {
      this.fallbackSearchFilter = savedFilter;
      if (this.Fc) {
        this.Fc.searchFilter = savedFilter;
        this.Fc.onFilterChange?.(savedFilter);
      }
    } else {
      this.fallbackSearchFilter = '';
    }
    this.chromeRailExpanded = this.ChromeRailPinned;
  }

  private persistChromePrefs(): void {
    // The placement dialog's preview is a second copy of a form the user may have open.
    // Browsing its rail must not move the real form's saved tab or rail width.
    if (this.placementPreview) return;
    if (ShouldPersistChromeActiveGroup(this.EffectiveRecord?.IsSaved) && this.chrome.ActiveGroupKey) {
      UserInfoEngine.Instance.SetSettingDebounced(
        this.chromePrefKey('activeGroup'),
        this.chrome.ActiveGroupKey,
      );
    }
    UserInfoEngine.Instance.SetSettingDebounced(
      this.chromePrefKey('moreExpanded'),
      this.chrome.MoreExpanded ? '1' : '0',
    );
    UserInfoEngine.Instance.SetSettingDebounced(
      this.chromePrefKey('railPinned'),
      SerializeRailPinnedSetting(this.ChromeRailPinned),
    );
    UserInfoEngine.Instance.SetSettingDebounced(
      this.chromePrefKey('railWidth'),
      SerializeRailWidthSetting(this.ChromeRailWidthPx),
    );
    UserInfoEngine.Instance.SetSettingDebounced(
      this.chromePrefKey('hideEmpty'),
      SerializeRailHideEmptySetting(this.HideEmptySections),
    );
    UserInfoEngine.Instance.SetSettingDebounced(
      this.chromePrefKey('railFilter'),
      this.EffectiveSearchFilter.trim(),
    );
  }

  /**
   * Subscribes to Navigate events from all child collapsible panels
   * and relays them through this container's Navigate output.
   */
  private subscribeToPanelNavigateEvents(): void {
    this.panelNavReset$.next(); // tear down previous subscriptions
    // Subscribe to RecordReady on the form component — fires once after record is fully initialized
    if (this.Fc) {
      this.Fc.RecordReady.pipe(takeUntil(this.panelNavReset$)).subscribe(() => {
        this.loadBadgeCounts();
      });
      this.Fc.SectionRowCountChanged?.pipe(takeUntil(this.panelNavReset$)).subscribe((e) => {
        this.onSectionRowCountChanged(e);
      });
      this.Fc.RecordRefreshed.pipe(takeUntil(this.panelNavReset$)).subscribe((e) => {
        this.onFormRecordRefreshed(e.Record);
      });
    }

    this.Panels.forEach(panel => {
      panel.Navigate.pipe(takeUntil(this.panelNavReset$)).subscribe((event: FormNavigationEvent) => {
        this.Navigate.emit(event);
      });
    });
  }

  private lastWatchedDirty: boolean | undefined = undefined;
  private dirtyWatchInterval: ReturnType<typeof setInterval> | null = null;

  /**
   * Monitor record dirty state changes and trigger change detection.
   * Uses event-driven hooks (field edits and BaseEntity events) for immediate zero-latency updates,
   * with a lightweight fallback interval run strictly outside NgZone ONLY when active/editing,
   * guaranteeing ZERO idle Angular change detection ticks per second across tabs.
   */
  private watchRecordChanges(): void {
    // 1. Event-driven: react to user field edits across the form immediately
    this.fieldEdits.Edited$.pipe(takeUntil(this.destroy$)).subscribe(() => {
      this.cdr.markForCheck();
    });

    // 2. Event-driven: react to BaseEntity lifecycle events on this record
    MJGlobal.Instance.GetEventListener(false)
      .pipe(takeUntil(this.destroy$))
      .subscribe((e) => {
        if (this.destroyed || e.eventCode !== BaseEntity.BaseEventCode) return;
        const entityEvt = e.args as BaseEntityEvent | undefined;
        if (!entityEvt) return;
        const record = this.EffectiveRecord;
        if (record) {
          if (entityEvt.baseEntity === record) {
            this.cdr.markForCheck();
          } else if (entityEvt.baseEntity && entityEvt.entityName === record.EntityInfo?.Name) {
            if (entityEvt.baseEntity.PrimaryKey?.HasValue && record.PrimaryKey?.HasValue && entityEvt.baseEntity.PrimaryKey.Equals(record.PrimaryKey)) {
              this.cdr.markForCheck();
            }
          }
        }
      });

    // 3. Fallback: run strictly outside NgZone ONLY while editing, never polling when idle
    this.ngZone.runOutsideAngular(() => {
      this.dirtyWatchInterval = setInterval(() => {
        if (this.destroyed) {
          if (this.dirtyWatchInterval) clearInterval(this.dirtyWatchInterval);
          return;
        }
        // Only inspect while actively editing to ensure 0 idle ticks at rest
        if (this.EffectiveEditMode) {
          const currentDirty = this.EffectiveRecord?.Dirty;
          if (currentDirty !== undefined && currentDirty !== this.lastWatchedDirty) {
            this.lastWatchedDirty = currentDirty;
            this.ngZone.run(() => {
              this.cdr.markForCheck();
            });
          }
        }
      }, 500);
    });

    // Cleanup on destroy
    this.destroy$.subscribe(() => {
      if (this.dirtyWatchInterval) {
        clearInterval(this.dirtyWatchInterval);
        this.dirtyWatchInterval = null;
      }
    });
  }

  /** Forwards field edits to the form component, which runs the entry-time duplicate check for a new record. */
  private wireDuplicateEntryCheck(): void {
    this.fieldEdits.Edited$.pipe(takeUntil(this.destroy$)).subscribe(() => this.onFieldEdited());
  }

  private onFieldEdited(): void {
    const form = this.Fc;
    if (!form) return;
    form.OnFieldEdited();
    this.watchDuplicateNotice(form);
  }

  /**
   * Re-renders the possible-duplicate notice whenever the form's check answers. Wired on the first
   * edit, since only an edit starts a check.
   */
  private watchDuplicateNotice(form: BaseFormComponent): void {
    if (this.duplicateNoticeWiredFor === form) return;
    this.duplicateNoticeWiredFor = form;
    form.DuplicateEntryCheck.Changed$.pipe(takeUntil(this.destroy$)).subscribe(() => this.cdr.markForCheck());
  }

  // ---- Possible-duplicate notice ----

  /**
   * The existing records to flag as possible duplicates of the new record being entered, or none.
   * See {@link BaseFormComponent.DuplicateEntryCheck}.
   */
  get DuplicateEntryCandidates(): readonly DuplicateEntryCandidate[] {
    return this.Fc?.ShowDuplicateEntryNotice ? this.Fc.DuplicateEntryCheck.Candidates : [];
  }

  /** Opens a flagged record through the form's Navigate event. */
  OnDuplicateCandidateClick(candidate: DuplicateEntryCandidate): void {
    this.Fc?.OpenDuplicateCandidate(candidate);
  }

  /** The person dismissed the possible-duplicate notice. */
  OnDuplicateNoticeDismissed(): void {
    this.Fc?.DismissDuplicateNotice();
  }

  // ---- Badge Count Loading ----

  /**
   * Whether the attachments feature is available for the current record.
   * True when record is saved and entity allows attachments (default true).
   */
  public get AttachmentsAvailable(): boolean {
    const record = this.EffectiveRecord;
    if (!record || !record.IsSaved) return false;
    const entity = record.EntityInfo;
    if (!entity) return false;
    const config = entity.Configuration?.Attachments;
    if (config?.Enabled === false) return false;
    return true;
  }

  /**
   * Loads tag count, attachment count, and record change version count for toolbar badges.
   * All queries run in parallel for performance.
   */
  private badgeCountsLoaded = false;
  private toolbarActions: BaseFormToolbarAction[] = [];
  private toolbarActionsEntityName: string | null = null;
  private toolbarActionsInitRecord: BaseEntity | null = null;

  private loadBadgeCounts(): void {
    if (this.badgeCountsLoaded) return;

    const record = this.EffectiveRecord;
    if (!record?.EntityInfo) return;

    this.badgeCountsLoaded = true;
    // Fire and forget — counts land while the form renders; nothing awaits them.
    void this.loadFormCounts(record);
    void this.prewarmRecordComments(record);
    void this.PrewarmToolbarActions(record);
  }

  private async prewarmRecordComments(record: BaseEntity): Promise<void> {
    if (!record?.IsSaved || !record.EntityInfo) return;
    void this.MetadataOverridesCoordinator.LoadForRecord(record, this.ProviderToUse);
    await this.CommentsCoordinator.LoadForRecord(record, this.ProviderToUse);
    if (this.destroyed) return;
    if (this._commentDeepLink) {
      this.CommentsCoordinator.OpenAndFocusDeepLink(this._commentDeepLink);
    }
    const actions = this.ensureToolbarActions();
    const commentsAction = actions.find((a) => a.Metadata.Key === 'comments');
    if (commentsAction) {
      const ctx = this.buildToolbarActionContext(commentsAction, record);
      if (commentsAction.IsApplicable(ctx)) {
        await commentsAction.OnPrewarm(ctx);
      }
    }
    this.cdr.markForCheck();
  }

  /**
   * Returns the instantiated {@link BaseFormToolbarAction} plugins matching the active entity.
   */
  public GetToolbarActions(): readonly BaseFormToolbarAction[] {
    return this.ensureToolbarActions();
  }

  private ensureToolbarActions(): BaseFormToolbarAction[] {
    if (_BUILTIN_TOOLBAR_ACTIONS.length === 0) {
      return [];
    }
    const entityInfo = this.EffectiveEntityInfo;
    const entityName = entityInfo?.Name ?? null;
    if (entityName !== this.toolbarActionsEntityName) {
      this.destroyToolbarActions();
      this.toolbarActionsEntityName = entityName;
      this.toolbarActions = ResolveFormToolbarActionsForEntity(entityInfo);
      this.toolbarActionsInitRecord = null;
    }

    const record = this.EffectiveRecord;
    if (record && record.EntityInfo && this.toolbarActionsInitRecord !== record) {
      this.toolbarActionsInitRecord = record;
      for (const action of this.toolbarActions) {
        const ctx = this.buildToolbarActionContext(action, record);
        if (action.IsApplicable(ctx)) {
          void action.OnInit(ctx);
        }
      }
    }
    return this.toolbarActions;
  }

  private destroyToolbarActions(): void {
    for (const action of this.toolbarActions) {
      try {
        action.OnDestroy();
      } catch {
        // Ignore teardown errors
      }
    }
    this.toolbarActions = [];
    this.toolbarActionsEntityName = null;
    this.toolbarActionsInitRecord = null;
  }

  private pluggableToolbarItemConfigs(explicitItems: readonly FormToolbarItemConfig[]): FormToolbarItemConfig[] {
    const record = this.EffectiveRecord;
    const entityInfo = this.EffectiveEntityInfo;
    if (!record || !entityInfo) return [];

    const explicitKeys = new Set(explicitItems.map((i) => i.Key.trim().toLowerCase()));
    const actions = this.ensureToolbarActions();
    const out: FormToolbarItemConfig[] = [];

    for (const action of actions) {
      const keyLower = action.Metadata.Key.trim().toLowerCase();
      if (explicitKeys.has(keyLower)) continue;
      if (keyLower === 'links' && this.EffectiveToolbarConfig.ShowLinksButton === false) {
        continue;
      }
      if (keyLower === 'links') {
        action.IsActive = this.ShowRecordLinks;
        if (this.LinkCount > 0) {
          action.Badge = this.LinkCount;
        }
      }
      if (keyLower === 'comments' && this.EffectiveToolbarConfig.ShowCommentsButton === false) {
        continue;
      }
      if (keyLower === 'comments') {
        action.IsActive = this.ShowRecordComments;
        action.Badge = this.CommentCount > 0 ? this.CommentCount : undefined;
      }
      const ctx = this.buildToolbarActionContext(action, record);
      if (!action.IsApplicable(ctx)) continue;

      out.push(
        action.ToToolbarItemConfig((event?: MouseEvent) => {
          const execCtx = this.buildToolbarActionContext(action, this.EffectiveRecord ?? record);
          return action.OnExecute(execCtx, event);
        })
      );
    }
    return out;
  }

  private buildToolbarActionContext(
    action: BaseFormToolbarAction,
    recordOverride?: BaseEntity
  ): FormToolbarActionLifecycleContext {
    const record = (recordOverride ?? this.EffectiveRecord)!;
    const entityInfo = (this.EffectiveEntityInfo ?? record?.EntityInfo)!;
    const isPinned = this.IsToolbarActionPinned(action.Metadata.Key);
    const isVisibleOnBar = action.Metadata.Pinnable === false || isPinned;

    return {
      Record: record,
      EntityInfo: entityInfo,
      Provider: this.ProviderToUse,
      EditMode: this.EffectiveEditMode,
      IsDirty: this.EffectiveIsDirty,
      IsPinned: isPinned,
      IsVisibleOnBar: isVisibleOnBar,
      FormComponent: this.Fc,
      Injector: this.injector,
      SetBadge: (badge: string | number | null | undefined) => {
        action.Badge = badge ?? undefined;
        if (action.Metadata.Key === 'links') {
          this.LinkCount = typeof badge === 'number' ? badge : 0;
        }
      },
      SetLoading: (loading: boolean) => {
        action.IsLoading = loading;
      },
      SetDisabled: (disabled: boolean, reason?: string) => {
        action.Disabled = disabled;
        action.DisabledReason = reason;
      },
      SetActive: (active: boolean) => {
        action.IsActive = active;
      },
      SetRecordLinksDrawerOpen: (open: boolean) => {
        this.ShowRecordLinks = open;
      },
      IsRecordLinksDrawerOpen: () => this.ShowRecordLinks,
      SetLinksSummary: (summary: FormAgentLinksSummary) => {
        this.LinksSummary = summary;
        this.LinkCount = summary.TotalCount;
        this.scheduleChromeResolve();
      },
      SetRecordCommentsDrawerOpen: (open: boolean) => {
        this.ShowRecordComments = open;
        this.CommentsCoordinator.SetDrawerOpen(open, null);
      },
      IsRecordCommentsDrawerOpen: () => this.ShowRecordComments,
      GetRecordCommentCount: () => this.CommentCount,
      RequestChangeDetection: () => {
        this.cdr.markForCheck();
      },
    };
  }

  /**
   * Returns true when the given toolbar action key is pinned for the current user
   * (either in their saved `mj.form.toolbar.pinnedActions` setting or in `DefaultPinnedActions`).
   */
  public IsToolbarActionPinned(key: string): boolean {
    try {
      const provider = this.ProviderToUse;
      const engine = provider
        ? (UserInfoEngine.GetProviderInstance<UserInfoEngine>(provider, UserInfoEngine) as UserInfoEngine)
        : UserInfoEngine.Instance;
      const activeEngine = engine?.Loaded ? engine : UserInfoEngine.Instance;
      const raw = activeEngine?.GetSetting(TOOLBAR_PINS_SETTING_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { Pinned?: unknown };
        if (Array.isArray(parsed.Pinned)) {
          return parsed.Pinned.includes(key);
        }
      }
    } catch {
      // Fall back to default pinned actions
    }
    const defaults = this.EffectiveToolbarConfig?.DefaultPinnedActions ?? DEFAULT_PINNED_TOOLBAR_ACTIONS;
    return defaults.includes(key);
  }

  /**
   * Returns true when the 'links' toolbar action is pinned for the current user.
   */
  public IsLinksActionPinned(): boolean {
    return this.IsToolbarActionPinned('links');
  }

  /**
   * Invoked when the user pins or unpins an action in `<mj-form-toolbar>`.
   * Notifies the corresponding {@link BaseFormToolbarAction} via `OnPinStateChanged`.
   */
  public OnToolbarActionPinChanged(event: { Key: string; Pinned: boolean }): void {
    const record = this.EffectiveRecord;
    if (!record?.EntityInfo) return;
    const actions = this.ensureToolbarActions();
    const matched = actions.find((a) => a.Metadata.Key.toLowerCase() === event.Key.toLowerCase());
    if (!matched) return;
    const ctx = this.buildToolbarActionContext(matched, record);
    void matched.OnPinStateChanged(ctx, event.Pinned);
  }

  /**
   * Runs `OnPrewarm` across all applicable {@link BaseFormToolbarAction} plugins for the active record.
   */
  public async PrewarmToolbarActions(record: BaseEntity): Promise<void> {
    if (!record?.EntityInfo) return;
    const actions = this.ensureToolbarActions();
    await Promise.all(
      actions.map(async (action) => {
        const ctx = this.buildToolbarActionContext(action, record);
        if (!action.IsApplicable(ctx)) return;
        await action.OnPrewarm(ctx);
      })
    );
  }

  private async prewarmRecordLinks(record: BaseEntity): Promise<void> {
    if (!record?.IsSaved || !record.EntityInfo) return;
    const actions = this.ensureToolbarActions();
    const linksAction = actions.find((a) => a.Metadata.Key === 'links');
    if (linksAction) {
      const ctx = this.buildToolbarActionContext(linksAction, record);
      if (linksAction.IsApplicable(ctx)) {
        await linksAction.OnPrewarm(ctx);
      }
    }
  }

  private buildAgentRecordState(record: BaseEntity | null | undefined): FormAgentRecordState | undefined {
    if (!record || !Array.isArray(record.Fields) || record.Fields.length === 0) {
      return undefined;
    }
    const entityInfo = record.EntityInfo;
    const nameField = entityInfo?.NameField?.Name;
    const rawDisplayName = nameField
      ? record.Fields.find((f) => f.Name === nameField)?.Value
      : undefined;
    const recordDisplayName =
      rawDisplayName !== null && rawDisplayName !== undefined && String(rawDisplayName).trim().length > 0
        ? String(rawDisplayName).trim()
        : record.PrimaryKey?.ToConcatenatedString?.() || null;

    const keyFields: Record<string, string | number | boolean | null> = {};
    let count = 0;
    for (const field of record.Fields) {
      if (count >= 16) break;
      if (field.Name.startsWith('__mj_')) continue;
      const val = field.Value;
      if (val === null || val === undefined || val === '') continue;
      if (typeof val === 'string') {
        if (val.length > 160) {
          keyFields[field.Name] = `${val.slice(0, 157)}...`;
        } else {
          keyFields[field.Name] = val;
        }
        count++;
      } else if (typeof val === 'number' || typeof val === 'boolean') {
        keyFields[field.Name] = val;
        count++;
      } else if (val instanceof Date && !isNaN(val.getTime())) {
        keyFields[field.Name] = val.toISOString();
        count++;
      }
    }

    return {
      DisplayName: recordDisplayName,
      RecordDisplayName: recordDisplayName,
      EditMode: this.EffectiveEditMode,
      IsDirty: this.EffectiveIsDirty,
      Dirty: this.EffectiveIsDirty,
      DirtyFields: this.EffectiveDirtyFieldNames,
      DirtyFieldNames: this.EffectiveDirtyFieldNames,
      HasExternalUpdateConflict: this.ConflictCount > 0,
      PreviewingHistoricalChangeID: this.ActiveVersionPreview?.ChangeID ?? null,
      ConflictCount: this.ConflictCount,
      VersionCount: this.VersionCount,
      TagCount: this.TagCount,
      KeyFields: keyFields,
    };
  }

  /**
   * ONE `RunViews` call for every count the form shows: each related section's
   * rows (badges + `whenEmpty` chrome) and the tag / attachment / version toolbar
   * badges. All items are `count_only`, which the database provider runs as a
   * single `UNION ALL` statement. Skipped entirely for unsaved records.
   */
  private async loadFormCounts(record: BaseEntity): Promise<void> {
    const plan = this.buildFormCountPlan(record);
    this.countPlan = plan;
    this.stickySectionKeys.clear();
    this.applyBadgeVisibility(plan);
    const params = FormCountPlanParams(plan);
    const token = ++this.countRequestToken;
    if (params.length === 0) {
      this.countPhase = 'none';
      this.scheduleChromeResolve();
      return;
    }
    this.countPhase = 'loading';
    this.scheduleChromeResolve();
    try {
      const results = await RunView.FromMetadataProvider(this.ProviderToUse).RunViews(params);
      if (token !== this.countRequestToken) return;
      this.applyFormCounts(ApplyFormCountResults(plan, results));
      this.countPhase = 'loaded';
    } catch (e) {
      if (token !== this.countRequestToken) return;
      // Fail open: every section shows, badges stay at their defaults.
      LogError(`Form section counts failed for ${record.EntityInfo.Name}: ${e instanceof Error ? e.message : String(e)}`);
      this.countPhase = 'failed';
    }
    this.scheduleChromeResolve();
    this.cdr.detectChanges();
  }

  private buildFormCountPlan(record: BaseEntity): FormCountPlan {
    const entity = record.EntityInfo;
    return BuildFormCountPlan({
      Record: record,
      Entity: entity,
      IsaChildEntityIDs: (entity.ChildEntities ?? []).map((child) => child.ID),
      HiddenSectionKeys: this.contributionHiddenSectionKeys(),
      Contributions: this.countContributions(),
      IncludeAttachments: this.AttachmentsAvailable,
    });
  }

  /**
   * The contributions the rail files, with their metadata, for counting. Counts, badges and
   * whenEmpty key off the section the user sees: `sectionKey` when the panel names one, else
   * its contribution key.
   */
  private countContributions(): FormCountContribution[] {
    return [...this.resolvedContributions().RailItems].map(([key, reg]) => ({
      SectionKey: reg.Metadata.sectionKey?.trim() || key,
      Metadata: reg.Metadata,
    }));
  }

  private applyBadgeVisibility(plan: FormCountPlan): void {
    const form = this.Fc;
    if (!form?.SetSectionBadgeVisible) return;
    const suppressed = new Set(plan.SuppressedBadgeKeys);
    for (const target of plan.Sections) form.SetSectionBadgeVisible(target.SectionKey, !suppressed.has(target.SectionKey));
    for (const key of suppressed) form.SetSectionBadgeVisible(key, false);
  }

  private applyFormCounts(counts: FormCountResults): void {
    const tags = counts.System.get('tags');
    if (tags !== undefined) this.TagCount = tags;
    const attachments = counts.System.get('attachments');
    if (attachments !== undefined) this.AttachmentCount = attachments;
    const versions = counts.System.get('versions');
    if (versions !== undefined) this.VersionCount = versions;
    // Each call fires SectionRowCountChanged → onSectionRowCountChanged; the
    // chrome re-resolve is debounced, so this is one pass however many sections.
    for (const [key, count] of counts.Sections) this.Fc?.SetSectionRowCount?.(key, count);
  }

  /**
   * A section's count changed (prefetch, grid load, manual grid refresh, or a
   * contribution reporting). Re-resolve chrome when it crosses zero for a section
   * whose `whenEmpty` is not 'show'.
   */
  private onSectionRowCountChanged(e: { SectionKey: string; RowCount: number; Previous: number | undefined }): void {
    if (e.RowCount > 0) this.stickySectionKeys.add(e.SectionKey);
    this.cdr.markForCheck();
    const target = this.countPlan?.Sections.find((t) => t.SectionKey === e.SectionKey);
    if (!target || target.WhenEmpty === 'show') return;
    const crossedZero = e.Previous === undefined || (e.Previous === 0) !== (e.RowCount === 0);
    if (crossedZero) this.scheduleChromeResolve();
  }

  private refreshEmptySectionBehavior(): Map<string, 'hide' | 'more'> {
    this.emptySectionBehavior = this.computeEmptySectionBehavior();
    return this.emptySectionBehavior;
  }

  /** `whenEmpty` outcome for the current state. Fail open everywhere. */
  private computeEmptySectionBehavior(): Map<string, 'hide' | 'more'> {
    const sticky = new Set(this.stickySectionKeys);
    // Never hide what the user has open in the left-nav rail.
    const active = this.chrome.ActiveGroupKey;
    const activeGroup = active ? this.chrome.Spec.Groups.find((g) => g.Key === active && !g.IsMore) : undefined;
    for (const key of activeGroup?.SectionKeys ?? (active ? [active] : [])) sticky.add(key);
    return ResolveEmptySectionBehavior({
      Targets: this.countPlan?.Sections ?? [],
      CountOf: (key) => this.Fc?.PeekSectionRowCount?.(key),
      Phase: this.countPhase,
      ShowEmptyFields: this.EffectiveShowEmptyFields,
      StickyKeys: sticky,
    });
  }

  /**
   * Queries the count of linked attachments for the current entity + record
   * and updates the AttachmentCount badge on the toolbar.
   */
  private async loadAttachmentCount(record: BaseEntity): Promise<void> {
    if (!this.AttachmentsAvailable) return;
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const result = await rv.RunView({
        EntityName: 'MJ: File Entity Record Links',
        ExtraFilter: `EntityID='${EscapeSQLString(record.EntityInfo.ID)}' AND RecordID='${EscapeSQLString(record.PrimaryKey.Values())}'`,
        ResultType: 'count_only'
      });
      if (result.Success && !this.destroyed) {
        this.AttachmentCount = result.TotalRowCount ?? 0;
        this.cdr.detectChanges();
      }
    } catch (e) {
      // Non-critical — the badge keeps its last value.
      LogError(`Toolbar badge count failed for ${record.EntityInfo.Name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * Queries the count of tagged items for the current entity + record
   * and updates the TagCount badge on the toolbar.
   */
  private async loadTagCount(record: BaseEntity): Promise<void> {
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      // count_only is never cached, so it cannot poison the Tags panel's full load.
      const result = await rv.RunView({
        EntityName: 'MJ: Tagged Items',
        ExtraFilter: `EntityID='${EscapeSQLString(record.EntityInfo.ID)}' AND RecordID='${EscapeSQLString(record.PrimaryKey.Values())}'`,
        ResultType: 'count_only'
      });
      if (result.Success && !this.destroyed) {
        this.TagCount = result.TotalRowCount ?? 0;
        this.cdr.detectChanges();
      }
    } catch (e) {
      // Non-critical — the badge keeps its last value.
      LogError(`Toolbar badge count failed for ${record.EntityInfo.Name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * Queries the count of record change entries for the current entity + record
   * and updates the VersionCount badge on the toolbar.
   */
  private async loadVersionCount(record: BaseEntity): Promise<void> {
    if (!record.EntityInfo.TrackRecordChanges) return;
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const result = await rv.RunView({
        EntityName: 'MJ: Record Changes',
        ExtraFilter: `EntityID='${EscapeSQLString(record.EntityInfo.ID)}' AND RecordID='${EscapeSQLString(record.PrimaryKey.ToConcatenatedString())}'`,
        ResultType: 'count_only'
      });
      if (result.Success && !this.destroyed) {
        this.VersionCount = result.TotalRowCount ?? 0;
        this.cdr.detectChanges();
      }
    } catch (e) {
      // Non-critical — the badge keeps its last value.
      LogError(`Toolbar badge count failed for ${record.EntityInfo.Name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ---- Toolbar Event Handlers ----

  /**
   * Navigation events are always re-emitted for the host app to handle.
   */
  OnNavigate(event: FormNavigationEvent): void {
    this.Navigate.emit(event);
  }

  /**
   * Edit mode change: delegate to FormComponent if available, otherwise re-emit.
   */
  OnEditModeChange(editMode: boolean): void {
    const leavesPreview = editMode && this.ActiveVersionPreview !== null;
    if (leavesPreview) {
      this.OnExitVersionPreview(true);
    }
    if (!editMode) {
      this.recordRefresh.ClearAllConflicts();
    }
    if (this.Fc) {
      if (editMode) {
        this.Fc.StartEditMode();
      } else {
        this.Fc.EndEditMode();
      }
      this.cdr.markForCheck();
    } else {
      this.EditModeChange.emit(editMode);
    }
    if (leavesPreview) {
      this.mergePendingRemoteUpdate();
    }
  }

  /** True when the current user can update/layer all pending direct-edit overrides. */
  public get CanDirectEditUpdateOverride(): boolean {
    return this.MetadataOverridesCoordinator.CanResolveDirectEdit(
      this.PendingDirectEditOverrides,
      'update-override',
    );
  }

  /** True when the current user can delete/disable all pending direct-edit overrides. */
  public get CanDirectEditRemoveOverride(): boolean {
    return this.MetadataOverridesCoordinator.CanResolveDirectEdit(
      this.PendingDirectEditOverrides,
      'remove-override',
    );
  }

  /**
   * Save: validates first and enforces the Decision 3 direct-edit prompt when a user modifies
   * a field governed by an active Metadata Override (both full-page and overlay forms).
   */
  async OnSaveRequested(): Promise<void> {
    if (this.Fc?.SaveRecord) {
      // BaseFormComponent.SaveRecord validates first, then invokes this.beforeSaveInterceptor
      // before InternalSaveRecord — ensuring invalid records never prompt or mutate overrides.
      await this.executeRecordSave();
      return;
    }

    // Standalone container mode (no FormComponent): validate record before opening Decision 3 modal.
    const record = this.EffectiveRecord;
    if (record?.IsSaved && !this.MetadataOverridesCoordinator.IsApplyingOverrideSave) {
      const validation = typeof record.ValidateAsync === 'function'
        ? await record.ValidateAsync()
        : typeof record.Validate === 'function'
          ? record.Validate()
          : { Success: true };
      if (!validation.Success) {
        this.SaveRequested.emit();
        return;
      }
      if (this.interceptBeforeSave()) {
        return;
      }
    }
    await this.executeRecordSave();
  }

  /**
   * Applies the admin's chosen Decision 3 resolution ('update-override' or 'remove-override')
   * after validating the target record, then saves the record inside the anti-loop guard.
   */
  async OnResolveDirectEditOverride(resolution: DirectEditOverrideResolution): Promise<void> {
    const record = this.EffectiveRecord;
    if (!record || this.PendingDirectEditOverrides.length === 0 || this.IsResolvingDirectEditOverride) {
      return;
    }

    this.IsResolvingDirectEditOverride = true;
    this.DirectEditOverrideError = null;
    this.cdr.markForCheck();
    try {
      // Validate the target record BEFORE mutating any Metadata Override rows so failed validation
      // never leaves override state mutated while the target record remains unsaved.
      const validation = this.Fc?.ValidateAsync
        ? await this.Fc.ValidateAsync()
        : typeof record.ValidateAsync === 'function'
          ? await record.ValidateAsync()
          : typeof record.Validate === 'function'
            ? record.Validate()
            : { Success: true, Errors: [] };
      if (!validation.Success) {
        const firstError = Array.isArray(validation.Errors) && validation.Errors.length > 0
          ? validation.Errors[0].Message
          : 'Please resolve record validation errors before updating Metadata Overrides.';
        this.DirectEditOverrideError = firstError;
        this.cdr.markForCheck();
        return;
      }

      const result = await this.MetadataOverridesCoordinator.ApplyDirectEditResolution(
        record,
        this.PendingDirectEditOverrides,
        resolution,
      );
      if (!result.Success) {
        this.DirectEditOverrideError = result.Message;
        this.cdr.markForCheck();
        return;
      }

      const saved = await this.MetadataOverridesCoordinator.RunInsideOverrideApplyGuard(() =>
        this.executeRecordSave(),
      );
      if (!saved) {
        this.DirectEditOverrideError =
          record.LatestResult?.CompleteMessage ||
          record.LatestResult?.Message ||
          'Failed saving the target record. Review validation errors and try again.';
        this.cdr.markForCheck();
        return;
      }

      this.clearDirectEditPrompt();
    } finally {
      this.IsResolvingDirectEditOverride = false;
      this.cdr.markForCheck();
    }
  }

  /**
   * Allows a user with target-record edit permission (but without Metadata Override management
   * permission) to acknowledge the override notice and proceed with saving the record instead
   * of being dead-ended by disabled buttons.
   */
  async OnSaveDirectEditWithoutOverrideChange(): Promise<void> {
    const record = this.EffectiveRecord;
    if (!record || this.PendingDirectEditOverrides.length === 0 || this.IsResolvingDirectEditOverride) {
      return;
    }

    this.IsResolvingDirectEditOverride = true;
    this.DirectEditOverrideError = null;
    this.cdr.markForCheck();
    try {
      const saved = await this.MetadataOverridesCoordinator.RunInsideOverrideApplyGuard(() =>
        this.executeRecordSave(),
      );
      if (!saved) {
        this.DirectEditOverrideError =
          record.LatestResult?.CompleteMessage ||
          record.LatestResult?.Message ||
          'Failed saving the target record.';
        this.cdr.markForCheck();
        return;
      }
      this.clearDirectEditPrompt();
    } finally {
      this.IsResolvingDirectEditOverride = false;
      this.cdr.markForCheck();
    }
  }

  /** Dismisses the Decision 3 direct-edit override prompt without saving. */
  OnCancelDirectEditOverride(): void {
    if (this.IsResolvingDirectEditOverride) {
      return;
    }
    this.clearDirectEditPrompt();
  }

  private interceptBeforeSave(): boolean {
    if (this.MetadataOverridesCoordinator.IsApplyingOverrideSave || !this.EffectiveRecord?.IsSaved) {
      return false;
    }
    const dirtyOverridden = this.MetadataOverridesCoordinator.FindDirtyOverriddenFields(this.EffectiveRecord);
    if (dirtyOverridden.length === 0) {
      return false;
    }
    this.PendingDirectEditOverrides = dirtyOverridden;
    this.DirectEditOverrideError = null;
    this.attachDirectEditEscapeListener();
    this.cdr.markForCheck();
    return true;
  }

  private clearDirectEditPrompt(): void {
    this.PendingDirectEditOverrides = [];
    this.DirectEditOverrideError = null;
    this.detachDirectEditEscapeListener();
    this.cdr.markForCheck();
  }

  private syncBeforeSaveInterceptor(form: BaseFormComponent | null): void {
    if (this.registeredInterceptorForm && typeof this.registeredInterceptorForm.ClearBeforeSaveInterceptor === 'function') {
      this.registeredInterceptorForm.ClearBeforeSaveInterceptor(this.beforeSaveInterceptor);
    }
    this.registeredInterceptorForm = form;
    if (form && typeof form.RegisterBeforeSaveInterceptor === 'function') {
      form.RegisterBeforeSaveInterceptor(this.beforeSaveInterceptor);
    }
  }

  private attachDirectEditEscapeListener(): void {
    this.detachDirectEditEscapeListener();
    if (typeof window === 'undefined') {
      return;
    }
    const onKeydown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && this.PendingDirectEditOverrides.length > 0) {
        event.preventDefault();
        event.stopPropagation();
        this.OnCancelDirectEditOverride();
      }
    };
    window.addEventListener('keydown', onKeydown, true);
    this.removeDirectEditEscapeListener = () => {
      window.removeEventListener('keydown', onKeydown, true);
    };
  }

  private detachDirectEditEscapeListener(): void {
    if (this.removeDirectEditEscapeListener) {
      this.removeDirectEditEscapeListener();
      this.removeDirectEditEscapeListener = null;
    }
  }

  private async executeRecordSave(): Promise<boolean> {
    if (this.Fc?.SaveRecord) {
      // Mark as saving to prevent double-click
      this.IsSaving = true;
      this.cdr.markForCheck();

      let saved = false;
      try {
        this.lastLocalSaveAt = Date.now();
        saved = await this.Fc.SaveRecord(true);
        if (!saved) {
          return false;
        }
        this.lastLocalSaveAt = Date.now();
        this.localSaveEpoch++;
        this.recordRefresh.ClearAllConflicts();

        // After successful save, refresh version count badge and record changes drawer
        this.refreshAfterSave();
        return true;
      } finally {
        this.lastLocalSaveAt = Date.now();
        // Use microtask timing to avoid ExpressionChangedAfterItHasBeenCheckedError
        await Promise.resolve();
        this.ngZone.run(() => {
          this.IsSaving = false;
          this.cdr.markForCheck();
        });
        this.settlePendingRemoteUpdate(saved);
      }
    } else {
      this.SaveRequested.emit();
      return true;
    }
  }

  /**
   * Refreshes the version count badge and record changes drawer after a save.
   * The save operation creates a new RecordChange entry server-side, so we need
   * to update the UI to reflect the new version.
   */
  private refreshAfterSave(): void {
    const record = this.EffectiveRecord;
    if (record?.IsSaved) {
      void this.MetadataOverridesCoordinator.LoadForRecord(record, this.ProviderToUse, true);
    }
    if (record?.IsSaved && this.CommentsCoordinator.IsLoaded) {
      void this.CommentsCoordinator.LoadForRecord(record, this.ProviderToUse, true);
    }
    if (!record?.EntityInfo?.TrackRecordChanges) return;

    // Refresh version count badge
    this.loadVersionCount(record);

    // If the record changes drawer is open, refresh it too
    if (this.ShowRecordChanges && this.recordChangesDrawer) {
      this.recordChangesDrawer.Refresh();
    }
  }

  /**
   * Cancel: delegate to FormComponent if available, otherwise re-emit.
   */
  OnCancelRequested(): void {
    this.recordRefresh.ClearAllConflicts();
    if (this.Fc?.CancelEdit) {
      this.Fc.CancelEdit();
      this.cdr.markForCheck();
    } else {
      this.CancelRequested.emit();
    }
  }

  /**
   * Refresh: delegate to FormComponent if available, otherwise re-emit.
   * Badge reload + related-grid fan-out happen on `RecordRefreshed` so
   * `host.Refresh()` (which calls `RefreshRecord()` directly) still notifies.
   */
  async OnRefreshRequested(): Promise<void> {
    if (this.Fc?.RefreshRecord) {
      this.IsRefreshing = true;
      this.cdr.markForCheck();

      try {
        await this.Fc.RefreshRecord();
      } finally {
        await Promise.resolve();
        this.ngZone.run(() => {
          this.IsRefreshing = false;
          this.cdr.markForCheck();
        });
      }
    } else {
      this.RefreshRequested.emit();
    }
  }

  /**
   * After the form reloads the parent record: refresh chrome that is not
   * the record itself (badges, open history drawer) and broadcast to
   * in-form listeners (related grids, IS-A panel, custom panels).
   */
  private onFormRecordRefreshed(record: BaseEntity): void {
    this.badgeCountsLoaded = false;
    this.loadBadgeCounts();
    if (this.ShowRecordChanges && this.recordChangesDrawer) {
      this.recordChangesDrawer.Refresh();
    }
    this.recordRefresh.Notify(record);
  }

  /**
   * Listens for cross-tab (`remote-invalidate`) and cross-instance (`save`) BaseEntity events
   * for the currently open record.
   *
   * - When NOT in Edit Mode (and clean): auto-refreshes the record in place, highlights any
   *   changed fields via {@link FormRecordRefreshCoordinator.NotifyRemoteUpdate}, and displays
   *   a non-intrusive slide-in pill that auto-dismisses after a few seconds.
   * - When IN Edit Mode (or dirty): never overwrites unsaved work; shows a non-intrusive notice
   *   pill offering a one-click Reload action.
   */
  private wireRemoteRecordInvalidation(): void {
    MJGlobal.Instance.GetEventListener(false)
      .pipe(takeUntil(this.destroy$))
      .subscribe((e) => {
        if (this.destroyed || e.eventCode !== BaseEntity.BaseEventCode) return;
        const entityEvt = e.args as BaseEntityEvent | undefined;
        if (!entityEvt) return;

        const record = this.EffectiveRecord;
        if (!record || !record.IsSaved || !record.EntityInfo) return;

        if (entityEvt.type === 'save' && entityEvt.baseEntity === record) {
          this.lastLocalSaveAt = Date.now();
          this.localSaveEpoch++;
          return;
        }

        let matchesCurrentRecord = false;
        if (entityEvt.type === 'remote-invalidate') {
          // Ignore server echo from a save that just occurred on this form instance
          if (Date.now() - this.lastLocalSaveAt < 2000) return;

          const payload = entityEvt.payload as {
            action?: 'save' | 'delete';
            entityName?: string;
            primaryKeyValues?: string;
          } | undefined;
          const eventEntityName = entityEvt.entityName || payload?.entityName;
          if (!payload || payload.action !== 'save' || !eventEntityName || !payload.primaryKeyValues) return;
          if (eventEntityName.trim().toLowerCase() !== record.EntityInfo.Name.trim().toLowerCase()) return;
          matchesCurrentRecord = this.matchesRemotePrimaryKey(record, payload.primaryKeyValues);
        } else if (entityEvt.type === 'save' && entityEvt.baseEntity && entityEvt.baseEntity !== record) {
          if (entityEvt.baseEntity.EntityInfo?.Name === record.EntityInfo.Name) {
            matchesCurrentRecord = entityEvt.baseEntity.PrimaryKey.Equals(record.PrimaryKey);
          }
        }

        if (!matchesCurrentRecord || this.IsSaving) return;

        if (this.ActiveVersionPreview || this.liveRecordPreviewStash) {
          this.pendingRemoteRefreshRecord = record;
          return;
        }

        if (this.remoteRefreshInFlight) return;

        this.ngZone.run(() => {
          if (this.EffectiveEditMode || this.EffectiveIsDirty) {
            void this.PerformLiveEditModeMerge(record);
          } else {
            void this.performLiveRemoteRefresh(record);
          }
        });
      });
  }

  private matchesRemotePrimaryKey(record: BaseEntity, primaryKeyValuesRaw: string): boolean {
    const trimmed = primaryKeyValuesRaw.trim();
    if (!trimmed) return false;
    // MJServer serializes primaryKeyValues as JSON.stringify(entityObject.PrimaryKey.KeyValuePairs)
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as Array<{ FieldName?: string; Value?: unknown }>;
        if (Array.isArray(parsed) && parsed.length > 0) {
          const pairs = parsed
            .filter((kv): kv is { FieldName: string; Value: unknown } => typeof kv?.FieldName === 'string')
            .map((kv) => new KeyValuePair(kv.FieldName, kv.Value));
          if (pairs.length > 0) {
            const incomingKey = CompositeKey.FromKeyValuePairs(pairs);
            if (incomingKey.Equals(record.PrimaryKey)) return true;
            if (pairs.length === 1 && UUIDsEqual(String(pairs[0].Value ?? ''), String(record.PrimaryKey.Values()))) {
              return true;
            }
          }
        }
      } catch {
        // Fall through to URL segment / string comparisons below
      }
    }
    const incomingFromSegment = CompositeKey.FromURLSegment(record.EntityInfo, trimmed);
    return (
      incomingFromSegment.Equals(record.PrimaryKey) ||
      UUIDsEqual(trimmed, record.PrimaryKey.ToConcatenatedString()) ||
      UUIDsEqual(trimmed, String(record.PrimaryKey.Values()))
    );
  }

  private async performLiveRemoteRefresh(record: BaseEntity): Promise<void> {
    if (this.ActiveVersionPreview || this.liveRecordPreviewStash) {
      this.pendingRemoteRefreshRecord = record;
      return;
    }
    if (this.remoteRefreshInFlight || this.destroyed) return;
    this.remoteRefreshInFlight = true;
    try {
      const beforeValues: Record<string, unknown> = { ...record.GetAll() };
      const refreshed = await record.Refresh();
      if (!refreshed || this.destroyed || this.EffectiveRecord !== record) return;

      if (this.ActiveVersionPreview || this.liveRecordPreviewStash) {
        this.syncPreviewStashWithRefreshedRecord(record);
        return;
      }

      const afterValues: Record<string, unknown> = record.GetAll();
      const changedFieldSet = new Set<string>();
      const changedLabels: string[] = [];

      for (const field of record.EntityInfo.Fields) {
        const beforeVal = beforeValues[field.Name];
        const afterVal = afterValues[field.Name];
        const beforeStr = beforeVal instanceof Date ? beforeVal.toISOString() : String(beforeVal ?? '');
        const afterStr = afterVal instanceof Date ? afterVal.toISOString() : String(afterVal ?? '');
        if (beforeStr !== afterStr) {
          changedFieldSet.add(field.Name.toLowerCase());
          if (field.CodeName) {
            changedFieldSet.add(field.CodeName.toLowerCase());
          }
          if (!field.Name.startsWith('__mj_')) {
            changedLabels.push(field.DisplayNameOrName);
          }
        }
      }

      this.badgeCountsLoaded = false;
      this.loadBadgeCounts();
      if (this.ShowRecordChanges && this.recordChangesDrawer) {
        this.recordChangesDrawer.Refresh();
      }
      this.recordRefresh.NotifyRemoteUpdate(record, changedFieldSet);
      this.scheduleChromeResolve();

      const summary =
        changedLabels.length === 1
          ? `Updated live · ${changedLabels[0]} changed`
          : changedLabels.length > 1
            ? `Updated live · ${changedLabels.slice(0, 2).join(', ')}${changedLabels.length > 2 ? ` +${changedLabels.length - 2} more` : ''} changed`
            : 'Updated live';

      this.showRemoteUpdatePill(
        {
          Kind: 'refreshed',
          Summary: summary,
          ChangedFields: changedLabels,
        },
        true,
      );

      this.Fc?.cdr?.detectChanges();
      this.cdr.detectChanges();
    } catch (err) {
      LogError(`Live form auto-refresh failed for ${record.EntityInfo.Name}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.remoteRefreshInFlight = false;
    }
  }

  /**
   * Performs a field-by-field live merge when a remote update arrives while the user is in Edit Mode:
   * - Clean fields (`!field.Dirty`) whose server value changed are silently auto-merged in place and stay clean.
   * - Dirty fields (`field.Dirty`) whose current user edit matches the new server value converge cleanly.
   * - Dirty fields (`field.Dirty`) whose current user edit differs from the new server value preserve the user's
   *   edit, update `OldValue` to the new server baseline, and raise a {@link FormFieldConflict}.
   */
  public async PerformLiveEditModeMerge(record: BaseEntity): Promise<void> {
    if (this.ActiveVersionPreview || this.liveRecordPreviewStash) {
      this.pendingRemoteRefreshRecord = record;
      return;
    }
    if (this.remoteRefreshInFlight || this.destroyed || this.IsSaving || this.EffectiveRecord !== record) {
      return;
    }

    const startSaveEpoch = this.localSaveEpoch;
    this.remoteRefreshInFlight = true;
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const pk = record.PrimaryKey as (CompositeKey & { WhereClause?: () => string }) | undefined;
      const whereClause =
        typeof pk?.ToWhereClause === 'function'
          ? pk.ToWhereClause()
          : typeof pk?.WhereClause === 'function'
            ? pk.WhereClause()
            : '';
      const result = await rv.RunView<Record<string, unknown>>({
        EntityName: record.EntityInfo.Name,
        ExtraFilter: whereClause,
        ResultType: 'simple',
        BypassCache: true,
        MaxRows: 1,
        SkipTotalRowCount: true,
      });

      if (
        !result?.Success ||
        !Array.isArray(result.Results) ||
        result.Results.length === 0 ||
        this.destroyed ||
        this.EffectiveRecord !== record ||
        this.localSaveEpoch !== startSaveEpoch
      ) {
        return;
      }
      if (this.IsSaving || this.ActiveVersionPreview || this.liveRecordPreviewStash) {
        this.pendingRemoteRefreshRecord = record;
        return;
      }

      const remoteRow = result.Results[0];
      const changedFieldSet = new Set<string>();
      const autoMergedPreviousValues = new Map<string, unknown>();
      const conflicts = new Map<string, FormFieldConflict>();
      const autoMergedLabels: string[] = [];
      const conflictLabels: string[] = [];

      for (const field of record.Fields) {
        if (!(field.Name in remoteRow)) {
          continue;
        }
        const remoteVal = remoteRow[field.Name];

        // Always update system timestamp fields (__mj_UpdatedAt, __mj_CreatedAt)
        if (field.Name.startsWith('__mj_')) {
          if (this.formatComparableValue(remoteVal) !== this.formatComparableValue(field.Value)) {
            if (field.ReadOnly && typeof field.ResetNeverSetFlag === 'function') {
              field.ResetNeverSetFlag();
            }
            field.Value = remoteVal;
            field.ResetOldValue();
          }
          continue;
        }

        const remoteDiffersFromBaseline =
          this.formatComparableValue(remoteVal) !== this.formatComparableValue(field.OldValue);
        if (!remoteDiffersFromBaseline) {
          continue;
        }

        if (!field.Dirty) {
          // Clean locally: silently auto-merge and keep Dirty === false
          const previousVal = field.Value;
          autoMergedPreviousValues.set(field.Name.toLowerCase(), previousVal);
          if (field.CodeName) {
            autoMergedPreviousValues.set(field.CodeName.toLowerCase(), previousVal);
          }
          if (field.ReadOnly && typeof field.ResetNeverSetFlag === 'function') {
            field.ResetNeverSetFlag();
          }
          field.Value = remoteVal;
          field.ResetOldValue();
          changedFieldSet.add(field.Name.toLowerCase());
          if (field.CodeName) {
            changedFieldSet.add(field.CodeName.toLowerCase());
          }
          const fieldWithLabel = field as EntityField & { DisplayNameOrName?: string };
          autoMergedLabels.push(
            field.EntityFieldInfo?.DisplayNameOrName || fieldWithLabel.DisplayNameOrName || field.Name
          );
        } else {
          // Dirty locally: check if user edit converged with remote value
          if (this.formatComparableValue(field.Value) === this.formatComparableValue(remoteVal)) {
            field.Value = remoteVal;
            field.ResetOldValue();
            this.recordRefresh.ResolveConflict(field.Name);
          } else {
            // True conflict: preserve user's edit, update OldValue baseline to remoteVal
            const previousServerValue = field.OldValue;
            const userVal = field.Value;
            field.Value = remoteVal;
            field.ResetOldValue();
            field.Value = userVal;

            const conflict: FormFieldConflict = {
              fieldName: field.Name,
              previousServerValue,
              incomingServerValue: remoteVal,
              localEditedValue: userVal,
            };
            conflicts.set(field.Name.toLowerCase(), conflict);
            changedFieldSet.add(field.Name.toLowerCase());
            if (field.CodeName) {
              changedFieldSet.add(field.CodeName.toLowerCase());
            }
            const fieldWithLabel = field as EntityField & { DisplayNameOrName?: string };
            conflictLabels.push(
              field.EntityFieldInfo?.DisplayNameOrName || fieldWithLabel.DisplayNameOrName || field.Name
            );
          }
        }
      }

      if (changedFieldSet.size > 0 || conflicts.size > 0) {
        this.recordRefresh.NotifyRemoteUpdate(
          record,
          changedFieldSet,
          autoMergedPreviousValues,
          conflicts,
        );
      }

      if (conflictLabels.length > 0 && autoMergedLabels.length > 0) {
        this.showRemoteUpdatePill(
          {
            Kind: 'stale-while-editing',
            Summary: `${autoMergedLabels.length} field${autoMergedLabels.length === 1 ? '' : 's'} updated live · ${conflictLabels.length} ${conflictLabels.length === 1 ? 'conflict needs' : 'conflicts need'} review`,
            ChangedFields: [...autoMergedLabels, ...conflictLabels],
          },
          false,
        );
      } else if (conflictLabels.length > 0) {
        this.showRemoteUpdatePill(
          {
            Kind: 'stale-while-editing',
            Summary: `${conflictLabels.length} ${conflictLabels.length === 1 ? 'conflict needs' : 'conflicts need'} review (${conflictLabels.slice(0, 2).join(', ')})`,
            ChangedFields: conflictLabels,
          },
          false,
        );
      } else if (autoMergedLabels.length > 0) {
        const summary =
          autoMergedLabels.length === 1
            ? `Updated live · ${autoMergedLabels[0]} changed`
            : `Updated live · ${autoMergedLabels.slice(0, 2).join(', ')}${autoMergedLabels.length > 2 ? ` +${autoMergedLabels.length - 2} more` : ''} changed`;
        this.showRemoteUpdatePill(
          {
            Kind: 'refreshed',
            Summary: summary,
            ChangedFields: autoMergedLabels,
          },
          true,
        );
      }

      this.Fc?.cdr?.detectChanges();
      this.cdr.detectChanges();
    } catch (err) {
      LogError(`Live edit-mode merge failed for ${record.EntityInfo.Name}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.remoteRefreshInFlight = false;
    }
  }

  private formatComparableValue(val: unknown): string {
    if (val === null || val === undefined) {
      return '';
    }
    if (val instanceof Date) {
      return isNaN(val.getTime()) ? '' : val.toISOString();
    }
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(trimmed)) {
        const parsed = new Date(trimmed);
        if (!isNaN(parsed.getTime())) {
          return parsed.toISOString();
        }
      }
      return trimmed;
    }
    return String(val);
  }

  private showRemoteUpdatePill(
    pill: { Kind: 'refreshed' | 'stale-while-editing'; Summary: string; ChangedFields: string[] },
    autoDismiss: boolean,
  ): void {
    if (this.remoteUpdatePillTimer) {
      clearTimeout(this.remoteUpdatePillTimer);
      this.remoteUpdatePillTimer = null;
    }
    this.RemoteUpdatePill = pill;
    this.cdr.markForCheck();
    if (autoDismiss) {
      this.remoteUpdatePillTimer = setTimeout(() => {
        this.remoteUpdatePillTimer = null;
        if (!this.destroyed) {
          this.RemoteUpdatePill = null;
          this.cdr.markForCheck();
        }
      }, 4500);
    }
  }

  public OnDismissRemoteUpdatePill(): void {
    if (this.remoteUpdatePillTimer) {
      clearTimeout(this.remoteUpdatePillTimer);
      this.remoteUpdatePillTimer = null;
    }
    this.RemoteUpdatePill = null;
    this.cdr.markForCheck();
  }

  public async OnReloadFromRemotePill(): Promise<void> {
    this.OnDismissRemoteUpdatePill();
    const record = this.EffectiveRecord;
    if (!record) return;
    if (this.Fc && this.EffectiveEditMode) {
      this.Fc.EndEditMode();
    }
    await this.performLiveRemoteRefresh(record);
  }

  /**
   * Delete, Favorite, History, Lists, ShowChanges: always re-emit for host app.
   */
  OnDeleteRequested(): void {
    this.DeleteRequested.emit();
  }

  OnFavoriteToggled(): void {
    this.FavoriteToggled.emit();
  }

  OnHistoryRequested(): void {
    // Check if event should be cancelled
    const beforeEvent = new BeforeHistoryViewEventArgs();
    this.BeforeHistoryView.emit(beforeEvent);
    if (beforeEvent.Cancel) return;

    // Ensure live record fields are restored before opening the history/restore drawer
    this.restoreLiveRecordFromPreviewStash(this.EffectiveRecord);

    // If not cancelled, show built-in record changes drawer
    this.ShowRecordChanges = true;
    this.cdr.markForCheck();

    // Also emit for backward compatibility
    this.HistoryRequested.emit();
  }

  OnListManagementRequested(): void {
    // Check if event should be cancelled
    const beforeEvent = new BeforeListManagementEventArgs();
    this.BeforeListManagement.emit(beforeEvent);
    if (beforeEvent.Cancel) return;

    // If not cancelled, show built-in list management dialog
    this.ShowListManagement = true;
    this.cdr.markForCheck();

    // Also emit for backward compatibility
    this.ListManagementRequested.emit();
  }

  OnTagsPanelToggled(): void {
    this.ShowTagsPanel = !this.ShowTagsPanel;
    this.cdr.detectChanges();
  }

  OnTagsPanelClosed(): void {
    this.ShowTagsPanel = false;
    this.cdr.detectChanges();

    // Refresh tag count — tags may have been added/removed while panel was open
    const record = this.EffectiveRecord;
    if (record?.EntityInfo) {
      this.loadTagCount(record);
    }
  }

  /**
   * Handles live tag count updates from the tags panel component.
   */
  OnTagCountChanged(count: number): void {
    this.TagCount = count;
    this.cdr.markForCheck();
  }

  OnTagsPanelWidthChanged(width: number): void {
    this.TagsPanelWidth = width;
    UserInfoEngine.Instance.SetSettingDebounced(MjRecordFormContainerComponent.TAGS_WIDTH_KEY, String(width));
  }

  OnToggleRecordLinks(): void {
    this.ShowRecordLinks = !this.ShowRecordLinks;
    this.cdr.detectChanges();
  }

  OnRecordLinksClosed(): void {
    this.ShowRecordLinks = false;
    this.cdr.detectChanges();
  }

  OnLinkCountChanged(count: number): void {
    this.LinkCount = count;
    this.cdr.markForCheck();
  }

  OnToggleRecordComments(): void {
    const nextOpen = !this.ShowRecordComments;
    this.ShowRecordComments = nextOpen;
    this.CommentsCoordinator.SetDrawerOpen(nextOpen, null);
    this.cdr.detectChanges();
  }

  OnRecordCommentsClosed(): void {
    this.ShowRecordComments = false;
    this.CommentsCoordinator.SetDrawerOpen(false);
    this.cdr.detectChanges();
  }

  OnCommentCountChanged(count: number): void {
    this.CommentCount = count;
    this.cdr.markForCheck();
  }

  OnCommentsPanelWidthChanged(width: number): void {
    this.CommentsPanelWidth = width;
    UserInfoEngine.Instance.SetSettingDebounced(MjRecordFormContainerComponent.COMMENTS_WIDTH_KEY, String(width));
  }

  /**
   * Navigates the form to the field, section, or left-nav rail group targeted by a comment anchor:
   * switches the active left-nav rail group if needed, expands the target collapsible section,
   * scrolls the element into view, and applies a brief highlight pulse.
   */
  public OnNavigateToCommentAnchor(req: FormCommentAnchorNavigationRequest): void {
    let anchorType: FormAnchorTargetRequest['AnchorType'] | null = null;
    if (req.AnchorType === 'Field') {
      anchorType = 'Field';
    } else if (req.AnchorType === 'Section' || (req.AnchorType === 'Contribution' && req.SectionKey)) {
      anchorType = 'Section';
    } else if (req.GroupKey) {
      anchorType = 'RailGroup';
    }
    if (!anchorType) return;

    void this.NavigateToTourAnchor({
      AnchorType: anchorType,
      AnchorKey: req.AnchorKey ?? req.GroupKey ?? '',
      SectionKey: req.SectionKey ?? undefined,
      GroupKey: req.GroupKey ?? undefined,
      Pulse: true,
    }).then(() => {
      if (this.destroyed || !req.ConversationID) return;
      const hostEl: HTMLElement | null = this.host?.nativeElement ?? null;
      if (!hostEl) return;
      const escapedConv = req.ConversationID.replace(/["\\]/g, '\\$&');
      const threadEl = hostEl.querySelector<HTMLElement>(
        `mj-record-comments [data-conversation-id="${escapedConv}"]`,
      );
      if (threadEl) {
        threadEl.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        threadEl.classList.add('mj-forms-comment-anchor-pulse');
        setTimeout(() => {
          threadEl.classList.remove('mj-forms-comment-anchor-pulse');
        }, 1800);
      }
    });
  }

  /**
   * Navigates the form to the field, section, left-nav rail group, or toolbar action targeted
   * by a Guided Tour step, returning the settled target element so spotlight cutouts and Floating UI
   * popovers align after rail-switching, section expansion, and scrolling settle.
   */
  public NavigateToTourAnchor(req: FormAnchorTargetRequest): Promise<HTMLElement | null> {
    const adapter: FormAnchorHostAdapter = {
      HostElement: this.host?.nativeElement ?? null,
      IsDestroyed: this.destroyed,
      ChromeLayout: this.ChromeLayout,
      MoreExpanded: this.MoreExpanded,
      FirstClassGroups: this.ChromeFirstClassGroups,
      MoreItems: this.ChromeMoreItems,
      GetAllChromePanels: () => this.allChromePanels(),
      ActivateChromeGroup: (groupKey: string) => this.OnChromeGroupActivate(groupKey),
      ToggleMoreFolder: () => this.chrome.ToggleMoreFolder(),
      ExpandSection: (sectionKey: string) => this.Fc?.SetSectionExpanded?.(sectionKey, true),
      DetectChanges: () => this.cdr.detectChanges(),
    };
    return NavigateToFormAnchor(adapter, req);
  }

  OnLinksSummaryChanged(summary: FormAgentLinksSummary): void {
    this.LinksSummary = summary;
    this.scheduleChromeResolve();
    this.cdr.markForCheck();
  }

  OnAskAIRequested(): void {
    // Publish the freshest composition snapshot (including current dirty edits + links) before opening AI
    this.resolveChrome();
    this.Fc?.AskAIRequested.emit();
    this.AskAIRequested.emit();
  }

  // ---- In-Form Time-Travel Historical Version Preview ----

  OnPreviewVersionSelected(
    event: MJRecordChangeEntity | { Change: MJRecordChangeEntity; Index?: number; TotalCount?: number } | null
  ): void {
    if (!event) {
      this.OnExitVersionPreview();
      return;
    }
    const change = 'Change' in event ? event.Change : event;
    if (this.recordChangesDrawer) {
      this.previewableChangesCache = this.recordChangesDrawer.GetPreviewableChanges();
    }
    const previewable = this.previewableChangesCache;
    const currentIndex =
      'Change' in event && typeof event.Index === 'number'
        ? event.Index
        : Math.max(0, previewable.findIndex((c) => UUIDsEqual(c.ID, change.ID)));
    const totalCount =
      'Change' in event && typeof event.TotalCount === 'number'
        ? event.TotalCount
        : Math.max(1, previewable.length);

    const record = this.EffectiveRecord;
    if (!record || !Array.isArray(record.Fields)) return;

    // Close the slide-in Record Changes drawer automatically so the form is 100%
    // bright, unobstructed, and full-width under the Time-Travel Scrubber Bar.
    this.ShowRecordChanges = false;

    if (this.EffectiveEditMode && !this.EffectiveIsDirty) {
      this.OnEditModeChange(false);
    }

    // Restore live baseline first if stepping from one previewed version to another,
    // then capture a fresh stash of the true live values before rehydrating `record`.
    if (this.liveRecordPreviewStash) {
      this.restoreLiveRecordFromPreviewStash(record);
    }
    this.liveRecordPreviewStash = new Map();
    for (const field of record.Fields) {
      this.liveRecordPreviewStash.set(field.Name, {
        value: field.Value,
        oldValue: field.OldValue,
      });
    }

    const parsedSnapshot: Record<string, unknown> = {};
    if (change.FullRecordJSON) {
      try {
        const raw = JSON.parse(change.FullRecordJSON) as Record<string, unknown>;
        for (const [k, v] of Object.entries(raw)) {
          parsedSnapshot[k.toLowerCase()] = v;
        }
      } catch {
        // Fallback to ChangesJSON below
      }
    }
    if (change.ChangesJSON) {
      try {
        const rawChanges = JSON.parse(change.ChangesJSON) as Record<
          string,
          { field?: string; newValue?: unknown }
        >;
        for (const [k, v] of Object.entries(rawChanges)) {
          const fieldKey = (v?.field || k).toLowerCase();
          if (v && 'newValue' in v) {
            parsedSnapshot[fieldKey] = v.newValue;
          }
        }
      } catch {
        // Ignore malformed ChangesJSON
      }
    }

    // Synthesize calculated composite name fields (e.g. DisplayName / FullName on People)
    // because FullRecordJSON is captured before SQL Server recomputes computed columns.
    this.synthesizeCalculatedSnapshotFields(record, parsedSnapshot);

    const snapshotValues: Record<string, unknown> = {};
    const fieldDiffs = new Map<string, FormVersionPreviewFieldDiff>();
    const diffChips: FormVersionPreviewFieldDiff[] = [];
    let diffCount = 0;

    for (const field of record.Fields) {
      if (field.Name.startsWith('__mj_')) continue;
      const lowerName = field.Name.toLowerCase();
      const lowerCode = field.CodeName ? field.CodeName.toLowerCase() : null;
      const liveBaseline = this.liveRecordPreviewStash.get(field.Name)?.value ?? field.Value;
      const hasHist =
        lowerName in parsedSnapshot || (lowerCode !== null && lowerCode in parsedSnapshot);
      const histVal = hasHist
        ? lowerName in parsedSnapshot
          ? parsedSnapshot[lowerName]
          : parsedSnapshot[lowerCode!]
        : liveBaseline;

      snapshotValues[field.Name] = histVal;
      snapshotValues[lowerName] = histVal;
      if (field.CodeName) {
        snapshotValues[field.CodeName] = histVal;
      }
      if (lowerCode) {
        snapshotValues[lowerCode] = histVal;
      }

      if (!field.EntityFieldInfo?.IsPrimaryKey) {
        if (this.formatComparableValue(histVal) !== this.formatComparableValue(liveBaseline)) {
          const fieldWithLabel = field as EntityField & { DisplayNameOrName?: string };
          const diff: FormVersionPreviewFieldDiff = {
            FieldName: field.Name,
            DisplayName:
              field.EntityFieldInfo?.DisplayNameOrName || fieldWithLabel.DisplayNameOrName || field.Name,
            HistoricalValue: histVal,
            CurrentLiveValue: liveBaseline,
            IsChanged: true,
          };
          fieldDiffs.set(lowerName, diff);
          if (lowerCode) {
            fieldDiffs.set(lowerCode, diff);
          }
          diffChips.push(diff);
          diffCount++;
        }

        // Rehydrate the in-memory BaseEntity field (including ReadOnly/calculated fields)
        // so custom header panels (e.g. PersonHeaderPanel / bizapps-person-identity) and
        // calculated fields reflect the previewed historical snapshot while keeping Dirty=false.
        if (field.ReadOnly && typeof field.ResetNeverSetFlag === 'function') {
          field.ResetNeverSetFlag();
        }
        field.Value = histVal;
        if (typeof field.ResetOldValue === 'function') {
          field.ResetOldValue();
        }
      }
    }

    const changedAt =
      change.ChangedAt instanceof Date
        ? change.ChangedAt
        : new Date(String(change.ChangedAt));
    const versionLabel = !isNaN(changedAt.getTime())
      ? `${changedAt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })} · ${changedAt.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`
      : String(change.ChangedAt ?? '');

    this.activePreviewSourceChange = change;
    this.PreviewChangedFieldChips = diffChips;
    this.recordRefresh.SetVersionPreview({
      ChangeID: change.ID,
      ChangedAt: changedAt,
      ChangedByUser: change.User || 'System',
      UserName: change.User || 'System',
      VersionLabel: versionLabel,
      ChangeType: change.Type || 'Update',
      Type: change.Type || 'Update',
      Source: change.Source || 'Internal',
      Summary: change.ChangesDescription || change.Comments || '',
      Comments: change.ChangesDescription || change.Comments || '',
      SnapshotValues: snapshotValues,
      FieldDiffs: fieldDiffs,
      DiffCount: diffCount,
      CurrentIndex: currentIndex,
      TotalRestoreableCount: totalCount,
    });
    this.scheduleChromeResolve();
    this.Fc?.cdr?.markForCheck();
    this.cdr.markForCheck();
  }

  private synthesizeCalculatedSnapshotFields(
    record: BaseEntity,
    parsedSnapshot: Record<string, unknown>
  ): void {
    const stash = this.liveRecordPreviewStash;
    if (!stash) return;

    const getLive = (name: string): string => {
      const f = record.Fields.find((fld) => fld.Name.toLowerCase() === name.toLowerCase());
      if (!f) return '';
      const val = stash.get(f.Name)?.value ?? f.Value;
      return val !== null && val !== undefined ? String(val).trim() : '';
    };
    const getHist = (name: string): string => {
      const key = name.toLowerCase();
      if (key in parsedSnapshot) {
        const val = parsedSnapshot[key];
        return val !== null && val !== undefined ? String(val).trim() : '';
      }
      return getLive(name);
    };

    const hasFirstLast =
      record.Fields.some((f) => f.Name.toLowerCase() === 'firstname') &&
      record.Fields.some((f) => f.Name.toLowerCase() === 'lastname');
    if (!hasFirstLast) return;

    const liveFirst = getLive('FirstName');
    const liveMiddle = getLive('MiddleName');
    const liveLast = getLive('LastName');
    const liveSuffix = getLive('Suffix');

    const histFirst = getHist('FirstName');
    const histMiddle = getHist('MiddleName');
    const histLast = getHist('LastName');
    const histSuffix = getHist('Suffix');

    const namePartsChanged =
      histFirst !== liveFirst ||
      histMiddle !== liveMiddle ||
      histLast !== liveLast ||
      histSuffix !== liveSuffix;
    if (!namePartsChanged) return;

    for (const calcFieldName of ['DisplayName', 'FullName', 'FirstLast']) {
      const calcField = record.Fields.find((f) => f.Name.toLowerCase() === calcFieldName.toLowerCase());
      if (!calcField || !calcField.ReadOnly) continue;

      const calcKey = calcField.Name.toLowerCase();
      const liveCalcVal = getLive(calcField.Name);
      const snapshotCalcVal =
        calcKey in parsedSnapshot && parsedSnapshot[calcKey] != null
          ? String(parsedSnapshot[calcKey]).trim()
          : '';

      // If FullRecordJSON still holds the pre-save / live calculated value (or is empty),
      // synthesize the historical composite name from the historical name parts.
      if (!snapshotCalcVal || snapshotCalcVal === liveCalcVal) {
        const liveWithMiddle = [liveFirst, liveMiddle, liveLast, liveSuffix].filter(Boolean).join(' ');
        const includeMiddle = Boolean(liveMiddle && liveCalcVal === liveWithMiddle);
        const synthesized = (
          includeMiddle
            ? [histFirst, histMiddle, histLast, histSuffix]
            : [histFirst, histLast, histSuffix]
        )
          .filter(Boolean)
          .join(' ');
        if (synthesized) {
          parsedSnapshot[calcKey] = synthesized;
        }
      }
    }
  }

  private restoreLiveRecordFromPreviewStash(record?: BaseEntity | null): void {
    const target = record ?? this.EffectiveRecord;
    const stash = this.liveRecordPreviewStash;
    if (!stash || !target || !Array.isArray(target.Fields)) {
      this.liveRecordPreviewStash = null;
      return;
    }
    for (const field of target.Fields) {
      const saved = stash.get(field.Name);
      if (!saved) continue;
      if (field.ReadOnly && typeof field.ResetNeverSetFlag === 'function') {
        field.ResetNeverSetFlag();
      }
      field.Value = saved.oldValue;
      if (typeof field.ResetOldValue === 'function') {
        field.ResetOldValue();
      }
      if (this.formatComparableValue(saved.value) !== this.formatComparableValue(saved.oldValue)) {
        if (field.ReadOnly && typeof field.ResetNeverSetFlag === 'function') {
          field.ResetNeverSetFlag();
        }
        field.Value = saved.value;
      }
    }
    this.liveRecordPreviewStash = null;
  }

  public FormatPreviewDiffValue(val: unknown): string {
    if (val === null || val === undefined || val === '') return '(empty)';
    if (typeof val === 'boolean') return val ? 'Yes' : 'No';
    if (val instanceof Date) {
      return isNaN(val.getTime()) ? '(empty)' : val.toLocaleDateString();
    }
    const str = String(val).trim();
    if (!str) return '(empty)';
    if (str.length > 36) return `${str.slice(0, 33)}...`;
    return str;
  }

  OnStepVersionPreview(delta: number): void {
    const preview = this.ActiveVersionPreview;
    if (!preview) return;
    const previewable =
      this.recordChangesDrawer?.GetPreviewableChanges() ?? this.previewableChangesCache;
    if (previewable.length === 0) return;
    const nextIndex = (preview.CurrentIndex ?? 0) + delta;
    if (nextIndex < 0 || nextIndex >= previewable.length) return;
    const targetChange = previewable[nextIndex];
    this.OnPreviewVersionSelected({
      Change: targetChange,
      Index: nextIndex,
      TotalCount: previewable.length,
    });
  }

  OnReopenHistoryFromPreview(): void {
    this.restoreLiveRecordFromPreviewStash(this.EffectiveRecord);
    this.ShowRecordChanges = true;
    this.Fc?.cdr?.markForCheck();
    this.cdr.markForCheck();
  }

  OnRestorePreviewedVersion(): void {
    if (!this.activePreviewSourceChange) return;
    const targetChange = this.activePreviewSourceChange;
    this.restoreLiveRecordFromPreviewStash(this.EffectiveRecord);
    this.ShowRecordChanges = true;
    this.cdr.detectChanges();
    this.recordChangesDrawer?.OpenRestoreForChange(targetChange);
  }

  private syncPreviewStashWithRefreshedRecord(record: BaseEntity): void {
    if (!Array.isArray(record.Fields)) return;
    this.liveRecordPreviewStash = new Map();
    for (const field of record.Fields) {
      this.liveRecordPreviewStash.set(field.Name, {
        value: field.Value,
        oldValue: field.OldValue,
      });
    }
    if (this.activePreviewSourceChange) {
      this.OnPreviewVersionSelected({
        Change: this.activePreviewSourceChange,
        Index: this.ActiveVersionPreview?.CurrentIndex,
        TotalCount: this.ActiveVersionPreview?.TotalRestoreableCount,
      });
    } else if (this.ActiveVersionPreview?.SnapshotValues) {
      const snapshot = this.ActiveVersionPreview.SnapshotValues;
      for (const field of record.Fields) {
        if (field.Name.startsWith('__mj_') || field.EntityFieldInfo?.IsPrimaryKey) continue;
        if (field.Name in snapshot) {
          if (field.ReadOnly && typeof field.ResetNeverSetFlag === 'function') {
            field.ResetNeverSetFlag();
          }
          field.Value = snapshot[field.Name];
          if (typeof field.ResetOldValue === 'function') {
            field.ResetOldValue();
          }
        }
      }
      this.Fc?.cdr?.markForCheck();
      this.cdr.markForCheck();
    }
  }

  /** Leaves the version preview. With `skipPendingRefresh`, a deferred remote update stays pending for the caller. */
  OnExitVersionPreview(skipPendingRefresh = false): void {
    const record = this.EffectiveRecord;
    this.restoreLiveRecordFromPreviewStash(record);
    this.activePreviewSourceChange = null;
    this.PreviewChangedFieldChips = [];
    this.ActiveVersionPreview = null;
    this.recordRefresh.SetVersionPreview(null);
    this.scheduleChromeResolve();
    this.Fc?.cdr?.markForCheck();
    this.cdr.markForCheck();

    if (skipPendingRefresh) return;
    const pendingRecord = this.takePendingRemoteUpdate();
    if (!pendingRecord) return;
    if (this.EffectiveEditMode || this.EffectiveIsDirty) {
      void this.PerformLiveEditModeMerge(pendingRecord);
    } else {
      void this.performLiveRemoteRefresh(pendingRecord);
    }
  }

  /** Returns the record with a deferred remote update, if it is still the open record, and clears the deferral. */
  private takePendingRemoteUpdate(): BaseEntity | null {
    const pending = this.pendingRemoteRefreshRecord;
    this.pendingRemoteRefreshRecord = null;
    return pending && pending === this.EffectiveRecord && !this.destroyed && !this.IsSaving ? pending : null;
  }

  /** Merges a deferred remote update field by field, so values typed meanwhile are kept. */
  private mergePendingRemoteUpdate(): void {
    const record = this.takePendingRemoteUpdate();
    if (record) {
      void this.PerformLiveEditModeMerge(record);
    }
  }

  /** After a save: a successful save already carries the server row, a failed one still needs the deferred update. */
  private settlePendingRemoteUpdate(saved: boolean): void {
    if (this.ActiveVersionPreview || this.liveRecordPreviewStash) return;
    if (saved) {
      this.pendingRemoteRefreshRecord = null;
    } else {
      this.mergePendingRemoteUpdate();
    }
  }

  private async onSingleFieldRestoreRequested(req: FormSingleFieldRestoreRequest): Promise<void> {
    const record = this.EffectiveRecord;
    if (!record || !Array.isArray(record.Fields)) return;
    const targetField = record.Fields.find(
      (f) =>
        f.Name.toLowerCase() === req.FieldName.toLowerCase() ||
        (f.CodeName && f.CodeName.toLowerCase() === req.FieldName.toLowerCase())
    );
    if (!targetField) return;

    const isEncryptedTarget = Boolean(targetField.EntityFieldInfo?.Encrypt) ||
      EncryptedFieldNamesIncludingInherited(record.EntityInfo).has(targetField.Name.trim().toLowerCase());
    const isMaskedOrCiphertext = req.HistoricalValue === ENCRYPTED_SENTINEL ||
      (typeof req.HistoricalValue === 'string' && req.HistoricalValue.startsWith(ENCRYPTION_MARKER));
    if (isEncryptedTarget && isMaskedOrCiphertext) {
      this.notificationService.CreateSimpleNotification(
        `Encrypted field '${targetField.EntityFieldInfo?.DisplayNameOrName || targetField.Name}' cannot be restored from change history; please re-enter the value.`,
        'warning',
        5000,
      );
      return;
    }

    const savedSourceChange = this.activePreviewSourceChange;
    const savedIndex = this.ActiveVersionPreview?.CurrentIndex;
    const savedTotal = this.ActiveVersionPreview?.TotalRestoreableCount;

    // Restore live field baseline before saving the single restored field
    this.restoreLiveRecordFromPreviewStash(record);

    const changeId = req.SourceChangeID || req.ChangeID || '';
    try {
      targetField.Value = req.HistoricalValue;
      record.SetRestoreContext(changeId, `Restored ${req.FieldName} from version preview`);
      try {
        const saved = await record.Save();
        if (saved) {
          this.notificationService.CreateSimpleNotification(
            `Restored ${targetField.EntityFieldInfo?.DisplayNameOrName || targetField.Name} from historical version`,
            'info',
            3000,
          );
          this.loadVersionCount(record);
          if (savedSourceChange) {
            this.OnPreviewVersionSelected({
              Change: savedSourceChange,
              Index: savedIndex,
              TotalCount: savedTotal,
            });
          }
          this.cdr.markForCheck();
        }
      } finally {
        record.ClearRestoreContext();
      }
    } catch (err) {
      LogError(`Single-field restore failed for ${req.FieldName}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  OnAttachmentsPanelToggled(): void {
    this.ShowAttachmentsPanel = !this.ShowAttachmentsPanel;
    this.cdr.detectChanges();
  }

  OnAttachmentsPanelClosed(): void {
    this.ShowAttachmentsPanel = false;
    this.cdr.detectChanges();

    // Refresh attachment count — attachments may have been added/removed while panel was open
    const record = this.EffectiveRecord;
    if (record?.EntityInfo) {
      this.loadAttachmentCount(record);
    }
  }

  /**
   * Handles live attachment count updates from the attachments panel component.
   */
  OnAttachmentCountChanged(count: number): void {
    this.AttachmentCount = count;
    this.cdr.markForCheck();
  }

  OnTagsRecordNavigate(event: { EntityName: string; RecordID: string }): void {
    const md = this.ProviderToUse;
    const pkey = CompositeKey.FromURLSegment(md.EntityByName(event.EntityName), event.RecordID);
    this.Navigate.emit({ Kind: 'record', EntityName: event.EntityName, PrimaryKey: pkey });
  }

  OnRecordChangesClosed(): void {
    this.ShowRecordChanges = false;
    this.cdr.markForCheck();

    // Refresh version count — new changes may have occurred
    const record = this.EffectiveRecord;
    if (record?.EntityInfo) {
      this.loadVersionCount(record);
    }
  }

  /**
   * Handles a restore request from the record-changes panel.
   *
   * The event payload now carries the FULL snapshot the user opted to apply
   * (the panel computes current-vs-snapshot diffs using the source change's
   * FullRecordJSON, and the user can deselect individual fields). Setting
   * the restore context before Save() causes the data provider to write the
   * resulting RecordChange row with `Source='Restore'`, `RestoredFromID`,
   * and `RestoreReason` populated — building the auditable lineage chain.
   */
  async OnRestoreRequested(event: RestoreVersionEvent): Promise<void> {
    const record = this.EffectiveRecord;
    if (!record) return;
    this.OnExitVersionPreview(true);

    let saved = false;
    try {
      // Apply each selected snapshot field
      for (const fv of event.FieldValues) {
        record.Set(fv.FieldName, fv.Value);
      }

      // Mark the next save as a restore so the provider populates the
      // lineage columns. ClearRestoreContext is called in finally{} below
      // so it doesn't leak into subsequent saves on this entity instance.
      record.SetRestoreContext(event.SourceChangeID, event.Reason);

      try {
        saved = await record.Save();
        if (saved) {
          const fieldCount = event.FieldValues.length;
          const reasonSuffix = event.Reason ? ` — "${event.Reason}"` : '';
          this.notificationService.CreateSimpleNotification(
            `Restored ${fieldCount} field${fieldCount === 1 ? '' : 's'} from version dated ${new Date(event.ChangedAt).toLocaleDateString()}${reasonSuffix}`,
            'info', 3500,
          );

          // Refresh version count — the save just produced a new restore-tagged change.
          this.loadVersionCount(record);
          this.cdr.markForCheck();
        } else {
          const errMsg = record.LatestResult?.CompleteMessage ?? 'unknown error';
          this.notificationService.CreateSimpleNotification(
            `Failed to save restored values: ${errMsg}`,
            'error', 4500,
          );
        }
      } finally {
        record.ClearRestoreContext();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      this.notificationService.CreateSimpleNotification(
        `Restore failed: ${message}`,
        'error', 4000,
      );
    }
    this.settlePendingRemoteUpdate(saved);
  }

  OnListManagementClosed(): void {
    this.ShowListManagement = false;
    this.cdr.markForCheck();
  }

  /**
   * Fired when the list-management dialog applies changes. Surfaces the
   * outcome — especially silently-skipped duplicates and failures, which
   * users otherwise misread as "everything was added".
   */
  OnListManagementComplete(result: ListManagementResult): void {
    const s = result.summary;
    if (s && (s.added > 0 || s.removed > 0 || s.skipped > 0 || s.failed > 0)) {
      const parts: string[] = [];
      if (s.added > 0) parts.push(`added to ${result.added.length} list${result.added.length === 1 ? '' : 's'}`);
      if (s.removed > 0) parts.push(`removed from ${result.removed.length} list${result.removed.length === 1 ? '' : 's'}`);
      if (s.skipped > 0) parts.push(`${s.skipped} duplicate${s.skipped === 1 ? '' : 's'} skipped`);
      if (s.failed > 0) parts.push(`${s.failed} failed`);
      this.notificationService.CreateSimpleNotification(
        `List changes applied: ${parts.join(', ')}`,
        s.failed > 0 ? 'warning' : 'success',
        s.failed > 0 ? 5000 : 3500,
      );
    }
    this.OnListManagementClosed();
  }

  OnShowChangesRequested(): void {
    if (this.Fc?.ShowChanges) {
      this.Fc.ShowChanges();
    } else {
      this.ShowChangesRequested.emit();
    }
  }

  // ---- Section Control Handlers ----

  OnFilterChange(filter: string): void {
    const nextFilter = filter ?? '';
    this.fallbackSearchFilter = nextFilter;
    if (this.Fc) {
      this.Fc.searchFilter = nextFilter;
      this.Fc.onFilterChange?.(nextFilter);
    }
    this.persistChromePrefs();
    this.applyChromeVisibility();
    this.cdr.markForCheck();
  }

  OnExpandAll(): void {
    if (this.Fc?.expandAllSections) {
      this.Fc.expandAllSections();
      this.cdr.markForCheck();
    }
  }

  OnCollapseAll(): void {
    if (this.Fc?.collapseAllSections) {
      this.Fc.collapseAllSections();
      this.cdr.markForCheck();
    }
  }

  OnShowEmptyFieldsChange(show: boolean): void {
    if (this.Fc) {
      this.Fc.showEmptyFields = show;
      this.cdr.markForCheck();
    }
  }

  OnWidthModeChange(mode: FormWidthMode): void {
    this.widthModeInput = mode;
    if (this.Fc?.setFormWidthMode) {
      this.Fc.setFormWidthMode(mode);
      this.cdr.markForCheck();
    } else {
      const entityName = this.EffectiveEntityInfo?.Name;
      if (entityName) {
        this.formStateService.SetWidthMode(entityName, mode);
      }
      this.cdr.markForCheck();
    }
  }

  OnResetSectionOrder(): void {
    if (this.Fc?.resetSectionOrder) {
      this.Fc.resetSectionOrder();
    } else {
      const entityName = this.EffectiveEntityInfo?.Name;
      if (entityName) {
        this.formStateService.ResetSectionOrder(entityName);
      }
    }
    this.scheduleChromeResolve();
    this.cdr.markForCheck();
  }

  // ---- Variant picker ----

  /** Whether the variant dropdown menu is currently open. Toggled by the
   *  control's click handler; closed on blur or after a row is picked. */
  VariantMenuOpen = false;

  /** @deprecated Use {@link VariantMenuOpen}. */
  get _variantMenuOpen() {
    return this.VariantMenuOpen;
  }
  /** @deprecated Use {@link VariantMenuOpen}. */
  set _variantMenuOpen(value) {
    this.VariantMenuOpen = value;
  }

  /**
   * Effective variants — prefer the form component's list (set by the host
   * resolver) when present, fall back to the directly-bound @Input. This
   * means generated form templates don't need to bind [Variants] explicitly;
   * the host populates `instance.Variants` post-construction and the
   * container reads it through this accessor.
   */
  get EffectiveVariants(): VariantPickerItem[] {
    return (this.Fc?.Variants as VariantPickerItem[] | undefined)
        ?? this.Variants
        ?? [];
  }

  get EffectiveCurrentVariantID(): string | null {
    return this.Fc?.CurrentVariantID ?? this.CurrentVariantID;
  }

  /**
   * Mode switch callback supplied by the form host when a standard form
   * alternative exists. Forwarded to the toolbar so the phone View bottom sheet
   * can switch between the custom and standard views.
   */
  public get EffectiveFormModeSwitch(): FormModeSwitch | null {
    return this.Fc?.FormModeSwitch ?? null;
  }

  /** Whether to show the variant picker at all. Hidden when the entity has
   *  zero or one applicable variant — there's nothing to switch between. */
  get ShowVariantPicker(): boolean {
    return (this.EffectiveVariants?.length ?? 0) > 1;
  }

  /** Label for the currently-selected variant (or "Default form" if none). */
  get CurrentVariantLabel(): string {
    const v = this.EffectiveVariants?.find(x => UUIDsEqual(x.ID, this.EffectiveCurrentVariantID));
    return v?.Label ?? 'Default form';
  }

  /** Compact subtitle: scope + status, e.g. "User · Active". */
  VariantSubtitle(v: VariantPickerItem): string {
    return `${v.Scope} · ${v.Status}`;
  }

  /** @deprecated Use {@link VariantSubtitle}. */
  variantSubtitle(v: VariantPickerItem): string {
    return this.VariantSubtitle(v);
  }

  /**
   * User picked an item from the variant menu. If the host installed a
   * handler via `instance.OnVariantChanged`, call it; otherwise emit the
   * VariantChange event for standalone consumers.
   */
  OnVariantPicked(variantID: string | null): void {
    if (variantID === this.EffectiveCurrentVariantID) return;
    if (this.Fc && typeof this.Fc.OnVariantChanged === 'function') {
      this.Fc.OnVariantChanged(variantID);
    } else {
      this.VariantChange.emit(variantID);
    }
  }

  // ---- Section Manager Handlers ----

  OnManageSections(): void {
    this.ShowSectionManager = true;
    this.cdr.markForCheck();
  }

  OnSectionOrderChange(newOrder: string[]): void {
    if (this.Fc?.setSectionOrder) {
      this.Fc.setSectionOrder(newOrder);
      this.scheduleChromeResolve();
      this.cdr.markForCheck();
    }
  }

  OnChromeMembershipChange(change: ChromeMembershipChange): void {
    if (this.Fc?.setChromeMembership) {
      this.Fc.setChromeMembership(change.moreSectionKeys, change.firstClassSectionKeys);
      this.scheduleChromeResolve();
      this.cdr.markForCheck();
    }
  }

  OnSectionManagerReset(): void {
    this.OnResetSectionOrder();
  }

  OnSectionManagerClosed(): void {
    this.ShowSectionManager = false;
    this.cdr.markForCheck();
  }

  // ============================================
  // PANEL MANAGER
  // ============================================

  /** Whether the panel manager drawer is open. */
  public ShowPanelManager = false;

  /**
   * Whether this form has anything the panel manager could act on.
   *
   * Read from every contribution row on the entity, not from the ones currently
   * rendering. Turning a panel off is a thing the manager does, so gating the way back in
   * on a panel being on made the door lock behind the user: the last panel switched off
   * took the button with it and there was no way to switch it on again.
   *
   * Still gated rather than always shown. A form that has never carried a contribution
   * has nothing to switch or remove, and a button that opens an empty drawer teaches the
   * user the feature is not for them.
   */
  get HasManageablePanels(): boolean {
    return this.panelAdmin.HasRowsForEntity(this.EffectiveEntityInfo) || this.buildPanelManagerCompiled().length > 0;
  }

  /**
   * The drawer's inputs, taken when it opens and after each change it makes.
   *
   * Fields, not getters: a getter hands the drawer a new array on every change-detection pass,
   * which fires its `ngOnChanges` — and its whole rebuild — on every pass while the form is open.
   */
  public PanelManagerCompiled: FormPanelCompiledRow[] = [];
  public PanelManagerStockGrids: FormPanelStockGridRow[] = [];
  public PanelManagerRelated: FormPlacementRelated[] = [];
  /** The saved record's key, for the placement dialog's preview. Null for a new record. */
  public PanelManagerRecordKey: CompositeKey | null = null;
  public PanelManagerTitles: Map<string, string> = new Map();

  private refreshPanelManagerInputs(): void {
    this.PanelManagerCompiled = this.buildPanelManagerCompiled();
    this.PanelManagerStockGrids = this.buildPanelManagerStockGrids();
    this.PanelManagerRelated = this.buildPanelManagerRelated();
    this.PanelManagerTitles = this.buildPanelManagerTitles();
    const record = this.EffectiveRecord;
    this.PanelManagerRecordKey = record?.IsSaved ? record.PrimaryKey : null;
  }

  /**
   * Compiled panels on this form, for the drawer to list and let the user hide.
   *
   * Read with the user's hides included, so a hidden panel is still listed and can be shown
   * again. A wildcard panel mounts on every form but draws only where it applies, so it is
   * listed only where it drew something — or where the user has hidden it, which is the only
   * way to bring it back.
   */
  private buildPanelManagerCompiled(): FormPanelCompiledRow[] {
    const entity = this.EffectiveEntityInfo;
    if (!entity) return [];
    const hidden = new Set(HiddenPanelKeys(entity.Name));
    const all = CollectFormContributionRegistrations(entity, this.ProviderToUse, { IncludeHidden: true });
    return all
      .filter((reg) => reg.Source !== 'metadata')
      .filter((reg) => {
        if (reg.Metadata?.entity === entity.Name) return true;
        if (reg.Metadata?.entity !== '*') return false;
        const key = PanelHideKey(reg);
        return !!key && (hidden.has(key) || this.panelDrewHere(key));
      })
      .map((reg, index) => {
        const hideKey = PanelHideKey(reg);
        return {
          Key: hideKey ?? `${reg.Metadata.slot}#${index}`,
          Title: reg.Title || ResolveContributionKey(reg.Metadata) || 'Panel',
          Slot: reg.Metadata.slot,
          HideKey: hideKey,
        };
      });
  }

  /** Whether a mounted panel with this hide key drew anything on this form. */
  private panelDrewHere(hideKey: string): boolean {
    const host = this.host.nativeElement as HTMLElement | null;
    if (!host) return false;
    const escaped = hideKey.replace(/["\\]/g, '\\$&');
    const element = host.querySelector(`[data-panel-key="${escaped}"]`);
    return !!element && element.childElementCount > 0;
  }

  /** Grids the container filled in from a relationship, for the same reason. */
  private buildPanelManagerStockGrids(): FormPanelStockGridRow[] {
    return this.allChromePanels()
      .filter((panel) => panel.Variant === 'related-entity' && !!panel.SectionKey)
      .map((panel) => ({
        SectionKey: panel.SectionKey,
        DisplayName: HumanizeEntityTitle(panel.SectionName || panel.SectionKey),
      }));
  }

  /**
   * Related grids on this entity, so re-placing a panel can still offer to take one over.
   * A probe cannot supply these: it reports the panels a form drew, not the join fields
   * behind them.
   */
  private buildPanelManagerRelated(): FormPlacementRelated[] {
    const entity = this.EffectiveEntityInfo;
    if (!entity) return [];
    return (entity.RelatedEntities ?? [])
      .filter((rel) => rel.DisplayInForm)
      .map((rel) => ({
        Entity: rel.RelatedEntity,
        JoinField: StripJoinFieldBrackets(rel.RelatedEntityJoinField),
        DisplayName: HumanizeEntityTitle(rel.RelatedEntity),
      }));
  }

  /** Titles by section and rail key, so the manager names a claim instead of printing it. */
  private buildPanelManagerTitles(): Map<string, string> {
    const map = new Map<string, string>();
    for (const panel of this.allChromePanels()) {
      if (panel.SectionKey) map.set(panel.SectionKey, HumanizeEntityTitle(panel.SectionName || panel.SectionKey));
    }
    for (const group of this.chrome.Spec.Groups) {
      map.set(group.Key, group.Title);
    }
    return map;
  }

  /** The drawer switched forms: the same path the toolbar picker takes. */
  OnPanelManagerFormChosen(variantID: string | null): void {
    this.ShowPanelManager = false;
    this.OnVariantPicked(variantID);
    this.cdr.markForCheck();
  }

  OnManagePanels(): void {
    this.refreshPanelManagerInputs();
    this.ShowPanelManager = true;
    this.cdr.markForCheck();
  }

  OnPanelManagerClosed(): void {
    this.ShowPanelManager = false;
    this.cdr.markForCheck();
  }

  /**
   * A panel was switched, hidden, shown or removed. The registration memo is already dropped
   * by the admin service. The slot hosts mount the new panel set, then the chrome is resolved
   * again from it.
   */
  OnPanelManagerChanged(): void {
    this.slots.NotifyPanelsChanged();
    this.scheduleChromeResolve();
    this.refreshPanelManagerInputs();
    this.cdr.markForCheck();
  }
}

interface MoreItemResolutionContext {
  projectedByKey: Map<string, MjCollapsiblePanelComponent>;
  domByKey: Map<string, FormChromePanelSnapshot>;
  contribByKey: Map<string, FormContributionRegistration>;
  relByKey: Map<string, EntityRelationshipInfo>;
}

/** The value a form with no entity resolves to. */
const NO_RESOLVED_CONTRIBUTIONS: ResolvedFormContributions = { Winners: [], RailItems: new Map() };

/**
 * Why a winner drawn inside a section has no section to draw in, or null when one hosts it: a
 * section with its `inSectionKey`, or one drawing a field it claims. Fields are only judged once
 * the form has drawn some.
 */
function unhostedSectionClaim(
  meta: FormPanelRegistrationMetadata,
  sections: ReadonlySet<string>,
  drawn: ReadonlySet<string>,
): { Claim: string; Missing: string } | null {
  if (!ContributionDrawsInSection(meta)) return null;
  const placedIn = PlacedInSectionKey(meta);
  const claimed = (meta.replacesFieldNames ?? []).map((name) => name.trim()).filter((name) => name.length > 0);
  if (placedIn && sections.has(placedIn)) return null;
  if (claimed.some((name) => drawn.has(name))) return null;
  if (!placedIn) {
    return drawn.size === 0 ? null : { Claim: `stands in for ${claimed.join(', ')}`, Missing: 'draws none of those fields' };
  }
  return claimed.length === 0
    ? { Claim: `is placed in section "${placedIn}"`, Missing: 'has no section with that key' }
    : { Claim: `stands in for ${claimed.join(', ')} in section "${placedIn}"`, Missing: 'has neither that section nor any of those fields' };
}

function ReadRegisteredInclusion(raw: FormInclusion | undefined): FormInclusion | null {
  if (raw === 'Primary' || raw === 'More' || raw === 'None') {
    return raw;
  }
  return null;
}
