/**
 * L2A standalone Angular `<mj-diagram-studio>` component mounting
 * `MJDiagramCanvasController` from `@memberjunction/diagram-core/dom`.
 *
 * Strictly L2A: ZERO `@angular/router`, ZERO `@memberjunction/ng-shared`, ZERO
 * global provider singletons. Accepts typed inputs, emits cancelable `Before*`/`After*`
 * events and host intents.
 */
import {
    AfterViewInit,
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ElementRef,
    EventEmitter,
    Input,
    OnDestroy,
    Output,
    ViewChild,
    inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
    CanonicalDiagramKey,
    CollectDriftAffectedEntityIds,
    ComputeErdRefreshHashes,
    CreateDiagramId,
    DiagramIdsEqual,
    type ApplyErdSchemaRefresh,
    type BindingKey,
    type DiagramDocument,
    type DynamicDataGroupBinding,
    type ErdMetadataSnapshot,
    type ErdPageDrift,
    type LayoutMode,
} from '@memberjunction/diagram-core';
import { MJDiagramCanvasController } from '@memberjunction/diagram-core/dom';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
    AfterAddSchemaEntitiesEventArgs,
    AfterApplySchemaRefreshEventArgs,
    AfterExportDiagramEventArgs,
    BeforeAddSchemaEntitiesEventArgs,
    BeforeApplySchemaRefreshEventArgs,
    BeforeExportDiagramEventArgs,
    DiagramStudioOperationEventArgs,
    DiagramStudioRecordNavigationEventArgs,
    type DiagramStudioExportFormat,
    type DiagramStudioLiveRecordPreview,
    type DiagramStudioSchemaGroup,
    type DiagramStudioScopedRecordTarget,
    type DiagramStudioVisibilityState,
} from './diagram-studio.events';

/** Standalone L2A Angular Diagram Studio surface supporting Editable ERDs and Live Data Diagrams. */
@Component({
    standalone: true,
    selector: 'mj-diagram-studio',
    imports: [CommonModule, FormsModule, MJButtonDirective],
    templateUrl: './diagram-studio.component.html',
    styleUrls: ['./diagram-studio.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DiagramStudioComponent implements AfterViewInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);

    @ViewChild('canvasHost', { static: true })
    public CanvasHostRef!: ElementRef<HTMLElement>;

    private _document: DiagramDocument | null = null;
    private _readOnly = false;
    private _schemas: readonly DiagramStudioSchemaGroup[] = [];
    private _schemaDrift: ErdPageDrift | null = null;
    private _liveSnapshot: ErdMetadataSnapshot | null = null;
    private _baseRevision = 'rev-0';
    private _flsGuardActive = false;
    private _frozenMode = false;
    private _liveRecordCount = 0;
    private _lastSyncedLabel = 'Synced just now';
    private _inspectedRecord: DiagramStudioLiveRecordPreview | null = null;
    private _parkedDecorationIds: readonly string[] = [];
    private _viewerLabel = '';

    private controller: MJDiagramCanvasController | null = null;
    private controllerUnsubs: Array<() => void> = [];
    private isMounted = false;

    public SearchQuery = '';
    public SelectedPickerEntityIDs: string[] = [];
    public ExportMenuOpen = false;
    public DriftPreviewOpen = false;
    public ShowZonesLayer = true;
    public ShowManualLinksLayer = true;
    public ShowAnnotationsLayer = true;
    public LivePaused = false;
    public LiveBindingPickerOpen = false;
    public LivePickerMode: 'group' | 'record' = 'group';
    public LivePickerLabel = 'Live Hierarchy';
    public LivePickerEntityName = 'MJ_BizApps_Common: People';
    public LivePickerRecordID = '';
    public LivePickerRelationField = 'SupervisorPersonID';
    public LivePickerTitleField = 'DisplayName';
    public LivePickerSubtitleField = 'Title';
    public LivePickerLayoutMode: LayoutMode = 'org-tree';
    public LivePickerError: string | null = null;
    private _frozenSnapshotVerified = false;
    private _hasLiveBindings = false;
    private _statusError: string | null = null;
    private _canHostUndo = false;
    private _canHostRedo = false;
    public ZoomPercent = 100;

    @Input()
    public set Document(value: DiagramDocument | null) {
        if (value === this._document) return;
        this._document = value;
        if (this.isMounted) {
            this.syncControllerDocument();
        }
        this.cdr.markForCheck();
    }
    public get Document(): DiagramDocument | null {
        return this._document;
    }

    @Input()
    public set ReadOnly(value: boolean) {
        if (value === this._readOnly) return;
        this._readOnly = value;
        this.controller?.UpdateOptions({ ReadOnly: value });
        this.cdr.markForCheck();
    }
    public get ReadOnly(): boolean {
        return this._readOnly;
    }

    @Input()
    public set Schemas(value: readonly DiagramStudioSchemaGroup[]) {
        this._schemas = value ?? [];
        this.cdr.markForCheck();
    }
    public get Schemas(): readonly DiagramStudioSchemaGroup[] {
        return this._schemas;
    }

    @Input()
    public set SchemaDrift(value: ErdPageDrift | null) {
        this._schemaDrift = value;
        this.cdr.markForCheck();
    }
    public get SchemaDrift(): ErdPageDrift | null {
        return this._schemaDrift;
    }

    @Input()
    public set LiveMetadataSnapshot(value: ErdMetadataSnapshot | null) {
        this._liveSnapshot = value;
        this.cdr.markForCheck();
    }
    public get LiveMetadataSnapshot(): ErdMetadataSnapshot | null {
        return this._liveSnapshot;
    }

    @Input()
    public set BaseRevision(value: string) {
        this._baseRevision = value || 'rev-0';
    }
    public get BaseRevision(): string {
        return this._baseRevision;
    }

    @Input()
    public set FlsGuardActive(value: boolean) {
        this._flsGuardActive = value;
        this.cdr.markForCheck();
    }
    public get FlsGuardActive(): boolean {
        return this._flsGuardActive;
    }

    @Input()
    public set FrozenMode(value: boolean) {
        this._frozenMode = value;
        this.cdr.markForCheck();
    }
    public get FrozenMode(): boolean {
        return this._frozenMode;
    }

    @Input()
    public set LiveRecordCount(value: number) {
        this._liveRecordCount = value;
        this.cdr.markForCheck();
    }
    public get LiveRecordCount(): number {
        return this._liveRecordCount;
    }

    @Input()
    public set LastSyncedLabel(value: string) {
        this._lastSyncedLabel = value;
        this.cdr.markForCheck();
    }
    public get LastSyncedLabel(): string {
        return this._lastSyncedLabel;
    }

    @Input()
    public set InspectedRecord(value: DiagramStudioLiveRecordPreview | null) {
        this._inspectedRecord = value;
        this.cdr.markForCheck();
    }
    public get InspectedRecord(): DiagramStudioLiveRecordPreview | null {
        return this._inspectedRecord;
    }

    @Input()
    public set ParkedDecorationIDs(value: readonly string[]) {
        this._parkedDecorationIds = value ?? [];
        this.cdr.markForCheck();
    }
    public get ParkedDecorationIDs(): readonly string[] {
        return this._parkedDecorationIds;
    }

    @Input()
    public set ViewerLabel(value: string) {
        this._viewerLabel = value ?? '';
        this.cdr.markForCheck();
    }
    public get ViewerLabel(): string {
        return this._viewerLabel;
    }

    @Input()
    public set HasLiveBindings(value: boolean) {
        this._hasLiveBindings = value;
        this.cdr.markForCheck();
    }
    public get HasLiveBindings(): boolean {
        return this._hasLiveBindings;
    }

    @Input()
    public set FrozenSnapshotVerified(value: boolean) {
        this._frozenSnapshotVerified = value;
        this.cdr.markForCheck();
    }
    public get FrozenSnapshotVerified(): boolean {
        return this._frozenSnapshotVerified;
    }

    @Input()
    public set StatusError(value: string | null) {
        this._statusError = value;
        this.cdr.markForCheck();
    }
    public get StatusError(): string | null {
        return this._statusError;
    }

    @Input()
    public set CanHostUndo(value: boolean) {
        this._canHostUndo = value;
        this.cdr.markForCheck();
    }
    public get CanHostUndo(): boolean {
        return this._canHostUndo;
    }

    @Input()
    public set CanHostRedo(value: boolean) {
        this._canHostRedo = value;
        this.cdr.markForCheck();
    }
    public get CanHostRedo(): boolean {
        return this._canHostRedo;
    }

    @Output() public BeforeAddSchemaEntities = new EventEmitter<BeforeAddSchemaEntitiesEventArgs>();
    @Output() public AfterAddSchemaEntities = new EventEmitter<AfterAddSchemaEntitiesEventArgs>();
    @Output() public BeforeApplySchemaRefresh = new EventEmitter<BeforeApplySchemaRefreshEventArgs>();
    @Output() public AfterApplySchemaRefresh = new EventEmitter<AfterApplySchemaRefreshEventArgs>();
    @Output() public BeforeExportDiagram = new EventEmitter<BeforeExportDiagramEventArgs>();
    @Output() public AfterExportDiagram = new EventEmitter<AfterExportDiagramEventArgs>();
    @Output() public DocumentChanged = new EventEmitter<DiagramDocument>();
    @Output() public OperationsRequested = new EventEmitter<DiagramStudioOperationEventArgs>();
    @Output() public RecordNavigationRequested = new EventEmitter<DiagramStudioRecordNavigationEventArgs>();
    @Output() public ElementActivated = new EventEmitter<{ Kind: 'node' | 'edge' | 'group'; ElementID: string }>();
    @Output() public RefreshLiveRequested = new EventEmitter<void>();
    @Output() public FrozenModeChangeRequested = new EventEmitter<boolean>();
    @Output() public DismissDriftRequested = new EventEmitter<void>();
    @Output() public ClosePreviewRequested = new EventEmitter<void>();
    @Output() public TogglePinRequested = new EventEmitter<DiagramStudioScopedRecordTarget>();
    @Output() public SnapToParentRequested = new EventEmitter<DiagramStudioScopedRecordTarget>();
    @Output() public VisibilityChanged = new EventEmitter<DiagramStudioVisibilityState>();
    @Output() public UndoRequested = new EventEmitter<void>();
    @Output() public RedoRequested = new EventEmitter<void>();

    public get IsErdMode(): boolean {
        return this._document?.Preset === 'erd';
    }

    public get PrimaryDynamicBinding(): DynamicDataGroupBinding | null {
        return this._document?.Groups.find((g) => Boolean(g.Binding))?.Binding ?? null;
    }

    public get IsLiveDataMode(): boolean {
        return (
            this._hasLiveBindings ||
            this._frozenMode ||
            Boolean(this.PrimaryDynamicBinding) ||
            Boolean(this._document?.Nodes.some((n) => Boolean(n.Card)))
        );
    }

    public get SourceOriginLabel(): string {
        const origin = this._document?.Metadata?.['SourceOrigin'];
        return typeof origin === 'string' && origin.trim() ? `From ${origin} · Editable Copy` : 'Editable Custom ERD';
    }

    public get ActivePageID(): string {
        return this._document?.Pages?.[0]?.ID ?? 'page_erd_1';
    }

    public get ExistingErdEntityIDs(): Set<string> {
        const set = new Set<string>();
        const activePageId = this.ActivePageID;
        for (const node of this._document?.Nodes ?? []) {
            if (node.ErdBinding && (!node.PageID || DiagramIdsEqual(node.PageID, activePageId))) {
                set.add(CanonicalDiagramKey(node.ErdBinding.EntityID));
            }
        }
        return set;
    }

    public get FilteredSchemas(): DiagramStudioSchemaGroup[] {
        const q = this.SearchQuery.trim().toLowerCase();
        if (!q) return [...this._schemas];
        return this._schemas
            .map((g) => ({
                ...g,
                Entities: g.Entities.filter(
                    (e) => e.EntityName.toLowerCase().includes(q) || g.SchemaName.toLowerCase().includes(q),
                ),
            }))
            .filter((g) => g.Entities.length > 0);
    }

    public get PendingAdditionCount(): number {
        const existing = this.ExistingErdEntityIDs;
        return this.SelectedPickerEntityIDs.filter((id) => !existing.has(CanonicalDiagramKey(id))).length;
    }

    public get DriftChangeCount(): number {
        if (!this._schemaDrift) return 0;
        return this._schemaDrift.Columns.length + this._schemaDrift.ForeignKeys.length;
    }

    public get DriftSummaryLabel(): string {
        if (!this._schemaDrift || this.DriftChangeCount === 0) return '';
        const colCount = this._schemaDrift.Columns.length;
        if (colCount > 0) {
            const firstId = this._schemaDrift.Columns[0]!.EntityID;
            const entityName =
                this._document?.Nodes.find((n) => n.ErdBinding && DiagramIdsEqual(n.ErdBinding.EntityID, firstId))
                    ?.ErdBinding?.EntityName ?? 'Schema';
            return `${colCount} new column${colCount === 1 ? '' : 's'} in ${entityName} — Refresh Schema`;
        }
        const fkCount = this._schemaDrift.ForeignKeys.length;
        return `${fkCount} foreign key update${fkCount === 1 ? '' : 's'} — Refresh Schema`;
    }

    public get VisibleNodeCount(): number {
        return (this._document?.Nodes ?? []).filter((n) => !n.BoundRecordHandle).length;
    }

    public get VisibleEdgeCount(): number {
        return (this._document?.Edges ?? []).filter((e) => !e.Hidden).length;
    }

    public get PinnedCount(): number {
        return (this._document?.Nodes ?? []).filter((n) => n.LayoutPin === 'user').length;
    }

    public get AnnotationCount(): number {
        return this._document?.Annotations?.length ?? 0;
    }

    public get InspectedCellEntries(): Array<{ Slot: string; Restricted: boolean; Text: string }> {
        if (!this._inspectedRecord) return [];
        return Object.entries(this._inspectedRecord.Cells).map(([slot, cell]) => ({
            Slot: slot,
            Restricted: cell.Kind === 'restricted',
            Text: cell.Kind === 'value' ? cell.Text : '[Restricted by FLS]',
        }));
    }

    public ngAfterViewInit(): void {
        this.isMounted = true;
        this.syncControllerDocument();
    }

    public ngOnDestroy(): void {
        this.destroyController();
    }

    public IsEntityOnPage(entityId: string): boolean {
        return this.ExistingErdEntityIDs.has(CanonicalDiagramKey(entityId));
    }

    public IsEntitySelectedInPicker(entityId: string): boolean {
        return this.SelectedPickerEntityIDs.some((id) => DiagramIdsEqual(id, entityId));
    }

    public TogglePickerEntity(entityId: string): void {
        if (this.IsEntityOnPage(entityId)) return;
        if (this.IsEntitySelectedInPicker(entityId)) {
            this.SelectedPickerEntityIDs = this.SelectedPickerEntityIDs.filter((id) => !DiagramIdsEqual(id, entityId));
        } else {
            this.SelectedPickerEntityIDs = [...this.SelectedPickerEntityIDs, entityId];
        }
        this.cdr.markForCheck();
    }

    public TogglePickerSchema(group: DiagramStudioSchemaGroup): void {
        const addable = group.Entities.filter((e) => !this.IsEntityOnPage(e.EntityID));
        if (addable.length === 0) return;
        const allSelected = addable.every((e) => this.IsEntitySelectedInPicker(e.EntityID));
        if (allSelected) {
            this.SelectedPickerEntityIDs = this.SelectedPickerEntityIDs.filter(
                (id) => !addable.some((e) => DiagramIdsEqual(e.EntityID, id)),
            );
        } else {
            const next = [...this.SelectedPickerEntityIDs];
            for (const e of addable) {
                if (!next.some((id) => DiagramIdsEqual(id, e.EntityID))) next.push(e.EntityID);
            }
            this.SelectedPickerEntityIDs = next;
        }
        this.cdr.markForCheck();
    }

    public ConfirmAddSelectedEntities(): void {
        const ids = this.SelectedPickerEntityIDs.filter((id) => !this.IsEntityOnPage(id));
        if (ids.length === 0) return;

        const before = new BeforeAddSchemaEntitiesEventArgs(this.ActivePageID, ids);
        this.BeforeAddSchemaEntities.emit(before);
        if (before.Cancel) return;

        this.SelectedPickerEntityIDs = [];
        this.AfterAddSchemaEntities.emit(new AfterAddSchemaEntitiesEventArgs(this.ActivePageID, ids));
        this.cdr.markForCheck();
    }

    public TriggerSchemaRefresh(): void {
        if (!this._document || !this._schemaDrift || !this._liveSnapshot || this.DriftChangeCount === 0) return;
        const affectedIds = CollectDriftAffectedEntityIds(
            this._schemaDrift,
            this._liveSnapshot.ComparableEntityIDs,
        );
        if (affectedIds.length === 0) return;

        const hashes = ComputeErdRefreshHashes(
            this._document,
            this.ActivePageID,
            this._liveSnapshot,
            affectedIds,
        );
        if (!hashes) return;

        const op: ApplyErdSchemaRefresh = {
            Kind: 'ApplyErdSchemaRefresh',
            BaseRevision: this._baseRevision,
            PageID: this.ActivePageID,
            EntityIDs: affectedIds,
            ExpectedBaselineHash: hashes.ExpectedBaselineHash,
            ExpectedMetadataHash: hashes.ExpectedMetadataHash,
        };

        const before = new BeforeApplySchemaRefreshEventArgs(op);
        this.BeforeApplySchemaRefresh.emit(before);
        if (before.Cancel) return;

        this.DriftPreviewOpen = false;
        this.OperationsRequested.emit(new DiagramStudioOperationEventArgs(op));
        this.AfterApplySchemaRefresh.emit(new AfterApplySchemaRefreshEventArgs(op));
        this.cdr.markForCheck();
    }

    public OpenLiveBindingPicker(): void {
        if (this._readOnly) return;
        this.LivePickerError = null;
        this.LiveBindingPickerOpen = true;
        this.cdr.markForCheck();
    }

    public CloseLiveBindingPicker(): void {
        this.LiveBindingPickerOpen = false;
        this.LivePickerError = null;
        this.cdr.markForCheck();
    }

    public ConfirmInsertLiveBinding(): void {
        if (this._readOnly || !this._document) return;
        const cleanEntity = this.LivePickerEntityName.trim();
        const cleanTitle = this.LivePickerTitleField.trim();
        if (!cleanEntity || !cleanTitle) {
            this.LivePickerError = 'Entity Name and Title Field are required.';
            this.cdr.markForCheck();
            return;
        }
        const pageId = this.ActivePageID;
        const unlockedLayer =
            (this._document.Layers ?? []).find((l) => DiagramIdsEqual(l.PageID, pageId) && !l.Locked)?.ID ??
            this._document.Layers?.[0]?.ID ??
            'layer_default';

        if (this.LivePickerMode === 'record') {
            const cleanRecordId = this.LivePickerRecordID.trim();
            if (!cleanRecordId) {
                this.LivePickerError = 'Record ID is required for a Live Entity Card.';
                this.cdr.markForCheck();
                return;
            }
            this.LiveBindingPickerOpen = false;
            this.LivePickerError = null;
            this.OperationsRequested.emit(
                new DiagramStudioOperationEventArgs({
                    Kind: 'InsertLiveEntityRecord',
                    PageID: pageId,
                    LayerID: unlockedLayer,
                    NodeID: CreateDiagramId('live_card'),
                    Position: { X: 160, Y: 160 },
                    Size: { Width: 252, Height: 158 },
                    Label: this.LivePickerLabel.trim() || cleanEntity,
                    Binding: {
                        Kind: 'LiveEntityRecord',
                        EntityName: cleanEntity,
                        RecordID: cleanRecordId,
                        TemplateSpec: {
                            TitleField: cleanTitle,
                            SubtitleField: this.LivePickerSubtitleField.trim() || undefined,
                        },
                        RefreshMode: { Kind: 'on-open' },
                    },
                }),
            );
            this.cdr.markForCheck();
            return;
        }

        const cleanRel = this.LivePickerRelationField.trim();
        if (!cleanRel) {
            this.LivePickerError = 'Parent FK Field is required for a Dynamic Hierarchy Group.';
            this.cdr.markForCheck();
            return;
        }
        this.LiveBindingPickerOpen = false;
        this.LivePickerError = null;
        this.OperationsRequested.emit(
            new DiagramStudioOperationEventArgs({
                Kind: 'InsertDynamicDataGroup',
                PageID: pageId,
                LayerID: unlockedLayer,
                GroupID: CreateDiagramId('live_group'),
                Position: { X: 60, Y: 60 },
                Size: { Width: 880, Height: 540 },
                Label: this.LivePickerLabel.trim() || `${cleanEntity} (Live)`,
                Subtitle: 'Live RunView · RLS + FLS Protected',
                Binding: {
                    Kind: 'DynamicDataGroup',
                    Source: { Kind: 'RunView', EntityName: cleanEntity },
                    RelationRule: { Kind: 'SelfForeignKey', Field: cleanRel },
                    LayoutMode: this.LivePickerLayoutMode,
                    TemplateSpec: {
                        TitleField: cleanTitle,
                        SubtitleField: this.LivePickerSubtitleField.trim() || undefined,
                    },
                    RefreshMode: { Kind: 'on-open' },
                },
            }),
        );
        this.cdr.markForCheck();
    }

    public RequestTogglePin(): void {
        if (!this._inspectedRecord) return;
        this.TogglePinRequested.emit({
            PageID: this._inspectedRecord.PageID,
            OwnerID: this._inspectedRecord.OwnerID,
            BindingKey: this._inspectedRecord.BindingKey,
        });
    }

    public RequestSnapToParent(): void {
        if (!this._inspectedRecord) return;
        this.SnapToParentRequested.emit({
            PageID: this._inspectedRecord.PageID,
            OwnerID: this._inspectedRecord.OwnerID,
            BindingKey: this._inspectedRecord.BindingKey,
        });
    }

    public RequestExport(format: DiagramStudioExportFormat): void {
        this.ExportMenuOpen = false;
        if (!this._document) return;
        const before = new BeforeExportDiagramEventArgs(format, this._document);
        this.BeforeExportDiagram.emit(before);
        if (before.Cancel) return;
        this.AfterExportDiagram.emit(new AfterExportDiagramEventArgs(format, this._document));
        this.cdr.markForCheck();
    }

    public ZoomIn(): void {
        this.controller?.ZoomIn();
    }

    public ZoomOut(): void {
        this.controller?.ZoomOut();
    }

    public FitToView(): void {
        this.controller?.FitToView();
    }

    public Undo(): void {
        if (this._canHostUndo) {
            this.UndoRequested.emit();
            return;
        }
        this.controller?.Undo();
    }

    public Redo(): void {
        if (this._canHostRedo) {
            this.RedoRequested.emit();
            return;
        }
        this.controller?.Redo();
    }

    public ToggleLivePause(): void {
        this.LivePaused = !this.LivePaused;
        this.cdr.markForCheck();
    }

    public RequestOpenInspectedRecord(): void {
        if (!this._inspectedRecord) return;
        this.RecordNavigationRequested.emit(
            new DiagramStudioRecordNavigationEventArgs(
                this._inspectedRecord.EntityName,
                this._inspectedRecord.RecordID,
                this._inspectedRecord.BindingKey,
            ),
        );
    }

    private syncControllerDocument(): void {
        const host = this.CanvasHostRef?.nativeElement;
        if (!host || !this._document) return;
        const filteredDoc = this.buildLayerFilteredDocument(this._document);

        if (!this.controller) {
            const ctrl = new MJDiagramCanvasController(host, {
                Document: filteredDoc,
                ReadOnly: this._readOnly,
                Controlled: false,
                ShowToolbar: false,
                ShowPalette: false,
                ShowMinimap: true,
                ShowStatusBar: false,
                AutoFitOnMount: true,
            });
            this.controllerUnsubs = [
                ctrl.On('DocumentChanged', (e) => {
                    this.DocumentChanged.emit(e.Document);
                }),
                ctrl.On('ViewportChanged', (e) => {
                    this.ZoomPercent = Math.round(e.Viewport.Scale * 100);
                    this.cdr.markForCheck();
                }),
                ctrl.On('ElementActivated', (e) => {
                    this.ElementActivated.emit({ Kind: e.Kind, ElementID: e.ElementID });
                }),
            ];
            this.controller = ctrl;
            return;
        }
        this.controller.SetDocument(filteredDoc);
    }

    public RefreshLayerVisibility(): void {
        this.VisibilityChanged.emit({
            ShowZones: this.ShowZonesLayer,
            ShowManualLinks: this.ShowManualLinksLayer,
            ShowAnnotations: this.ShowAnnotationsLayer,
        });
        this.syncControllerDocument();
        this.cdr.markForCheck();
    }

    private buildLayerFilteredDocument(doc: DiagramDocument): DiagramDocument {
        return {
            ...doc,
            Groups: this.ShowZonesLayer ? doc.Groups : [],
            Edges: this.ShowManualLinksLayer
                ? doc.Edges
                : doc.Edges.filter((e) => e.Origin === 'schema' || e.LineStyle === 'solid'),
            Annotations: this.ShowAnnotationsLayer ? (doc.Annotations ?? []) : [],
        };
    }

    private destroyController(): void {
        for (const off of this.controllerUnsubs) off();
        this.controllerUnsubs = [];
        this.controller?.Destroy();
        this.controller = null;
    }
}
