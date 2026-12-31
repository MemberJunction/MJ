import type { DrilldownNavigateRequest } from '@memberjunction/ng-shared';
import { Component, ViewChild, ElementRef, ChangeDetectorRef, OnInit, inject } from '@angular/core';
import { BaseResourceComponent, NavigationService, HomeAppPinService, SafeDetectChanges } from '@memberjunction/ng-shared';
import { ResourceData, MJUserViewEntityExtended, ViewInfo, UserViewEngine } from '@memberjunction/core-entities';
import { RegisterClass, MJGlobal, MJEventType , UUIDsEqual } from '@memberjunction/global';
import { CompositeKey, Metadata, EntityInfo, BaseEntity, BaseEntityEvent, LogError } from '@memberjunction/core';
import type { PlatformSQL } from '@memberjunction/core';
import { FormResolverService } from '@memberjunction/ng-base-forms';
import {
    DataLoadedEvent,
    RecordOpenedEvent,
    RecordSelectedEvent,
    ViewGridState,
    EntityViewerComponent,
    ViewWorkspaceComponent,
    ViewRelatedRecordNavigation,
    NavigateToRelatedEvent,
    OpenForeignKeyRecordEvent,
} from '@memberjunction/ng-entity-viewer';
import { ExportColumnTypeForSQLType } from '@memberjunction/viewing-core';
import { ExportService } from '@memberjunction/ng-export-service';
import { ExportColumn } from '@memberjunction/export-engine';
import { GraphQLDataProvider, GraphQLListsClient } from '@memberjunction/graphql-dataprovider';
import type { SaveViewAsListResult } from '@memberjunction/ng-list-management';
import { IsUserViewPinnedToHome, PinUserViewToHome } from '@memberjunction/ng-dashboards/data-explorer-dashboards.module';
import { ShouldOfferStandardFormCreate } from './standard-form-create';
import { debounceTime, filter, takeUntil } from 'rxjs/operators';
/**
 * UserViewResource - Resource wrapper for displaying User Views in tabs
 *
 * This component wraps the EntityViewerComponent to display view data.
 * It loads the view configuration and entity, then renders the data grid/cards.
 *
 * Key features:
 * - Loads view by ID from ResourceRecordID
 * - Supports dynamic views by entity name + extra filter
 * - Applies view's WhereClause, GridState, and SortState
 * - Opens records in new tabs via NavigationService
 */
@RegisterClass(BaseResourceComponent, 'ViewResource')
@Component({
  standalone: false,
    selector: 'mj-userview-resource',
    templateUrl: './view-resource.component.html',
    styles: [`
        :host {
            display: block;
            width: 100%;
            height: 100%;
            position: relative;
            overflow: hidden;
        }
        .view-resource-container {
            position: absolute;
            top: 0;
            left: 0;
            right: 0;
            bottom: 0;
            display: flex;
            flex-direction: column;
            overflow: hidden;
        }
        .view-header {
            padding: 16px 20px 8px 20px;
            flex-shrink: 0;
            display: flex;
            justify-content: space-between;
            align-items: flex-start;
            gap: 16px;
        }
        .header-left {
            flex: 1;
            min-width: 0;
        }
        .header-right {
            display: flex;
            gap: 8px;
            flex-shrink: 0;
        }
        .view-title {
            margin: 0 0 4px 0;
            font-size: 1.25rem;
            font-weight: 600;
            color: var(--mj-text-primary);
        }
        .view-description {
            margin: 0;
            font-size: 0.875rem;
            color: var(--mj-text-secondary);
        }
        .view-resource-extra-actions {
            display: inline-flex;
            align-items: center;
            gap: 8px;
        }
        .view-loading-state,
        .view-error-state {
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            height: 100%;
            gap: 16px;
        }
        .view-error-state {
            color: var(--mj-status-error);
        }
        .view-error-state i {
            font-size: 2rem;
        }
        .view-error-state p {
            margin: 0;
            font-size: 1rem;
        }
        mj-view-workspace {
            flex: 1;
            min-height: 0;
        }
    `]
})
export class UserViewResource extends BaseResourceComponent {
    @ViewChild('container', { static: true }) ContainerElement!: ElementRef<HTMLDivElement>;

    /** @deprecated Use {@link ContainerElement}. */
    get containerElement(): ElementRef<HTMLDivElement> {
      return this.ContainerElement;
    }
    /** @deprecated Use {@link ContainerElement}. */
    set containerElement(value: ElementRef<HTMLDivElement>) {
      this.ContainerElement = value;
    }
    @ViewChild('viewWorkspace') ViewWorkspaceRef?: ViewWorkspaceComponent;
    private manualEntityViewerRef?: EntityViewerComponent;

    get EntityViewerRef(): EntityViewerComponent | undefined {
      return this.manualEntityViewerRef ?? this.ViewWorkspaceRef?.InnerEntityViewerRef;
    }
    set EntityViewerRef(value: EntityViewerComponent | undefined) {
      this.manualEntityViewerRef = value;
    }

    /** @deprecated Use {@link EntityViewerRef}. */
    get entityViewerRef(): EntityViewerComponent | undefined {
      return this.EntityViewerRef;
    }
    /** @deprecated Use {@link EntityViewerRef}. */
    set entityViewerRef(value: EntityViewerComponent | undefined) {
      this.EntityViewerRef = value;
    }

    public isLoading: boolean = false;
    public errorMessage: string | null = null;
    public EntityInfo: EntityInfo | null = null;

    /** @deprecated Use {@link EntityInfo}. */
    public get entityInfo(): EntityInfo | null {
      return this.EntityInfo;
    }
    /** @deprecated Use {@link EntityInfo}. */
    public set entityInfo(value: EntityInfo | null) {
      this.EntityInfo = value;
    }
    public ViewEntity: MJUserViewEntityExtended | null = null;

    /**
     * Show "New in standard form" (MJ#4755): a custom form hides the CodeGen
     * form for this entity and the user may create. Resolved after load.
     */
    public ShowNewInStandardForm = false;

    /** @deprecated Use {@link ViewEntity}. */
    public get viewEntity(): MJUserViewEntityExtended | null {
      return this.ViewEntity;
    }
    /** @deprecated Use {@link ViewEntity}. */
    public set viewEntity(value: MJUserViewEntityExtended | null) {
      this.ViewEntity = value;
    }
    public GridState: ViewGridState | null = null;
    public AlternateBaseView: string | null = null;
    public ExtraFilter: string | PlatformSQL | undefined = undefined;

    /** @deprecated Use {@link GridState}. */
    public get gridState(): ViewGridState | null {
      return this.GridState;
    }
    /** @deprecated Use {@link GridState}. */
    public set gridState(value: ViewGridState | null) {
      this.GridState = value;
    }

    // Export state. The header Export button is a FALLBACK shown only for view types that don't
    // provide their own export UI (Cards / Map / Timeline). The Grid renderer has its own in-toolbar
    // Export (full result set + format/sampling dialog), so we suppress this one there to avoid a
    // duplicate/confusing second button — while keeping export available for every other view type.
    public IsExporting: boolean = false;

    /** @deprecated Use {@link IsExporting}. */
    public get isExporting(): boolean {
      return this.IsExporting;
    }
    /** @deprecated Use {@link IsExporting}. */
    public set isExporting(value: boolean) {
      this.IsExporting = value;
    }
    public ShowFallbackExportButton: boolean = false;

    /** @deprecated Use {@link ShowFallbackExportButton}. */
    public get showFallbackExportButton(): boolean {
      return this.ShowFallbackExportButton;
    }
    /** @deprecated Use {@link ShowFallbackExportButton}. */
    public set showFallbackExportButton(value: boolean) {
      this.ShowFallbackExportButton = value;
    }

    // Save-as-list dialog state
    public SaveAsListDialogVisible = false;

    /** @deprecated Use {@link SaveAsListDialogVisible}. */
    public get saveAsListDialogVisible() {
      return this.SaveAsListDialogVisible;
    }
    /** @deprecated Use {@link SaveAsListDialogVisible}. */
    public set saveAsListDialogVisible(value) {
      this.SaveAsListDialogVisible = value;
    }
    public SaveAsListRecordCount: number | null = null;

    /** @deprecated Use {@link SaveAsListRecordCount}. */
    public get saveAsListRecordCount(): number | null {
      return this.SaveAsListRecordCount;
    }
    /** @deprecated Use {@link SaveAsListRecordCount}. */
    public set saveAsListRecordCount(value: number | null) {
      this.SaveAsListRecordCount = value;
    }
    public IsSavingAsList = false;

    /** @deprecated Use {@link IsSavingAsList}. */
    public get isSavingAsList() {
      return this.IsSavingAsList;
    }
    /** @deprecated Use {@link IsSavingAsList}. */
    public set isSavingAsList(value) {
      this.IsSavingAsList = value;
    }

    private dataLoaded = false;
    private formResolver = inject(FormResolverService);
    private readonly homePins = inject(HomeAppPinService, { optional: true });
    public ShowAddToDashboardDialog = false;
    public SelectedRecord: Record<string, unknown> | null = null;
    public SelectedRecordId: string | null = null;
    public DetailPanelOpen = false;
    private pendingRecordIdFromUrl: string | null = null;
    private get metadata() { return this.ProviderToUse; }
    constructor(
        private cdr: ChangeDetectorRef,
        private exportService: ExportService
    ) {
        super();
    }

    public override ngOnInit(): void {
        super.ngOnInit();
        this.registerAgentClientTools();
        this.publishAgentContext();
        this.hydratePendingRecordFromQueryParams(this.GetQueryParams());

        // Refresh when rows of this view's entity change: a local save/delete, or a server-side
        // write announced as remote-invalidate (a clone, or another server). Debounced, so a burst
        // of writes (a clone creating many rows) reloads the view once.
        MJGlobal.Instance.GetEventListener()
            .pipe(
                filter((event) => {
                    if (event.event !== MJEventType.ComponentEvent || event.eventCode !== BaseEntity.BaseEventCode) return false;
                    const entityEvent = event.args as BaseEntityEvent;
                    const type = entityEvent?.type;
                    if (type !== 'save' && type !== 'delete' && type !== 'remote-invalidate') return false;
                    const affectedName = (entityEvent.baseEntity?.EntityInfo?.Name ?? entityEvent.entityName)?.trim().toLowerCase();
                    return !!affectedName && affectedName === this.entityInfo?.Name?.trim().toLowerCase();
                }),
                debounceTime(300),
                takeUntil(this.destroy$)
            )
            // In place: a change made elsewhere shouldn't move the user off their page or sort.
            .subscribe(() => this.entityViewerRef?.RefreshInPlace());
    }

    override set Data(value: ResourceData) {
        const previousRecordId = super.Data?.ResourceRecordID;
        const previousEntity = super.Data?.Configuration?.Entity;
        const previousAbv = super.Data?.Configuration?.AlternateBaseView;
        super.Data = value;

        const newRecordId = value?.ResourceRecordID;
        const newEntity = value?.Configuration?.Entity;
        const newAbv = value?.Configuration?.AlternateBaseView;

        // View-type (grid/cards/timeline/map) and per-view-type config are now resolved
        // internally by mj-entity-viewer from the saved view's ViewTypeID — nothing to read here.

        // Load on first set, or when the view/entity/alternateBaseView has changed
        if (!this.dataLoaded || newRecordId !== previousRecordId || newEntity !== previousEntity || newAbv !== previousAbv) {
            this.dataLoaded = true;
            // Reset state before loading new view
            this.EntityInfo = null;
            this.ViewEntity = null;
            this.GridState = null;
            this.AlternateBaseView = null;
            this.errorMessage = null;
            this.ShowNewInStandardForm = false;
            this.loadView();
        }
    }

    override get Data(): ResourceData {
        return super.Data;
    }

    private publishAgentContext(): void {
        if (!this.navigationService?.SetAgentContext) {
            return;
        }
        this.navigationService.SetAgentContext(this, {
            ApplicationName: 'Data Explorer',
            Surface: 'User View',
            Workspace: this.ViewWorkspaceRef?.AgentSummary,
            EntityName: this.EntityInfo?.Name ?? this.Data?.Configuration?.Entity ?? null,
            ViewID: this.ViewEntity?.ID ?? null,
            ViewName: this.ViewEntity?.Name ?? null,
            AlternateBaseView: this.AlternateBaseView,
            IsDynamic: !this.ViewEntity,
            IsPinnedToHome: this.IsPinnedToHome,
            IsLoading: this.isLoading,
        });
    }

    private registerAgentClientTools(): void {
        if (!this.navigationService?.SetAgentClientTools) {
            return;
        }
        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'refresh_user_view',
                Description: 'Reload the active User View or dynamic entity view.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    await this.loadView();
                    this.publishAgentContext();
                    return {
                        Success: !this.errorMessage,
                        Message: this.errorMessage ?? `Refreshed ${this.ViewEntity?.Name ?? this.EntityInfo?.Name ?? 'view'}.`,
                    };
                },
            },
            {
                Name: 'pin_user_view_to_home',
                Description: 'Pin the currently open saved User View to the Home dashboard.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    await this.PinToHome();
                    this.publishAgentContext();
                    return {
                        Success: !!this.ViewEntity,
                        Data: { Pinned: this.IsPinnedToHome, ViewID: this.ViewEntity?.ID ?? null },
                    };
                },
            },
        ]);
    }

    /**
     * Load the view and entity based on ResourceData
     */
    private async loadView(): Promise<void> {
        const data = this.Data;

        if (!data) {
            this.NotifyLoadComplete();
            return;
        }

        this.isLoading = true;
        this.errorMessage = null;
        this.NotifyLoadStarted();
        this.cdr.detectChanges();

        try {
            // NavigationService.OpenDynamicView stamps the special marker 'dynamic' as the
            // record ID (tabs require ResourceRecordId) — that is NOT a saved-view ID.
            const recordId = data.ResourceRecordID;
            const isDynamicMarker = typeof recordId === 'string' && recordId.trim().toLowerCase() === 'dynamic';
            const configExtraFilter = data.Configuration?.ExtraFilter as string | PlatformSQL | undefined;
            this.ExtraFilter = configExtraFilter;
            // Case 1: Load view by ID
            if (recordId && !isDynamicMarker) {
                await this.loadViewById(recordId);
            }
            // Case 2: Load dynamic view by entity name
            else if (data.Configuration?.Entity) {
                await this.loadDynamicView(
                    data.Configuration.Entity as string,
                    configExtraFilter,
                    data.Configuration.AlternateBaseView as string | undefined
                );
            }
            else {
                this.errorMessage = 'No view ID or entity specified';
            }
            // Deliberately not awaited: the extra button must never hold up the view.
            void this.refreshStandardFormCreate();
        } catch (error) {
            console.error('Error loading view:', error);
            this.errorMessage = error instanceof Error ? error.message : 'Failed to load view';
        } finally {
            this.isLoading = false;
            this.cdr.detectChanges();

            // If there was an error, notify load complete now
            if (this.errorMessage) {
                this.NotifyLoadComplete();
            }
            // Otherwise, wait for dataLoaded event from entity-viewer
        }
    }

    /**
     * Load a saved view by its ID
     */
    private async loadViewById(viewId: string): Promise<void> {
        // Load the view entity
        const view = await ViewInfo.GetViewEntity(viewId);

        if (!view) {
            throw new Error(`View with ID ${viewId} not found`);
        }

        this.ViewEntity = view as MJUserViewEntityExtended;

        // Check permissions
        if (!this.ViewEntity.UserCanView) {
            throw new Error('You do not have permission to view this view');
        }

        // Load the entity info
        const entity = this.metadata.Entities.find(e => UUIDsEqual(e.ID, this.ViewEntity!.EntityID));

        if (!entity) {
            throw new Error(`Entity for view not found`);
        }

        this.EntityInfo = entity;

        // Parse grid state if available
        if (this.ViewEntity.GridState) {
            try {
                this.GridState = JSON.parse(this.ViewEntity.GridState) as ViewGridState;
            } catch (e) {
                console.warn('Failed to parse GridState:', e);
                this.GridState = null;
            }
        }

        // View-type + per-view-type config persistence is fully owned by mj-entity-viewer
        // (it reads ViewTypeID + DisplayState.viewTypeConfigs off the [viewEntity] and, with
        // [AutoSaveView]="true", saves changes back) — nothing to wire here.
    }

    /**
     * Load a dynamic view (no saved view, just entity + filter + optional alternate base view)
     */
    private async loadDynamicView(entityName: string, extraFilter?: string | PlatformSQL, alternateBaseView?: string): Promise<void> {
        const entity = this.metadata.Entities.find(
            e => e.Name.trim().toLowerCase() === entityName.trim().toLowerCase()
        );

        if (!entity) {
            throw new Error(`Entity '${entityName}' not found`);
        }

        this.EntityInfo = entity;
        this.ViewEntity = null;
        this.GridState = null;
        this.AlternateBaseView = alternateBaseView || null;
        this.ExtraFilter = extraFilter;

        // For dynamic views, we could create a synthetic viewEntity with just the WhereClause
        // but for now, we'll rely on the entity-viewer's default behavior
    }

    /**
     * Handle record opened event - open in new tab
     */
    public OnRecordOpened(event: RecordOpenedEvent): void {
        if (event && event.entity && event.compositeKey) {
            this.navigationService.OpenEntityRecord(event.entity.Name, event.compositeKey);
        }
    }

    /** @deprecated Use {@link OnRecordOpened}. */
    public onRecordOpened(event: RecordOpenedEvent): void {
      return this.OnRecordOpened(event);
    }

    /**
     * Handle a related-record navigation requested from within a view-type renderer
     * (e.g. a foreign-key cell) - open the target record in a new tab.
     */
    public OnOpenRelatedRecord(nav: ViewRelatedRecordNavigation): void {
        if (nav?.entityName && nav.recordKey != null) {
            // The related entity is arbitrary, so its key column can have any name — resolve the key
            // against its metadata rather than hardcoding `ID` via FromID.
            const entityInfo = this.metadata.EntityByName(nav.entityName);
            this.navigationService.OpenEntityRecord(nav.entityName, CompositeKey.FromURLSegment(entityInfo, String(nav.recordKey)));
        }
    }

    /** @deprecated Use {@link OnOpenRelatedRecord}. */
    public onOpenRelatedRecord(nav: ViewRelatedRecordNavigation): void {
      return this.OnOpenRelatedRecord(nav);
    }

    /** Opens a drill-down target View or Query in a full Explorer tab. */
    public OnDrilldownNavigateRequested(event: DrilldownNavigateRequest): void {
      this.navigationService.OpenDrilldownTarget(event);
    }

    /** Handles record open requests from `<mj-view-workspace>`. */
    public OnWorkspaceOpenRecordRequested(event: { entity: EntityInfo; record: Record<string, unknown> }): void {
      const ck = CompositeKey.FromEntityRecord(event.entity, event.record);
      this.navigationService.OpenEntityRecord(event.entity.Name, ck);
    }

    /** Handles foreign key record navigation requests emitted from the detail drawer. */
    public OnWorkspaceOpenForeignKeyRecord(event: OpenForeignKeyRecordEvent): void {
      const targetEntity = this.metadata?.EntityByName(event.entityName);
      this.navigationService.OpenEntityRecord(
        event.entityName,
        CompositeKey.FromURLSegment(targetEntity, event.recordId)
      );
    }

    /** Handles related entity list navigation requests emitted from the detail drawer. */
    public OnWorkspaceNavigateToRelated(event: NavigateToRelatedEvent): void {
      if (event.entityName) {
        this.navigationService.OpenDynamicView(event.entityName, event.filter);
      }
    }

    /** Handles requests to open another view in its own Explorer tab. */
    public OnOpenViewInTabRequested(viewId: string): void {
      if (viewId) {
        const view = UserViewEngine.Instance.GetViewById(viewId);
        this.navigationService.OpenView(viewId, view?.Name ?? 'View');
      }
    }

    /** Synchronizes the header title/description when the user switches views inside `<mj-view-workspace>`. */
    public OnWorkspaceViewSelected(view: MJUserViewEntityExtended | null): void {
      this.ViewEntity = view;
      this.publishAgentContext();
      this.cdr.detectChanges();
    }

    /** Handles record selection inside `<mj-view-workspace>` and syncs the URL `recordId` query param. */
    public OnWorkspaceRecordSelected(event: RecordSelectedEvent): void {
      if (!this.EntityInfo) {
        return;
      }
      this.SelectedRecord = event.record;
      this.SelectedRecordId = event.compositeKey.ToCompactURLSegment();
      this.DetailPanelOpen = true;
      this.pendingRecordIdFromUrl = null;
      this.UpdateQueryParams({ recordId: this.SelectedRecordId });
      this.cdr.detectChanges();
    }

    /** Closes the detail drawer and clears `recordId` from the URL when the user dismisses it. */
    public OnWorkspaceDetailPanelOpenChange(isOpen: boolean): void {
      this.DetailPanelOpen = isOpen;
      if (!isOpen) {
        this.SelectedRecord = null;
        this.SelectedRecordId = null;
        this.pendingRecordIdFromUrl = null;
        this.UpdateQueryParams({ recordId: null, record: null });
      }
      this.cdr.detectChanges();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
      this.hydratePendingRecordFromQueryParams(params);
      if (this.pendingRecordIdFromUrl && this.EntityInfo) {
        this.applyPendingRecordFromUrl([]);
      } else if (!params['recordId'] && !params['record'] && this.DetailPanelOpen) {
        this.DetailPanelOpen = false;
        this.SelectedRecord = null;
        this.SelectedRecordId = null;
        this.cdr.detectChanges();
      }
    }

    private hydratePendingRecordFromQueryParams(params: Record<string, string>): void {
      const fromBrowser = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
      const rawRecordId =
        params['recordId'] ||
        params['record'] ||
        fromBrowser?.get('recordId') ||
        fromBrowser?.get('record') ||
        null;
      if (rawRecordId && rawRecordId.trim().length > 0) {
        this.pendingRecordIdFromUrl = rawRecordId.trim();
        this.SelectedRecordId = this.pendingRecordIdFromUrl;
      }
    }

    private applyPendingRecordFromUrl(records: Record<string, unknown>[]): void {
      if (!this.pendingRecordIdFromUrl || !this.EntityInfo) {
        return;
      }
      const targetId = this.pendingRecordIdFromUrl;
      const targetLower = targetId.toLowerCase();
      const entity = this.EntityInfo;
      const matched = records.find((r) => {
        const ck = CompositeKey.FromEntityRecord(entity, r);
        return (
          ck.ToCompactURLSegment().toLowerCase() === targetLower ||
          ck.ToConcatenatedString().toLowerCase() === targetLower
        );
      });
      if (matched) {
        this.SelectedRecord = matched;
        this.SelectedRecordId = CompositeKey.FromEntityRecord(entity, matched).ToCompactURLSegment();
        this.DetailPanelOpen = true;
        this.pendingRecordIdFromUrl = null;
        this.cdr.detectChanges();
        return;
      }
      const ck = CompositeKey.FromURLSegment(entity, targetId);
      const stub: Record<string, unknown> = {};
      if (ck.KeyValuePairs.length > 0) {
        for (const kv of ck.KeyValuePairs) {
          stub[kv.FieldName] = kv.Value;
        }
      } else if (entity.PrimaryKeys.length === 1) {
        stub[entity.FirstPrimaryKey.Name] = targetId; // first-pk-ok: guarded by entity.PrimaryKeys.length === 1
      }
      if (Object.keys(stub).length > 0) {
        this.SelectedRecord = stub;
        this.SelectedRecordId = targetId;
        this.DetailPanelOpen = true;
        this.pendingRecordIdFromUrl = null;
        this.cdr.detectChanges();
      }
    }

    /**
     * Handle data loaded event from entity-viewer
     */
    public OnDataLoaded(event?: DataLoadedEvent): void {
        this.NotifyLoadComplete();
        this.refreshFallbackExportVisibility();
        if (this.pendingRecordIdFromUrl && this.EntityInfo) {
            this.applyPendingRecordFromUrl(event?.records ?? []);
        }
        this.publishAgentContext();
    }

    /** @deprecated Use {@link OnDataLoaded}. */
    public onDataLoaded(event?: DataLoadedEvent): void {
      return this.OnDataLoaded(event);
    }

    /** The active view type changed — recompute whether the fallback Export button is needed. */
    public OnViewTypeChanged(): void {
        this.refreshFallbackExportVisibility();
    }

    /** @deprecated Use {@link OnViewTypeChanged}. */
    public onViewTypeChanged(): void {
      return this.OnViewTypeChanged();
    }

    /**
     * Show the wrapper's Export button only for view types that don't ship their own export UI. The
     * entity-viewer reports this via {@link EntityViewerComponent.ActiveViewTypeHasOwnExport} (true for
     * the Grid renderer, false for Cards / Map / Timeline). Uses a cached flag + explicit change
     * detection to avoid an ExpressionChanged error from reading child state during a CD pass.
     */
    private refreshFallbackExportVisibility(): void {
        const next = !!this.EntityViewerRef && !this.EntityViewerRef.ActiveViewTypeHasOwnExport;
        if (next !== this.ShowFallbackExportButton) {
            this.ShowFallbackExportButton = next;
            this.cdr.detectChanges();
        }
    }

    /**
     * Fallback export for view types without their own export UI (Cards / Map / Timeline). Pulls the
     * FULL result set via the entity-viewer's capped, filter/sort-aware fetch (same path the grid uses,
     * so it's bounded and warns past the cap) and writes an Excel file.
     */
    public async OnExport(): Promise<void> {
        // Never fail silently — a "nothing happens" click is impossible to diagnose. Surface the
        // reason both in the UI and the console.
        if (!this.EntityInfo || !this.EntityViewerRef) {
            console.error('[ViewResource] Export: viewer not ready', {
                hasEntity: !!this.EntityInfo, hasViewer: !!this.EntityViewerRef
            });
            this.showNotification('Export is not ready yet — try again in a moment.', 'error', 5000);
            return;
        }
        this.IsExporting = true;
        this.cdr.detectChanges();
        this.showNotification('Preparing your Excel export…', 'info', 2000);
        try {
            const rows = await this.EntityViewerRef.FetchAllRowsForExport();
            if (!rows || rows.length === 0) {
                this.showNotification('Nothing to export — the view returned no records.', 'warning', 5000);
                return;
            }
            const result = await this.exportService.toExcel(rows, {
                fileName: this.buildExportFileName(),
                columns: this.buildExportColumns(),
                includeHeaders: true
            });
            if (result.success) {
                this.exportService.downloadResult(result);
                this.showNotification(`Exported ${rows.length.toLocaleString()} record(s) to Excel.`, 'success', 3000);
            } else {
                this.showNotification('Export failed while building the file.', 'error', 5000);
                console.error('[ViewResource] Export: toExcel returned failure', result);
            }
        } catch (e) {
            this.showNotification('Error exporting data — see console for details.', 'error', 5000);
            console.error('[ViewResource] Export error:', e);
        } finally {
            this.IsExporting = false;
            this.cdr.detectChanges();
        }
    }

    /** @deprecated Use {@link OnExport}. */
    public async onExport(): Promise<void> {
      return this.OnExport();
    }

    /**
     * Columns to export — from grid state, else the view's columns, else the entity's real fields. Each
     * column carries its field's export type, as the grid's export does, so a date-only field writes
     * a date cell on its stored day rather than a timestamp.
     */
    private buildExportColumns(): ExportColumn[] {
        if (!this.EntityInfo) return [];
        const entity = this.EntityInfo;
        const typed = (name: string, displayName: string): ExportColumn => {
            const field = entity.Fields.find(f => f.Name.toLowerCase() === name.toLowerCase());
            return { name, displayName, dataType: ExportColumnTypeForSQLType(field?.Type) };
        };
        if (this.GridState?.columnSettings && this.GridState.columnSettings.length > 0) {
            return this.GridState.columnSettings
                .filter(col => col.hidden !== true)
                .map(col => typed(col.Name, col.DisplayName || col.Name));
        }
        if (this.ViewEntity?.Columns) {
            return this.ViewEntity.Columns
                .filter(col => !col.hidden)
                .map(col => typed(col.Name, col.DisplayName || col.Name));
        }
        return entity.Fields
            .filter(f => !f.IsVirtual)
            .map(f => typed(f.Name, f.DisplayNameOrName));
    }

    private buildExportFileName(): string {
        const viewName = this.ViewEntity?.Name || 'Data';
        return `${this.EntityInfo!.Name}_${viewName}_${new Date().toISOString().split('T')[0]}`;
    }

    /**
     * Get display name for the resource tab
     */
    override async GetResourceDisplayName(data: ResourceData): Promise<string> {
        if (data.ResourceRecordID) {
            const compositeKey = CompositeKey.FromID(data.ResourceRecordID); // first-pk-ok: ResourceRecordID of a User Views resource — core entity keyed by ID
            const name = await this.metadata.GetEntityRecordName('MJ: User Views', compositeKey);
            return name ? name : `View: ${data.ResourceRecordID}`;
        }
        else if (data.Configuration?.Entity) {
            const entityName = data.Configuration.Entity as string;
            const hasFilter = data.Configuration.ExtraFilter;
            return `${entityName} [Dynamic${hasFilter ? ' - Filtered' : ' - All'}]`;
        }
        return 'User Views [Error]';
    }

    /**
     * Get icon class for the resource tab
     */
    override async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-table-list';
    }

    /**
     * Handle creating a new record for the current entity
     */
    public OnCreateNewRecord(): void {
        if (!this.EntityInfo) return;

        // Use NavigationService to open a new record form
        this.navigationService.OpenNewEntityRecord(this.EntityInfo.Name);
    }

    /** @deprecated Use {@link OnCreateNewRecord}. */
    public onCreateNewRecord(): void {
      return this.OnCreateNewRecord();
    }

    /**
     * Create a new record in the CodeGen standard form (MJ#4755) — the escape
     * hatch for entities whose custom form cannot create records.
     */
    public OnCreateNewRecordInStandardForm(): void {
        if (!this.EntityInfo) return;
        this.navigationService.OpenNewEntityRecord(this.EntityInfo.Name, { formMode: 'standard' });
    }

    /**
     * Decide whether to offer "New in standard form" for the loaded entity.
     * Discards the answer if the view moved to another entity meanwhile.
     */
    private async refreshStandardFormCreate(): Promise<void> {
        const entity = this.EntityInfo;
        if (!entity) return;
        let show = false;
        try {
            const p = this.ProviderToUse;
            const res = await this.formResolver.ResolveFormForEntity(entity, p.CurrentUser, p);
            const canCreate = entity.GetUserPermisions(p.CurrentUser).CanCreate;
            show = ShouldOfferStandardFormCreate(res, canCreate);
        } catch (err) {
            LogError(`ViewResource: could not resolve forms for "${entity.Name}": ${err instanceof Error ? err.message : String(err)}`);
        }
        if (this.EntityInfo !== entity) return;
        this.ShowNewInStandardForm = show;
        // Safe variant: this runs after an await in a fire-and-forget promise,
        // so the view may be destroyed (tab closed) or mid-pass by now.
        SafeDetectChanges(this.cdr);
    }

    /**
     * Open the Save-as-List dialog. Only meaningful for saved views (a
     * ViewID is required to materialize). Dynamic views fall back to a
     * user-visible notification rather than silently doing nothing.
     */
    public OnSaveAsList(): void {
        if (!this.ViewEntity?.ID) {
            this.showNotification('Save as List requires a saved View. Save this view first.', 'info', 4000);
            return;
        }
        // Best-effort record-count hint — the entity-viewer exposes the
        // grid's row count on its gridState; we surface it so the dialog's
        // confirm button can say "Save List (476 records)".
        this.SaveAsListRecordCount = this.EntityViewerRef?.TotalRecordCount ?? null;
        this.SaveAsListDialogVisible = true;
        this.cdr.detectChanges();
    }

    /** @deprecated Use {@link OnSaveAsList}. */
    public onSaveAsList(): void {
      return this.OnSaveAsList();
    }

    public OnSaveAsListCancelled(): void {
        this.SaveAsListDialogVisible = false;
        this.cdr.detectChanges();
    }

    /** @deprecated Use {@link OnSaveAsListCancelled}. */
    public onSaveAsListCancelled(): void {
      return this.OnSaveAsListCancelled();
    }

    public async OnSaveAsListSubmit(payload: SaveViewAsListResult): Promise<void> {
        const viewId = this.ViewEntity?.ID;
        if (!viewId) return;
        this.IsSavingAsList = true;
        this.cdr.detectChanges();
        try {
            const provider = this.ProviderToUse as unknown as GraphQLDataProvider;
            const client = new GraphQLListsClient(provider);
            const result = await client.MaterializeFromView(viewId, {
                ListName: payload.ListName,
                Description: payload.Description,
                CategoryId: payload.CategoryId,
                RememberLineage: payload.RememberLineage,
                UseSnapshot: payload.UseSnapshot,
                RefreshMode: payload.RefreshMode,
            });
            if (result.Success && result.CreatedListId) {
                this.SaveAsListDialogVisible = false;
                this.showNotification(
                    `List created with ${result.Counts?.Added ?? 0} record(s).`,
                    'success',
                    3000,
                );
                this.navigationService.OpenEntityRecord('MJ: Lists', CompositeKey.FromID(result.CreatedListId));
            } else {
                this.showNotification(`Save failed: ${result.Message}`, 'error', 5000);
            }
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            this.showNotification(`Save failed: ${message}`, 'error', 5000);
        } finally {
            this.IsSavingAsList = false;
            this.cdr.detectChanges();
        }
    }

    /** @deprecated Use {@link OnSaveAsListSubmit}. */
    public async onSaveAsListSubmit(payload: SaveViewAsListResult): Promise<void> {
      return this.OnSaveAsListSubmit(payload);
    }


    /**
     * Show a notification to the user
     */
    private showNotification(message: string, style: 'info' | 'success' | 'error' | 'warning', duration: number): void {
        MJGlobal.Instance.RaiseEvent({
            component: this,
            event: MJEventType.DisplaySimpleNotificationRequest,
            eventCode: '',
            args: {
                message,
                style,
                DisplayDuration: duration
            }
        });
    }

    /** True when the active saved User View is currently pinned to Home. */
    public get IsPinnedToHome(): boolean {
        return IsUserViewPinnedToHome(this.homePins, this.ViewEntity, this.EntityInfo);
    }

    /** Pins the open saved User View to the Explorer Home dashboard (`viewId` configuration). */
    public async PinToHome(): Promise<void> {
        if (!this.ViewEntity || !this.EntityInfo) {
            return;
        }
        const outcome = await PinUserViewToHome(this.homePins, this.ViewEntity, this.EntityInfo);
        if (outcome === 'pinned') {
            this.showNotification(`Pinned "${this.ViewEntity.Name}" to Home`, 'success', 2500);
        } else if (outcome === 'already-pinned') {
            this.showNotification(`"${this.ViewEntity.Name}" is already pinned to Home`, 'info', 2500);
        } else {
            this.showNotification('Could not pin this view to Home.', 'warning', 3000);
        }
        SafeDetectChanges(this.cdr);
    }

    /** Opens the Add-to-Dashboard modal picker for the open saved view. */
    public OpenAddToDashboardDialog(): void {
        if (!this.ViewEntity?.ID || !this.EntityInfo) {
            return;
        }
        this.ShowAddToDashboardDialog = true;
        SafeDetectChanges(this.cdr);
    }

    /** Closes the Add-to-Dashboard modal picker. */
    public OnAddViewToDashboardClosed(): void {
        this.ShowAddToDashboardDialog = false;
        SafeDetectChanges(this.cdr);
    }
}
