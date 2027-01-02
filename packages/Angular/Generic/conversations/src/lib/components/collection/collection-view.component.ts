import { Component, Input, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJCollectionEntity, MJArtifactEntity, MJArtifactVersionEntity, MJCollectionArtifactEntity } from '@memberjunction/core-entities';
import { UserInfo, RunView, Metadata } from '@memberjunction/core';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { MJConfirmService } from '@memberjunction/ng-ui-components';

type ViewMode = 'grid' | 'list';
type SortBy = 'name' | 'date' | 'type';

@Component({
  standalone: false,
  selector: 'mj-collection-view',
  template: `
    <div class="collection-view">
      <div class="view-header">
        <h2>{{ collection.Name || 'Collection' }}</h2>
        <div class="header-actions">
          <div class="view-mode-toggle">
            <button
              class="mode-btn"
              [class.active]="viewMode === 'grid'"
              (click)="viewMode = 'grid'"
              title="Grid View">
              <i class="fa-solid fa-grid"></i>
            </button>
            <button
              class="mode-btn"
              [class.active]="viewMode === 'list'"
              (click)="viewMode = 'list'"
              title="List View">
              <i class="fa-solid fa-list"></i>
            </button>
          </div>
    
          <select
            [(ngModel)]="sortBy"
            (ngModelChange)="onSortChange()"
            class="mj-select"
            style="width: 150px;">
            @for (option of sortOptions; track option.value) {
              <option [value]="option.value">{{ option.label }}</option>
            }
          </select>
    
          @if (canEdit) {
            <button class="btn-add" (click)="onAddArtifact()" title="Add Artifact">
              <i class="fa-solid fa-plus"></i> Add
            </button>
          }
        </div>
      </div>
    
      <div class="view-content" [class.grid-mode]="viewMode === 'grid'" [class.list-mode]="viewMode === 'list'">
        @if (artifactVersions.length === 0) {
          <mj-empty-state
            Icon="fa-solid fa-folder-open"
            Title="This collection is empty"
            [ActionText]="canEdit ? 'Add Artifact' : ''"
            ActionIcon="fa-solid fa-plus"
            (Action)="onAddArtifact()" />
        }
    
        @for (item of artifactVersions; track item.version.ID) {
          <mj-collection-artifact-card
            [artifact]="item.artifact"
            [version]="item.version"
            (selected)="onArtifactSelected(item)"
            (viewed)="onViewArtifact(item)"
            (edited)="onEditArtifact(item)"
            (removed)="onRemoveArtifact(item)">
          </mj-collection-artifact-card>
        }
      </div>
    </div>
    
    <!-- Artifact Viewer Panel -->
    @if (showArtifactViewer && selectedArtifactId) {
      <div class="artifact-viewer-overlay" (click)="onCloseArtifactViewer()">
        <div class="artifact-viewer-container" (click)="$event.stopPropagation()">
          <mj-artifact-viewer-panel
            [artifactId]="selectedArtifactId"
            [versionNumber]="selectedVersionNumber"
            [currentUser]="currentUser"
            [environmentId]="environmentId"
            [viewContext]="'collection'"
            [contextCollectionId]="collection.ID"
            (closed)="onCloseArtifactViewer()">
          </mj-artifact-viewer-panel>
        </div>
      </div>
    }
    `,
  styles: [`
    .collection-view { display: flex; flex-direction: column; height: 100%; background: var(--mj-bg-surface); }

    .view-header { padding: 16px 24px; border-bottom: 1px solid var(--mj-border-default); display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; }
    .view-header h2 { margin: 0; font-size: 20px; flex: 1 1 180px; min-width: 0; }

    .header-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }

    .view-mode-toggle { display: flex; border: 1px solid var(--mj-border-default); border-radius: 4px; overflow: hidden; }
    .mode-btn { padding: 8px 12px; background: var(--mj-bg-surface); border: none; border-right: 1px solid var(--mj-border-default); cursor: pointer; color: var(--mj-text-muted); transition: all 150ms ease; }
    .mode-btn:last-child { border-right: none; }
    .mode-btn:hover { background: var(--mj-bg-surface-sunken); }
    .mode-btn.active { background: var(--mj-brand-primary); color: var(--mj-text-inverse); }

    .btn-add { padding: 8px 16px; background: var(--mj-brand-primary); color: var(--mj-text-inverse); border: none; border-radius: 4px; cursor: pointer; display: flex; align-items: center; gap: 6px; }
    .btn-add:hover { background: var(--mj-brand-primary-hover); }

    .view-content { flex: 1; overflow-y: auto; padding: 24px; }
    .view-content.grid-mode { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 280px), 1fr)); gap: 16px; }
    .view-content.list-mode { display: flex; flex-direction: column; gap: 12px; }

    .artifact-viewer-overlay { position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: var(--mj-bg-overlay); display: flex; align-items: center; justify-content: center; z-index: var(--mj-z-dialog, 1200); padding: 12px; }
    .artifact-viewer-container { width: min(94vw, 1200px); height: 90dvh; background: var(--mj-bg-surface); border-radius: 12px; overflow: hidden; box-shadow: var(--mj-shadow-lg); }

    @media (max-width: 640px) {
      .view-header { padding: 12px 14px; }
      .view-content { padding: 14px; }
      .view-content.grid-mode { grid-template-columns: 1fr; gap: 12px; }
      .artifact-viewer-overlay { padding: 0; }
      .artifact-viewer-container { width: 100vw; height: 100dvh; border-radius: 0; }
    }
  `]
})
export class CollectionViewComponent extends BaseAngularComponent implements OnInit, OnDestroy  {
  private _collection!: MJCollectionEntity;
  private isInitialized = false;

  @Input() set Collection(value: MJCollectionEntity) {
    const prev = this._collection;
    this._collection = value;
    if (this.isInitialized && value !== prev) {
      this.loadArtifacts();
    }
  }
  get Collection(): MJCollectionEntity {
    return this._collection;
  }

  /** @deprecated Use {@link Collection}. */
  @Input() set collection(value: MJCollectionEntity) {
    this.Collection = value;
  }
  /** @deprecated Use {@link Collection}. */
  get collection(): MJCollectionEntity {
    return this.Collection;
  }
  @Input() CurrentUser!: UserInfo;

  /** @deprecated Use {@link CurrentUser}. */
  @Input() set currentUser(value: UserInfo) {
    this.CurrentUser = value;
  }
  /** @deprecated Use {@link CurrentUser}. */
  get currentUser(): UserInfo {
    return this.CurrentUser;
  }
  @Input() EnvironmentId!: string;

  /** @deprecated Use {@link EnvironmentId}. */
  @Input() set environmentId(value: string) {
    this.EnvironmentId = value;
  }
  /** @deprecated Use {@link EnvironmentId}. */
  get environmentId(): string {
    return this.EnvironmentId;
  }
  @Input() canEdit: boolean = true;

  // Store versions with parent artifact info for display
  public ArtifactVersions: Array<{
    version: MJArtifactVersionEntity;
    artifact: MJArtifactEntity;
  }> = [];

  /** @deprecated Use {@link ArtifactVersions}. */
  public get artifactVersions(): Array<{
    version: MJArtifactVersionEntity;
    artifact: MJArtifactEntity;
  }> {
    return this.ArtifactVersions;
  }
  /** @deprecated Use {@link ArtifactVersions}. */
  public set artifactVersions(value: Array<{
    version: MJArtifactVersionEntity;
    artifact: MJArtifactEntity;
  }>) {
    this.ArtifactVersions = value;
  }
  public ViewMode: ViewMode = 'grid';

  /** @deprecated Use {@link ViewMode}. */
  public get viewMode(): ViewMode {
    return this.ViewMode;
  }
  /** @deprecated Use {@link ViewMode}. */
  public set viewMode(value: ViewMode) {
    this.ViewMode = value;
  }
  public SortBy: SortBy = 'date';

  /** @deprecated Use {@link SortBy}. */
  public get sortBy(): SortBy {
    return this.SortBy;
  }
  /** @deprecated Use {@link SortBy}. */
  public set sortBy(value: SortBy) {
    this.SortBy = value;
  }
  public SelectedArtifactId: string | null = null;

  /** @deprecated Use {@link SelectedArtifactId}. */
  public get selectedArtifactId(): string | null {
    return this.SelectedArtifactId;
  }
  /** @deprecated Use {@link SelectedArtifactId}. */
  public set selectedArtifactId(value: string | null) {
    this.SelectedArtifactId = value;
  }
  public SelectedVersionNumber: number | undefined = undefined;

  /** @deprecated Use {@link SelectedVersionNumber}. */
  public get selectedVersionNumber(): number | undefined {
    return this.SelectedVersionNumber;
  }
  /** @deprecated Use {@link SelectedVersionNumber}. */
  public set selectedVersionNumber(value: number | undefined) {
    this.SelectedVersionNumber = value;
  }
  public ShowArtifactViewer = false;

  /** @deprecated Use {@link ShowArtifactViewer}. */
  public get showArtifactViewer() {
    return this.ShowArtifactViewer;
  }
  /** @deprecated Use {@link ShowArtifactViewer}. */
  public set showArtifactViewer(value) {
    this.ShowArtifactViewer = value;
  }

  public SortOptions = [
    { label: 'Name', value: 'name' },
    { label: 'Date Modified', value: 'date' },
    { label: 'Type', value: 'type' }
  ];

  /** @deprecated Use {@link SortOptions}. */
  public get sortOptions() {
    return this.SortOptions;
  }
  /** @deprecated Use {@link SortOptions}. */
  public set sortOptions(value) {
    this.SortOptions = value;
  }

  constructor(private cdr: ChangeDetectorRef, private confirmService: MJConfirmService) {
  super();}

  ngOnInit() {
    this.isInitialized = true;
    this.loadArtifacts();
  }

  ngOnDestroy() {
    // Close artifact viewer when navigating away from collection
    if (this.ShowArtifactViewer) {
      this.OnCloseArtifactViewer();
    }
  }

  private async loadArtifacts(): Promise<void> {
    if (!this.Collection) return;

    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const md = this.ProviderToUse;

      // Resolve version IDs from Collection Artifacts first (no protected subquery)
      const colArtifactsRes = await rv.RunView<{ ArtifactVersionID?: string | null }>({
        EntityName: 'MJ: Collection Artifacts',
        ExtraFilter: `CollectionID='${this.Collection.ID}'`,
        Fields: ['ArtifactVersionID'],
        ResultType: 'simple'
      }, this.CurrentUser);

      const versionIds = Array.from(
        new Set(
          (colArtifactsRes.Success && colArtifactsRes.Results ? colArtifactsRes.Results : [])
            .map((row) => (row.ArtifactVersionID ?? '').trim())
            .filter((id) => id.length > 0)
        )
      );
      if (versionIds.length === 0) {
        this.ArtifactVersions = [];
        return;
      }

      const quotedVersionIds = versionIds.map((id) => `'${id.replace(/'/g, "''")}'`).join(', ');
      // Load ALL VERSIONS in this collection (no DISTINCT - each version is separate)
      const versionResult = await rv.RunView<MJArtifactVersionEntity>({
        EntityName: 'MJ: Artifact Versions',
        ExtraFilter: `ID IN (${quotedVersionIds})`,
        OrderBy: this.getVersionOrderBy(),
        ResultType: 'entity_object'
      }, this.CurrentUser);

      if (versionResult.Success && versionResult.Results) {
        // Get unique artifact IDs
        const artifactIds = [...new Set(versionResult.Results.map(v => v.ArtifactID))];

        // Load parent artifact info (just for display metadata - no visibility filtering)
        const artifactMap = new Map<string, MJArtifactEntity>();
        if (artifactIds.length > 0) {
          const artifactFilter = artifactIds.map(id => `ID='${id}'`).join(' OR ');
          const artifactResult = await rv.RunView<MJArtifactEntity>({
            EntityName: 'MJ: Artifacts',
            ExtraFilter: artifactFilter,
            ResultType: 'entity_object'
          }, this.CurrentUser);

          if (artifactResult.Success && artifactResult.Results) {
            artifactResult.Results.forEach(a => artifactMap.set(a.ID, a));
          }
        }

        // Combine version + artifact info
        this.ArtifactVersions = versionResult.Results
          .map(version => ({
            version,
            artifact: artifactMap.get(version.ArtifactID)!
          }))
          .filter(item => item.artifact != null); // Filter out any without parent artifact
      } else {
        this.ArtifactVersions = [];
      }
    } catch (error) {
      console.error('Failed to load collection artifacts:', error);
      this.ArtifactVersions = [];
    }
  }

  private getVersionOrderBy(): string {
    switch (this.SortBy) {
      case 'name':
        return 'Name ASC, VersionNumber DESC';
      case 'type':
        // Will sort by parent artifact type (handled in template)
        return 'ArtifactID ASC, VersionNumber DESC';
      case 'date':
      default:
        return '__mj_UpdatedAt DESC';
    }
  }

  OnSortChange(): void {
    this.loadArtifacts();
  }

  /** @deprecated Use {@link OnSortChange}. */
  onSortChange(): void {
    return this.OnSortChange();
  }

  OnArtifactSelected(item: { version: MJArtifactVersionEntity; artifact: MJArtifactEntity }): void {
    // TODO: Emit event or navigate to artifact detail view
  }

  /** @deprecated Use {@link OnArtifactSelected}. */
  onArtifactSelected(item: { version: MJArtifactVersionEntity; artifact: MJArtifactEntity }): void {
    return this.OnArtifactSelected(item);
  }

  OnViewArtifact(item: { version: MJArtifactVersionEntity; artifact: MJArtifactEntity }): void {
    this.SelectedArtifactId = item.artifact.ID;
    this.SelectedVersionNumber = item.version.VersionNumber;
    // Force change detection to ensure Input bindings propagate before component creation
    this.cdr.detectChanges();
    this.ShowArtifactViewer = true;
  }

  /** @deprecated Use {@link OnViewArtifact}. */
  onViewArtifact(item: { version: MJArtifactVersionEntity; artifact: MJArtifactEntity }): void {
    return this.OnViewArtifact(item);
  }

  OnCloseArtifactViewer(): void {
    this.ShowArtifactViewer = false;
    this.SelectedArtifactId = null;
    this.SelectedVersionNumber = undefined;
  }

  /** @deprecated Use {@link OnCloseArtifactViewer}. */
  onCloseArtifactViewer(): void {
    return this.OnCloseArtifactViewer();
  }

  OnEditArtifact(item: { version: MJArtifactVersionEntity; artifact: MJArtifactEntity }): void {
    // TODO: Open artifact editor
  }

  /** @deprecated Use {@link OnEditArtifact}. */
  onEditArtifact(item: { version: MJArtifactVersionEntity; artifact: MJArtifactEntity }): void {
    return this.OnEditArtifact(item);
  }

  async OnRemoveArtifact(item: { version: MJArtifactVersionEntity; artifact: MJArtifactEntity }): Promise<void> {
    const versionLabel = `"${item.artifact.Name}" v${item.version.VersionNumber}`;
    if (!(await this.confirmService.ConfirmDelete({ title: 'Remove from Collection', message: `Remove ${versionLabel} from this collection?`, confirmText: 'Remove' }))) return;

    try {
      // Delete THIS SPECIFIC VERSION from the collection
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const result = await rv.RunView({
        EntityName: 'MJ: Collection Artifacts',
        ExtraFilter: `CollectionID='${this.Collection.ID}' AND ArtifactVersionID='${item.version.ID}'`,
        ResultType: 'entity_object'
      }, this.CurrentUser);

      if (result.Success && result.Results && result.Results.length > 0) {
        // Delete all version associations atomically
        const md = this.ProviderToUse;
        const tg = await md.CreateTransactionGroup();
        for (const joinRecord of result.Results) {
          joinRecord.TransactionGroup = tg;
          await joinRecord.Delete();
        }
        const success = await tg.Submit();
        if (!success) {
          MJNotificationService.Instance.CreateSimpleNotification(
            `Failed to remove ${versionLabel} from collection`,
            'error'
          );
          return;
        }
        await this.loadArtifacts();
        this.cdr.detectChanges();
        MJNotificationService.Instance.CreateSimpleNotification(
          `Removed ${versionLabel} from collection`,
          'success',
          3000
        );
      }
    } catch (error) {
      console.error('Failed to remove artifact version from collection:', error);
      MJNotificationService.Instance.CreateSimpleNotification(
        'Failed to remove artifact version from collection',
        'error'
      );
    }
  }

  /** @deprecated Use {@link OnRemoveArtifact}. */
  async onRemoveArtifact(item: { version: MJArtifactVersionEntity; artifact: MJArtifactEntity }): Promise<void> {
    return this.OnRemoveArtifact(item);
  }

  async OnAddArtifact(): Promise<void> {
    // TODO: Open artifact picker dialog
    // For now, just show a simple prompt
    const name = prompt('Enter artifact name:');
    if (!name) return;

    try {
      // Create new artifact
      const md = this.ProviderToUse;
      const artifact = await md.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', this.CurrentUser);

      artifact.Name = name;
      // Type is read-only, set via TypeID instead
      // For now, skip setting type - it has a default

      const saved = await artifact.Save();
      if (saved) {
        // Get the latest version of this artifact to add to collection
        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        // conversation-scope: artifact-wide read, no conversation path applies
        const versionResult = await rv.RunView({
          EntityName: 'MJ: Artifact Versions',
          ExtraFilter: `ArtifactID='${artifact.ID}'`,
          OrderBy: 'VersionNumber DESC',
          MaxRows: 1,
          SkipTotalRowCount: true,
          ResultType: 'entity_object'
        }, this.CurrentUser);

        if (!versionResult.Success || !versionResult.Results || versionResult.Results.length === 0) {
          MJNotificationService.Instance.CreateSimpleNotification('Failed to get artifact version', 'error', 4000);
          return;
        }

        // Add to collection via join table using version ID
        const joinRecord = await md.GetEntityObject<MJCollectionArtifactEntity>('MJ: Collection Artifacts', this.CurrentUser);
        joinRecord.CollectionID = this.Collection.ID;
        joinRecord.ArtifactVersionID = versionResult.Results[0].ID;

        await joinRecord.Save();
        await this.loadArtifacts();
      }
    } catch (error) {
      console.error('Failed to add artifact:', error);
      MJNotificationService.Instance.CreateSimpleNotification('Failed to add artifact', 'error', 4000);
    }
  }

  /** @deprecated Use {@link OnAddArtifact}. */
  async onAddArtifact(): Promise<void> {
    return this.OnAddArtifact();
  }
}