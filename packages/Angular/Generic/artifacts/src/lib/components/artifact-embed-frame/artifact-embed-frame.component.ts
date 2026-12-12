import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnDestroy,
  OnInit,
  Output,
  inject,
} from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { CompositeKey, EntityInfo, LogError, RunView } from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
  ArtifactPermissionEngine,
  MJArtifactVersionEntity,
  MJUserViewEntityExtended,
  type BlockRecord,
  type FrozenBlockSnapshot,
} from '@memberjunction/core-entities';
import {
  BUILT_IN_VIEW_TYPE_NAMES,
  NormalizeBuiltInViewTypeName,
  type BuiltInViewTypeName,
  type EmbedContractSpec,
  type EmbedDisplayMode,
  type EmbedSourceKind,
} from '@memberjunction/viewing-core';
import type { EntityViewerConfig, RecordOpenedEvent } from '@memberjunction/ng-entity-viewer';
import type { QueryEntityLinkClickEvent } from '@memberjunction/ng-query-viewer';
import {
  MJ_EMBEDDED_ARTIFACT_ANCESTORS,
  MJ_MAX_EMBED_DEPTH,
} from '../artifact-type-plugin-viewer.component';
import type { NavigationRequest } from '../base-artifact-viewer.component';

/** Event emitted when a user requests opening the embedded source in its own tab. */
export interface EmbedOpenInTabEvent {
  SourceKind: EmbedSourceKind;
  TargetId: string;
  EntityName?: string;
  ArtifactTypeName?: string;
}

/** Static chart bar item computed from a frozen snapshot without live network calls. */
export interface FrozenChartBarItem {
  Label: string;
  Value: number;
  PercentHeight: number;
  FormattedValue: string;
}

/** Static kanban column summary computed from a frozen snapshot without live network calls. */
export interface FrozenKanbanColumnItem {
  Stage: string;
  Count: number;
  CardTitles: string[];
}

/** Static pivot matrix computed from a frozen snapshot without live network calls. */
export interface FrozenPivotPreview {
  RowLabel: string;
  ColHeaders: string[];
  Rows: Array<{ Label: string; Cells: string[]; Total: string }>;
}

/** Maximum frozen chart bars rendered inside a compact embed frame. */
const MAX_FROZEN_CHART_BARS = 8; // Visual legibility ceiling for compact frozen chart thumbnails

/** Maximum sample cards shown per column in a static frozen Kanban preview. */
const MAX_FROZEN_KANBAN_CARDS_PER_COL = 4; // Keeps frozen slide/doc cards scannable without overflow

/** Maximum frozen table rows shown inside a snapshot frame before truncation hint. */
const MAX_FROZEN_TABLE_ROWS = 25; // Bounds DOM size for static frozen snapshot previews

/**
 * Shared embed frame component for MJ Docs, MJ Sheets, and MJ Slides.
 *
 * Mounts `<mj-entity-viewer>` directly for `user_view` / `entity_records` (supporting all 10 built-in
 * ViewTypes), `<mj-artifact-type-plugin-viewer>` for `artifact` / `component_spec`, `<mj-query-viewer>`
 * for `saved_query`, and zero-network static snapshots when `DisplayMode === 'snapshot'` or
 * `PresentationMode === true`.
 *
 * Enforces {@link MJ_EMBEDDED_ARTIFACT_ANCESTORS} cycle detection and {@link MJ_MAX_EMBED_DEPTH} (= 3).
 */
@Component({
  standalone: false,
  selector: 'mj-artifact-embed-frame',
  templateUrl: './artifact-embed-frame.component.html',
  styleUrls: ['./artifact-embed-frame.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ArtifactEmbedFrameComponent extends BaseAngularComponent implements OnInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly parentAncestors = inject(MJ_EMBEDDED_ARTIFACT_ANCESTORS, {
    optional: true,
    skipSelf: true,
  });

  private initialized = false;
  private destroyed = false;
  private loadSequence = 0;

  private _spec: EmbedContractSpec | null = null;
  private _entityName: string | null = null;
  private _viewEntity: MJUserViewEntityExtended | null = null;
  private _extraFilter: string | null = null;
  private _artifactVersion: MJArtifactVersionEntity | null = null;
  private _artifactTypeName: string | null = null;
  private _driverClass: string | null = null;
  private _frozenSnapshot: FrozenBlockSnapshot | null = null;
  private _snapshotVerified: boolean | null = null;
  private _presentationMode = false;
  private _editable = false;
  private _showHeader = true;
  private _compact = false;
  private _ancestorArtifactIDs: ReadonlySet<string> | null = null;
  private _queryParameters: Record<string, string | number | boolean | null> | null = null;

  /** All 10 built-in ViewType names offered in the ViewType override selector. */
  public readonly BuiltInViewTypeOptions: readonly BuiltInViewTypeName[] = BUILT_IN_VIEW_TYPE_NAMES;

  /** Compact `<mj-entity-viewer>` config removing redundant outer grid chrome inside embeds. */
  public readonly CompactEntityViewerConfig: Partial<EntityViewerConfig> = {
    showFilter: false,
    showViewModeToggle: false,
    showRecordCount: false,
    showPagination: true,
    gridShowToolbar: false,
    gridShowRecycleBin: false,
    gridShowNewButton: false,
    gridShowRefreshButton: false,
    gridShowAddToListButton: false,
    gridSelectionMode: 'none',
  };

  public IsLoading = false;
  public ErrorMessage: string | null = null;
  public AccessDenied = false;
  public CycleBlocked = false;
  public DepthBlocked = false;
  public CycleGuardMessage: string | null = null;

  public ResolvedEntityInfo: EntityInfo | null = null;
  public ResolvedViewEntity: MJUserViewEntityExtended | null = null;
  public ResolvedViewTypeID: string | null = null;
  public ResolvedViewTypeName: BuiltInViewTypeName | null = null;
  public ResolvedArtifactVersion: MJArtifactVersionEntity | null = null;
  public ResolvedArtifactTypeName: string = '';
  public ResolvedTitle: string = '';
  public ResolvedVersionNumber: number | null = null;

  private viewTypeIdByName = new Map<string, string>();
  private viewTypeNameById = new Map<string, BuiltInViewTypeName>();

  @Input()
  get Spec(): EmbedContractSpec | null {
    return this._spec;
  }
  set Spec(value: EmbedContractSpec | null) {
    const changed = JSON.stringify(this._spec) !== JSON.stringify(value);
    this._spec = value;
    if (this.initialized && changed) {
      this.evaluateGuardsAndLoad();
    }
  }

  @Input()
  get EntityName(): string | null {
    return this._entityName;
  }
  set EntityName(value: string | null) {
    if (this._entityName !== value) {
      this._entityName = value;
      if (this.initialized) {
        this.evaluateGuardsAndLoad();
      }
    }
  }

  @Input()
  get ViewEntity(): MJUserViewEntityExtended | null {
    return this._viewEntity;
  }
  set ViewEntity(value: MJUserViewEntityExtended | null) {
    if (this._viewEntity !== value) {
      this._viewEntity = value;
      if (this.initialized) {
        this.evaluateGuardsAndLoad();
      }
    }
  }

  @Input()
  get ExtraFilter(): string | null {
    return this._extraFilter;
  }
  set ExtraFilter(value: string | null) {
    this._extraFilter = value;
    this.cdr.markForCheck();
  }

  @Input()
  get ArtifactVersion(): MJArtifactVersionEntity | null {
    return this._artifactVersion;
  }
  set ArtifactVersion(value: MJArtifactVersionEntity | null) {
    if (this._artifactVersion !== value) {
      this._artifactVersion = value;
      if (this.initialized) {
        this.evaluateGuardsAndLoad();
      }
    }
  }

  @Input()
  get ArtifactTypeName(): string | null {
    return this._artifactTypeName;
  }
  set ArtifactTypeName(value: string | null) {
    this._artifactTypeName = value;
    if (value) {
      this.ResolvedArtifactTypeName = value;
    }
    this.cdr.markForCheck();
  }

  @Input()
  get DriverClass(): string | null {
    return this._driverClass;
  }
  set DriverClass(value: string | null) {
    this._driverClass = value;
    this.cdr.markForCheck();
  }

  @Input()
  get FrozenSnapshot(): FrozenBlockSnapshot | null {
    return this._frozenSnapshot;
  }
  set FrozenSnapshot(value: FrozenBlockSnapshot | null) {
    this._frozenSnapshot = value;
    this.cdr.markForCheck();
  }

  @Input()
  get SnapshotVerified(): boolean | null {
    return this._snapshotVerified;
  }
  set SnapshotVerified(value: boolean | null) {
    this._snapshotVerified = value;
    this.cdr.markForCheck();
  }

  @Input()
  get PresentationMode(): boolean {
    return this._presentationMode;
  }
  set PresentationMode(value: boolean) {
    const next = Boolean(value);
    if (this._presentationMode !== next) {
      this._presentationMode = next;
      if (this.initialized) {
        this.evaluateGuardsAndLoad();
      }
      this.cdr.markForCheck();
    }
  }

  @Input()
  get Editable(): boolean {
    return this._editable;
  }
  set Editable(value: boolean) {
    this._editable = Boolean(value);
    this.cdr.markForCheck();
  }

  @Input()
  get ShowHeader(): boolean {
    return this._showHeader;
  }
  set ShowHeader(value: boolean) {
    this._showHeader = Boolean(value);
    this.cdr.markForCheck();
  }

  @Input()
  get Compact(): boolean {
    return this._compact;
  }
  set Compact(value: boolean) {
    this._compact = Boolean(value);
    this.cdr.markForCheck();
  }

  @Input()
  get AncestorArtifactIDs(): ReadonlySet<string> | null {
    return this._ancestorArtifactIDs;
  }
  set AncestorArtifactIDs(value: ReadonlySet<string> | null) {
    this._ancestorArtifactIDs = value;
    if (this.initialized) {
      this.evaluateGuardsAndLoad();
    }
  }

  @Input()
  get QueryParameters(): Record<string, string | number | boolean | null> | null {
    return this._queryParameters;
  }
  set QueryParameters(value: Record<string, string | number | boolean | null> | null) {
    this._queryParameters = value;
    this.cdr.markForCheck();
  }

  @Output() RefreshRequested = new EventEmitter<void>();
  @Output() DisplayModeChanged = new EventEmitter<EmbedDisplayMode>();
  @Output() ViewTypeOverrideChanged = new EventEmitter<BuiltInViewTypeName | null>();
  @Output() OpenInTabRequested = new EventEmitter<EmbedOpenInTabEvent>();
  @Output() RemoveRequested = new EventEmitter<void>();
  @Output() FreezeRequested = new EventEmitter<void>();
  @Output() OpenEntityRecord = new EventEmitter<{ entityName: string; compositeKey: CompositeKey }>();
  @Output() NavigationRequested = new EventEmitter<NavigationRequest>();
  @Output() ContentCommitted = new EventEmitter<string>();

  ngOnInit(): void {
    this.initialized = true;
    this.evaluateGuardsAndLoad();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.loadSequence++;
  }

  /** Effective rendering mode: Presentation Mode always forces zero-network `'snapshot'` mode. */
  public get EffectiveDisplayMode(): EmbedDisplayMode {
    if (this._presentationMode) {
      return 'snapshot';
    }
    return this._spec?.DisplayMode ?? 'live';
  }

  /** Effective ViewType name considering explicit override, snapshot metadata, and resolved view type. */
  public get EffectiveVisualTypeName(): BuiltInViewTypeName {
    const override = NormalizeBuiltInViewTypeName(
      this._spec?.ViewTypeOverride ?? this._frozenSnapshot?.ViewTypeOverride,
    );
    if (override) {
      return override;
    }
    const snapType = NormalizeBuiltInViewTypeName(this._frozenSnapshot?.ViewTypeName);
    if (snapType) {
      return snapType;
    }
    return this.ResolvedViewTypeName ?? 'Grid';
  }

  /** Effective `MJ: View Types.ID` passed into `<mj-entity-viewer>`. */
  public get EffectiveViewTypeID(): string | null {
    const override = NormalizeBuiltInViewTypeName(this._spec?.ViewTypeOverride);
    if (override) {
      const mapped = this.viewTypeIdByName.get(override.toLowerCase());
      if (mapped) {
        return mapped;
      }
    }
    return this.ResolvedViewTypeID ?? this._viewEntity?.ViewTypeID ?? this._frozenSnapshot?.ViewTypeID ?? null;
  }

  /** Display title rendered in the calm chrome header. */
  public get HeaderTitle(): string {
    return (
      this._spec?.TitleOverride?.trim() ||
      this.ResolvedTitle ||
      this._viewEntity?.Name ||
      this._frozenSnapshot?.ViewName ||
      this._entityName ||
      this._frozenSnapshot?.EntityName ||
      this._artifactVersion?.Name ||
      this._spec?.TargetId ||
      'Embedded Content'
    );
  }

  /** Source icon class matching the embedded source kind or active ViewType. */
  public get SourceIconClass(): string {
    const kind = this._spec?.SourceKind;
    if (kind === 'user_view' || kind === 'entity_records') {
      return this.getIconForViewType(this.EffectiveVisualTypeName);
    }
    if (kind === 'saved_query') {
      return 'fa-solid fa-database';
    }
    if (kind === 'component_spec') {
      return 'fa-solid fa-bolt';
    }
    const artType = (this.ResolvedArtifactTypeName || this._artifactTypeName || '').toLowerCase();
    if (artType.includes('sheet') || artType.includes('excel')) return 'fa-solid fa-file-excel';
    if (artType.includes('slide') || artType.includes('present')) return 'fa-solid fa-display';
    if (artType.includes('whiteboard')) return 'fa-solid fa-chalkboard';
    if (artType.includes('markdown') || artType.includes('doc')) return 'fa-solid fa-file-lines';
    return 'fa-solid fa-cube';
  }

  /** Badge showing ViewType or Artifact Type next to the title. */
  public get SourceBadgeLabel(): string {
    const kind = this._spec?.SourceKind;
    if (kind === 'user_view' || kind === 'entity_records') {
      return this.EffectiveVisualTypeName;
    }
    if (kind === 'saved_query') {
      return 'Saved Query';
    }
    if (kind === 'component_spec') {
      return 'Component';
    }
    return this.ResolvedArtifactTypeName || this._artifactTypeName || 'Artifact';
  }

  /** Human-readable status pill (`Live` / `Pinned vN` / `Snapshot` / `Presentation Frozen` / `Card`). */
  public get StatusPillLabel(): string {
    if (this._presentationMode) {
      return 'Presentation Frozen';
    }
    const mode = this.EffectiveDisplayMode;
    if (mode === 'snapshot') {
      return 'Snapshot';
    }
    if (mode === 'card') {
      return 'Card';
    }
    if (this._spec?.VersionId) {
      return this.ResolvedVersionNumber ? `Pinned v${this.ResolvedVersionNumber}` : 'Pinned';
    }
    return 'Live';
  }

  /** Visual tone CSS modifier for the status pill. */
  public get StatusPillTone(): 'live' | 'pinned' | 'frozen' | 'card' {
    if (this._presentationMode || this.EffectiveDisplayMode === 'snapshot') {
      return 'frozen';
    }
    if (this.EffectiveDisplayMode === 'card') {
      return 'card';
    }
    if (this._spec?.VersionId) {
      return 'pinned';
    }
    return 'live';
  }

  /** True when this embed is backed by an MJ entity / user view. */
  public get IsEntityViewSource(): boolean {
    return this._spec?.SourceKind === 'user_view' || this._spec?.SourceKind === 'entity_records';
  }

  /** True when this embed delegates to `<mj-artifact-type-plugin-viewer>`. */
  public get IsArtifactSource(): boolean {
    return this._spec?.SourceKind === 'artifact' || this._spec?.SourceKind === 'component_spec';
  }

  /** True when this embed delegates to `<mj-query-viewer>`. */
  public get IsSavedQuerySource(): boolean {
    return this._spec?.SourceKind === 'saved_query';
  }

  /** Merged ancestor artifact IDs forwarded to nested `<mj-artifact-type-plugin-viewer>` children. */
  public get ChildAncestorArtifactIDs(): ReadonlySet<string> {
    const next = this.collectEffectiveAncestors();
    if (this.IsArtifactSource && this._spec?.TargetId) {
      const normalized = this._spec.TargetId.trim().toLowerCase();
      if (normalized) {
        next.add(normalized);
      }
    }
    return next;
  }

  /** Effective container body height in pixels. */
  public get EffectiveHeightPx(): number {
    if (this._spec?.HeightPx && this._spec.HeightPx > 0) {
      return this._spec.HeightPx;
    }
    return this._compact ? 260 : 380;
  }

  /** Rows sliced to {@link MAX_FROZEN_TABLE_ROWS} for static snapshot tables. */
  public get SnapshotTableRows(): BlockRecord[] {
    const rows = this._frozenSnapshot?.Rows ?? [];
    return rows.slice(0, MAX_FROZEN_TABLE_ROWS);
  }

  /** Static bar chart preview computed from frozen snapshot rows without live queries. */
  public get FrozenChartBars(): FrozenChartBarItem[] {
    const snap = this._frozenSnapshot;
    if (!snap || snap.Rows.length === 0 || snap.Columns.length === 0) {
      return [];
    }
    const labelCol =
      snap.Columns.find((c) => (c.Type ?? 'string') === 'string' && !c.IsPrimaryKey)?.Name ??
      snap.Columns[0]?.Name;
    const valueCol =
      snap.Columns.find((c) => c.Type === 'number')?.Name ??
      snap.Columns.find((c) => typeof snap.Rows[0]?.[c.Name] === 'number')?.Name;

    const totals = new Map<string, number>();
    for (const row of snap.Rows) {
      const key = String(row[labelCol] ?? 'Other');
      const numericVal = valueCol ? Number(row[valueCol]) : 1;
      const add = Number.isFinite(numericVal) ? numericVal : 0;
      totals.set(key, (totals.get(key) ?? 0) + add);
    }

    const entries = Array.from(totals.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_FROZEN_CHART_BARS);
    const maxVal = entries.reduce((m, [, v]) => Math.max(m, Math.abs(v)), 0) || 1;
    return entries.map(([label, val]) => ({
      Label: label,
      Value: val,
      PercentHeight: Math.max(8, Math.round((Math.abs(val) / maxVal) * 100)),
      FormattedValue: this.formatCompactNumber(val),
    }));
  }

  /** Static Kanban columns computed from frozen snapshot rows without live queries. */
  public get FrozenKanbanColumns(): FrozenKanbanColumnItem[] {
    const snap = this._frozenSnapshot;
    if (!snap || snap.Rows.length === 0 || snap.Columns.length === 0) {
      return [];
    }
    const stageCol =
      snap.Columns.find((c) => /status|stage|state|phase|priority/i.test(c.Name))?.Name ??
      snap.Columns.find((c) => (c.Type ?? 'string') === 'string' && !c.IsPrimaryKey && !c.IsNameField)?.Name ??
      snap.Columns[0]?.Name;
    const titleCol =
      snap.Columns.find((c) => c.IsNameField)?.Name ??
      snap.Columns.find((c) => c.Name !== stageCol && !c.IsPrimaryKey)?.Name ??
      snap.Columns[0]?.Name;

    const groups = new Map<string, string[]>();
    for (const row of snap.Rows) {
      const stage = String(row[stageCol] ?? 'Unassigned');
      const title = String(row[titleCol] ?? 'Record');
      const list = groups.get(stage) ?? [];
      list.push(title);
      groups.set(stage, list);
    }

    return Array.from(groups.entries()).map(([stage, titles]) => ({
      Stage: stage,
      Count: titles.length,
      CardTitles: titles.slice(0, MAX_FROZEN_KANBAN_CARDS_PER_COL),
    }));
  }

  /** Static Pivot cross-tab matrix computed from frozen snapshot rows without live queries. */
  public get FrozenPivotMatrix(): FrozenPivotPreview | null {
    const snap = this._frozenSnapshot;
    if (!snap || snap.Rows.length === 0 || snap.Columns.length < 2) {
      return null;
    }
    const stringCols = snap.Columns.filter((c) => (c.Type ?? 'string') === 'string' && !c.IsPrimaryKey);
    const numCol = snap.Columns.find((c) => c.Type === 'number')?.Name;
    if (stringCols.length < 2) {
      return null;
    }
    const rowField = stringCols[0].Name;
    const colField = stringCols[1].Name;
    const colValuesSet = new Set<string>();
    const matrix = new Map<string, Map<string, number>>();

    for (const row of snap.Rows) {
      const rKey = String(row[rowField] ?? '—');
      const cKey = String(row[colField] ?? '—');
      colValuesSet.add(cKey);
      const val = numCol ? Number(row[numCol]) : 1;
      const safeVal = Number.isFinite(val) ? val : 0;
      const rowMap = matrix.get(rKey) ?? new Map<string, number>();
      rowMap.set(cKey, (rowMap.get(cKey) ?? 0) + safeVal);
      matrix.set(rKey, rowMap);
    }

    const colHeaders = Array.from(colValuesSet).slice(0, 6);
    const rows = Array.from(matrix.entries())
      .slice(0, 10)
      .map(([label, colMap]) => {
        let total = 0;
        const cells = colHeaders.map((c) => {
          const v = colMap.get(c) ?? 0;
          total += v;
          return this.formatCompactNumber(v);
        });
        return { Label: label, Cells: cells, Total: this.formatCompactNumber(total) };
      });

    return {
      RowLabel: stringCols[0].DisplayName || rowField,
      ColHeaders: colHeaders,
      Rows: rows,
    };
  }

  public OnRefreshClick(): void {
    this.RefreshRequested.emit();
    if (this.EffectiveDisplayMode === 'live') {
      this.evaluateGuardsAndLoad();
    }
  }

  public OnDisplayModeSelect(mode: EmbedDisplayMode): void {
    if (this._presentationMode) {
      return;
    }
    if (this._spec) {
      this._spec = { ...this._spec, DisplayMode: mode };
    }
    this.DisplayModeChanged.emit(mode);
    if (mode === 'live') {
      this.evaluateGuardsAndLoad();
    }
    this.cdr.markForCheck();
  }

  public OnViewTypeOverrideSelect(rawValue: string): void {
    const normalized = rawValue ? NormalizeBuiltInViewTypeName(rawValue) : null;
    if (this._spec) {
      this._spec = { ...this._spec, ViewTypeOverride: normalized };
    }
    this.ViewTypeOverrideChanged.emit(normalized);
    this.cdr.markForCheck();
  }

  public OnOpenInTabClick(): void {
    if (!this._spec) {
      return;
    }
    this.OpenInTabRequested.emit({
      SourceKind: this._spec.SourceKind,
      TargetId: this._spec.TargetId,
      EntityName: this.ResolvedEntityInfo?.Name ?? this._entityName ?? this._frozenSnapshot?.EntityName ?? undefined,
      ArtifactTypeName: this.ResolvedArtifactTypeName || this._artifactTypeName || undefined,
    });
  }

  public OnRemoveClick(): void {
    this.RemoveRequested.emit();
  }

  public OnFreezeClick(): void {
    this.FreezeRequested.emit();
  }

  public OnEntityRecordOpened(event: RecordOpenedEvent): void {
    if (!event?.entity || !event.record) {
      return;
    }
    const compositeKey = CompositeKey.FromEntityRecord(event.entity, event.record);
    this.OpenEntityRecord.emit({ entityName: event.entity.Name, compositeKey });
  }

  public OnQueryEntityLinkClick(event: QueryEntityLinkClickEvent): void {
    if (!event?.entityName || !event.recordId) {
      return;
    }
    const entity = this.ProviderToUse?.EntityByName(event.entityName);
    const compositeKey = entity
      ? CompositeKey.FromURLSegment(entity, event.recordId)
      : CompositeKey.FromID(event.recordId); // first-pk-ok: fallback when query link target entity metadata is unavailable
    this.OpenEntityRecord.emit({ entityName: event.entityName, compositeKey });
  }

  public FormatSnapshotCell(value: unknown): string {
    if (value === null || value === undefined) {
      return '—';
    }
    if (typeof value === 'number') {
      return Number.isInteger(value) ? value.toLocaleString() : value.toLocaleString(undefined, { maximumFractionDigits: 2 });
    }
    if (typeof value === 'boolean') {
      return value ? 'Yes' : 'No';
    }
    if (value instanceof Date) {
      return value.toLocaleDateString();
    }
    return String(value);
  }

  /** Checks circular-reference and max-depth guards, then loads live source when in live mode. */
  private evaluateGuardsAndLoad(): void {
    this.CycleBlocked = false;
    this.DepthBlocked = false;
    this.CycleGuardMessage = null;
    this.ErrorMessage = null;
    this.AccessDenied = false;

    if (!this._spec) {
      this.cdr.markForCheck();
      return;
    }

    const ancestors = this.collectEffectiveAncestors();
    const maxDepth =
      this._spec.MaxDepth && this._spec.MaxDepth > 0
        ? Math.min(this._spec.MaxDepth, MJ_MAX_EMBED_DEPTH)
        : MJ_MAX_EMBED_DEPTH;

    if (this.IsArtifactSource && this._spec.TargetId) {
      const normalizedTarget = this._spec.TargetId.trim().toLowerCase();
      if (normalizedTarget && ancestors.has(normalizedTarget)) {
        this.CycleBlocked = true;
        this.CycleGuardMessage = `Circular embed blocked: this artifact is already open in an ancestor frame (${[...ancestors].join(' → ')}).`;
        this.IsLoading = false;
        this.cdr.markForCheck();
        return;
      }
    }

    if (ancestors.size >= maxDepth) {
      this.DepthBlocked = true;
      this.CycleGuardMessage = `Maximum nested embed depth (${maxDepth}) reached. Open this item in a new tab to inspect further.`;
      this.IsLoading = false;
      this.cdr.markForCheck();
      return;
    }

    // Never fire live network queries when in snapshot mode or Presentation Mode!
    if (this.EffectiveDisplayMode === 'snapshot') {
      this.IsLoading = false;
      this.cdr.markForCheck();
      return;
    }

    if (this.EffectiveDisplayMode === 'card') {
      this.IsLoading = false;
      this.cdr.markForCheck();
      return;
    }

    void this.loadLiveSource(++this.loadSequence);
  }

  private async loadLiveSource(seq: number): Promise<void> {
    if (!this._spec) {
      return;
    }
    try {
      this.IsLoading = true;
      this.cdr.markForCheck();

      if (this.IsEntityViewSource) {
        await this.loadEntityViewSource(seq);
      } else if (this.IsArtifactSource) {
        await this.loadArtifactSource(seq);
      } else if (this.IsSavedQuerySource) {
        this.ResolvedTitle = this._spec.TitleOverride || this.ResolvedTitle || 'Saved Query';
      }
    } catch (err) {
      if (seq !== this.loadSequence || this.destroyed) {
        return;
      }
      LogError(err);
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to load embedded content.';
    } finally {
      if (seq === this.loadSequence && !this.destroyed) {
        this.IsLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  private async loadEntityViewSource(seq: number): Promise<void> {
    const provider = this.ProviderToUse;
    if (!provider || !this._spec) {
      return;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const user = provider.CurrentUser;

    await this.ensureViewTypesMapLoaded(rv, user);
    if (seq !== this.loadSequence || this.destroyed) {
      return;
    }

    if (this._viewEntity) {
      this.ResolvedViewEntity = this._viewEntity;
      this.ResolvedTitle = this._viewEntity.Name || this.ResolvedTitle;
      this.ResolvedViewTypeID = this._viewEntity.ViewTypeID ?? null;
      this.ResolvedViewTypeName = this.lookupViewTypeName(this.ResolvedViewTypeID);
      const ent =
        provider.Entities.find((e) => UUIDsEqual(e.ID, this._viewEntity!.EntityID)) ??
        (this._entityName ? provider.EntityByName(this._entityName) : undefined);
      this.ResolvedEntityInfo = ent ?? null;
      return;
    }

    if (this._spec.SourceKind === 'user_view' && this._spec.TargetId) {
      const viewRes = await rv.RunView<MJUserViewEntityExtended>(
        {
          EntityName: 'MJ: User Views',
          ExtraFilter: `ID='${EscapeSQLString(this._spec.TargetId)}'`,
          MaxRows: 1,
          ResultType: 'entity_object',
        },
        user,
      );
      if (seq !== this.loadSequence || this.destroyed) {
        return;
      }
      if (viewRes.Success && viewRes.Results && viewRes.Results.length > 0) {
        const viewEnt = viewRes.Results[0];
        this.ResolvedViewEntity = viewEnt;
        this.ResolvedTitle = viewEnt.Name;
        this.ResolvedViewTypeID = viewEnt.ViewTypeID ?? null;
        this.ResolvedViewTypeName = this.lookupViewTypeName(this.ResolvedViewTypeID);
        const entityInfo =
          provider.Entities.find((e) => UUIDsEqual(e.ID, viewEnt.EntityID)) ??
          (this._entityName ? provider.EntityByName(this._entityName) : undefined);
        this.ResolvedEntityInfo = entityInfo ?? null;
        if (entityInfo && !entityInfo.GetUserPermisions(user)?.CanRead) {
          this.AccessDenied = true;
          this.ErrorMessage = `You do not have permission to read ${entityInfo.DisplayNameOrName}.`;
          this.ResolvedEntityInfo = null;
        }
        return;
      }
    }

    const fallbackEntityName = this._entityName || (this._spec.SourceKind === 'entity_records' ? this._spec.TargetId : '');
    if (fallbackEntityName) {
      const ent = provider.EntityByName(fallbackEntityName);
      if (!ent) {
        this.ErrorMessage = `Entity '${fallbackEntityName}' was not found.`;
        return;
      }
      if (!ent.GetUserPermisions(user)?.CanRead) {
        this.AccessDenied = true;
        this.ErrorMessage = `You do not have permission to read ${ent.DisplayNameOrName}.`;
        return;
      }
      this.ResolvedEntityInfo = ent;
      this.ResolvedTitle = this._spec.TitleOverride || ent.DisplayNameOrName;
    }
  }

  private async loadArtifactSource(seq: number): Promise<void> {
    if (!this._spec) {
      return;
    }
    if (this._artifactVersion) {
      this.ResolvedArtifactVersion = this._artifactVersion;
      this.ResolvedArtifactTypeName =
        this._artifactTypeName || (this._spec.SourceKind === 'component_spec' ? 'Component' : 'Artifact');
      this.ResolvedVersionNumber = this._artifactVersion.VersionNumber ?? null;
      this.ResolvedTitle = this._artifactVersion.Name || this.ResolvedTitle;
      return;
    }

    const provider = this.ProviderToUse;
    if (!provider || !this._spec.TargetId) {
      return;
    }
    const user = provider.CurrentUser;
    const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(provider, this._spec.TargetId, user);
    if (seq !== this.loadSequence || this.destroyed) {
      return;
    }
    if (!perms.CanRead) {
      this.AccessDenied = true;
      this.ErrorMessage = perms.Reason || 'You do not have permission to view this embedded artifact.';
      return;
    }

    const rv = RunView.FromMetadataProvider(provider);
    const safeId = EscapeSQLString(this._spec.TargetId);
    const versionFilter = this._spec.VersionId
      ? `ArtifactID='${safeId}' AND ID='${EscapeSQLString(this._spec.VersionId)}'`
      : `ArtifactID='${safeId}'`;

    const [artRes, verRes] = await rv.RunViews(
      [
        {
          EntityName: 'MJ: Artifacts',
          ExtraFilter: `ID='${safeId}'`,
          Fields: ['ID', 'Name', 'Type'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        {
          EntityName: 'MJ: Artifact Versions',
          ExtraFilter: versionFilter,
          OrderBy: 'VersionNumber DESC',
          MaxRows: 1,
          ResultType: 'entity_object',
        },
      ],
      user,
    );
    if (seq !== this.loadSequence || this.destroyed) {
      return;
    }

    const artRow = artRes.Results?.[0] as { ID: string; Name?: string; Type?: string } | undefined;
    const verEntity = verRes.Results?.[0] as MJArtifactVersionEntity | undefined;
    if (!artRow || !verEntity) {
      this.ErrorMessage = 'Embedded artifact or version was not found.';
      return;
    }

    this.ResolvedTitle = artRow.Name || verEntity.Name || 'Embedded Artifact';
    this.ResolvedArtifactTypeName =
      artRow.Type || this._artifactTypeName || (this._spec.SourceKind === 'component_spec' ? 'Component' : 'Artifact');
    this.ResolvedVersionNumber = verEntity.VersionNumber ?? null;
    this.ResolvedArtifactVersion = verEntity;
  }

  private async ensureViewTypesMapLoaded(rv: RunView, user: typeof this.ProviderToUse.CurrentUser): Promise<void> {
    if (this.viewTypeIdByName.size > 0) {
      return;
    }
    const res = await rv.RunView<{ ID: string; Name: string }>(
      {
        EntityName: 'MJ: View Types',
        Fields: ['ID', 'Name'],
        ResultType: 'simple',
      },
      user,
    );
    if (!res.Success || !res.Results) {
      return;
    }
    for (const row of res.Results) {
      const canonical = NormalizeBuiltInViewTypeName(row.Name);
      if (row.ID && canonical) {
        this.viewTypeIdByName.set(canonical.toLowerCase(), row.ID);
        this.viewTypeNameById.set(row.ID.trim().toLowerCase(), canonical);
      }
    }
  }

  private lookupViewTypeName(viewTypeId: string | null | undefined): BuiltInViewTypeName | null {
    if (!viewTypeId) {
      return null;
    }
    return this.viewTypeNameById.get(viewTypeId.trim().toLowerCase()) ?? null;
  }

  private collectEffectiveAncestors(): Set<string> {
    const ancestors = new Set<string>();
    if (this.parentAncestors) {
      for (const id of this.parentAncestors) {
        const normalized = id.trim().toLowerCase();
        if (normalized) {
          ancestors.add(normalized);
        }
      }
    }
    if (this._ancestorArtifactIDs) {
      for (const id of this._ancestorArtifactIDs) {
        const normalized = id.trim().toLowerCase();
        if (normalized) {
          ancestors.add(normalized);
        }
      }
    }
    return ancestors;
  }

  private getIconForViewType(viewType: BuiltInViewTypeName): string {
    switch (viewType) {
      case 'Chart':
        return 'fa-solid fa-chart-column';
      case 'Pivot':
        return 'fa-solid fa-table-cells';
      case 'Kanban':
        return 'fa-solid fa-columns';
      case 'Cards':
        return 'fa-solid fa-grip';
      case 'Timeline':
        return 'fa-solid fa-timeline';
      case 'Map':
        return 'fa-solid fa-map-location-dot';
      case 'Calendar':
        return 'fa-solid fa-calendar-days';
      case 'Cluster':
        return 'fa-solid fa-circle-nodes';
      case 'TagCloud':
        return 'fa-solid fa-cloud';
      case 'Grid':
      default:
        return 'fa-solid fa-table';
    }
  }

  private formatCompactNumber(val: number): string {
    if (Math.abs(val) >= 1_000_000) {
      return `${(val / 1_000_000).toFixed(1)}M`;
    }
    if (Math.abs(val) >= 1_000) {
      return `${(val / 1_000).toFixed(1)}K`;
    }
    return Number.isInteger(val) ? val.toLocaleString() : val.toFixed(1);
  }
}
