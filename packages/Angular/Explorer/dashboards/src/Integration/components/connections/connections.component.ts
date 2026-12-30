import { ChangeDetectorRef, Component, ElementRef, OnInit, OnDestroy, AfterViewInit, inject, ViewChild } from '@angular/core';
import { RegisterClass, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { CompositeKey, Metadata, RunView } from '@memberjunction/core';
import { IntegrationEngineBase } from '@memberjunction/integration-engine-base';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';
import { DeriveInstanceCodeSlug, DeriveIntegrationSchemaName, IsValidInstanceCode, ResourceData, MJCompanyIntegrationEntity, MJCredentialEntity, MJIntegrationEntity } from '@memberjunction/core-entities';
import { CredentialDialogResult } from '@memberjunction/ng-credentials';
import { TreeBranchConfig, TreeLeafConfig, TreeNode, TreeDropdownComponent } from '@memberjunction/ng-trees';
import {
  IntegrationScheduleSummaryResult,
  SchemaPreviewObjectInput,
  SchemaPreviewResult
} from '@memberjunction/graphql-dataprovider';
import {
  IntegrationDataService,
  ResolveIntegrationIcon,
  IntegrationSummary,
  EntityMapRow
} from '../../services/integration-data.service';
import {
  DetectIntegrationErrorCode,
  ExtractErrorMessage,
  IntegrationFeedbackService
} from '../../services/integration-feedback.service';
import {
  ScheduleDrawerConnectionOption,
  ScheduleDrawerExistingJob
} from '../shared/integration-schedule-drawer.component';
import {
  BuildConnectionsAgentContext,
  ResolveIntegrationSurface,
  NavLabelForSurface,
  ResolveIntegrationRecord,
  BuildIntegrationNotFoundError,
  NamedIntegrationRecord,
} from '../../integration-agent-context';
import { AgentToolResult, ValidateStringParam } from '../../../shared/agent-tool-validation';

/** Brand color mapping for known integration names */
const BRAND_COLOR_MAP: Array<{ Pattern: RegExp; Color: string }> = [
  { Pattern: /hubspot/i, Color: '#ff7a59' },
  { Pattern: /salesforce/i, Color: '#00a1e0' },
  { Pattern: /stripe/i, Color: '#635bff' },
  { Pattern: /slack/i, Color: '#4a154b' },
  { Pattern: /google/i, Color: '#4285f4' },
  { Pattern: /microsoft|azure|dynamics/i, Color: '#00a4ef' },
  { Pattern: /github/i, Color: '#24292f' },
  { Pattern: /jira|atlassian/i, Color: '#0052cc' },
  { Pattern: /mailchimp/i, Color: '#ffe01b' },
  { Pattern: /shopify/i, Color: '#96bf48' },
  { Pattern: /wordpress/i, Color: '#21759b' },
  { Pattern: /dropbox/i, Color: '#0061ff' },
  { Pattern: /aws|amazon/i, Color: '#ff9900' },
  { Pattern: /yourmembership|ym/i, Color: '#1a73e8' },
  { Pattern: /quickbooks|intuit/i, Color: '#2ca01c' },
  { Pattern: /zendesk/i, Color: '#03363d' },
  { Pattern: /database|sql|mysql|postgres/i, Color: '#336791' },
  { Pattern: /api|rest|graphql/i, Color: '#e535ab' },
  { Pattern: /file|csv|excel/i, Color: '#217346' },
  { Pattern: /ftp|sftp/i, Color: '#555' }
];

type StatusBadgeType = 'Connected' | 'Error' | 'Inactive' | 'Syncing' | 'Queued' | 'Pending' | 'Stale' | 'Paused';
type DetailTabType = 'maps' | 'schema' | 'schedules' | 'settings';
type DirectoryViewMode = 'cards' | 'table';
type WizardStepType = 1 | 2 | 3;
type CardMenuAction = 'edit' | 'disable' | 'delete';

interface WizardStep {
  Number: number;
  Label: string;
}

interface CompanyRow {
  ID: string;
  Name: string;
}

const WIZARD_STEPS: WizardStep[] = [
  { Number: 1, Label: 'Choose Integration' },
  { Number: 2, Label: 'Configure' },
  { Number: 3, Label: 'Test' }
];

@RegisterClass(BaseResourceComponent, 'IntegrationConnections')
@Component({
  standalone: false,
  selector: 'app-integration-connections',
  templateUrl: './connections.component.html',
  styleUrls: ['./connections.component.css']
})
export class ConnectionsComponent extends BaseResourceComponent implements OnInit, OnDestroy, AfterViewInit {
  private static readonly PREFS_SETTING = 'mj.integrations.connections.prefs.v1';

  private pendingIntegrationParam: string | null = null;
  private pendingDetailSearch = '';

  // --- Main view state ---
  Connections: IntegrationSummary[] = [];
  EntityMapCounts = new Map<string, number>();
  IsLoading = true;
  LoadError: string | null = null;
  DirectorySearch = '';
  DirectoryStatusFilter = 'All';
  DirectoryViewMode: DirectoryViewMode = 'cards';

  // --- Detail sub-tabs & framework surfaces ---
  DetailTab: DetailTabType = 'maps';
  DetailDirectionFilter: 'All' | 'Pull' | 'Push' | 'Bidirectional' = 'All';
  DetailSchedules: IntegrationScheduleSummaryResult[] = [];
  IsLoadingDetailSchedules = false;
  ShowSharedScheduleDrawer = false;
  EditingScheduleJob: ScheduleDrawerExistingJob | null = null;
  IsTogglingPause = false;
  EditError: string | null = null;

  // --- Entity map rules slide-in drawer ---
  EditingRulesMap: EntityMapRow | null = null;
  RulesSyncDirection: 'Pull' | 'Push' | 'Bidirectional' = 'Pull';
  RulesConflictResolution: 'SourceWins' | 'DestWins' | 'MostRecent' | 'Manual' = 'SourceWins';
  RulesDeleteBehavior: 'SoftDelete' | 'DoNothing' | 'HardDelete' = 'SoftDelete';
  RulesPriority = 0;
  IsSavingRules = false;
  RulesError: string | null = null;

  // --- Card test state ---
  TestingCardID: string | null = null;
  TestCardResults = new Map<string, { Success: boolean; Message: string }>();

  // --- Wizard state ---
  WizardOpen = false;
  WizardStep: WizardStepType = 1;
  WizardSteps = WIZARD_STEPS;
  AvailableIntegrations: MJIntegrationEntity[] = [];
  SearchQuery = '';

  // Step 1
  SelectedIntegration: MJIntegrationEntity | null = null;

  // Step 2
  ConnectionName = '';
  ConnectionInstanceCode = '';
  ConnectionStorageMode: 'Shared' | 'Per Instance' = 'Shared';
  private instanceCodeManuallyEdited = false;
  SelectedCompanyID: string | null = null;
  ConnectionDescription = '';
  Companies: CompanyRow[] = [];
  SelectedCredentialID: string | null = null;
  ShowCredentialDialog = false;
  PreselectedCredentialTypeId: string | undefined;
  ExistingCredentials: MJCredentialEntity[] = [];
  IsLoadingCredentials = false;
  SelectedCredential: MJCredentialEntity | null = null;

  // Step 3
  TestResult: { Success: boolean; Message: string; ServerVersion?: string } | null = null;
  IsTesting = false;

  // Save state
  IsSaving = false;
  SavedIntegrationID: string | null = null;

  // Card menu
  OpenMenuID: string | null = null;

  // Edit panel state
  EditPanelOpen = false;
  EditingSummary: IntegrationSummary | null = null;
  EditEntity: MJCompanyIntegrationEntity | null = null;
  EditName = '';
  EditDescription = '';
  EditInstanceCode = '';
  EditStorageMode: 'Shared' | 'Per Instance' = 'Shared';
  EditOriginalInstanceCode: string | null = null;
  EditCredentialID: string | null = null;
  EditCredential: MJCredentialEntity | null = null;
  EditCredentials: MJCredentialEntity[] = [];
  EditIsActive = false;
  IsEditSaving = false;
  IsEditLoading = false;

  // Detail view state (replaces card grid when an integration is selected)
  SelectedSummary: IntegrationSummary | null = null;
  DetailEntityMaps: EntityMapRow[] = [];
  DetailFilteredMaps: EntityMapRow[] = [];
  DetailSearchTerm = '';
  IsDetailLoading = false;

  // Schedule state (for the selected integration)
  ScheduledJobID: string | null = null;
  ShowScheduleSlidePanel = false;

  // Entity map editor state (field mapping detail view)
  EditorEntityMap: EntityMapRow | null = null;

  // Add entity map state
  ShowAddMapPanel = false;
  AvailableSourceObjects: Array<{ Name: string; Label: string }> = [];
  IsLoadingSourceObjects = false;
  AddMapSourceObjectName = '';
  AddMapEntityID = '';
  AddMapDirection: 'Pull' | 'Push' | 'Bidirectional' = 'Pull';
  IsSavingAddMap = false;

  // Tree dropdown config for MJ Entity picker (schema → entities)
  @ViewChild('entityTreeDropdown') EntityTreeDropdown: TreeDropdownComponent | undefined;

  /** @deprecated Use {@link EntityTreeDropdown}. */
  get entityTreeDropdown(): TreeDropdownComponent | undefined {
    return this.EntityTreeDropdown;
  }
  /** @deprecated Use {@link EntityTreeDropdown}. */
  set entityTreeDropdown(value: TreeDropdownComponent | undefined) {
    this.EntityTreeDropdown = value;
  }

  EntityBranchConfig: TreeBranchConfig = {
    EntityName: 'MJ: Schema Info',
    DisplayField: 'SchemaName',
    IDField: 'SchemaName',
    ParentIDField: '', // flat list of schemas, no nesting
    DefaultIcon: 'fa-solid fa-database',
    OrderBy: 'SchemaName ASC'
  };

  EntityLeafConfig: TreeLeafConfig = {
    EntityName: 'MJ: Entities',
    DisplayField: 'Name',
    IDField: 'ID',
    ParentField: 'SchemaName',
    DefaultIcon: 'fa-solid fa-table',
    OrderBy: 'Name ASC'
  };

  // Create New Entity state
  ShowCreateEntity = false;
  NewEntitySchema = '';
  NewEntityTable = '';
  DDLPreview: string | null = null;
  DDLPreviewWarnings: string[] = [];
  IsGeneratingDDL = false;
  IsCreatingEntity = false;

  // Auto-map schema state
  ShowAutoMapPanel = false;
  AutoMapSchemas: string[] = [];
  AutoMapSelectedSchema = '';
  AutoMapDirection: 'Pull' | 'Push' | 'Bidirectional' = 'Pull';
  IsAutoMapping = false;
  AutoMapResult: { EntityMapsCreated: number; FieldMapsCreated: number; Errors: string[] } | null = null;

  // Create Tables panel state
  ShowCreateTablesPanel = false;
  CreateTablesObjects: Array<{
    /** IntegrationObject.ID when AlreadyPersisted; undefined for freshly-discovered objects. */
    ID?: string;
    Name: string;
    Label: string;
    Selected: boolean;
    AlreadyPersisted: boolean;
    IsCustom: boolean;
  }> = [];
  IsLoadingCreateTablesObjects = false;
  /**
   * Why the source objects could not be listed (#3321) — e.g. the connector driver is not registered. Shown in the
   * panel with a Retry; null when the last load worked. Without it a failure read as "no objects available".
   */
  CreateTablesObjectsError: string | null = null;
  CreateTablesSearch = '';
  CreateTablesSchema = '';
  IsCreatingTables = false;
  CreateTablesResult: { Success: boolean; Message: string } | null = null;

  // Sync state
  SyncingIntegrationID: string | null = null;
  SyncResult: { Success: boolean; Message: string } | null = null;
  SyncMenuIntegrationID: string | null = null;

  // Delete confirmation state
  DeleteConfirmID: string | null = null;
  IsDeleting = false;

  private dataService = inject(IntegrationDataService);
  private feedback = inject(IntegrationFeedbackService, { optional: true });
  private cdr = inject(ChangeDetectorRef);
  private elementRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private documentClickHandler: ((e: Event) => void) | null = null;

  async ngOnInit(): Promise<void> {
    super.ngOnInit();
    const prefs = ReadUserJsonSetting<{ LastIntegrationId?: string; DetailSearchTerm?: string }>(
      ConnectionsComponent.PREFS_SETTING,
      {},
      (obj) => {
        return {
          ...(typeof obj['LastIntegrationId'] === 'string' && obj['LastIntegrationId'].length > 0
            ? { LastIntegrationId: obj['LastIntegrationId'] }
            : {}),
          ...(typeof obj['DetailSearchTerm'] === 'string'
            ? { DetailSearchTerm: obj['DetailSearchTerm'] }
            : {}),
        };
      },
    );
    const params = this.GetQueryParams();
    this.pendingIntegrationParam = params['integration'] || prefs.LastIntegrationId || null;
    this.pendingDetailSearch = params['q'] ?? prefs.DetailSearchTerm ?? '';
    this.dataService.Provider = this.ProviderToUse;
    this.documentClickHandler = (e: Event) => this.onDocumentClick(e);
    document.addEventListener('click', this.documentClickHandler);
    await this.LoadData();
    if (this.pendingIntegrationParam) {
      const target = this.Connections.find((c) => UUIDsEqual(c.Integration.ID, this.pendingIntegrationParam!));
      if (target) {
        await this.SelectIntegrationCard(target);
        if (this.pendingDetailSearch) {
          this.DetailSearchTerm = this.pendingDetailSearch;
        }
      }
    }
    this.NotifyLoadComplete();
  }

  ngOnDestroy(): void {
    void FlushPendingUserJsonSetting(ConnectionsComponent.PREFS_SETTING);
    super.ngOnDestroy();
    if (this.documentClickHandler) {
      document.removeEventListener('click', this.documentClickHandler);
    }
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    const nextIntegration = params['integration'] || null;
    if (!nextIntegration) {
      if (this.SelectedSummary) {
        this.CloseDetailView();
      }
      return;
    }
    if (!UUIDsEqual(this.SelectedSummary?.Integration.ID, nextIntegration)) {
      const target = this.Connections.find((c) => UUIDsEqual(c.Integration.ID, nextIntegration));
      if (target) {
        void this.SelectIntegrationCard(target);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Resource overrides
  // ---------------------------------------------------------------------------

  async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return 'Integrations';
  }

  async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-plug';
  }

  // ---------------------------------------------------------------------------
  // Data loading
  // ---------------------------------------------------------------------------

  async LoadData(): Promise<void> {
    this.IsLoading = true;
    this.LoadError = null;
    this.cdr.detectChanges();
    try {
      const provider = this.RunViewToUse;
      const [summaries, entityMaps] = await Promise.all([
        this.dataService.LoadIntegrationSummaries(provider),
        this.loadAllEntityMaps()
      ]);
      this.Connections = summaries;
      this.EntityMapCounts = this.countMapsByIntegration(entityMaps);
      if (this.SelectedSummary) {
        const refreshed = summaries.find(s => UUIDsEqual(s.Integration.ID, this.SelectedSummary!.Integration.ID));
        if (refreshed) this.SelectedSummary = refreshed;
      }
    } catch (err) {
      const msg = ExtractErrorMessage(err, 'Failed to load integrations.');
      this.LoadError = msg;
      this.feedback?.ShowError('Failed to Load Integrations', msg, {
        ErrorCode: DetectIntegrationErrorCode(msg)
      });
    } finally {
      this.IsLoading = false;
      this.cdr.detectChanges();
      this.emitAgentContext();
    }
  }

  // ---------------------------------------------------------------------------
  // AI Agent Context & Client Tools
  //
  // 🔒 SAFETY BOUNDARY: The Connections surface exposes ONLY navigational,
  // read-only select / search / open-record / refresh tools to the agent
  // (SwitchIntegrationSurface, SelectIntegrationConnection, SearchConnectionEntityMaps,
  // OpenIntegrationRecord, CloseConnectionDetail, RefreshIntegrationData). It
  // deliberately does NOT expose any sync trigger (RunSync / StartSyncWithDirection —
  // a LIVE external sync), nor edit-mapping (CreateEntityMap / CycleSyncDirection /
  // ToggleEntityMapEnabled / AutoMap / CreateTables / FindAndAddNewTables),
  // update-schedule, or change-credentials. Creating / editing / deleting
  // connections and testing credentials remain user-driven from the UI.
  // OpenIntegrationRecord opens the record in a tab for VIEWING — it does not edit.
  // ---------------------------------------------------------------------------

  ngAfterViewInit(): void {
    this.emitAgentContext();
    this.registerAgentTools();
  }

  private emitAgentContext(): void {
    const kpis = this.dataService.ComputeKPIs(this.Connections);
    let pipelineCount = 0;
    for (const value of this.EntityMapCounts.values()) {
      pipelineCount += value;
    }
    const context = BuildConnectionsAgentContext({
      KPIs: {
        TotalIntegrations: kpis.TotalIntegrations,
        ActiveSyncs: kpis.ActiveSyncs,
        RecordsSyncedToday: kpis.RecordsSyncedToday,
        SyncErrorRate: kpis.ErrorRate,
        PipelineCount: pipelineCount,
        ScheduledSyncCount: 0,
      },
      IsLoading: this.IsLoading,
      ConnectionCount: this.Connections.length,
      ActiveConnectionCount: this.Connections.filter(c => c.Integration.IsActive === true).length,
      VisibleConnectionNames: this.Connections.map(c => c.Integration.Name),
      SelectedConnectionId: this.SelectedSummary?.Integration.ID ?? null,
      SelectedConnectionName: this.SelectedSummary?.Integration.Name ?? null,
      SelectedEntityMapCount: this.SelectedSummary ? this.DetailEntityMaps.length : null,
      DetailSearchTerm: this.SelectedSummary ? this.DetailSearchTerm : null,
    });
    this.navigationService.SetAgentContext(this, context);
  }

  private registerAgentTools(): void {
    this.navigationService.SetAgentClientTools(this, [
      {
        Name: 'SwitchIntegrationSurface',
        Description: 'Switch to a different Integration surface. Valid surfaces: Overview, Connections, Activity, Schedules, ConnectorAnalytics, FlatFileImport.',
        ParameterSchema: { type: 'object', properties: { surface: { type: 'string' } }, required: ['surface'] },
        Handler: async (params: Record<string, unknown>) => this.toolSwitchSurface(params),
      },
      {
        Name: 'SelectIntegrationConnection',
        Description: 'Open the detail view (entity maps) for a connection. Accepts the connection ID or name (exact or partial).',
        ParameterSchema: { type: 'object', properties: { connection: { type: 'string' } }, required: ['connection'] },
        Handler: async (params: Record<string, unknown>) => this.toolSelectConnection(params),
      },
      {
        Name: 'SearchConnectionEntityMaps',
        Description: 'Filter the selected connection\'s entity-map detail list by external object or entity name. Requires a connection to be selected.',
        ParameterSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
        Handler: async (params: Record<string, unknown>) => this.toolSearchEntityMaps(params),
      },
      {
        Name: 'OpenIntegrationRecord',
        Description: 'Open a company-integration record in a tab for viewing. Accepts the connection ID or name (exact or partial).',
        ParameterSchema: { type: 'object', properties: { connection: { type: 'string' } }, required: ['connection'] },
        Handler: async (params: Record<string, unknown>) => this.toolOpenConnectionRecord(params),
      },
      {
        Name: 'CloseConnectionDetail',
        Description: 'Close the connection detail view and return to the connection grid.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          this.CloseDetailView();
          this.emitAgentContext();
          return { Success: true };
        },
      },
      {
        Name: 'RefreshIntegrationData',
        Description: 'Reload the list of integration connections and their entity-map counts.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          await this.LoadData();
          return { Success: true };
        },
      },
    ]);
  }

  private async toolSwitchSurface(params: Record<string, unknown>): Promise<AgentToolResult> {
    const surface = ResolveIntegrationSurface(params['surface']);
    if (!surface) {
      return { Success: false, ErrorMessage: 'Invalid surface. Expected one of: Overview, Connections, Activity, Schedules, ConnectorAnalytics, FlatFileImport.' };
    }
    const tabId = await this.navigationService.OpenNavItemByName(
      NavLabelForSurface(surface),
      surface === 'ConnectorAnalytics' ? { queryParams: { view: 'telemetry' } } : undefined
    );
    if (!tabId) {
      return { Success: false, ErrorMessage: `Could not open the "${surface}" surface.` };
    }
    return { Success: true };
  }

  private connectionCandidates(): NamedIntegrationRecord[] {
    return this.Connections.map(c => ({ ID: c.Integration.ID, Name: c.Integration.Name }));
  }

  private async toolSelectConnection(params: Record<string, unknown>): Promise<AgentToolResult> {
    const check = ValidateStringParam(params['connection'], 'connection');
    if (!check.ok) {
      return check.result;
    }
    const candidates = this.connectionCandidates();
    const match = ResolveIntegrationRecord(check.value, candidates);
    if (!match) {
      return { Success: false, ErrorMessage: BuildIntegrationNotFoundError(check.value, candidates, 'connection') };
    }
    const summary = this.Connections.find(c => UUIDsEqual(c.Integration.ID, match.ID));
    if (!summary) {
      return { Success: false, ErrorMessage: BuildIntegrationNotFoundError(check.value, candidates, 'connection') };
    }
    await this.SelectIntegrationCard(summary);
    this.emitAgentContext();
    return { Success: true };
  }

  private toolSearchEntityMaps(params: Record<string, unknown>): AgentToolResult {
    const check = ValidateStringParam(params['query'], 'query');
    if (!check.ok) {
      return check.result;
    }
    if (!this.SelectedSummary) {
      return { Success: false, ErrorMessage: 'No connection is selected. Use SelectIntegrationConnection first.' };
    }
    this.DetailSearchTerm = check.value;
    this.DetailFilteredMaps = this.applyDetailFilterPublic();
    this.cdr.detectChanges();
    this.emitAgentContext();
    return { Success: true };
  }

  private toolOpenConnectionRecord(params: Record<string, unknown>): AgentToolResult {
    const check = ValidateStringParam(params['connection'], 'connection');
    if (!check.ok) {
      return check.result;
    }
    const candidates = this.connectionCandidates();
    const match = ResolveIntegrationRecord(check.value, candidates);
    if (!match) {
      return { Success: false, ErrorMessage: BuildIntegrationNotFoundError(check.value, candidates, 'connection') };
    }
    this.navigationService.OpenEntityRecord('MJ: Company Integrations', CompositeKey.FromID(match.ID));
    return { Success: true };
  }

  /** Public wrapper so agent tools can re-apply the detail-search filter. */
  private applyDetailFilterPublic(): EntityMapRow[] {
    return this.applyDetailFilter();
  }

  // ---------------------------------------------------------------------------
  // Card helpers
  // ---------------------------------------------------------------------------

  GetStatusBadge(summary: IntegrationSummary): StatusBadgeType {
    if (summary.Integration.IsActive === false) return 'Paused';
    const latestStatus = summary.LatestRun?.Status;
    if (latestStatus === 'In Progress') return 'Syncing';
    if (latestStatus === 'Queued') return 'Queued';
    if (latestStatus === 'Pending') return 'Pending';
    if (summary.StatusColor === 'green') return 'Connected';
    if (summary.StatusColor === 'red') return 'Error';
    if (summary.StatusColor === 'amber') return 'Stale';
    return 'Inactive';
  }

  GetStatusBadgeClass(summary: IntegrationSummary): string {
    const badge = this.GetStatusBadge(summary);
    return `status-badge status-badge-${badge.toLowerCase()}`;
  }

  GetIntegrationIcon(name: string, icon?: string | null): string {
    return ResolveIntegrationIcon(name, icon);
  }

  GetIconBrandColor(name: string): string {
    return this.resolveBrandColor(name);
  }

  GetEntityMapCount(integrationID: string): number {
    for (const [key, value] of this.EntityMapCounts) {
      if (UUIDsEqual(key, integrationID)) return value;
    }
    return 0;
  }

  GetCredentialHint(summary: IntegrationSummary): string {
    if (!summary.Integration.CredentialID) {
      return 'No credential';
    }
    const driverClass = summary.Integration.DriverClassName;
    if (driverClass?.toLowerCase().includes('oauth')) return 'OAuth2 credential';
    return 'Credential linked';
  }

  get FilteredConnections(): IntegrationSummary[] {
    const q = this.DirectorySearch.trim().toLowerCase();
    return this.Connections.filter(summary => {
      if (this.DirectoryStatusFilter !== 'All') {
        const badge = this.GetStatusBadge(summary);
        if (this.DirectoryStatusFilter === 'Active' && summary.Integration.IsActive !== true) return false;
        if (this.DirectoryStatusFilter === 'Paused' && summary.Integration.IsActive !== false) return false;
        if (this.DirectoryStatusFilter === 'Error' && badge !== 'Error') return false;
        if (this.DirectoryStatusFilter === 'Syncing' && badge !== 'Syncing' && badge !== 'Queued') return false;
      }
      if (!q) return true;
      const code = (summary.Integration.InstanceCode ?? '').toLowerCase();
      return (
        summary.Integration.Name.toLowerCase().includes(q) ||
        (summary.Integration.Company ?? '').toLowerCase().includes(q) ||
        code.includes(q)
      );
    });
  }

  get ScheduleDrawerConnections(): ScheduleDrawerConnectionOption[] {
    return this.Connections.map(c => ({
      ID: c.Integration.ID,
      Name: c.Integration.Name,
      InstanceCode: c.Integration.InstanceCode ?? null
    }));
  }

  SetDirectoryViewMode(mode: DirectoryViewMode): void {
    this.DirectoryViewMode = mode;
    WriteUserJsonSettingDebounced(ConnectionsComponent.PREFS_SETTING, {
      ViewMode: mode,
      LastIntegrationId: this.SelectedSummary?.Integration.ID ?? '',
      DetailSearchTerm: this.DetailSearchTerm
    });
    this.cdr.detectChanges();
  }

  SetDetailTab(tab: DetailTabType): void {
    this.DetailTab = tab;
    if (this.SelectedSummary) {
      this.UpdateQueryParams({ integration: this.SelectedSummary.Integration.ID, tab });
      if (tab === 'schedules') {
        void this.LoadDetailSchedules(this.SelectedSummary.Integration.ID);
      }
    }
    this.cdr.detectChanges();
  }

  SetDetailDirectionFilter(dir: 'All' | 'Pull' | 'Push' | 'Bidirectional'): void {
    this.DetailDirectionFilter = dir;
    this.DetailFilteredMaps = this.applyDetailFilter();
    this.cdr.detectChanges();
  }

  GetSourceTypeLabel(summary: IntegrationSummary): string {
    return summary.SourceType?.Name ?? 'API';
  }

  IsConnectionActive(summary: IntegrationSummary): boolean {
    return summary.Integration.IsActive === true;
  }

  // ---------------------------------------------------------------------------
  // Card menu
  // ---------------------------------------------------------------------------

  ToggleMenu(integrationID: string, event: Event): void {
    event.stopPropagation();
    this.OpenMenuID = this.OpenMenuID === integrationID ? null : integrationID;
    this.cdr.detectChanges();
  }

  IsMenuOpen(integrationID: string): boolean {
    return this.OpenMenuID === integrationID;
  }

  OnMenuAction(action: CardMenuAction, summary: IntegrationSummary): void {
    this.OpenMenuID = null;
    switch (action) {
      case 'edit':
        this.OpenEditPanel(summary);
        break;
      case 'disable':
        this.toggleConnectionActive(summary);
        break;
      case 'delete':
        this.ShowDeleteConfirm(summary.Integration.ID);
        break;
    }
  }

  GetMenuActionLabel(summary: IntegrationSummary): string {
    return this.IsConnectionActive(summary) ? 'Disable' : 'Enable';
  }

  // ---------------------------------------------------------------------------
  // Edit panel
  // ---------------------------------------------------------------------------

  async OpenEditPanel(summary: IntegrationSummary): Promise<void> {
    this.EditingSummary = summary;
    this.EditName = summary.Integration.Name;
    this.EditDescription = '';
    this.EditInstanceCode = summary.Integration.InstanceCode ?? '';
    this.EditStorageMode = (summary.Integration.StorageMode === 'Per Instance' ? 'Per Instance' : 'Shared');
    this.EditOriginalInstanceCode = summary.Integration.InstanceCode ?? null;
    this.EditIsActive = summary.Integration.IsActive === true;
    this.EditCredentialID = null;
    this.EditCredential = null;
    this.EditCredentials = [];
    this.EditEntity = null;
    this.EditPanelOpen = true;
    this.IsEditLoading = true;
    this.cdr.detectChanges();

    try {
      const md = this.ProviderToUse;
      const ci = await md.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations');
      await ci.Load(summary.Integration.ID);
      this.EditEntity = ci;
      this.EditName = ci.Name;
      this.EditInstanceCode = ci.InstanceCode ?? '';
      this.EditStorageMode = ci.StorageMode === 'Per Instance' ? 'Per Instance' : 'Shared';
      this.EditOriginalInstanceCode = ci.InstanceCode ?? null;
      this.EditIsActive = ci.IsActive === true;
      if (ci.CredentialID) {
        this.EditCredentialID = ci.CredentialID;
      }
      await this.loadEditCredentials();
    } catch (err) {
      console.error('[IntegrationConnections] Failed to load connection for editing:', err);
    } finally {
      this.IsEditLoading = false;
      this.cdr.detectChanges();
    }
  }

  CloseEditPanel(): void {
    this.EditPanelOpen = false;
    setTimeout(() => {
      if (!this.EditPanelOpen) {
        this.EditingSummary = null;
        this.EditEntity = null;
        this.cdr.detectChanges();
      }
    }, 350);
    this.cdr.detectChanges();
  }

  async SaveEditChanges(): Promise<void> {
    if (!this.EditEntity) return;
    this.IsEditSaving = true;
    this.EditError = null;
    this.cdr.detectChanges();

    try {
      this.EditEntity.Name = this.EditName;
      this.EditEntity.IsActive = this.EditIsActive;
      if (!this.IsEditMultiInstanceLocked) {
        const trimmedCode = this.EditInstanceCode.trim();
        this.EditEntity.InstanceCode = trimmedCode.length > 0 ? trimmedCode : null;
        this.EditEntity.StorageMode = this.EditStorageMode;
      }
      this.EditEntity.CredentialID = this.EditCredentialID ?? null;
      const saved = await this.EditEntity.Save();
      if (saved) {
        this.feedback?.ShowSuccess('Integration Updated', `Saved changes to "${this.EditName}".`);
        this.CloseEditPanel();
        await this.LoadData();
      } else {
        const msg = this.EditEntity.LatestResult?.CompleteMessage ?? this.EditEntity.LatestResult?.Message ?? 'Failed to save changes.';
        this.EditError = msg;
        this.feedback?.ShowError('Save Integration Failed', msg, { ErrorCode: DetectIntegrationErrorCode(msg) });
      }
    } catch (err) {
      const msg = ExtractErrorMessage(err, 'Failed to save integration changes.');
      this.EditError = msg;
      this.feedback?.ShowError('Save Integration Failed', msg, { ErrorCode: DetectIntegrationErrorCode(msg) });
    } finally {
      this.IsEditSaving = false;
      this.cdr.detectChanges();
    }
  }

  SelectEditCredential(credential: MJCredentialEntity): void {
    this.EditCredential = credential;
    this.EditCredentialID = credential.ID;
  }

  ClearEditCredential(): void {
    this.EditCredential = null;
    this.EditCredentialID = null;
  }

  OpenEditCredentialDialog(): void {
    this.PreselectedCredentialTypeId = undefined;
    this.ShowCredentialDialog = true;
    this.cdr.detectChanges();
  }

  OnEditCredentialDialogClose(result: CredentialDialogResult): void {
    this.ShowCredentialDialog = false;
    if (result.success && result.credential) {
      this.EditCredential = result.credential;
      this.EditCredentialID = result.credential.ID;
    }
    this.cdr.detectChanges();
  }

  // ---------------------------------------------------------------------------
  // Delete confirmation
  // ---------------------------------------------------------------------------

  ShowDeleteConfirm(integrationID: string): void {
    this.DeleteConfirmID = integrationID;
    this.cdr.detectChanges();
  }

  CancelDelete(): void {
    this.DeleteConfirmID = null;
    this.cdr.detectChanges();
  }

  async ConfirmDelete(integrationID: string): Promise<void> {
    this.IsDeleting = true;
    this.cdr.detectChanges();

    try {
      const md = this.ProviderToUse;
      const ci = await md.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations');
      const loaded = await ci.Load(integrationID);
      if (!loaded) {
        const msg = ci.LatestResult?.CompleteMessage || 'Integration record could not be loaded.';
        this.feedback?.ShowError('Delete Failed', msg);
        return;
      }
      const name = ci.Name;
      const deleted = await ci.Delete();
      if (deleted) {
        this.DeleteConfirmID = null;
        this.feedback?.ShowSuccess('Integration Deleted', `Deleted "${name}".`);
        await this.LoadData();
      } else {
        const msg = ci.LatestResult?.CompleteMessage ?? ci.LatestResult?.Message ?? 'Failed to delete integration.';
        this.feedback?.ShowError('Delete Integration Failed', msg, { ErrorCode: DetectIntegrationErrorCode(msg) });
      }
    } catch (err) {
      this.feedback?.ShowError('Delete Integration Failed', ExtractErrorMessage(err));
    } finally {
      this.IsDeleting = false;
      this.cdr.detectChanges();
    }
  }

  IsDeleteConfirming(integrationID: string): boolean {
    return UUIDsEqual(this.DeleteConfirmID, integrationID);
  }

  // ---------------------------------------------------------------------------
  // Card test
  // ---------------------------------------------------------------------------

  async TestExistingConnection(integrationID: string): Promise<void> {
    if (this.TestingCardID) return;
    this.TestingCardID = integrationID;
    this.TestCardResults.delete(integrationID);
    this.cdr.detectChanges();

    const connName = this.Connections.find(c => UUIDsEqual(c.Integration.ID, integrationID))?.Integration.Name ?? 'Integration';
    try {
      const result = await this.dataService.TestConnection(integrationID);
      this.TestCardResults.set(integrationID, {
        Success: result.Success,
        Message: result.Message
      });
      if (result.Success) {
        this.feedback?.ShowSuccess(`Connection Healthy (${connName})`, result.Message || 'Test connection succeeded.');
      } else {
        this.feedback?.ShowError(`Connection Test Failed (${connName})`, result.Message || 'Connection test failed.', {
          ErrorCode: DetectIntegrationErrorCode(result.Message || '')
        });
      }
    } catch (err: unknown) {
      const message = ExtractErrorMessage(err, 'Connection test failed.');
      this.TestCardResults.set(integrationID, {
        Success: false,
        Message: `Test failed: ${message}`
      });
      this.feedback?.ShowError(`Connection Test Failed (${connName})`, message, {
        ErrorCode: DetectIntegrationErrorCode(message)
      });
    } finally {
      this.TestingCardID = null;
      this.cdr.detectChanges();
    }
  }

  IsTestingCard(integrationID: string): boolean {
    return UUIDsEqual(this.TestingCardID, integrationID);
  }

  GetCardTestResult(integrationID: string): { Success: boolean; Message: string } | null {
    for (const [key, value] of this.TestCardResults) {
      if (UUIDsEqual(key, integrationID)) return value;
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Sync action
  // ---------------------------------------------------------------------------

  IsSyncing(integrationID: string): boolean {
    return UUIDsEqual(this.SyncingIntegrationID, integrationID);
  }

  async RunSync(integrationID: string, fullSync = false): Promise<void> {
    if (this.SyncingIntegrationID) return;
    this.SyncingIntegrationID = integrationID;
    this.SyncResult = null;
    this.cdr.detectChanges();

    try {
      const result = await this.dataService.RunSync(integrationID, fullSync);
      this.SyncResult = result;
      if (!result.Success) {
        console.error('[IntegrationConnections] Sync failed:', result.Message);
      }
      await this.LoadData();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.SyncResult = { Success: false, Message: `Sync error: ${message}` };
      console.error('[IntegrationConnections] RunSync error:', err);
    } finally {
      this.SyncingIntegrationID = null;
      this.cdr.detectChanges();
      // Auto-clear result after 8 seconds
      setTimeout(() => {
        this.SyncResult = null;
        this.cdr.detectChanges();
      }, 8000);
    }
  }

  ToggleSyncMenu(integrationID: string, event: Event): void {
    event.stopPropagation();
    this.SyncMenuIntegrationID = this.SyncMenuIntegrationID === integrationID ? null : integrationID;
    this.cdr.detectChanges();
  }

  async RunSyncWithDirection(
    integrationID: string,
    fullSync: boolean,
    syncDirection: 'Pull' | 'Push' | 'Bidirectional',
    event: Event
  ): Promise<void> {
    event.stopPropagation();
    this.SyncMenuIntegrationID = null;
    if (this.SyncingIntegrationID) return;
    this.SyncingIntegrationID = integrationID;
    this.SyncResult = null;
    this.cdr.detectChanges();

    const connName = this.Connections.find(c => UUIDsEqual(c.Integration.ID, integrationID))?.Integration.Name ?? 'Integration';
    try {
      const result = await this.dataService.StartSyncWithDirection(integrationID, fullSync, syncDirection);
      this.SyncResult = result;
      if (result.Success) {
        this.feedback?.ShowSuccess(`Sync Started (${connName})`, result.Message || `${fullSync ? 'Full' : 'Incremental'} ${syncDirection} sync started.`);
      } else {
        this.feedback?.ShowError(`Sync Failed (${connName})`, result.Message || 'Server rejected sync request.', {
          ErrorCode: DetectIntegrationErrorCode(result.Message || '')
        });
      }
      await this.LoadData();
    } catch (err) {
      const message = ExtractErrorMessage(err, 'Sync request failed.');
      this.SyncResult = { Success: false, Message: message };
      this.feedback?.ShowError(`Sync Failed (${connName})`, message, {
        ErrorCode: DetectIntegrationErrorCode(message)
      });
    } finally {
      this.SyncingIntegrationID = null;
      this.cdr.detectChanges();
    }
  }

  async EnqueueSyncFromMenu(
    integrationID: string,
    fullSync: boolean,
    syncDirection: 'Pull' | 'Push' | 'Bidirectional',
    event: Event
  ): Promise<void> {
    event.stopPropagation();
    this.SyncMenuIntegrationID = null;
    const connName = this.Connections.find(c => UUIDsEqual(c.Integration.ID, integrationID))?.Integration.Name ?? 'Integration';
    try {
      const res = await this.dataService.EnqueueSync(integrationID, fullSync, syncDirection);
      if (res.Success) {
        this.feedback?.ShowSuccess(`Sync Queued (${connName})`, res.Message || 'Enqueued sync job for worker execution.');
        await this.LoadData();
      } else {
        this.feedback?.ShowError(`Enqueue Failed (${connName})`, res.Message || 'Could not enqueue sync.', {
          ErrorCode: DetectIntegrationErrorCode(res.Message || '')
        });
      }
    } catch (err) {
      this.feedback?.ShowError(`Enqueue Failed (${connName})`, ExtractErrorMessage(err));
    }
  }

  async RunSingleEntitySync(em: EntityMapRow, event: Event): Promise<void> {
    event.stopPropagation();
    if (!this.SelectedSummary) return;
    const id = this.SelectedSummary.Integration.ID;
    try {
      const res = await this.dataService.StartSyncWithDirection(id, false, em.SyncDirection, [em.ID]);
      if (res.Success) {
        this.feedback?.ShowSuccess(`Entity Sync Started`, `Started ${em.SyncDirection} sync for ${em.ExternalObjectLabel || em.ExternalObjectName}.`);
      } else {
        this.feedback?.ShowError(`Entity Sync Failed`, res.Message || 'Server rejected single-entity sync.', {
          ErrorCode: DetectIntegrationErrorCode(res.Message || '')
        });
      }
    } catch (err) {
      this.feedback?.ShowError('Entity Sync Failed', ExtractErrorMessage(err));
    }
  }

  async TogglePauseConnection(summary: IntegrationSummary): Promise<void> {
    if (this.IsTogglingPause) return;
    this.IsTogglingPause = true;
    this.cdr.detectChanges();
    try {
      if (summary.Integration.IsActive) {
        const res = await this.dataService.DeactivateConnection(summary.Integration.ID);
        if (res.Success) {
          const pausedNote = res.SchedulesPaused ? ` Paused ${res.SchedulesPaused} schedule(s).` : '';
          const cancelNote = res.CancelRequested ? ' Requested cancel on in-flight sync.' : '';
          this.feedback?.ShowWarning(`Paused ${summary.Integration.Name}`, `${res.Message || 'Connection deactivated.'}${pausedNote}${cancelNote}`);
          await this.LoadData();
        } else {
          this.feedback?.ShowError(`Could Not Pause ${summary.Integration.Name}`, res.Message || 'Deactivation failed.');
        }
      } else {
        const res = await this.dataService.ReactivateConnection(summary.Integration.ID);
        if (this.feedback?.NotifyResult(res, `Resumed ${summary.Integration.Name}`, `Could Not Resume ${summary.Integration.Name}`, 'Connection reactivated and paused schedules restored.')) {
          await this.LoadData();
        }
      }
    } catch (err) {
      this.feedback?.ShowError('Pause/Resume Failed', ExtractErrorMessage(err));
    } finally {
      this.IsTogglingPause = false;
      this.cdr.detectChanges();
    }
  }

  async LoadDetailSchedules(companyIntegrationID: string): Promise<void> {
    this.IsLoadingDetailSchedules = true;
    this.cdr.detectChanges();
    try {
      const res = await this.dataService.ListIntegrationSchedules(companyIntegrationID);
      if (res.Success) {
        this.DetailSchedules = res.Schedules;
      } else {
        this.feedback?.ShowError('Failed to Load Schedules', res.Message || 'Could not list schedules.');
      }
    } catch (err) {
      this.feedback?.ShowError('Failed to Load Schedules', ExtractErrorMessage(err));
    } finally {
      this.IsLoadingDetailSchedules = false;
      this.cdr.detectChanges();
    }
  }

  OpenSharedScheduleDrawer(job?: IntegrationScheduleSummaryResult): void {
    if (!this.SelectedSummary) return;
    if (job) {
      this.EditingScheduleJob = {
        ID: job.ID,
        CompanyIntegrationID: this.SelectedSummary.Integration.ID,
        Name: job.Name,
        CronExpression: job.CronExpression ?? '0 19 * * *',
        Timezone: job.Timezone ?? 'UTC',
        Status: job.Status ?? 'Active',
        JobKind: /discovery/i.test(job.Name) ? 'discovery' : 'sync'
      };
    } else {
      this.EditingScheduleJob = null;
    }
    this.ShowSharedScheduleDrawer = true;
    this.cdr.detectChanges();
  }

  async OnSharedScheduleChanged(): Promise<void> {
    this.ShowSharedScheduleDrawer = false;
    this.EditingScheduleJob = null;
    if (this.SelectedSummary) {
      await Promise.all([
        this.LoadDetailSchedules(this.SelectedSummary.Integration.ID),
        this.loadScheduledJobForIntegration(this.SelectedSummary.Integration.ID)
      ]);
    }
    this.cdr.detectChanges();
  }

  async ToggleDetailSchedule(job: IntegrationScheduleSummaryResult): Promise<void> {
    const nextEnabled = job.Status !== 'Active';
    const res = await this.dataService.ToggleIntegrationSchedule(job.ID, nextEnabled);
    if (this.feedback?.NotifyResult(res, nextEnabled ? 'Schedule Enabled' : 'Schedule Paused', 'Toggle Schedule Failed', `${job.Name} is now ${nextEnabled ? 'Active' : 'Paused'}.`)) {
      if (this.SelectedSummary) {
        await this.LoadDetailSchedules(this.SelectedSummary.Integration.ID);
      }
    }
  }

  OpenMapRulesDrawer(em: EntityMapRow, event: Event): void {
    event.stopPropagation();
    this.EditingRulesMap = em;
    this.RulesSyncDirection = em.SyncDirection;
    this.RulesConflictResolution = em.ConflictResolution;
    this.RulesDeleteBehavior = em.DeleteBehavior;
    this.RulesPriority = em.Priority;
    this.RulesError = null;
    this.cdr.detectChanges();
  }

  CloseMapRulesDrawer(): void {
    this.EditingRulesMap = null;
    this.RulesError = null;
    this.cdr.detectChanges();
  }

  async SaveMapRules(): Promise<void> {
    if (!this.EditingRulesMap || this.IsSavingRules) return;
    this.IsSavingRules = true;
    this.RulesError = null;
    this.cdr.detectChanges();
    try {
      const res = await this.dataService.UpdateEntityMapRules(this.EditingRulesMap.ID, {
        SyncDirection: this.RulesSyncDirection,
        ConflictResolution: this.RulesConflictResolution,
        DeleteBehavior: this.RulesDeleteBehavior,
        Priority: this.RulesPriority
      });
      if (!res.Success) {
        this.RulesError = res.ErrorMessage || 'Failed to save entity map rules.';
        this.feedback?.ShowError('Save Rules Failed', this.RulesError, { ErrorCode: res.ErrorCode });
      } else {
        this.EditingRulesMap.SyncDirection = this.RulesSyncDirection;
        this.EditingRulesMap.ConflictResolution = this.RulesConflictResolution;
        this.EditingRulesMap.DeleteBehavior = this.RulesDeleteBehavior;
        this.EditingRulesMap.Priority = this.RulesPriority;
        this.feedback?.ShowSuccess('Entity Map Updated', `Saved rules for ${this.EditingRulesMap.ExternalObjectLabel || this.EditingRulesMap.ExternalObjectName}.`);
        this.EditingRulesMap = null;
      }
    } finally {
      this.IsSavingRules = false;
      this.cdr.detectChanges();
    }
  }

  // ---------------------------------------------------------------------------
  // Detail view (entity maps for a selected integration)
  // ---------------------------------------------------------------------------

  async SelectIntegrationCard(summary: IntegrationSummary): Promise<void> {
    this.SelectedSummary = summary;
    this.DetailSearchTerm = '';
    this.ScheduledJobID = null;
    this.IsDetailLoading = true;
    WriteUserJsonSettingDebounced(ConnectionsComponent.PREFS_SETTING, {
      LastIntegrationId: summary.Integration.ID,
      DetailSearchTerm: this.DetailSearchTerm,
    });
    this.UpdateQueryParams({ integration: summary.Integration.ID });
    this.cdr.detectChanges();

    try {
      const [maps] = await Promise.all([
        this.loadEntityMapsForIntegration(summary.Integration.ID),
        this.loadScheduledJobForIntegration(summary.Integration.ID)
      ]);
      this.DetailEntityMaps = maps;
      this.DetailFilteredMaps = maps;
    } catch (err) {
      console.error('[IntegrationConnections] Failed to load entity maps:', err);
    } finally {
      this.IsDetailLoading = false;
      this.cdr.detectChanges();
      this.emitAgentContext();
    }
  }

  CloseDetailView(): void {
    this.SelectedSummary = null;
    this.DetailEntityMaps = [];
    this.DetailFilteredMaps = [];
    this.DetailSearchTerm = '';
    this.ScheduledJobID = null;
    this.ShowScheduleSlidePanel = false;
    WriteUserJsonSettingDebounced(ConnectionsComponent.PREFS_SETTING, {
      LastIntegrationId: '',
      DetailSearchTerm: '',
    });
    this.UpdateQueryParams({ integration: null, q: null });
    this.cdr.detectChanges();
    this.emitAgentContext();
  }

  // ---------------------------------------------------------------------------
  // Schedule management
  // ---------------------------------------------------------------------------

  OpenSchedulePanel(): void {
    this.ShowScheduleSlidePanel = true;
    this.cdr.detectChanges();
  }

  CloseSchedulePanel(): void {
    this.ShowScheduleSlidePanel = false;
    this.cdr.detectChanges();
  }

  async OnScheduleSaved(): Promise<void> {
    this.ShowScheduleSlidePanel = false;
    if (this.SelectedSummary) {
      await this.loadScheduledJobForIntegration(this.SelectedSummary.Integration.ID);
    }
    this.cdr.detectChanges();
  }

  async OnScheduleDeleted(): Promise<void> {
    this.ShowScheduleSlidePanel = false;
    this.ScheduledJobID = null;
    this.cdr.detectChanges();
  }

  get ScheduleDefaultConfiguration(): string {
    if (!this.SelectedSummary) return '{}';
    return JSON.stringify({
      CompanyIntegrationID: this.SelectedSummary.Integration.ID
    }, null, 2);
  }

  get IntegrationSyncJobTypeID(): string | null {
    return this.integrationSyncJobTypeID;
  }

  private integrationSyncJobTypeID: string | null = null;

  private async loadScheduledJobForIntegration(companyIntegrationID: string): Promise<void> {
    try {
      const md = this.ProviderToUse;
      const ci = await md.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations');
      await ci.Load(companyIntegrationID);
      const scheduledJobID = ci.Get('ScheduledJobID') as string | null;
      this.ScheduledJobID = scheduledJobID ?? null;

      // Also look up the Integration Sync job type ID for pre-populating new schedules
      if (!this.integrationSyncJobTypeID) {
        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        const typeResult = await rv.RunView<{ ID: string }>({
          EntityName: 'MJ: Scheduled Job Types',
          ExtraFilter: `Name='Integration Sync'`,
          Fields: ['ID'],
          ResultType: 'simple'
        });
        if (typeResult.Success && typeResult.Results.length > 0) {
          this.integrationSyncJobTypeID = typeResult.Results[0].ID;
        }
      }
    } catch (err) {
      console.warn('[IntegrationConnections] Failed to load schedule info:', err);
    }
  }

  OnDetailSearch(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.DetailSearchTerm = input.value;
    this.DetailFilteredMaps = this.applyDetailFilter();
    this.cdr.detectChanges();
    this.emitAgentContext();
  }

  DirectionLabel(direction: string): string {
    if (direction === 'Pull') return '\u2192';
    if (direction === 'Push') return '\u2190';
    if (direction === 'Bidirectional') return '\u2194';
    return '\u2192';
  }

  DirectionText(direction: string): string {
    if (direction === 'Pull') return 'Pull \u2192';
    if (direction === 'Push') return '\u2190 Push';
    if (direction === 'Bidirectional') return '\u2194 Bi';
    return 'Pull \u2192';
  }

  DirectionBadgeClass(direction: string): string {
    if (direction === 'Pull') return 'direction-badge pull';
    if (direction === 'Push') return 'direction-badge push';
    if (direction === 'Bidirectional') return 'direction-badge bidirectional';
    return 'direction-badge';
  }

  private static readonly DIRECTION_CYCLE: Array<'Pull' | 'Push' | 'Bidirectional'> = ['Pull', 'Bidirectional', 'Push'];

  async CycleSyncDirection(em: EntityMapRow): Promise<void> {
    const currentIdx = ConnectionsComponent.DIRECTION_CYCLE.indexOf(em.SyncDirection as 'Pull' | 'Push' | 'Bidirectional');
    const nextIdx = (currentIdx + 1) % ConnectionsComponent.DIRECTION_CYCLE.length;
    const newDirection = ConnectionsComponent.DIRECTION_CYCLE[nextIdx];
    const oldDirection = em.SyncDirection;
    em.SyncDirection = newDirection;
    this.cdr.detectChanges();
    try {
      const ok = await this.dataService.UpdateSyncDirection(em.ID, newDirection);
      if (!ok) {
        em.SyncDirection = oldDirection;
        const msg = this.dataService.LastErrorMessage || `Could not update direction for ${em.ExternalObjectName}.`;
        this.feedback?.ShowError('Update Direction Failed', msg);
      } else {
        this.feedback?.ShowSuccess('Direction Updated', `${em.ExternalObjectLabel || em.ExternalObjectName} set to ${newDirection}.`);
      }
    } catch (err) {
      em.SyncDirection = oldDirection;
      this.feedback?.ShowError('Update Direction Failed', ExtractErrorMessage(err));
    } finally {
      this.cdr.detectChanges();
    }
  }

  async OnToggleMapEnabled(em: EntityMapRow, event: Event): Promise<void> {
    const checkbox = event.target as HTMLInputElement;
    const newValue = checkbox.checked;
    em.SyncEnabled = newValue;
    this.cdr.detectChanges();
    try {
      const ok = await this.dataService.ToggleEntityMapEnabled(em.ID, newValue);
      if (!ok) {
        em.SyncEnabled = !newValue;
        checkbox.checked = !newValue;
        const msg = this.dataService.LastErrorMessage || `Could not update SyncEnabled for ${em.ExternalObjectName}.`;
        this.feedback?.ShowError('Toggle Sync Failed', msg);
      } else {
        this.feedback?.ShowSuccess(
          newValue ? 'Entity Map Enabled' : 'Entity Map Disabled',
          `${em.ExternalObjectLabel || em.ExternalObjectName} sync ${newValue ? 'enabled' : 'disabled'}.`
        );
      }
    } catch (err) {
      em.SyncEnabled = !newValue;
      checkbox.checked = !newValue;
      this.feedback?.ShowError('Toggle Sync Failed', ExtractErrorMessage(err));
    } finally {
      this.cdr.detectChanges();
    }
  }

  get DetailActiveMapCount(): number {
    return this.DetailEntityMaps.filter(m => m.SyncEnabled).length;
  }

  private applyDetailFilter(): EntityMapRow[] {
    const term = this.DetailSearchTerm.trim().toLowerCase();
    return this.DetailEntityMaps.filter(m => {
      if (this.DetailDirectionFilter !== 'All' && m.SyncDirection !== this.DetailDirectionFilter) {
        return false;
      }
      if (!term) return true;
      return (
        (m.ExternalObjectLabel ?? m.ExternalObjectName).toLowerCase().includes(term) ||
        (m.Entity ?? '').toLowerCase().includes(term)
      );
    });
  }

  // ---------------------------------------------------------------------------
  // Entity map editor (field mapping detail)
  // ---------------------------------------------------------------------------

  /** Opens the field-mapping editor and moves focus to its back button. */
  OnEntityMapClick(em: EntityMapRow): void {
    this.EditorEntityMap = em;
    this.cdr.detectChanges();
    this.focusInHost('app-visual-field-editor .ve-back-btn');
  }

  /** Closes the editor and returns focus to the open button of the map that was open. */
  CloseEntityMapEditor(): void {
    const closedMapId = this.EditorEntityMap?.ID;
    this.EditorEntityMap = null;
    this.cdr.detectChanges();
    if (closedMapId) {
      this.focusInHost(`[data-entity-map-id="${closedMapId}"]`);
    }
  }

  /** Focuses the first element in this component that matches the selector, if there is one. */
  private focusInHost(selector: string): void {
    this.elementRef.nativeElement.querySelector<HTMLElement>(selector)?.focus();
  }

  // ---------------------------------------------------------------------------
  // Add entity map
  // ---------------------------------------------------------------------------

  async ToggleAddMapPanel(): Promise<void> {
    this.ShowAddMapPanel = !this.ShowAddMapPanel;
    if (this.ShowAddMapPanel) {
      this.resetAddMapState();
      await this.loadAddMapData();
    }
    this.cdr.detectChanges();
  }

  CloseAddMapPanel(): void {
    this.ShowAddMapPanel = false;
    this.cdr.detectChanges();
  }

  get CanSaveAddMap(): boolean {
    return !!this.AddMapSourceObjectName && !!this.AddMapEntityID;
  }

  get AddMapEntityIDAsKey(): CompositeKey | null {
    return this.AddMapEntityID ? CompositeKey.FromID(this.AddMapEntityID) : null; // first-pk-ok: AddMapEntityID is an Entities row id — a core entity keyed by ID
  }

  OnEntityTreeSelection(node: TreeNode | TreeNode[] | null): void {
    if (!node || Array.isArray(node)) return;
    if (node.Type === 'leaf') {
      this.AddMapEntityID = node.ID;
    }
  }

  // ---------------------------------------------------------------------------
  // New Entity dialog (generates SQL migration for a new table)
  // ---------------------------------------------------------------------------

  OpenNewEntityDialog(): void {
    this.ShowCreateEntity = true;
    this.NewEntitySchema = '';
    this.NewEntityTable = '';
    this.DDLPreview = null;
    this.DDLPreviewWarnings = [];
    this.DDLCopied = false;
    this.cdr.detectChanges();
  }

  CloseNewEntityDialog(): void {
    this.ShowCreateEntity = false;
    this.DDLPreview = null;
    this.DDLPreviewWarnings = [];
    this.DDLCopied = false;
    this.cdr.detectChanges();
  }

  DDLCopied = false;

  async CopyDDLToClipboard(): Promise<void> {
    if (!this.DDLPreview) return;
    try {
      await navigator.clipboard.writeText(this.DDLPreview);
      this.DDLCopied = true;
      this.cdr.detectChanges();
      setTimeout(() => {
        this.DDLCopied = false;
        this.cdr.detectChanges();
      }, 2000);
    } catch {
      // Fallback: select text in the pre block
      console.warn('[IntegrationConnections] Clipboard API not available');
    }
  }

  get CanGenerateSQL(): boolean {
    return !!this.NewEntitySchema.trim()
      && !!this.NewEntityTable.trim()
      && !!this.AddMapSourceObjectName;
  }

  get NewEntityName(): string {
    if (!this.NewEntityTable.trim()) return '';
    return this.NewEntityTable.trim()
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/_/g, ' ');
  }

  async PreviewDDL(): Promise<void> {
    if (!this.CanGenerateSQL || !this.SelectedSummary) return;
    this.IsGeneratingDDL = true;
    this.DDLPreview = null;
    this.DDLPreviewWarnings = [];
    this.cdr.detectChanges();

    try {
      const objects: SchemaPreviewObjectInput[] = [{
        SourceObjectName: this.AddMapSourceObjectName,
        SchemaName: this.NewEntitySchema.trim(),
        TableName: this.NewEntityTable.trim(),
        EntityName: this.NewEntityName
      }];

      const result: SchemaPreviewResult = await this.dataService.SchemaPreview(
        this.SelectedSummary.Integration.ID,
        objects
      );

      if (result.Success) {
        this.DDLPreview = result.Files.map(f => f.Content).join('\n\n');
        this.DDLPreviewWarnings = result.Warnings ?? [];
      } else {
        this.DDLPreview = `-- Error: ${result.Message}`;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.DDLPreview = `-- Failed to generate DDL: ${msg}`;
    } finally {
      this.IsGeneratingDDL = false;
      this.cdr.detectChanges();
    }
  }

  async SaveAddMap(): Promise<void> {
    if (!this.CanSaveAddMap || !this.SelectedSummary) return;
    this.IsSavingAddMap = true;
    this.cdr.detectChanges();

    try {
      const sourceObj = this.AvailableSourceObjects.find(o => o.Name === this.AddMapSourceObjectName);
      const result = await this.dataService.CreateEntityMap({
        CompanyIntegrationID: this.SelectedSummary.Integration.ID,
        ExternalObjectName: this.AddMapSourceObjectName,
        ExternalObjectLabel: sourceObj?.Label !== sourceObj?.Name ? sourceObj?.Label : undefined,
        EntityID: this.AddMapEntityID,
        SyncDirection: this.AddMapDirection
      });

      if (result) {
        this.ShowAddMapPanel = false;
        this.feedback?.ShowSuccess('Entity Map Added', `Mapped ${this.AddMapSourceObjectName}.`);
        const maps = await this.loadEntityMapsForIntegration(this.SelectedSummary.Integration.ID);
        this.DetailEntityMaps = maps;
        this.DetailFilteredMaps = this.applyDetailFilter();
        this.EntityMapCounts = this.countMapsByIntegration(await this.loadAllEntityMaps());
      } else {
        this.feedback?.ShowError('Add Entity Map Failed', this.dataService.LastErrorMessage || 'Could not create entity map.');
      }
    } catch (err) {
      this.feedback?.ShowError('Add Entity Map Failed', ExtractErrorMessage(err));
    } finally {
      this.IsSavingAddMap = false;
      this.cdr.detectChanges();
    }
  }

  private resetAddMapState(): void {
    this.AddMapSourceObjectName = '';
    this.AddMapEntityID = '';
    this.AddMapDirection = 'Pull';
    this.AvailableSourceObjects = [];
    this.ShowCreateEntity = false;
    this.NewEntitySchema = '';
    this.NewEntityTable = '';
    this.DDLPreview = null;
    this.DDLPreviewWarnings = [];
  }

  private async loadAddMapData(): Promise<void> {
    if (!this.SelectedSummary) return;

    this.IsLoadingSourceObjects = true;
    this.cdr.detectChanges();

    try {
      // Load source objects from IntegrationEngineBase metadata
      const engine = IntegrationEngineBase.Instance;
      const integration = engine.GetIntegrationForCompanyIntegration(this.SelectedSummary.Integration.ID);
      if (integration) {
        const objects = engine.GetActiveIntegrationObjects(integration.ID);
        // Filter out objects that already have entity maps
        const existingNames = new Set(this.DetailEntityMaps.map(m => m.ExternalObjectName));
        this.AvailableSourceObjects = objects
          .filter(o => !existingNames.has(o.Name))
          .map(o => ({
            Name: o.Name,
            Label: o.DisplayName || o.Name
          }));
      }
    } catch (err) {
      console.error('[IntegrationConnections] Failed to load source objects:', err);
    } finally {
      this.IsLoadingSourceObjects = false;
      this.cdr.detectChanges();
    }
  }

  private async loadEntityMapsForIntegration(companyIntegrationID: string): Promise<EntityMapRow[]> {
    if (!IsValidUUID(companyIntegrationID)) return [];
    const rv = new RunView(this.RunViewToUse ?? null);
    const result = await rv.RunView<EntityMapRow>({
      EntityName: 'MJ: Company Integration Entity Maps',
      ExtraFilter: `CompanyIntegrationID='${companyIntegrationID.trim()}'`,
      OrderBy: 'Priority, ExternalObjectName',
      Fields: ['ID', 'CompanyIntegrationID', 'ExternalObjectName', 'ExternalObjectLabel',
               'EntityID', 'SyncDirection', 'SyncEnabled', 'MatchStrategy',
               'ConflictResolution', 'Priority', 'DeleteBehavior', 'Status', 'Entity'],
      ResultType: 'simple'
    });
    return result.Results;
  }

  // ---------------------------------------------------------------------------
  // Wizard: open/close
  // ---------------------------------------------------------------------------

  async OpenWizard(): Promise<void> {
    this.resetWizardState();
    this.WizardOpen = true;
    this.cdr.detectChanges();
    await this.loadWizardData();
  }

  CloseWizard(): void {
    this.WizardOpen = false;
    if (this.SavedIntegrationID) {
      this.LoadData();
    }
    this.cdr.detectChanges();
  }

  OnKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      this.CloseWizard();
    }
  }

  // ---------------------------------------------------------------------------
  // Wizard: navigation
  // ---------------------------------------------------------------------------

  NextStep(): void {
    if (this.WizardStep < 3) {
      this.WizardStep = (this.WizardStep + 1) as WizardStepType;
      if (this.WizardStep === 3) {
        this.TestResult = null;
      }
      this.cdr.detectChanges();
    }
  }

  PreviousStep(): void {
    if (this.WizardStep > 1) {
      this.WizardStep = (this.WizardStep - 1) as WizardStepType;
      this.cdr.detectChanges();
    }
  }

  get IsNextDisabled(): boolean {
    if (this.WizardStep === 1) return !this.SelectedIntegration;
    if (this.WizardStep === 2) {
      if (!this.ConnectionName.trim() || !this.SelectedCompanyID) return true;
      const code = this.ConnectionInstanceCode.trim();
      if (this.ConnectionStorageMode === 'Per Instance' && !code) return true;
      if (code && !this.IsInstanceCodeValid(code)) return true;
      return false;
    }
    if (this.WizardStep === 3) return !this.TestResult?.Success;
    return false;
  }

  /** True when InstanceCode and StorageMode are locked because tables/maps already exist for a set InstanceCode. */
  get IsEditMultiInstanceLocked(): boolean {
    const id = this.EditingSummary?.Integration?.ID;
    const mapCount = id ? this.GetEntityMapCount(id) : 0;
    const hadCode = (this.EditOriginalInstanceCode ?? '').trim().length > 0;
    return hadCode && mapCount > 0;
  }

  /** True when Save Changes in the edit panel should be disabled due to validation errors. */
  get IsEditSaveDisabled(): boolean {
    if (this.IsEditSaving || !this.EditName.trim()) return true;
    if (!this.IsEditMultiInstanceLocked) {
      const code = this.EditInstanceCode.trim();
      if (this.EditStorageMode === 'Per Instance' && !code) return true;
      if (code && !this.IsInstanceCodeValid(code)) return true;
    }
    return false;
  }

  /** Validates that an instance code is a lowercase SQL-safe slug up to 32 characters. */
  IsInstanceCodeValid(code: string): boolean {
    return IsValidInstanceCode(code);
  }

  /** Auto-derives a SQL-safe slug from ConnectionName until the user manually edits InstanceCode. */
  OnConnectionNameChange(name: string): void {
    this.ConnectionName = name;
    if (!this.instanceCodeManuallyEdited) {
      this.ConnectionInstanceCode = this.deriveSlug(name);
    }
  }

  /** Marks InstanceCode as manually edited so subsequent name edits do not overwrite it. */
  OnInstanceCodeChange(code: string): void {
    this.ConnectionInstanceCode = code;
    this.instanceCodeManuallyEdited = true;
  }

  /** Returns the target database schema name for the selected integration, instance code, and storage mode. */
  GetDerivedSchemaPreview(
    integrationName: string,
    instanceCode: string,
    storageMode: 'Shared' | 'Per Instance'
  ): string {
    return DeriveIntegrationSchemaName(integrationName, instanceCode, storageMode);
  }

  private deriveSlug(raw: string): string {
    // Pass empty fallback so clearing the Connection Name input clears the InstanceCode field rather than filling 'default'.
    return DeriveInstanceCodeSlug(raw, '');
  }

  get NextButtonLabel(): string {
    if (this.WizardStep === 3) return 'Finish';
    return 'Next';
  }

  IsStepCompleted(stepNumber: number): boolean {
    return stepNumber < this.WizardStep;
  }

  IsStepActive(stepNumber: number): boolean {
    return stepNumber === this.WizardStep;
  }

  // ---------------------------------------------------------------------------
  // Wizard Step 1: Choose integration
  // ---------------------------------------------------------------------------

  SelectIntegration(def: MJIntegrationEntity): void {
    this.SelectedIntegration = def;
    this.ConnectionName = def.Name;
    this.instanceCodeManuallyEdited = false;
    this.ConnectionInstanceCode = this.deriveSlug(def.Name);
    this.ConnectionStorageMode = 'Shared';
  }

  IsSelectedIntegration(def: MJIntegrationEntity): boolean {
    return UUIDsEqual(this.SelectedIntegration?.ID, def.ID);
  }

  get FilteredIntegrations(): MJIntegrationEntity[] {
    if (!this.SearchQuery.trim()) return this.AvailableIntegrations;
    const query = this.SearchQuery.toLowerCase();
    return this.AvailableIntegrations.filter(i =>
      i.Name.toLowerCase().includes(query) ||
      (i.Description?.toLowerCase().includes(query) ?? false)
    );
  }

  // ---------------------------------------------------------------------------
  // Wizard Step 2: Configure
  // ---------------------------------------------------------------------------

  get NeedsCompanyPicker(): boolean {
    return this.Companies.length > 1;
  }

  get IntegrationCredentialTypeID(): string | null {
    return this.SelectedIntegration?.CredentialTypeID ?? null;
  }

  async ShowExistingCredentials(): Promise<void> {
    this.IsLoadingCredentials = true;
    this.cdr.detectChanges();

    const rv = RunView.FromMetadataProvider(this.ProviderToUse);
    const filter = this.IntegrationCredentialTypeID && IsValidUUID(this.IntegrationCredentialTypeID)
      ? `CredentialTypeID='${this.IntegrationCredentialTypeID.trim()}' AND IsActive=1`
      : 'IsActive=1';
    const result = await rv.RunView<MJCredentialEntity>({
      EntityName: 'MJ: Credentials',
      ExtraFilter: filter,
      OrderBy: 'Name',
      ResultType: 'entity_object'
    });
    this.ExistingCredentials = result.Results;
    this.IsLoadingCredentials = false;
    this.cdr.detectChanges();
  }

  SelectExistingCredential(credential: MJCredentialEntity): void {
    this.SelectedCredential = credential;
    this.SelectedCredentialID = credential.ID;
  }

  OpenCredentialDialog(): void {
    this.PreselectedCredentialTypeId = this.IntegrationCredentialTypeID ?? undefined;
    this.ShowCredentialDialog = true;
    this.cdr.detectChanges();
  }

  OnCredentialDialogClose(result: CredentialDialogResult): void {
    this.ShowCredentialDialog = false;
    if (result.success && result.credential) {
      this.SelectedCredential = result.credential;
      this.SelectedCredentialID = result.credential.ID;
    }
    this.cdr.detectChanges();
  }

  ClearCredential(): void {
    this.SelectedCredential = null;
    this.SelectedCredentialID = null;
  }

  // ---------------------------------------------------------------------------
  // Wizard Step 3: Test connection
  // ---------------------------------------------------------------------------

  async TestNewConnection(): Promise<void> {
    this.IsTesting = true;
    this.TestResult = null;
    this.cdr.detectChanges();

    try {
      const companyIntegrationID = await this.saveCompanyIntegration();
      if (!companyIntegrationID) {
        this.TestResult = {
          Success: false,
          Message: 'Could not save integration to test. Check your configuration.'
        };
        this.IsTesting = false;
        this.cdr.detectChanges();
        return;
      }

      const result = await this.dataService.TestConnection(companyIntegrationID);
      this.TestResult = {
        Success: result.Success,
        Message: result.Message,
        ServerVersion: result.ServerVersion ?? undefined
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.TestResult = {
        Success: false,
        Message: `Connection test failed: ${message}`
      };
    } finally {
      this.IsTesting = false;
      this.cdr.detectChanges();
    }
  }

  // ---------------------------------------------------------------------------
  // Wizard: finish
  // ---------------------------------------------------------------------------

  async FinishWizard(): Promise<void> {
    if (this.WizardStep < 3) {
      this.NextStep();
      return;
    }

    // On step 3 with a successful test — activate the integration and close
    if (!this.SavedIntegrationID) return;
    this.IsSaving = true;
    this.cdr.detectChanges();

    try {
      const md = this.ProviderToUse;
      const ci = await md.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations');
      const loaded = await ci.Load(this.SavedIntegrationID);
      if (!loaded) {
        this.feedback?.ShowError('Activation Failed', ci.LatestResult?.CompleteMessage || 'Saved integration could not be loaded.');
        return;
      }
      ci.IsActive = true;
      ci.Name = this.ConnectionName;
      const saved = await ci.Save();
      if (!saved) {
        this.feedback?.ShowError('Activation Failed', ci.LatestResult?.CompleteMessage || 'Failed to activate integration.');
        return;
      }

      this.WizardOpen = false;
      this.feedback?.ShowSuccess('Integration Connected', `"${this.ConnectionName}" is now active.`);
      await this.LoadData();

      if (this.SavedIntegrationID) {
        const newSummary = this.Connections.find(c =>
          UUIDsEqual(c.Integration.ID, this.SavedIntegrationID!)
        );
        if (newSummary) {
          await this.SelectIntegrationCard(newSummary);
        }
      }
    } catch (err) {
      this.feedback?.ShowError('Activation Failed', ExtractErrorMessage(err));
    } finally {
      this.IsSaving = false;
      this.cdr.detectChanges();
    }
  }

  // ---------------------------------------------------------------------------
  // Auto-Map Schema
  // ---------------------------------------------------------------------------

  ToggleAutoMapPanel(): void {
    this.ShowAutoMapPanel = !this.ShowAutoMapPanel;
    if (this.ShowAutoMapPanel) {
      this.AutoMapSchemas = this.dataService.LoadSchemas();
      this.AutoMapSelectedSchema = '';
      this.AutoMapDirection = 'Pull';
      this.AutoMapResult = null;
    }
    this.cdr.detectChanges();
  }

  CloseAutoMapPanel(): void {
    this.ShowAutoMapPanel = false;
    this.AutoMapResult = null;
    this.cdr.detectChanges();
  }

  get CanAutoMap(): boolean {
    return !!this.AutoMapSelectedSchema && !this.IsAutoMapping;
  }

  async RunAutoMap(): Promise<void> {
    if (!this.CanAutoMap || !this.SelectedSummary) return;
    this.IsAutoMapping = true;
    this.AutoMapResult = null;
    this.cdr.detectChanges();

    try {
      this.AutoMapResult = await this.dataService.AutoMapSchema(
        this.SelectedSummary.Integration.ID,
        this.AutoMapSelectedSchema,
        this.AutoMapDirection
      );

      // Reload entity maps to reflect new maps
      if (this.AutoMapResult.EntityMapsCreated > 0) {
        const maps = await this.loadEntityMapsForIntegration(this.SelectedSummary.Integration.ID);
        this.DetailEntityMaps = maps;
        this.DetailFilteredMaps = this.applyDetailFilter();
        this.EntityMapCounts = this.countMapsByIntegration(await this.loadAllEntityMaps());
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.AutoMapResult = { EntityMapsCreated: 0, FieldMapsCreated: 0, Errors: [message] };
    } finally {
      this.IsAutoMapping = false;
      this.cdr.detectChanges();
    }
  }

  // ---------------------------------------------------------------------------
  // Create Tables panel (select source objects → batch create entity tables)
  // ---------------------------------------------------------------------------

  async ToggleCreateTablesPanel(): Promise<void> {
    this.ShowCreateTablesPanel = !this.ShowCreateTablesPanel;
    if (this.ShowCreateTablesPanel) {
      this.ShowAddMapPanel = false;
      this.ShowAutoMapPanel = false;
      this.CreateTablesResult = null;
      this.CreateTablesSchema = '';
      await this.loadCreateTablesObjects();
    }
  }

  CloseCreateTablesPanel(): void {
    this.ShowCreateTablesPanel = false;
    this.CreateTablesResult = null;
    this.cdr.detectChanges();
  }

  ToggleAllCreateTablesObjects(selected: boolean): void {
    // Only toggle what the user can currently see — otherwise hidden items
    // silently get swept into the selection when they change filters.
    for (const obj of this.FilteredCreateTablesObjects) {
      obj.Selected = selected;
    }
  }

  get CreateTablesSelectedCount(): number {
    return this.CreateTablesObjects.filter(o => o.Selected).length;
  }

  get CanCreateTables(): boolean {
    return this.CreateTablesSelectedCount > 0 && !this.IsCreatingTables;
  }

  async RunCreateTables(): Promise<void> {
    if (!this.CanCreateTables || !this.SelectedSummary) return;
    this.IsCreatingTables = true;
    this.CreateTablesResult = null;
    this.cdr.detectChanges();

    try {
      const selected = this.CreateTablesObjects.filter(o => o.Selected);

      // Send Name for every selection; include ID when the object was already
      // persisted so the server can skip the lookup. The server's SF branch
      // describes just these N objects and hydrates IntegrationObject/Field
      // rows for any that don't have them yet.
      const selections = selected.map(o => ({
        SourceObjectID: o.ID,
        SourceObjectName: o.Name,
      }));

      const result = await this.dataService.ApplyAllBatch(
        this.SelectedSummary.Integration.ID,
        selections
      );
      this.CreateTablesResult = { Success: result.Success, Message: result.Message ?? '' };

      if (result.Success) {
        // Refresh entity maps
        this.DetailEntityMaps = await this.loadEntityMapsForIntegration(this.SelectedSummary.Integration.ID);
        this.DetailFilteredMaps = this.applyDetailFilter();
        this.EntityMapCounts = this.countMapsByIntegration(await this.loadAllEntityMaps());
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.CreateTablesResult = { Success: false, Message: message };
    } finally {
      this.IsCreatingTables = false;
      this.cdr.detectChanges();
    }
  }

  /**
   * One-click "find new tables": discovers every source object the connector now exposes that has
   * NO entity map yet, and provisions them all (table + entity map + field maps) in a single
   * ApplyAllBatch — no manual picker. This is the "find custom tables" affordance: a layer on top of
   * entity-map selection that surfaces whole new objects the source started exposing after setup
   * (distinct from custom COLUMNS, which the post-sync promoter handles automatically).
   *
   * Low-overhead by design: the only cost beyond a normal create is ONE DiscoverObjects call to
   * learn what's new; the apply itself is identical to provisioning known tables. A no-op when the
   * source exposes nothing new.
   */
  async FindAndAddNewTables(): Promise<void> {
    if (!this.SelectedSummary || this.IsCreatingTables) return;
    // CRITICAL: ApplyAllBatch runs RSU + CodeGen + an MJAPI restart. Doing that mid-sync would kill
    // the running sync, so block until no sync is active (see feedback: never restart mid-sync).
    if (this.SyncingIntegrationID) {
      this.CreateTablesResult = {
        Success: false,
        Message: 'A sync is in progress — wait for it to finish before adding new tables (adding tables restarts the API).',
      };
      this.cdr.detectChanges();
      return;
    }

    this.IsCreatingTables = true;
    this.CreateTablesResult = null;
    this.cdr.detectChanges();

    try {
      const integrationID = this.SelectedSummary.Integration.ID;
      // 1. One live DiscoverObjects call → keep only objects that aren't already mapped.
      const listed = await this.dataService.ListSourceObjects(integrationID);
      if (!listed.Success) {
        this.CreateTablesResult = { Success: false, Message: listed.Message ?? 'Discovery failed' };
        return;
      }
      const mappedNames = new Set(this.DetailEntityMaps.map(m => m.ExternalObjectName));
      const newObjects = (listed.Data ?? []).filter(o => !mappedNames.has(o.Name));
      if (newObjects.length === 0) {
        this.CreateTablesResult = {
          Success: true,
          Message: 'No new tables found — everything the source currently exposes is already mapped.',
        };
        return;
      }

      // 2. Provision all the new objects in a single batch (same path as the manual picker).
      const selections = newObjects.map(o => ({
        SourceObjectID: o.IntegrationObjectID ?? undefined,
        SourceObjectName: o.Name,
      }));
      const result = await this.dataService.ApplyAllBatch(integrationID, selections);
      this.CreateTablesResult = {
        Success: result.Success,
        Message: result.Success
          ? `Added ${newObjects.length} new table${newObjects.length === 1 ? '' : 's'}: ${newObjects.map(o => o.Name).join(', ')}.`
          : (result.Message ?? 'Apply failed'),
      };

      if (result.Success) {
        this.feedback?.ShowSuccess('Tables Added', this.CreateTablesResult.Message);
        this.DetailEntityMaps = await this.loadEntityMapsForIntegration(integrationID);
        this.DetailFilteredMaps = this.applyDetailFilter();
        this.EntityMapCounts = this.countMapsByIntegration(await this.loadAllEntityMaps());
      } else {
        this.feedback?.ShowError('Find New Tables Failed', this.CreateTablesResult.Message, {
          ErrorCode: DetectIntegrationErrorCode(this.CreateTablesResult.Message)
        });
      }
    } catch (err) {
      const msg = ExtractErrorMessage(err);
      this.CreateTablesResult = { Success: false, Message: msg };
      this.feedback?.ShowError('Find New Tables Failed', msg, { ErrorCode: DetectIntegrationErrorCode(msg) });
    } finally {
      this.IsCreatingTables = false;
      this.cdr.detectChanges();
    }
  }

  /**
   * Search-only filter for the picker. Standard/Custom/Registered state
   * shows up as badges — never hides anything — so Select All covers
   * everything the user can see.
   */
  get FilteredCreateTablesObjects(): Array<{
    ID?: string;
    Name: string;
    Label: string;
    Selected: boolean;
    AlreadyPersisted: boolean;
    IsCustom: boolean;
  }> {
    const term = this.CreateTablesSearch.trim().toLowerCase();
    if (!term) return this.CreateTablesObjects;
    return this.CreateTablesObjects.filter(o =>
      o.Name.toLowerCase().includes(term) || o.Label.toLowerCase().includes(term)
    );
  }

  /** Retry button of the Create Tables error state. */
  async RetryCreateTablesObjects(): Promise<void> {
    await this.loadCreateTablesObjects();
  }

  private async loadCreateTablesObjects(): Promise<void> {
    if (!this.SelectedSummary) return;
    this.IsLoadingCreateTablesObjects = true;
    this.CreateTablesObjectsError = null;
    this.cdr.detectChanges();

    try {
      // Pull the full live catalog from the connector (e.g. all ~1,800 SF
      // sobjects), not just the curated IntegrationObject subset. Objects
      // that already have entity maps are filtered out — those are sync
      // targets, not candidates for "create table".
      const result = await this.dataService.ListSourceObjects(this.SelectedSummary.Integration.ID);
      const mappedNames = new Set(this.DetailEntityMaps.map(m => m.ExternalObjectName));
      if (result.Success) {
        this.CreateTablesObjects = (result.Data ?? [])
          .filter(o => !mappedNames.has(o.Name))
          .map(o => ({
            ID: o.IntegrationObjectID ?? undefined,
            Name: o.Name,
            Label: o.Label || o.Name,
            Selected: false,
            AlreadyPersisted: o.AlreadyPersisted,
            IsCustom: o.IsCustom,
          }));
      } else {
        console.error('[IntegrationConnections] ListSourceObjects failed:', result.Message);
        this.CreateTablesObjects = [];
        this.CreateTablesObjectsError = result.Message || 'The connector could not list its source objects.';
      }
    } catch (err) {
      console.error('[IntegrationConnections] Failed to load source objects for Create Tables:', err);
      this.CreateTablesObjects = [];
      this.CreateTablesObjectsError = err instanceof Error ? err.message : String(err);
    } finally {
      this.IsLoadingCreateTablesObjects = false;
      this.cdr.detectChanges();
    }
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  private async loadWizardData(): Promise<void> {
    try {
      const provider = this.RunViewToUse;
      const rv = new RunView(provider ?? null);
      const [integrations, companyResult] = await Promise.all([
        this.dataService.LoadIntegrationDefinitions(provider),
        rv.RunView<CompanyRow>({
          EntityName: 'MJ: Companies',
          Fields: ['ID', 'Name'],
          OrderBy: 'Name',
          ResultType: 'simple'
        })
      ]);
      this.AvailableIntegrations = integrations;
      this.Companies = companyResult.Success ? companyResult.Results : [];
      if (this.Companies.length === 1) {
        this.SelectedCompanyID = this.Companies[0].ID;
      }
    } catch (err) {
      console.error('[IntegrationConnections] Failed to load wizard data:', err);
    }
    this.cdr.detectChanges();
  }

  private async saveCompanyIntegration(): Promise<string | null> {
    if (!this.SelectedCompanyID || !this.SelectedIntegration) return null;

    const md = this.ProviderToUse;
    const ci = await md.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations');

    if (this.SavedIntegrationID) {
      // Record already exists — reload it so we can update fields that may have changed
      // (e.g. credential selected after initial save)
      const loaded = await ci.Load(this.SavedIntegrationID);
      if (!loaded) return this.SavedIntegrationID; // fallback to existing ID
    }
    else {
      ci.NewRecord();
      ci.CompanyID = this.SelectedCompanyID;
      ci.IntegrationID = this.SelectedIntegration.ID;
      ci.IsActive = false;
    }

    ci.Name = this.ConnectionName || this.SelectedIntegration.Name;
    const trimmedCode = this.ConnectionInstanceCode.trim();
    ci.InstanceCode = trimmedCode.length > 0 ? trimmedCode : null;
    ci.StorageMode = this.ConnectionStorageMode;
    ci.CredentialID = this.SelectedCredential?.ID ?? null;

    const saved = await ci.Save();
    if (saved) {
      this.SavedIntegrationID = ci.ID;
      return ci.ID;
    }
    console.error('[IntegrationConnections] Failed to save company integration:',
      ci.LatestResult?.CompleteMessage ?? ci.LatestResult?.Message);
    return null;
  }

  private async loadAllEntityMaps(): Promise<EntityMapRow[]> {
    const rv = new RunView(this.RunViewToUse ?? null);
    const result = await rv.RunView<EntityMapRow>({
      EntityName: 'MJ: Company Integration Entity Maps',
      ExtraFilter: '',
      OrderBy: 'CompanyIntegrationID',
      Fields: ['ID', 'CompanyIntegrationID'],
      ResultType: 'simple'
    });
    return result.Results;
  }

  private countMapsByIntegration(maps: EntityMapRow[]): Map<string, number> {
    const counts = new Map<string, number>();
    for (const map of maps) {
      const current = counts.get(map.CompanyIntegrationID) ?? 0;
      counts.set(map.CompanyIntegrationID, current + 1);
    }
    return counts;
  }

  private resolveBrandColor(name: string): string {
    const match = BRAND_COLOR_MAP.find(m => m.Pattern.test(name));
    return match ? match.Color : '#6366f1';
  }

  private async toggleConnectionActive(summary: IntegrationSummary): Promise<void> {
    const md = this.ProviderToUse;
    const ci = await md.GetEntityObject<MJCompanyIntegrationEntity>('MJ: Company Integrations');
    await ci.Load(summary.Integration.ID);
    ci.IsActive = !summary.Integration.IsActive;
    const saved = await ci.Save();
    if (saved) {
      await this.LoadData();
    }
  }

  private async loadEditCredentials(): Promise<void> {
    const rv = RunView.FromMetadataProvider(this.ProviderToUse);
    const result = await rv.RunView<MJCredentialEntity>({
      EntityName: 'MJ: Credentials',
      ExtraFilter: 'IsActive=1',
      OrderBy: 'Name',
      ResultType: 'entity_object'
    });
    this.EditCredentials = result.Results;

    // Pre-select the current credential if one is set
    if (this.EditCredentialID) {
      this.EditCredential = this.EditCredentials.find(c =>
        UUIDsEqual(c.ID, this.EditCredentialID!)
      ) ?? null;
    }
  }

  private resetWizardState(): void {
    this.WizardStep = 1;
    this.AvailableIntegrations = [];
    this.SearchQuery = '';
    this.SelectedIntegration = null;
    this.ConnectionName = '';
    this.ConnectionInstanceCode = '';
    this.ConnectionStorageMode = 'Shared';
    this.instanceCodeManuallyEdited = false;
    this.SelectedCompanyID = null;
    this.ConnectionDescription = '';
    this.SelectedCredentialID = null;
    this.SelectedCredential = null;
    this.ShowCredentialDialog = false;
    this.ExistingCredentials = [];
    this.Companies = [];
    this.TestResult = null;
    this.IsTesting = false;
    this.IsSaving = false;
    this.SavedIntegrationID = null;
    this.OpenMenuID = null;
  }

  private onDocumentClick(e: Event): void {
    const target = e.target as HTMLElement;
    if (this.OpenMenuID && !target.closest('.card-menu-wrapper')) {
      this.OpenMenuID = null;
      this.cdr.detectChanges();
    }
    if (this.SyncMenuIntegrationID && !target.closest('.sync-menu-wrapper')) {
      this.SyncMenuIntegrationID = null;
      this.cdr.detectChanges();
    }
  }
}

export function LoadConnectionsComponent(): void {
  // Tree-shaking prevention: importing this module causes
  // @RegisterClass decorators to fire, registering components.
}
