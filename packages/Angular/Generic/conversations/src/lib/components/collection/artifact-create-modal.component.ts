import { Component, Input, Output, EventEmitter, OnChanges, SimpleChanges, ChangeDetectorRef } from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { UserInfo, Metadata, RunView } from '@memberjunction/core';
import { MJArtifactEntity, MJArtifactTypeEntity, MJArtifactVersionEntity, MJCollectionArtifactEntity, MJCollectionEntity } from '@memberjunction/core-entities';
import { NormalizeDiagramDocument, ParseDiagramJson, SerializeDiagramJson } from '@memberjunction/diagram-core';
import { ToastService } from '../../services/toast.service';
import { CollectionPermissionService } from '../../services/collection-permission.service';
import { UUIDsEqual } from '@memberjunction/global';

/**
 * Modal for creating new artifacts and adding them to collections
 */
@Component({
  standalone: false,
  selector: 'mj-artifact-create-modal',
  template: `
    @if (isOpen) {
      <mj-dialog
        Title="Create Artifact"
        (Close)="onCancel()"
        Width="min(94vw, 560px)"
        [Visible]="true">
        <div class="artifact-form">
          <div class="form-group">
            <label class="form-label">
              Name <span class="required">*</span>
            </label>
            <input
              type="text"
              class="form-control"
              [(ngModel)]="formData.name"
              placeholder="Artifact name"
              #nameInput>
          </div>
          <div class="form-group">
            <label class="form-label">
              Type <span class="required">*</span>
            </label>
            <select
              [ngModel]="formData.selectedType?.ID || ''"
              (ngModelChange)="onTypeSelected($event)"
              class="form-control mj-select"
              [disabled]="isLoadingTypes">
              <option value="" disabled>Select a type...</option>
              @for (type of artifactTypes; track type.ID) {
                <option [value]="type.ID">{{ type.Name }}</option>
              }
            </select>
          </div>
          <div class="form-group">
            <label class="form-label">Description</label>
            <textarea
              class="form-control"
              [(ngModel)]="formData.description"
              placeholder="Optional description"
              rows="2">
            </textarea>
          </div>
          <div class="form-group">
            <label class="form-label">
              Content <span class="required">*</span>
            </label>
            <textarea
              class="form-control content-area"
              [(ngModel)]="formData.content"
              placeholder="Paste your content here..."
              rows="12">
            </textarea>
            <div class="content-hint">
              <i class="fas fa-info-circle"></i>
              Paste or type the artifact content. The content will be saved as version 1.
            </div>
          </div>
          @if (errorMessage) {
            <div class="form-error">
              <i class="fas fa-exclamation-circle"></i>
              {{ errorMessage }}
            </div>
          }
        </div>
        <mj-dialog-actions>
          <button mjButton (click)="onCancel()" [disabled]="isSaving">
            Cancel
          </button>
          <button mjButton
            variant="primary"
            (click)="onSave()"
            [disabled]="!canSave || isSaving">
            {{ isSaving ? 'Creating...' : 'Create Artifact' }}
          </button>
        </mj-dialog-actions>
      </mj-dialog>
    }
    `,
  styles: [`
    .artifact-form {
      padding: 12px 0;
      max-height: 70vh;
      overflow-y: auto;
    }

    @media (max-width: 640px) {
      .artifact-form {
        padding: 4px 0;
      }
      .form-group {
        margin-bottom: 14px;
      }
    }

    .form-group {
      margin-bottom: 20px;
    }

    .form-label {
      display: block;
      margin-bottom: 8px;
      font-weight: 500;
      color: var(--mj-text-primary);
    }

    .required {
      color: var(--mj-status-error);
    }

    .form-control {
      width: 100%;
    }

    .content-area {
      font-family: 'Monaco', 'Menlo', 'Ubuntu Mono', 'Consolas', monospace;
      font-size: 13px;
      line-height: 1.5;
    }

    .content-hint {
      display: flex;
      align-items: start;
      gap: 8px;
      margin-top: 8px;
      padding: 8px 12px;
      background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface));
      border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 30%, var(--mj-bg-surface));
      border-radius: 6px;
      font-size: 13px;
      color: var(--mj-brand-primary);
    }

    .content-hint i {
      flex-shrink: 0;
      margin-top: 2px;
    }

    .form-error {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 12px;
      background: color-mix(in srgb, var(--mj-status-error) 15%, var(--mj-bg-surface));
      border: 1px solid color-mix(in srgb, var(--mj-status-error) 30%, var(--mj-bg-surface));
      border-radius: 6px;
      color: var(--mj-status-error);
      font-size: 14px;
    }

    .form-error i {
      flex-shrink: 0;
    }
  `]
})
export class ArtifactCreateModalComponent extends BaseAngularComponent implements OnChanges  {
  @Input() IsOpen: boolean = false;

  /** @deprecated Use {@link IsOpen}. */
  @Input() set isOpen(value: boolean) {
    this.IsOpen = value;
  }
  /** @deprecated Use {@link IsOpen}. */
  get isOpen(): boolean {
    return this.IsOpen;
  }
  @Input() collectionId!: string;
  @Input() EnvironmentId!: string;

  /** @deprecated Use {@link EnvironmentId}. */
  @Input() set environmentId(value: string) {
    this.EnvironmentId = value;
  }
  /** @deprecated Use {@link EnvironmentId}. */
  get environmentId(): string {
    return this.EnvironmentId;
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

  @Output() Saved = new EventEmitter<MJArtifactEntity>();

  /**
   * @deprecated Use {@link Saved}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (saved) keeps working. Must stay AFTER Saved: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() saved = this.Saved;
  @Output() cancelled = new EventEmitter<void>();

  public FormData = {
    name: '',
    description: '',
    content: '',
    selectedType: null as MJArtifactTypeEntity | null
  };

  /** @deprecated Use {@link FormData}. */
  public get formData() {
    return this.FormData;
  }
  /** @deprecated Use {@link FormData}. */
  public set formData(value) {
    this.FormData = value;
  }

  public ArtifactTypes: MJArtifactTypeEntity[] = [];

  /** @deprecated Use {@link ArtifactTypes}. */
  public get artifactTypes(): MJArtifactTypeEntity[] {
    return this.ArtifactTypes;
  }
  /** @deprecated Use {@link ArtifactTypes}. */
  public set artifactTypes(value: MJArtifactTypeEntity[]) {
    this.ArtifactTypes = value;
  }
  public IsLoadingTypes: boolean = false;

  /** @deprecated Use {@link IsLoadingTypes}. */
  public get isLoadingTypes(): boolean {
    return this.IsLoadingTypes;
  }
  /** @deprecated Use {@link IsLoadingTypes}. */
  public set isLoadingTypes(value: boolean) {
    this.IsLoadingTypes = value;
  }
  public IsSaving: boolean = false;

  /** @deprecated Use {@link IsSaving}. */
  public get isSaving(): boolean {
    return this.IsSaving;
  }
  /** @deprecated Use {@link IsSaving}. */
  public set isSaving(value: boolean) {
    this.IsSaving = value;
  }
  public errorMessage: string = '';

  constructor(
    private toastService: ToastService,
    private permissionService: CollectionPermissionService,
    private cdr: ChangeDetectorRef
  ) {
  super();}

  ngOnChanges(changes: SimpleChanges) {
    this.permissionService.Provider = this.ProviderToUse;
    if (changes['isOpen'] && this.IsOpen) {
      this.resetForm();
      this.loadArtifactTypes();
    }
  }

  get CanSave(): boolean {
    return this.FormData.name.trim().length > 0 &&
           this.FormData.content.trim().length > 0 &&
           this.FormData.selectedType !== null;
  }

  /** @deprecated Use {@link CanSave}. */
  get canSave(): boolean {
    return this.CanSave;
  }

  private async loadArtifactTypes(): Promise<void> {
    this.IsLoadingTypes = true;
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const result = await rv.RunView<MJArtifactTypeEntity>(
        {
          EntityName: 'MJ: Artifact Types',
          ExtraFilter: 'IsEnabled=1',
          OrderBy: 'Name ASC',
          MaxRows: 1000,
          ResultType: 'entity_object'
        },
        this.CurrentUser
      );

      if (result.Success && result.Results) {
        this.ArtifactTypes = result.Results;
        // Default to "Text" or first type
        const textType = this.ArtifactTypes.find(t => t.Name === 'Text' || t.Name === 'Markdown');
        if (textType) {
          this.FormData.selectedType = textType;
        } else if (this.ArtifactTypes.length > 0) {
          this.FormData.selectedType = this.ArtifactTypes[0];
        }
      }
    } catch (error) {
      console.error('Error loading artifact types:', error);
      this.toastService.error('Failed to load artifact types');
    } finally {
      this.IsLoadingTypes = false;
      this.cdr.detectChanges(); // zone.js 0.15: async RunView doesn't trigger CD
    }
  }

  OnTypeSelected(typeId: string): void {
    this.FormData.selectedType = this.ArtifactTypes.find(t => UUIDsEqual(t.ID, typeId)) || null;
  }

  /** @deprecated Use {@link OnTypeSelected}. */
  onTypeSelected(typeId: string): void {
    return this.OnTypeSelected(typeId);
  }

  async OnSave(): Promise<void> {
    if (!this.CanSave) return;

    this.IsSaving = true;
    this.errorMessage = '';

    try {
      // Validate permission to add artifacts to collection
      const md = this.ProviderToUse;
      const collection = await md.GetEntityObject<MJCollectionEntity>('MJ: Collections', this.CurrentUser);
      await collection.Load(this.collectionId);

      // Check if user has Edit permission on collection
      if (collection.OwnerID && !UUIDsEqual(collection.OwnerID, this.CurrentUser.ID)) {
        const permission = await this.permissionService.checkPermission(
          this.collectionId,
          this.CurrentUser.ID,
          this.CurrentUser
        );

        if (!permission?.canEdit) {
          this.errorMessage = 'You do not have Edit permission to add artifacts to this collection.';
          this.IsSaving = false;
          return;
        }
      }

      // Validate Diagram / Workflow leaf constraints before persistence (§2.1, §5.1)
      let normalizedContent = this.FormData.content.trim();
      const selectedTypeLower = this.FormData.selectedType!.Name.trim().toLowerCase();
      if (
        selectedTypeLower === 'workflow' ||
        this.FormData.selectedType!.DriverClass === 'WorkflowArtifactViewerPlugin'
      ) {
        this.errorMessage = 'Workflow drafts must be created via Workflow Studio rather than raw text creation.';
        this.toastService.error(this.errorMessage);
        return;
      }
      if (
        selectedTypeLower === 'diagram' ||
        this.FormData.selectedType!.DriverClass === 'DiagramArtifactViewerPlugin'
      ) {
        try {
          normalizedContent = SerializeDiagramJson(NormalizeDiagramDocument(ParseDiagramJson(normalizedContent)), true);
        } catch (parseErr) {
          this.errorMessage = parseErr instanceof Error ? parseErr.message : 'Invalid Diagram JSON content.';
          this.toastService.error(this.errorMessage);
          return;
        }
      }

      // Step 1: Create the artifact
      const artifact = await md.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', this.CurrentUser);
      artifact.Name = this.FormData.name.trim();
      artifact.Description = this.FormData.description.trim() || null;
      artifact.TypeID = this.FormData.selectedType!.ID;
      artifact.EnvironmentID = this.EnvironmentId;
      artifact.UserID = this.CurrentUser.ID;

      const artifactSaved = await artifact.Save();
      if (!artifactSaved) {
        this.errorMessage = artifact.LatestResult?.Message || 'Failed to create artifact';
        this.toastService.error(this.errorMessage);
        return;
      }

      // Step 2: Create the first version
      const version = await md.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', this.CurrentUser);
      version.ArtifactID = artifact.ID;
      version.VersionNumber = 1;
      version.Content = normalizedContent;
      version.UserID = this.CurrentUser.ID;
      version.Name = this.FormData.name.trim(); // Version inherits name
      version.Description = this.FormData.description.trim() || null;

      const versionSaved = await version.Save();
      if (!versionSaved) {
        // Rollback: delete the artifact if version creation fails
        await artifact.Delete();
        this.errorMessage = version.LatestResult?.Message || 'Failed to create artifact version';
        this.toastService.error(this.errorMessage);
        return;
      }

      // Step 3: Add to collection
      const collectionArtifact = await md.GetEntityObject<MJCollectionArtifactEntity>('MJ: Collection Artifacts', this.CurrentUser);
      collectionArtifact.CollectionID = this.collectionId;
      collectionArtifact.ArtifactVersionID = version.ID;

      const collectionLinkSaved = await collectionArtifact.Save();
      if (!collectionLinkSaved) {
        // Rollback: delete version and artifact if collection link fails
        await version.Delete();
        await artifact.Delete();
        this.errorMessage = 'Failed to add artifact to collection';
        this.toastService.error(this.errorMessage);
        return;
      }

      this.toastService.success('Artifact created successfully');
      this.Saved.emit(artifact);
      this.resetForm();
    } catch (error) {
      console.error('Error creating artifact:', error);
      this.errorMessage = 'An unexpected error occurred';
      this.toastService.error(this.errorMessage);
    } finally {
      this.IsSaving = false;
    }
  }

  /** @deprecated Use {@link OnSave}. */
  async onSave(): Promise<void> {
    return this.OnSave();
  }

  onCancel(): void {
    this.resetForm();
    this.cancelled.emit();
  }

  private resetForm(): void {
    this.FormData = {
      name: '',
      description: '',
      content: '',
      selectedType: this.ArtifactTypes.length > 0 ? this.ArtifactTypes[0] : null
    };
    this.errorMessage = '';
  }
}
