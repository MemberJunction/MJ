import { Component, Input, Output, EventEmitter, ChangeDetectorRef, OnInit, OnDestroy, ViewEncapsulation, inject } from '@angular/core';
import { Subject } from 'rxjs';
import { debounceTime, takeUntil } from 'rxjs/operators';
import { CompositeKey, EntityInfo, IMetadataProvider, PickPreferredEntityDocument } from '@memberjunction/core';
import { MJListDetailEntity, MJListEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { UserScopedCacheKey, UUIDsEqual } from '@memberjunction/global';
import { GraphQLDataProvider, GraphQLAIClient } from '@memberjunction/graphql-dataprovider';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { IViewRenderer } from '@memberjunction/ng-entity-viewer';
import { CachedClusterLabelEntry, ClusterLabelCache } from '@memberjunction/viewing-core';
import { ClusteringService } from '../clustering.service';
import {
  ClusterConfig,
  ClusterPoint,
  ClusterInfo,
  ClusterInputVector,
  ClusterLabel,
  ClusterSelectedEvent,
  ClusterVisualizationResult,
  DefaultClusterConfig,
} from '../clustering.types';
import {
  ClusterViewConfig,
  ComputeClusterMembershipFingerprint,
  ParseClusterLabelCache,
  ToClusterViewConfig,
} from './cluster-view.types';
import { EntityDocumentAvailabilityEngine } from './entity-document-availability.engine';

/**
 * ClusterViewRendererComponent
 * ----------------------------
 * The Cluster **view type** renderer — a thin {@link IViewRenderer} adapter that lets any
 * entity with vectors be visualized as a cluster scatter directly inside `mj-entity-viewer`,
 * reusing the exact same {@link ClusteringService} + `mj-cluster-scatter` the Knowledge Hub
 * "Visualize" cluster surface uses.
 *
 * The host feeds it the standard renderer inputs (entity / records / filterText / config) via
 * `setInput`, and listens for `recordSelected` / `recordOpened`. When the entity or config
 * changes it re-runs the clustering pipeline and rebinds the scatter.
 *
 * **Why this mirrors the Knowledge Hub resource rather than the server `RunClusterAnalysis`
 * path:** the server analysis returns points keyed only by record ID (so labels render as
 * "Unknown"), produces generic "Cluster N" names, and picks an Entity Document
 * non-deterministically when none is supplied (causing flip-flop "no vectors" results). This
 * renderer instead:
 *  1. Resolves the entity's **first active Entity Document explicitly** (deterministic source).
 *  2. Fetches that document's vectors (with their JSON metadata) via {@link GraphQLAIClient.FetchEntityVectors}.
 *  3. Builds real point labels from the entity's `IsNameField` fields ({@link buildLabel}).
 *  4. Clusters in-browser via {@link ClusteringService.RunClustering} (client owns vectors + labels).
 *  5. Requests + applies **LLM cluster names** so clusters read semantically, not "Cluster 1..5".
 *
 * Inputs use the camelCase names mandated by the {@link IViewRenderer} contract (the host
 * binds them by those exact names), rather than MJ's usual PascalCase for public members.
 */
@Component({
  standalone: false,
  selector: 'mj-cluster-view-renderer',
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="cluster-view-renderer" data-testid="cluster-view-renderer">
      @if (errorMessage) {
        <div class="cluster-view-message cluster-view-error">
          <i class="fa-solid fa-triangle-exclamation"></i>
          <span>{{ errorMessage }}</span>
        </div>
      } @else if (!isLoading && points.length === 0) {
        <div class="cluster-view-message">
          <i class="fa-solid fa-diagram-project"></i>
          <span>No vectors available to cluster for this entity yet.</span>
        </div>
      } @else {
        <div class="cluster-overlay-bar" data-testid="cluster-overlay-bar">
          <button
            mjButton
            type="button"
            Size="sm"
            [Variant]="ActiveConfig.showConvexHulls ? 'primary' : 'outline'"
            data-testid="cluster-toggle-hulls"
            (click)="ToggleOverlay('showConvexHulls')">
            <i class="fa-solid fa-draw-polygon" aria-hidden="true"></i>
            <span>Hulls</span>
          </button>
          <button
            mjButton
            type="button"
            Size="sm"
            [Variant]="ActiveConfig.showOutlierCallouts ? 'primary' : 'outline'"
            data-testid="cluster-toggle-outliers"
            (click)="ToggleOverlay('showOutlierCallouts')">
            <i class="fa-solid fa-bullseye" aria-hidden="true"></i>
            <span>Outliers</span>
          </button>
          <button
            mjButton
            type="button"
            Size="sm"
            [Variant]="ActiveConfig.showSemanticLabels ? 'primary' : 'outline'"
            data-testid="cluster-toggle-labels"
            (click)="ToggleOverlay('showSemanticLabels')">
            <i class="fa-solid fa-tag" aria-hidden="true"></i>
            <span>Labels</span>
          </button>
          @if (ActiveConfig.nameClusters && Clusters.length > 0) {
            <button
              mjButton
              type="button"
              Size="sm"
              Variant="outline"
              data-testid="cluster-relabel-btn"
              [disabled]="IsNamingClusters || isLoading"
              title="Regenerate semantic cluster labels with AI"
              (click)="RegenerateLabels()">
              <i
                class="fa-solid"
                [class.fa-spinner]="IsNamingClusters"
                [class.fa-spin]="IsNamingClusters"
                [class.fa-wand-magic-sparkles]="!IsNamingClusters"
                aria-hidden="true"></i>
              <span>{{ IsNamingClusters ? 'Labeling...' : 'Relabel' }}</span>
            </button>
          }
          @if (SaveListNotice) {
            <span class="cluster-save-notice" role="status" data-testid="cluster-save-notice">{{ SaveListNotice }}</span>
          }
        </div>

        <mj-cluster-scatter
          [Points]="points"
          [Clusters]="clusters"
          [ColorBy]="activeConfig.colorBy"
          [ShowConvexHulls]="ActiveConfig.showConvexHulls"
          [ShowOutlierCallouts]="ActiveConfig.showOutlierCallouts"
          [ShowSemanticLabels]="ActiveConfig.showSemanticLabels"
          [EntityName]="entity?.Name ?? null"
          [FieldPriority]="fieldPriority"
          [FieldDisplayNames]="fieldDisplayNames"
          [HideTableToggle]="true"
          [IsLoading]="isLoading"
          (PointClicked)="onPointClicked($event)"
          (OpenRecordRequested)="onOpenRecordRequested($event)"
          (ClusterSelected)="OnClusterSelected($event)"
          (LabelEdited)="OnLabelEdited($event)"
        >
        </mj-cluster-scatter>

        @if (SelectedCluster) {
          <div class="cluster-drilldown-panel" data-testid="cluster-drilldown-panel">
            <div class="cluster-drilldown-header">
              <div class="cluster-drilldown-title">
                <span class="cluster-drilldown-dot" [style.background]="SelectedCluster.Color"></span>
                <strong>{{ SelectedCluster.Label }}</strong>
                <span class="cluster-drilldown-count">({{ SelectedClusterMembers.length }} records)</span>
              </div>
              <div class="cluster-drilldown-actions">
                <button
                  mjButton
                  type="button"
                  Size="sm"
                  Variant="primary"
                  data-testid="cluster-save-as-list-btn"
                  [disabled]="IsSavingClusterList || SelectedClusterMembers.length === 0"
                  (click)="SaveActiveClusterAsList()">
                  <i class="fa-solid fa-list-check" aria-hidden="true"></i>
                  <span>{{ IsSavingClusterList ? 'Saving...' : 'Save Cluster as List' }}</span>
                </button>
                <button
                  mjButton
                  type="button"
                  Size="sm"
                  Variant="icon"
                  AriaLabel="Close cluster drill-down"
                  (click)="CloseClusterDrilldown()">
                  <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                </button>
              </div>
            </div>
            <div class="cluster-drilldown-list">
              @for (member of SelectedClusterMembers; track member.VectorKey) {
                <button
                  type="button"
                  class="cluster-drilldown-row"
                  data-testid="cluster-drilldown-member"
                  (click)="OnPointClicked(member)"
                  (dblclick)="OnOpenRecordRequested(member)">
                  <span class="cluster-drilldown-row-label">{{ member.Label }}</span>
                  <i class="fa-solid fa-arrow-up-right-from-square cluster-drilldown-row-icon" aria-hidden="true"></i>
                </button>
              }
            </div>
          </div>
        }
      }
    </div>
  `,
  styles: [
    `
      .cluster-view-renderer {
        height: 100%;
        width: 100%;
        display: flex;
        flex-direction: column;
      }
      .cluster-view-renderer mj-cluster-scatter {
        flex: 1 1 auto;
        min-height: 0;
      }
      .cluster-view-message {
        flex: 1 1 auto;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 12px;
        color: var(--mj-text-muted);
        padding: 32px;
        text-align: center;
      }
      .cluster-view-message i {
        font-size: 32px;
        opacity: 0.6;
      }
      .cluster-view-error {
        color: var(--mj-status-error-text);
      }
      .cluster-overlay-bar {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
        padding: 6px 12px;
        background: var(--mj-bg-surface-card);
        border-bottom: 1px solid var(--mj-border-default);
        flex-shrink: 0;
      }
      .cluster-save-notice {
        margin-left: auto;
        font-size: 12px;
        font-weight: 500;
        color: var(--mj-status-success-text);
        background: var(--mj-status-success-bg);
        border: 1px solid var(--mj-status-success-border);
        border-radius: 999px;
        padding: 2px 10px;
      }
      .cluster-drilldown-panel {
        flex: 0 0 210px;
        display: flex;
        flex-direction: column;
        border-top: 2px solid var(--mj-brand-primary);
        background: var(--mj-bg-surface);
        min-height: 0;
      }
      .cluster-drilldown-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 6px 12px;
        background: var(--mj-bg-surface-card);
        border-bottom: 1px solid var(--mj-border-default);
      }
      .cluster-drilldown-title,
      .cluster-drilldown-actions {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        font-size: 13px;
        color: var(--mj-text-primary);
      }
      .cluster-drilldown-dot {
        width: 10px;
        height: 10px;
        border-radius: 50%;
      }
      .cluster-drilldown-count {
        font-size: 12px;
        color: var(--mj-text-muted);
      }
      .cluster-drilldown-list {
        flex: 1 1 auto;
        overflow-y: auto;
        padding: 6px 12px;
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
        gap: 6px;
      }
      .cluster-drilldown-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 6px 10px;
        border-radius: 6px;
        border: 1px solid var(--mj-border-subtle);
        background: var(--mj-bg-surface-card);
        color: var(--mj-text-primary);
        font-size: 12px;
        text-align: left;
        cursor: pointer;
      }
      .cluster-drilldown-row:hover {
        border-color: var(--mj-brand-primary);
        background: var(--mj-bg-surface-hover);
      }
      .cluster-drilldown-row-label {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .cluster-drilldown-row-icon {
        font-size: 10px;
        color: var(--mj-text-muted);
      }
    `,
  ],
})
export class ClusterViewRendererComponent extends BaseAngularComponent implements IViewRenderer<Record<string, unknown>>, OnInit, OnDestroy {
  // ---- IViewRenderer inputs (camelCase per the host contract) ----

  private _entity: EntityInfo | null = null;
  @Input()
  set entity(value: EntityInfo | null) {
    const idChanged = !UUIDsEqual(value?.ID, this._entity?.ID);
    const refChanged = value !== this._entity;
    this._entity = value;
    if (this.entityHasFieldLevelSecurity(value)) {
      this._config = this.stripCachedLabelsIfFls(this._config, value);
      if (this.ActiveConfig.cachedLabels !== undefined) {
        const { cachedLabels: _removed, ...rest } = this.ActiveConfig;
        this.ActiveConfig = rest;
      }
    }
    if (refChanged) {
      // Invalidate any in-flight clustering/naming run and synchronously clear prior
      // entity/policy render & selection state so stale labels or drill-downs cannot
      // linger or be persisted during the 50ms recluster debounce.
      this.runToken++;
      this.isLoading = false;
      this.errorMessage = null;
      this.SelectedCluster = null;
      this.SelectedClusterMembers = [];
      this.Clusters = [];
      this.Points = [];
      this.lastFingerprint = null;
      this.lastClusterResult = null;
      this.lastEntityDocumentId = '';
      this.IsNamingClusters = false;
      this.userEditedLabelsByClusterId.clear();
      this.cdr.markForCheck();
      if (idChanged || value !== null) {
        this.scheduleRecluster();
      }
    }
  }
  get entity(): EntityInfo | null {
    return this._entity;
  }

  /** The view's records — used to map a clicked point back to its record object. */
  @Input() records: Record<string, unknown>[] = [];

  @Input() selectedRecordId: string | null = null;

  @Input() filterText: string | null = null;

  private _config: Record<string, unknown> = {};
  @Input()
  set config(value: Record<string, unknown>) {
    const prev = this.ActiveConfig;
    const sanitizedRaw = this.stripCachedLabelsIfFls(value ?? {}, this._entity);
    const next = ToClusterViewConfig(sanitizedRaw);
    // Only re-cluster when clustering-affecting inputs actually changed. Updating cachedLabels,
    // overlay toggles, or colorBy must NOT trigger a re-cluster loop or recompute UMAP/K-Means.
    const clusteringChanged = this.hasClusteringInputsChanged(prev, next);
    this._config = sanitizedRaw;
    this.ActiveConfig = next;
    if (clusteringChanged) {
      this.scheduleRecluster();
      return;
    }
    if (
      next.cachedLabels &&
      this.lastFingerprint &&
      next.cachedLabels.fingerprint === this.lastFingerprint &&
      this.Clusters.length > 0 &&
      !this.entityHasFieldLevelSecurity(this._entity)
    ) {
      const cached = this.extractCompleteLabelsFromCache(next.cachedLabels, this.Clusters);
      if (cached) {
        this.applyLabelsToClusters(cached);
        this.cdr.detectChanges();
        return;
      }
    }
    if (!prev.nameClusters && next.nameClusters && this.lastClusterResult && this._entity && !this.isLoading) {
      void this.resolveOrFetchClusterLabels(
        this.runToken,
        this._entity,
        this.lastClusterResult,
        this.lastEntityDocumentId,
        false
      );
    }
  }
  get config(): Record<string, unknown> {
    return this._config;
  }

  // ---- IViewRenderer outputs ----

  /** Emits the matched loaded record or a minimal canonical PK object `{ [pkField]: value }` for off-page records. */
  @Output() recordSelected = new EventEmitter<unknown>();
  /** Emits the matched loaded record or a minimal canonical PK object `{ [pkField]: value }` for off-page records. */
  @Output() recordOpened = new EventEmitter<unknown>();
  @Output() configChanged = new EventEmitter<Record<string, unknown>>();

  // ---- Render state ----

  /** The current parsed config (defaults applied). */
  public ActiveConfig: ClusterViewConfig = ToClusterViewConfig({});

  /** @deprecated Use {@link ActiveConfig}. */
  public get activeConfig(): ClusterViewConfig {
    return this.ActiveConfig;
  }
  /** @deprecated Use {@link ActiveConfig}. */
  public set activeConfig(value: ClusterViewConfig) {
    this.ActiveConfig = value;
  }
  public Points: ClusterPoint[] = [];

  /** @deprecated Use {@link Points}. */
  public get points(): ClusterPoint[] {
    return this.Points;
  }
  /** @deprecated Use {@link Points}. */
  public set points(value: ClusterPoint[]) {
    this.Points = value;
  }
  public Clusters: ClusterInfo[] = [];

  /** @deprecated Use {@link Clusters}. */
  public get clusters(): ClusterInfo[] {
    return this.Clusters;
  }
  /** @deprecated Use {@link Clusters}. */
  public set clusters(value: ClusterInfo[]) {
    this.Clusters = value;
  }
  /** Ordered field keys for prioritized display in the scatter tooltip / detail panel. */
  public FieldPriority: string[] = [];

  /** @deprecated Use {@link FieldPriority}. */
  public get fieldPriority(): string[] {
    return this.FieldPriority;
  }
  /** @deprecated Use {@link FieldPriority}. */
  public set fieldPriority(value: string[]) {
    this.FieldPriority = value;
  }
  /** Map of field names → human-readable display names for the scatter tooltip / detail panel. */
  public FieldDisplayNames: Record<string, string> = {};

  /** @deprecated Use {@link FieldDisplayNames}. */
  public get fieldDisplayNames(): Record<string, string> {
    return this.FieldDisplayNames;
  }
  /** @deprecated Use {@link FieldDisplayNames}. */
  public set fieldDisplayNames(value: Record<string, string>) {
    this.FieldDisplayNames = value;
  }
  public isLoading = false;
  public IsNamingClusters = false;
  public errorMessage: string | null = null;
  public SelectedCluster: ClusterSelectedEvent | null = null;
  public SelectedClusterMembers: ClusterPoint[] = [];
  public IsSavingClusterList = false;
  public SaveListNotice: string | null = null;

  private lastClusterResult: ClusterVisualizationResult | null = null;
  private lastEntityDocumentId = '';
  private lastFingerprint: string | null = null;
  private isDestroyed = false;
  private userEditedLabelsByClusterId = new Map<number, string>();

  private recluster$ = new Subject<void>();
  private destroy$ = new Subject<void>();
  private clusteringService = inject(ClusteringService);

  /**
   * Monotonically increasing token captured at the start of each run. Because runs are async
   * and overlapping (entity/config can change mid-flight), each run compares the token it
   * captured against the latest before applying results — a stale run silently bails so it
   * cannot clobber a newer one.
   */
  private runToken = 0;

  constructor(private cdr: ChangeDetectorRef) {
    super();
  }

  ngOnInit(): void {
    // Debounce so the entity + config inputs that arrive together on mount cause one run.
    this.recluster$.pipe(debounceTime(50), takeUntil(this.destroy$)).subscribe(() => void this.runClustering());
    // Kick an initial run AFTER the subscription exists. The component is dynamic-mounted, so the
    // host sets `entity`/`config` via setInput BEFORE ngOnInit runs — those setters fire
    // scheduleRecluster() into recluster$ while there is no subscriber yet, so the initial emission
    // is dropped (a plain Subject doesn't replay). Without this, the very first Cluster open after
    // app load renders nothing. runClustering() no-ops gracefully if no entity is set yet.
    this.scheduleRecluster();
  }

  ngOnDestroy(): void {
    this.isDestroyed = true;
    this.runToken++;
    this.destroy$.next();
    this.destroy$.complete();
  }

  private scheduleRecluster(): void {
    this.recluster$.next();
  }

  /**
   * Run the clustering pipeline for the current entity + config and rebind the scatter.
   *
   * Mirrors the Knowledge Hub "Visualize" flow: resolve a deterministic Entity Document →
   * fetch its vectors with metadata → build real labels → cluster client-side → request LLM
   * cluster names. Guarded by {@link runToken} so an overlapping/stale run never clobbers a
   * newer one.
   */
  private async runClustering(): Promise<void> {
    const token = ++this.runToken;
    const entity = this._entity;
    if (!entity) {
      this.Points = [];
      this.Clusters = [];
      this.cdr.detectChanges();
      return;
    }

    this.isLoading = true;
    this.errorMessage = null;
    this.cdr.detectChanges();

    try {
      const gqlProvider = this.resolveGraphQLProvider();
      if (!gqlProvider) {
        this.applyError(token, 'Clustering requires a GraphQL data provider, which is not available here.');
        return;
      }

      const docID = await this.resolveEntityDocumentID(entity);
      if (this.isStale(token)) {
        return;
      }
      if (!docID) {
        // No active Entity Document for this entity → nothing to cluster (empty state).
        this.applyResult(token, [], []);
        return;
      }

      const vectors = await this.fetchVectors(gqlProvider, entity, docID);
      if (this.isStale(token)) {
        return;
      }
      if (vectors.length === 0) {
        this.applyResult(token, [], []);
        return;
      }

      const cfg = this.buildClusterConfig(entity, docID);
      const result = await this.clusteringService.RunClustering(vectors, cfg);
      if (this.isStale(token) || !this._entity || this._entity !== entity) {
        return;
      }

      this.FieldPriority = this.computeFieldPriority(this._entity);
      const fingerprint = ComputeClusterMembershipFingerprint(
        this.ActiveConfig.algorithm,
        this.ActiveConfig.k,
        docID,
        result.Points
      );
      this.lastClusterResult = result;
      this.lastEntityDocumentId = docID;
      this.lastFingerprint = fingerprint;
      this.userEditedLabelsByClusterId.clear();

      if (this.ActiveConfig.nameClusters) {
        const cached = this.findCachedLabels(this._entity, fingerprint, result.Clusters);
        if (cached) {
          const labeledClusters = this.buildLabeledClusters(result.Clusters, cached);
          this.applyResult(token, result.Points, labeledClusters);
          return;
        }
      }

      this.applyResult(token, result.Points, result.Clusters);

      // Fire LLM cluster naming in the background (non-blocking) when enabled and both caches missed.
      if (this.ActiveConfig.nameClusters) {
        void this.fetchAndPersistClusterLabelsFromLLM(gqlProvider, token, this._entity, result, fingerprint);
      }
    } catch (err) {
      this.applyError(token, err instanceof Error ? err.message : String(err));
    }
  }

  /** True when the component was destroyed or a newer run has started since `token` was captured. */
  private isStale(token: number): boolean {
    return this.isDestroyed || token !== this.runToken;
  }

  /** Apply a successful clustering result to the view (no-op if the run is stale). */
  private applyResult(token: number, points: ClusterPoint[], clusters: ClusterInfo[]): void {
    if (this.isStale(token)) {
      return;
    }
    this.Points = points;
    this.Clusters = clusters;
    this.isLoading = false;
    this.cdr.detectChanges();
  }

  /** Apply an error state to the view (no-op if the run is stale). */
  private applyError(token: number, message: string): void {
    if (this.isStale(token)) {
      return;
    }
    this.errorMessage = message;
    this.Points = [];
    this.Clusters = [];
    this.isLoading = false;
    this.cdr.detectChanges();
  }

  /**
   * Resolve the {@link GraphQLDataProvider} backing this component's metadata provider, or
   * `null` when the active provider is not a GraphQL transport (e.g. non-browser).
   */
  private resolveGraphQLProvider(): GraphQLDataProvider | null {
    const p: IMetadataProvider = this.ProviderToUse;
    return p instanceof GraphQLDataProvider ? p : null;
  }

  /**
   * Resolve the entity's preferred active Entity Document ID **explicitly** (deterministic),
   * loading the availability engine cache if needed. Returns `null` when the entity has no
   * active document.
   */
  private async resolveEntityDocumentID(entity: EntityInfo): Promise<string | null> {
    const engine = EntityDocumentAvailabilityEngine.Instance;
    const p = this.ProviderToUse;
    await engine.Config(false, p.CurrentUser, p);
    const docs = engine.GetActiveEntityDocumentsForEntity(entity);
    return PickPreferredEntityDocument(docs)?.ID ?? null;
  }

  /**
   * Fetch the entity document's vectors (with metadata) and build {@link ClusterInputVector}s,
   * deriving each point's display label from the entity's name fields.
   */
  private async fetchVectors(gqlProvider: GraphQLDataProvider, entity: EntityInfo, docID: string): Promise<ClusterInputVector[]> {
    const aiClient = new GraphQLAIClient(gqlProvider);
    const result = await aiClient.FetchEntityVectors({
      entityDocumentID: docID,
      maxRecords: this.ActiveConfig.maxRecords,
      filter: this.filterText?.trim() ? this.filterText.trim() : undefined,
    });

    if (!result.Success || result.Results.length === 0) {
      return [];
    }

    const vectors: ClusterInputVector[] = [];
    for (const item of result.Results) {
      if (!item.Values || item.Values.length === 0) {
        continue;
      }
      const metadata = this.parseVectorMetadata(item.Metadata);
      vectors.push({
        Key: item.ID,
        Label: this.buildLabel(entity, metadata),
        Vector: item.Values,
        Metadata: metadata,
      });
    }
    return vectors;
  }

  /** Parse the JSON metadata string stored alongside a vector into a flat string map. */
  private parseVectorMetadata(metadataJson: string): Record<string, string> {
    try {
      return JSON.parse(metadataJson) as Record<string, string>;
    } catch {
      return {};
    }
  }

  /**
   * Build a human-readable label for a point from the entity's name-field metadata. Combines
   * all `IsNameField` fields in Sequence order (e.g. "Sarah Chen" from FirstName + LastName),
   * then falls back to the single NameField, then to common heuristic keys, then to the record
   * ID — so points show real names instead of "Unknown".
   */
  private buildLabel(entity: EntityInfo, metadata: Record<string, string>): string {
    const denied = this.getDeniedReadFieldSet(entity);
    const nameFields = entity.Fields
      .filter((f) => f.IsNameField && !denied.has(f.Name.trim().toLowerCase()))
      .sort((a, b) => (a.Sequence ?? 9999) - (b.Sequence ?? 9999));
    if (nameFields.length > 0) {
      const parts = nameFields.map((f) => metadata[f.Name]).filter((v) => v != null && v.trim() !== '');
      if (parts.length > 0) {
        return parts.join(' ');
      }
    }
    if (entity.NameField && !denied.has(entity.NameField.Name.trim().toLowerCase()) && metadata[entity.NameField.Name]) {
      return metadata[entity.NameField.Name];
    }
    for (const candidate of ['Name', 'Title', 'Description']) {
      if (!denied.has(candidate.toLowerCase()) && metadata[candidate]) {
        return candidate === 'Description' ? metadata[candidate].substring(0, 60) : metadata[candidate];
      }
    }
    return metadata['RecordID'] || 'Unknown';
  }

  /**
   * Compute the prioritized field order + display names for the scatter tooltip / detail panel.
   * Orders: name fields first, then default-in-view fields, then the rest by Sequence; skips
   * internal/virtual/primary-key fields. Also populates {@link fieldDisplayNames}.
   */
  private computeFieldPriority(entity: EntityInfo): string[] {
    const internalKeys = new Set(['ID', 'Entity', 'EntityIcon', 'RecordID', 'TemplateID', '__mj_UpdatedAt', '__mj_CreatedAt']);

    const displayNames: Record<string, string> = {};
    for (const f of entity.Fields) {
      displayNames[f.Name] = f.DisplayNameOrName;
    }
    this.FieldDisplayNames = displayNames;

    return entity.Fields.filter((f) => !internalKeys.has(f.Name) && !f.IsVirtual && !f.IsPrimaryKey)
      .sort((a, b) => {
        if (a.IsNameField !== b.IsNameField) return a.IsNameField ? -1 : 1;
        if (a.DefaultInView !== b.DefaultInView) return a.DefaultInView ? -1 : 1;
        return (a.Sequence ?? 9999) - (b.Sequence ?? 9999);
      })
      .map((f) => f.Name);
  }

  /** Build the engine {@link ClusterConfig} from the entity + the view-type config. */
  private buildClusterConfig(entity: EntityInfo, docID: string): ClusterConfig {
    const c = this.ActiveConfig;
    return {
      ...DefaultClusterConfig(),
      EntityName: entity.Name,
      EntityDocumentID: docID,
      ColorBy: c.colorBy,
      Dimensions: c.dimensions,
      Algorithm: c.algorithm,
      K: c.k,
      MaxRecords: c.maxRecords,
      Filter: this.filterText?.trim() ?? '',
    };
  }

  // ================================================================
  // LLM cluster naming + 2-tier label cache
  // ================================================================

  /** True only when inputs that alter clustering output changed (not overlays or cachedLabels). */
  private hasClusteringInputsChanged(prev: ClusterViewConfig, next: ClusterViewConfig): boolean {
    return (
      prev.algorithm !== next.algorithm ||
      prev.k !== next.k ||
      prev.dimensions !== next.dimensions ||
      prev.maxRecords !== next.maxRecords
    );
  }

  /**
   * Manually regenerates semantic cluster labels via LLM, bypassing both Tier-1 (view config)
   * and Tier-2 (`UserInfoEngine`) caches, and persists the refreshed labels.
   */
  public async RegenerateLabels(): Promise<void> {
    if (this.isDestroyed || !this.lastClusterResult || !this._entity || this.isLoading || this.IsNamingClusters) {
      return;
    }
    this.userEditedLabelsByClusterId.clear();
    await this.resolveOrFetchClusterLabels(
      this.runToken,
      this._entity,
      this.lastClusterResult,
      this.lastEntityDocumentId,
      true
    );
  }

  /**
   * Handles inline legend edits emitted by `<mj-cluster-scatter>`, updating cluster labels
   * immutably (so hull badges & drill-down stay synced) and persisting `isUserEdited: true`.
   */
  public OnLabelEdited(event: { ClusterId: number; OldLabel: string; NewLabel: string }): void {
    const trimmed = event.NewLabel.trim();
    if (!trimmed || this.isDestroyed || !this.lastFingerprint || this.Clusters.length === 0) {
      return;
    }
    this.userEditedLabelsByClusterId.set(event.ClusterId, trimmed);
    this.applyLabelsToClusters([{ ClusterId: event.ClusterId, Label: trimmed, IsUserEdited: true }]);
    if (this._entity) {
      const fingerprint = this.lastFingerprint;
      const priorUserEdited = new Set<number>(
        (this.ActiveConfig.cachedLabels?.labels ?? [])
          .filter((l) => l.isUserEdited)
          .map((l) => l.clusterId)
      );
      for (const editedId of this.userEditedLabelsByClusterId.keys()) {
        priorUserEdited.add(editedId);
      }
      const entries: CachedClusterLabelEntry[] = this.Clusters.map((c) => ({
        clusterId: c.Id,
        label: c.Label,
        isUserEdited: priorUserEdited.has(c.Id),
      }));
      this.persistCachedLabels(this._entity, {
        fingerprint,
        updatedAt: new Date().toISOString(),
        labels: entries,
      });
    }
    this.cdr.detectChanges();
  }

  /**
   * True when field-level security or a hidden declared column applies to `entity`
   * (or the current user has denied read fields).
   */
  private entityHasFieldLevelSecurity(entity: EntityInfo | null | undefined): boolean {
    if (!entity) {
      return false;
    }
    if (entity.EffectiveReadFieldSecurityApplies === true) {
      return true;
    }
    return this.getDeniedReadFieldSet(entity).size > 0;
  }

  /** Normalized lowercase set of read-denied field names (hidden declared columns included) for the active provider user. */
  private getDeniedReadFieldSet(entity: EntityInfo | null | undefined): ReadonlySet<string> {
    if (!entity) {
      return new Set<string>();
    }
    const user = this.ProviderToUse?.CurrentUser;
    if (!user || typeof entity.GetEffectiveDeniedReadFields !== 'function') {
      return new Set<string>();
    }
    return new Set(
      Array.from(entity.GetEffectiveDeniedReadFields(user)).map((fieldName) => fieldName.trim().toLowerCase())
    );
  }

  /** Deterministic FNV-1a 64-bit hex hash of the user's sorted denied-read field names for FLS cache isolation. */
  private computeFlsPolicyHash(deniedFields: ReadonlySet<string>): string {
    const sorted = Array.from(deniedFields).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join('|');
    let hash = 0xcbf29ce484222325n;
    const prime = 0x100000001b3n;
    const mask = 0xffffffffffffffffn;
    for (let i = 0; i < sorted.length; i++) {
      hash ^= BigInt(sorted.charCodeAt(i) & 0xff);
      hash = (hash * prime) & mask;
    }
    return hash.toString(16).padStart(16, '0');
  }

  /** Resolves cached labels (Tier 1 → Tier 2) unless forced, otherwise invokes LLM naming once. */
  private async resolveOrFetchClusterLabels(
    token: number,
    entity: EntityInfo,
    result: ClusterVisualizationResult,
    docID: string,
    forceRefresh: boolean
  ): Promise<void> {
    const fingerprint = ComputeClusterMembershipFingerprint(
      this.ActiveConfig.algorithm,
      this.ActiveConfig.k,
      docID,
      result.Points
    );
    this.lastFingerprint = fingerprint;

    if (!forceRefresh) {
      const cached = this.findCachedLabels(entity, fingerprint, result.Clusters);
      if (cached) {
        this.applyLabelsToClusters(cached);
        this.cdr.detectChanges();
        return;
      }
    }

    const gqlProvider = this.resolveGraphQLProvider();
    if (!gqlProvider) {
      return;
    }
    await this.fetchAndPersistClusterLabelsFromLLM(gqlProvider, token, entity, result, fingerprint);
  }

  /**
   * Checks Tier-1 (`ActiveConfig.cachedLabels` — skipped fail-closed when FLS applies) then
   * Tier-2 (`UserInfoEngine`, user+FLS-policy scoped when FLS applies) for a complete label set.
   */
  private findCachedLabels(
    entity: EntityInfo,
    fingerprint: string,
    clusters: readonly ClusterInfo[]
  ): ClusterLabel[] | null {
    const flsApplies = this.entityHasFieldLevelSecurity(entity);

    // Tier 1: Shared View JSON (ONLY permitted when entity has no field-level security!)
    if (!flsApplies) {
      const configCache = this.ActiveConfig.cachedLabels;
      if (configCache && configCache.fingerprint === fingerprint) {
        const fromConfig = this.extractCompleteLabelsFromCache(configCache, clusters);
        if (fromConfig) {
          return fromConfig;
        }
      }
    }

    // Tier 2: Per-user persisted UserInfoEngine setting (user + FLS policy scoped when FLS applies)
    const userCache = this.readUserLabelCache(entity, fingerprint);
    if (userCache && userCache.fingerprint === fingerprint) {
      const fromUser = this.extractCompleteLabelsFromCache(userCache, clusters);
      if (fromUser) {
        return fromUser;
      }
    }

    return null;
  }

  /** Returns labels only when every non-empty cluster in `clusters` is present in `cache`. */
  private extractCompleteLabelsFromCache(
    cache: ClusterLabelCache,
    clusters: readonly ClusterInfo[]
  ): ClusterLabel[] | null {
    const nonEmptyClusters = clusters.filter((c) => c.MemberCount > 0);
    if (nonEmptyClusters.length === 0) {
      return null;
    }
    const entryById = new Map<number, CachedClusterLabelEntry>();
    for (const entry of cache.labels) {
      if (entry.label.trim().length > 0) {
        entryById.set(entry.clusterId, entry);
      }
    }
    for (const cluster of nonEmptyClusters) {
      if (!entryById.has(cluster.Id)) {
        return null;
      }
    }
    return nonEmptyClusters.map((cluster) => {
      const entry = entryById.get(cluster.Id)!;
      return {
        ClusterId: entry.clusterId,
        Label: entry.label.trim(),
        IsUserEdited: entry.isUserEdited === true,
      };
    });
  }

  private buildUserLabelCacheKey(entity: EntityInfo, fingerprint: string): string | null {
    return this.buildUserLabelCacheKeyFromSecurity(entity, fingerprint, this.captureFlsSecurityContext(entity));
  }

  private buildUserLabelCacheKeyFromSecurity(
    entity: EntityInfo,
    fingerprint: string,
    security: { flsApplies: boolean; userId: string | null; flsPolicyHash: string }
  ): string | null {
    const normalizedEntityId = entity.ID.trim().toLowerCase();
    if (!security.flsApplies) {
      return `mj.cluster.labels.${normalizedEntityId}.${fingerprint}`;
    }
    // Fail-closed for FLS entities: require an authenticated user ID and include the exact captured FLS policy hash
    return UserScopedCacheKey(security.userId, 'mj.cluster.labels', normalizedEntityId, fingerprint, security.flsPolicyHash);
  }

  private readUserLabelCache(entity: EntityInfo, fingerprint: string): ClusterLabelCache | null {
    try {
      const cacheKey = this.buildUserLabelCacheKey(entity, fingerprint);
      if (!cacheKey) {
        return null;
      }
      const raw = UserInfoEngine.Instance.GetSetting(cacheKey);
      if (!raw) {
        return null;
      }
      const parsed: unknown = JSON.parse(raw);
      return ParseClusterLabelCache(parsed) ?? null;
    } catch {
      return null;
    }
  }

  private writeUserLabelCache(
    entity: EntityInfo,
    cache: ClusterLabelCache,
    security: { flsApplies: boolean; userId: string | null; flsPolicyHash: string }
  ): void {
    try {
      const cacheKey = this.buildUserLabelCacheKeyFromSecurity(entity, cache.fingerprint, security);
      if (!cacheKey) {
        return;
      }
      UserInfoEngine.Instance.SetSettingDebounced(cacheKey, JSON.stringify(cache));
    } catch {
      // Best-effort: UserInfoEngine may not be initialized in isolated test environments.
    }
  }

  private persistCachedLabels(
    entity: EntityInfo,
    cache: ClusterLabelCache,
    expectedSecurity?: { flsApplies: boolean; userId: string | null; flsPolicyHash: string }
  ): void {
    if (this.isDestroyed || !this._entity || this._entity !== entity) {
      return;
    }
    const currentSecurity = this.captureFlsSecurityContext(this._entity);
    if (expectedSecurity && !this.isSameFlsSecurityContext(currentSecurity, expectedSecurity)) {
      return;
    }
    const effectiveSecurity = expectedSecurity ?? currentSecurity;
    this.writeUserLabelCache(entity, cache, effectiveSecurity);
    // Never write labels into shared UserView config on FLS-protected entities!
    if (effectiveSecurity.flsApplies) {
      return;
    }
    this.ActiveConfig = { ...this.ActiveConfig, cachedLabels: cache };
    this._config = { ...this._config, cachedLabels: cache };
    this.configChanged.emit(this._config);
  }

  /**
   * Fetches semantic labels from the "Cluster Naming" AI prompt, applies them immutably while
   * preserving any manual inline edits made while the prompt was in flight, and persists them
   * (user-scoped only when FLS applies; never emitting or writing after destroy/stale token).
   */
  private async fetchAndPersistClusterLabelsFromLLM(
    gqlProvider: GraphQLDataProvider,
    token: number,
    entity: EntityInfo,
    result: ClusterVisualizationResult,
    fingerprint: string
  ): Promise<void> {
    this.IsNamingClusters = true;
    this.cdr.detectChanges();
    try {
      const response = await this.requestClusterLabelsFromLLM(gqlProvider, token, entity, result);
      if (this.isStale(token) || !response || response.labels.length === 0) {
        return;
      }
      if (!this._entity || this._entity !== entity) {
        return;
      }
      const postApplySecurity = this.captureFlsSecurityContext(this._entity);
      if (!this.isSameFlsSecurityContext(postApplySecurity, response.dispatchSecurity)) {
        return;
      }
      // Preserve any inline manual edits performed while the LLM call was in flight
      const mergedById = new Map<number, ClusterLabel>();
      for (const label of response.labels) {
        mergedById.set(label.ClusterId, label);
      }
      for (const [editedId, editedText] of this.userEditedLabelsByClusterId.entries()) {
        mergedById.set(editedId, {
          ClusterId: editedId,
          Label: editedText,
          IsUserEdited: true,
        });
      }
      const mergedLabels = Array.from(mergedById.values());

      this.applyLabelsToClusters(mergedLabels);
      const cache: ClusterLabelCache = {
        fingerprint,
        updatedAt: new Date().toISOString(),
        labels: mergedLabels.map((l) => ({
          clusterId: l.ClusterId,
          label: l.Label,
          isUserEdited: l.IsUserEdited,
        })),
      };
      this.persistCachedLabels(entity, cache, response.dispatchSecurity);
      this.cdr.detectChanges();
    } finally {
      if (!this.isStale(token)) {
        this.IsNamingClusters = false;
        this.cdr.detectChanges();
      }
    }
  }

  /** Strips `cachedLabels` from outgoing/incoming view config maps on FLS-protected entities. */
  private stripCachedLabelsIfFls(
    raw: Record<string, unknown>,
    entity: EntityInfo | null = this._entity
  ): Record<string, unknown> {
    if (!this.entityHasFieldLevelSecurity(entity) || !('cachedLabels' in raw)) {
      return raw;
    }
    const sanitized = { ...raw };
    delete sanitized['cachedLabels'];
    return sanitized;
  }

  /** Captures the active user + FLS policy context to detect mid-flight permission changes across awaits. */
  private captureFlsSecurityContext(entity: EntityInfo): {
    flsApplies: boolean;
    userId: string | null;
    flsPolicyHash: string;
  } {
    const flsApplies = this.entityHasFieldLevelSecurity(entity);
    const rawId = this.ProviderToUse?.CurrentUser?.ID;
    const userId = typeof rawId === 'string' && rawId.trim().length > 0 ? rawId.trim().toLowerCase() : null;
    const flsPolicyHash = this.computeFlsPolicyHash(this.getDeniedReadFieldSet(entity));
    return { flsApplies, userId, flsPolicyHash };
  }

  private isSameFlsSecurityContext(
    a: { flsApplies: boolean; userId: string | null; flsPolicyHash: string },
    b: { flsApplies: boolean; userId: string | null; flsPolicyHash: string }
  ): boolean {
    return a.flsApplies === b.flsApplies && a.userId === b.userId && a.flsPolicyHash === b.flsPolicyHash;
  }

  /**
   * Sends FLS-scrubbed sample records per cluster to the "Cluster Naming" AI prompt and returns
   * the parsed labels along with the captured dispatch FLS security context. Revalidates FLS
   * context against live `this._entity` after `EnsureLoaded()` and again after `RunAIPrompt()`
   * so any entity replacement or permission revocation mid-flight aborts fail-closed.
   */
  private async requestClusterLabelsFromLLM(
    gqlProvider: GraphQLDataProvider,
    token: number,
    entity: EntityInfo,
    result: ClusterVisualizationResult
  ): Promise<{ labels: ClusterLabel[]; dispatchSecurity: { flsApplies: boolean; userId: string | null; flsPolicyHash: string } } | null> {
    try {
      // AIEngineBase is deferred at startup; load BEFORE reading FLS-scrubbed prompt data so
      // permissions revoked during EnsureLoaded() are reflected in the outbound prompt.
      await AIEngineBase.Instance.EnsureLoaded();
      if (this.isStale(token) || !this._entity || this._entity !== entity) {
        return null;
      }
      const promptEntity = AIEngineBase.Instance.Prompts.find((p) => p.Name === 'Cluster Naming');
      if (!promptEntity) {
        console.warn('[ClusterViewRenderer] "Cluster Naming" prompt not found — run metadata sync');
        return null;
      }

      const clusterData = this.buildClusterDataForPrompt(result, this._entity);
      if (!clusterData) {
        return null;
      }

      // Capture security snapshot immediately before dispatching the LLM request
      const dispatchSecurity = this.captureFlsSecurityContext(this._entity);

      const aiClient = new GraphQLAIClient(gqlProvider);
      const promptResult = await aiClient.RunAIPrompt({
        promptId: promptEntity.ID,
        data: { clusterData },
      });

      if (this.isStale(token) || !this._entity || this._entity !== entity || !promptResult.success || !promptResult.parsedResult) {
        return null;
      }

      // Revalidate FLS context against live `this._entity` after RunAIPrompt resolves
      const postSecurity = this.captureFlsSecurityContext(this._entity);
      if (!this.isSameFlsSecurityContext(postSecurity, dispatchSecurity)) {
        return null;
      }

      const rawLabels = promptResult.parsedResult as Array<{ clusterId: number; label: string }>;
      if (!Array.isArray(rawLabels)) {
        return null;
      }
      const labels = rawLabels
        .filter((l) => typeof l?.clusterId === 'number' && typeof l?.label === 'string' && l.label.trim().length > 0)
        .map((l) => ({
          ClusterId: l.clusterId,
          Label: l.label.trim(),
          IsUserEdited: false,
        }));
      return { labels, dispatchSecurity };
    } catch (error) {
      console.warn('[ClusterViewRenderer] LLM cluster naming failed:', error);
      return null;
    }
  }

  /** Build a text block describing FLS-scrubbed sample records per cluster for the LLM naming prompt. */
  private buildClusterDataForPrompt(result: ClusterVisualizationResult, entity: EntityInfo): string | null {
    if (!result.Clusters || result.Clusters.length === 0) {
      return null;
    }

    const deniedFields = this.getDeniedReadFieldSet(entity);
    const flsApplies = this.entityHasFieldLevelSecurity(entity);
    const allowedSampleFields = ['Name', 'Title', 'Description', 'Entity', 'Status', 'Type'].filter(
      (f) => !deniedFields.has(f.toLowerCase())
    );
    const suppressLabelFallback = flsApplies || deniedFields.size > 0;

    const lines: string[] = [];
    for (const cluster of result.Clusters) {
      const clusterPoints = result.Points.filter((p) => p.ClusterId === cluster.Id);
      const samples = clusterPoints.slice(0, 5);
      if (samples.length === 0) {
        continue;
      }

      lines.push(`### Cluster ${cluster.Id} (${clusterPoints.length} records)`);
      for (const point of samples) {
        const meta = (point.Metadata ?? {}) as Record<string, unknown>;
        const fields = allowedSampleFields
          .filter((f) => meta[f])
          .map((f) => `${f}: ${meta[f]}`)
          .join(', ');
        const safeFallback = suppressLabelFallback ? `Record ${point.VectorKey}` : point.Label;
        lines.push(`- ${fields || safeFallback}`);
      }
      lines.push('');
    }

    return lines.join('\n');
  }

  /** Returns a fresh immutable copy of `clusters` with matching `labels` applied. */
  private buildLabeledClusters(clusters: readonly ClusterInfo[], labels: readonly ClusterLabel[]): ClusterInfo[] {
    const byId = new Map<number, string>();
    for (const label of labels) {
      const trimmed = label.Label.trim();
      if (trimmed.length > 0) {
        byId.set(label.ClusterId, trimmed);
      }
    }
    return clusters.map((cluster) => {
      const nextLabel = byId.get(cluster.Id);
      return nextLabel && nextLabel !== cluster.Label ? { ...cluster, Label: nextLabel } : { ...cluster };
    });
  }

  /**
   * Apply semantic labels onto {@link Clusters} using a fresh immutable array reference so
   * `<mj-cluster-scatter>` triggers `ngOnChanges` and updates SVG convex hull badges
   * immediately, and sync {@link SelectedCluster} if a drill-down panel is already open.
   */
  private applyLabelsToClusters(labels: ClusterLabel[]): void {
    const byId = new Map<number, string>();
    for (const label of labels) {
      const trimmed = label.Label.trim();
      if (trimmed.length > 0) {
        byId.set(label.ClusterId, trimmed);
      }
    }
    if (byId.size === 0) {
      return;
    }
    this.Clusters = this.buildLabeledClusters(this.Clusters, labels);
    if (this.SelectedCluster) {
      const updatedSelected = byId.get(this.SelectedCluster.ClusterId);
      if (updatedSelected && updatedSelected !== this.SelectedCluster.Label) {
        this.SelectedCluster = { ...this.SelectedCluster, Label: updatedSelected };
      }
    }
  }

  // ================================================================
  // Point → record mapping
  // ================================================================

  OnPointClicked(point: ClusterPoint): void {
    const record = this.recordForPoint(point);
    if (record) {
      this.recordSelected.emit(record);
    }
  }

  /** @deprecated Use {@link OnPointClicked}. */
  onPointClicked(point: ClusterPoint): void {
    return this.OnPointClicked(point);
  }

  OnOpenRecordRequested(point: ClusterPoint): void {
    const record = this.recordForPoint(point);
    if (record) {
      this.recordOpened.emit(record);
    }
  }

  /** @deprecated Use {@link OnOpenRecordRequested}. */
  onOpenRecordRequested(point: ClusterPoint): void {
    return this.OnOpenRecordRequested(point);
  }

  public ToggleOverlay(key: 'showConvexHulls' | 'showOutlierCallouts' | 'showSemanticLabels'): void {
    const nextValue = !this.ActiveConfig[key];
    const nextRaw = this.stripCachedLabelsIfFls({ ...this._config, [key]: nextValue }, this._entity);
    this._config = nextRaw;
    this.ActiveConfig = ToClusterViewConfig(nextRaw);
    this.configChanged.emit(this._config);
    this.cdr.detectChanges();
  }

  public OnClusterSelected(event: ClusterSelectedEvent): void {
    this.SelectedCluster = event;
    this.SelectedClusterMembers = this.Points
      .filter((p) => p.ClusterId === event.ClusterId)
      .sort((a, b) => a.Label.localeCompare(b.Label));
    this.SaveListNotice = null;
    this.cdr.detectChanges();
  }

  public CloseClusterDrilldown(): void {
    this.SelectedCluster = null;
    this.SelectedClusterMembers = [];
    this.cdr.detectChanges();
  }

  /**
   * Creates a new `MJ: Lists` record and `MJ: List Details` rows for every member in a frozen
   * snapshot of the currently inspected cluster using `this.ProviderToUse` and strongly-typed
   * generated entities, checking every detail save and reporting full or partial failures explicitly.
   */
  public async SaveActiveClusterAsList(): Promise<boolean> {
    const selectedCluster = this.SelectedCluster;
    const entity = this._entity;
    const membersSnapshot = [...this.SelectedClusterMembers];

    if (!selectedCluster || !entity || membersSnapshot.length === 0 || this.IsSavingClusterList) {
      return false;
    }
    const validRecordIds: string[] = [];
    let missingRecordIdCount = 0;
    for (const pt of membersSnapshot) {
      const recordId = this.normalizeRecordIdForList(pt, entity);
      if (recordId) {
        validRecordIds.push(recordId);
      } else {
        missingRecordIdCount++;
      }
    }

    if (validRecordIds.length === 0) {
      this.SaveListNotice =
        'Cannot save cluster as list: cluster members are missing valid entity RecordID metadata.';
      this.cdr.detectChanges();
      return false;
    }

    this.IsSavingClusterList = true;
    this.SaveListNotice = null;
    this.cdr.detectChanges();

    try {
      const provider = this.ProviderToUse;
      const user = provider.CurrentUser;
      const listEntity = await provider.GetEntityObject<MJListEntity>('MJ: Lists', user);
      const listName = `${selectedCluster.Label} (${entity.DisplayName || entity.Name})`.slice(0, 100);
      listEntity.Name = listName;
      listEntity.Description = `Saved from Cluster view (${validRecordIds.length} records)`;
      listEntity.EntityID = entity.ID;
      if (user?.ID) {
        listEntity.UserID = user.ID;
      }

      const listSaved = await listEntity.Save();
      if (!listSaved) {
        this.SaveListNotice =
          listEntity.LatestResult?.CompleteMessage ||
          listEntity.LatestResult?.Message ||
          'Could not create list.';
        return false;
      }

      let savedCount = 0;
      let failedCount = missingRecordIdCount;
      let firstError: string | null =
        missingRecordIdCount > 0 ? 'One or more cluster members are missing a valid entity RecordID.' : null;

      for (let i = 0; i < validRecordIds.length; i++) {
        const recordId = validRecordIds[i];
        const detail = await provider.GetEntityObject<MJListDetailEntity>('MJ: List Details', user);
        detail.ListID = listEntity.ID;
        detail.RecordID = recordId;
        detail.Sequence = i + 1;
        const detailSaved = await detail.Save();
        if (detailSaved) {
          savedCount++;
        } else {
          failedCount++;
          const detailMsg = detail.LatestResult?.CompleteMessage || detail.LatestResult?.Message || null;
          if (!firstError && detailMsg) {
            firstError = detailMsg;
          }
        }
      }

      if (savedCount === 0) {
        this.SaveListNotice = firstError
          ? `Failed to save cluster members to list "${listName}": ${firstError}`
          : `Failed to save any of the ${membersSnapshot.length} cluster members to list "${listName}".`;
        return false;
      }

      if (failedCount > 0) {
        this.SaveListNotice = firstError
          ? `Partially saved list "${listName}": ${savedCount} saved, ${failedCount} failed (${firstError}).`
          : `Partially saved list "${listName}": ${savedCount} saved, ${failedCount} failed.`;
        return false;
      }

      this.SaveListNotice = `Saved ${savedCount} records to list "${listName}"`;
      return true;
    } catch (err) {
      this.SaveListNotice = err instanceof Error ? err.message : 'Failed to save cluster as list.';
      return false;
    } finally {
      this.IsSavingClusterList = false;
      this.cdr.detectChanges();
    }
  }

  /**
   * Extracts a valid non-empty entity `RecordID` from a cluster point's metadata.
   * Never falls back to `point.VectorKey`, which identifies a vector/document entry rather than an entity record.
   */
  private extractValidEntityRecordId(point: ClusterPoint): string | null {
    const meta = (point.Metadata ?? {}) as Record<string, unknown>;
    const raw = meta['RecordID'];
    if (typeof raw === 'string' && raw.trim().length > 0) {
      return raw.trim();
    }
    return null;
  }

  /**
   * Normalizes a point's `Metadata.RecordID` into the compact form expected by `MJ: List Details`
   * (bare primary key value for single-column keys, `F1|v1||F2|v2` for composite keys).
   * Returns `null` when the RecordID is missing or malformed for the entity's primary keys.
   */
  private normalizeRecordIdForList(point: ClusterPoint, entity: EntityInfo): string | null {
    const resolved = this.resolveRecordKey(point, entity);
    if (!resolved) {
      return null;
    }
    return resolved.compositeKey ? resolved.compositeKey.ToCompactURLSegment() : null;
  }

  /**
   * Strips a leading `<pkFieldName>|` prefix from a single-column RecordID segment
   * (e.g. `ID|<uuid>` → `<uuid>`). Returns `null` when the prefix names a different column
   * or the value after `|` is empty.
   */
  private stripSingleColumnKeyPrefix(rawRecordId: string, pkFieldName: string): string | null {
    if (rawRecordId.includes('||')) {
      return null;
    }
    const pipeIdx = rawRecordId.indexOf('|');
    if (pipeIdx === -1) {
      return rawRecordId;
    }
    const prefix = rawRecordId.slice(0, pipeIdx).trim().toLowerCase();
    const value = rawRecordId.slice(pipeIdx + 1).trim();
    if (value.length === 0 || prefix !== pkFieldName.trim().toLowerCase()) {
      return null;
    }
    return value;
  }

  /**
   * Parses a scatter point's `Metadata.RecordID` into a canonical primary-key map and
   * {@link CompositeKey} ordered to match `entity.PrimaryKeys` so `CompositeKey.Equals()`
   * matches regardless of segment ordering or field casing. Never falls back to `point.VectorKey`.
   */
  private resolveRecordKey(
    point: ClusterPoint,
    entityOverride: EntityInfo | null = this._entity
  ): { pkObj: Record<string, unknown>; compositeKey: CompositeKey | null } | null {
    const rawRecordId = this.extractValidEntityRecordId(point);
    if (!rawRecordId) {
      return null;
    }

    const entity = entityOverride;
    if (entity) {
      if (entity.PrimaryKeys.length === 0) {
        return null;
      }
      try {
        const parsed = CompositeKey.FromRecordID(entity, rawRecordId);
        if (parsed.HasValue) {
          const byLowerName = new Map<string, unknown>();
          for (const kv of parsed.KeyValuePairs) {
            byLowerName.set(kv.FieldName.trim().toLowerCase(), kv.Value);
          }
          const pkObj: Record<string, unknown> = {};
          const canonicalKey = new CompositeKey();
          canonicalKey.KeyValuePairs = entity.PrimaryKeys.map((pk) => {
            const val = byLowerName.get(pk.Name.trim().toLowerCase());
            pkObj[pk.Name] = val;
            return { FieldName: pk.Name, Value: val };
          });
          const hasEmptyKeyPart = canonicalKey.KeyValuePairs.some(
            (kv) => kv.Value === null || kv.Value === undefined || String(kv.Value).trim().length === 0
          );
          if (hasEmptyKeyPart) {
            return null;
          }
          return { pkObj, compositeKey: canonicalKey };
        }
      } catch {
        if (entity.PrimaryKeys.length > 1) {
          return null;
        }
      }

      if (entity.PrimaryKeys.length !== 1) {
        return null;
      }
      const pkName = entity.FirstPrimaryKey.Name; // first-pk-ok: single-column key guarded on line above
      const stripped = this.stripSingleColumnKeyPrefix(rawRecordId, pkName);
      if (!stripped) {
        return null;
      }
      return {
        pkObj: { [pkName]: stripped },
        compositeKey: CompositeKey.FromKeyValuePair(pkName, stripped),
      };
    }

    const stripped = this.stripSingleColumnKeyPrefix(rawRecordId, 'ID');
    return stripped ? { pkObj: { ID: stripped }, compositeKey: null } : null;
  }

  /**
   * Resolve the host record corresponding to a scatter point from its `Metadata.RecordID`.
   * Returns the matching loaded record from `this.records` when present, otherwise a minimal
   * primary-key record object `{ [pkFieldName]: recordId }` so Data Explorer's inspector loads
   * the real entity record even when it is outside the current loaded page. Never falls back to
   * `point.VectorKey` (which is the `EntityRecordDocument.ID`, not the entity record's PK).
   */
  private recordForPoint(point: ClusterPoint): Record<string, unknown> | null {
    const resolved = this.resolveRecordKey(point);
    if (!resolved) {
      return null;
    }
    const entity = this._entity;
    if (entity && resolved.compositeKey) {
      const targetKey = resolved.compositeKey;
      const matched = this.records.find((r) => CompositeKey.FromEntityRecord(entity, r).Equals(targetKey));
      return matched ?? resolved.pkObj;
    }
    const fallbackId = resolved.pkObj['ID'];
    if (typeof fallbackId === 'string') {
      const matched = this.records.find((r) => typeof r['ID'] === 'string' && UUIDsEqual(r['ID'], fallbackId));
      return matched ?? resolved.pkObj;
    }
    return resolved.pkObj;
  }
}
