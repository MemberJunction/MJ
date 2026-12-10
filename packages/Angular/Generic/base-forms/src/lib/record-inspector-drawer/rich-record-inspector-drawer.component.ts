import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DoCheck,
  HostListener,
  Input,
  OnChanges,
  OnDestroy,
  inject,
} from '@angular/core';
import {
  BaseEntity,
  BaseEntityEvent,
  CompositeKey,
  EntityFieldInfo,
  EntityInfo,
  IMetadataProvider,
  Metadata,
} from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
  BaseRecordDrawerDriver,
  RECORD_DRAWER_DRIVER_KEY,
} from '@memberjunction/ng-entity-viewer';
import { BuildCompositeKey, BuildPkString } from '@memberjunction/viewing-core';
import { FormRecordCommentsCoordinatorService } from '../comments/form-record-comments-coordinator.service';
import type { FormContext } from '../types/form-types';
import type { FormNavigationEvent } from '../types/navigation-events';

/** Identifier union for the 4 inspector drawer tabs. */
export type RecordInspectorTab = 'summary' | 'comments' | 'history' | 'tags';

/** Maximum summary fields rendered concurrently in Quick Edit to preserve scannable drawer rhythm. */
export const INSPECTOR_MAX_SUMMARY_FIELDS = 12;

/**
 * Rich, zero-cycle L2 tabbed record inspector drawer registered for
 * `BaseRecordDrawerDriver` (`RECORD_DRAWER_DRIVER_KEY`).
 *
 * Hydrates records cleanly via `BaseEntity.InnerLoad(BuildCompositeKey(...))`,
 * renders 4 accessible tabs (`role="tablist"`):
 *  1. Summary & Quick Edit (`<mj-form-field>` with FLS & permission gating)
 *  2. Comments & Field Suggestions (`<mj-record-comments Mode="inline">` — no backdrop)
 *  3. History (`<mj-record-changes [Embedded]="true">` — no nested slide-panel)
 *  4. Tags (`<mj-record-tags [Embedded]="true">` — no nested slide-panel)
 *
 * Supports Prev/Next row stepping and `j`/`k` keyboard navigation while syncing
 * Quick Edit saves and accepted Field Suggestions back to the host grid via `RecordMutated`.
 */
@RegisterClass(BaseRecordDrawerDriver, RECORD_DRAWER_DRIVER_KEY)
@Component({
  standalone: false,
  selector: 'mj-rich-record-inspector-drawer',
  templateUrl: './rich-record-inspector-drawer.component.html',
  styleUrls: ['./rich-record-inspector-drawer.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [FormRecordCommentsCoordinatorService],
})
export class RichRecordInspectorDrawerComponent extends BaseRecordDrawerDriver implements OnChanges, DoCheck, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  public readonly CommentsCoordinator = inject(FormRecordCommentsCoordinatorService, { optional: true });

  private _lastEntityId: string | null = null;
  private _lastRecordPk: string = '';
  private _loadSequence = 0;
  private _entitySaveSub: { unsubscribe(): void } | null = null;

  @Input() public override Provider: IMetadataProvider | null = null;
  @Input() public override Entity: EntityInfo | null = null;
  @Input() public override Record: Record<string, unknown> | null = null;
  @Input() public override Records: Record<string, unknown>[] = [];

  public ngOnChanges(): void {
    this.syncRecordContextIfChanged();
  }

  public ngDoCheck(): void {
    this.syncRecordContextIfChanged();
  }

  private syncRecordContextIfChanged(): void {
    const nextEntityId = this.Entity?.ID ?? null;
    const nextPk = this.Entity && this.Record ? BuildPkString(this.Record, this.Entity) : '';
    if (nextEntityId !== this._lastEntityId || nextPk !== this._lastRecordPk) {
      this._lastEntityId = nextEntityId;
      this._lastRecordPk = nextPk;
      this.IsEditing = false;
      this.SaveErrorMessage = null;
      this.SummaryFields = this.computeSummaryFields();
      void this.hydrateRecord();
      this.cdr.markForCheck();
    }
  }

  public ActiveTab: RecordInspectorTab = 'summary';
  public HydratedEntity: BaseEntity | null = null;
  public IsLoading: boolean = false;
  public IsEditing: boolean = false;
  public IsSaving: boolean = false;
  public LoadErrorMessage: string | null = null;
  public SaveErrorMessage: string | null = null;
  public OpenCommentCount: number = 0;
  public TagCount: number = 0;
  public SummaryFields: EntityFieldInfo[] = [];

  public readonly FormContextState: FormContext = {
    showEmptyFields: true,
    showValidation: false,
    enableRecordLinks: true,
  };

  public get EffectiveProvider(): IMetadataProvider {
    return this.Provider ?? Metadata.Provider;
  }

  public get RecordTitle(): string {
    if (!this.Entity) {
      return 'Record Inspector';
    }
    const nameField = this.Entity.NameField;
    if (this.HydratedEntity && nameField) {
      const val = this.HydratedEntity.Get(nameField.Name);
      if (val != null && String(val).trim().length > 0) {
        return String(val);
      }
    }
    if (this.Record && nameField) {
      const val = this.Record[nameField.Name];
      if (val != null && String(val).trim().length > 0) {
        return String(val);
      }
    }
    return this.Entity.DisplayNameOrName;
  }

  public get CanEditRecord(): boolean {
    if (!this.Entity) {
      return false;
    }
    const user = this.EffectiveProvider?.CurrentUser;
    if (!user) {
      return Boolean(this.Entity.AllowUpdateAPI);
    }
    return this.Entity.GetUserPermisions(user).CanUpdate;
  }

  public get CurrentRecordIndex(): number {
    if (!this.Entity || !this.Record || this.Records.length === 0) {
      return -1;
    }
    const currentPk = BuildPkString(this.Record, this.Entity);
    if (!currentPk) {
      return -1;
    }
    return this.Records.findIndex((row) => BuildPkString(row, this.Entity!) === currentPk);
  }

  public get CanStepPrevious(): boolean {
    return this.CurrentRecordIndex > 0;
  }

  public get CanStepNext(): boolean {
    const idx = this.CurrentRecordIndex;
    return idx >= 0 && idx < this.Records.length - 1;
  }

  public get StepPositionLabel(): string {
    const idx = this.CurrentRecordIndex;
    if (idx < 0 || this.Records.length === 0) {
      return '';
    }
    return `${idx + 1} / ${this.Records.length}`;
  }

  public SelectTab(tab: RecordInspectorTab): void {
    this.ActiveTab = tab;
    this.cdr.markForCheck();
  }

  public OnTabKeydown(event: KeyboardEvent): void {
    const tabs: RecordInspectorTab[] = ['summary', 'comments', 'history', 'tags'];
    const currentIndex = tabs.indexOf(this.ActiveTab);
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      this.SelectTab(tabs[(currentIndex + 1) % tabs.length]);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      this.SelectTab(tabs[(currentIndex - 1 + tabs.length) % tabs.length]);
    }
  }

  @HostListener('keydown', ['$event'])
  public OnHostKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target) {
      const tag = target.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable) {
        return;
      }
    }
    if (event.key === 'j' || event.key === 'J') {
      if (this.CanStepNext) {
        event.preventDefault();
        this.StepNext();
      }
    } else if (event.key === 'k' || event.key === 'K') {
      if (this.CanStepPrevious) {
        event.preventDefault();
        this.StepPrevious();
      }
    }
  }

  public StepPrevious(): void {
    const idx = this.CurrentRecordIndex;
    if (idx > 0) {
      this.OpenRecord.emit(this.Records[idx - 1]);
    }
  }

  public StepNext(): void {
    const idx = this.CurrentRecordIndex;
    if (idx >= 0 && idx < this.Records.length - 1) {
      this.OpenRecord.emit(this.Records[idx + 1]);
    }
  }

  public OnClose(): void {
    this.Close.emit();
  }

  public OnOpenFullRecord(): void {
    if (this.HydratedEntity) {
      this.OpenRecord.emit(this.HydratedEntity.GetAll());
    } else if (this.Record) {
      this.OpenRecord.emit(this.Record);
    }
  }

  public OnToggleEdit(): void {
    if (!this.CanEditRecord) {
      return;
    }
    this.IsEditing = true;
    this.SaveErrorMessage = null;
    this.cdr.markForCheck();
  }

  public OnCancelEdit(): void {
    this.IsEditing = false;
    this.SaveErrorMessage = null;
    void this.hydrateRecord();
  }

  public async OnSaveQuickEdit(): Promise<void> {
    if (!this.HydratedEntity || this.IsSaving) {
      return;
    }
    this.IsSaving = true;
    this.SaveErrorMessage = null;
    this.cdr.markForCheck();

    try {
      const ok = await this.HydratedEntity.Save();
      if (!ok) {
        this.SaveErrorMessage =
          this.HydratedEntity.LatestResult?.CompleteMessage?.trim() || 'Could not save record changes.';
        return;
      }
      this.IsEditing = false;
      this.RecordMutated.emit({ Record: this.HydratedEntity.GetAll() });
    } catch (error) {
      this.SaveErrorMessage = error instanceof Error ? error.message : String(error);
    } finally {
      this.IsSaving = false;
      this.cdr.markForCheck();
    }
  }

  public OnFieldValueChanged(): void {
    this.SaveErrorMessage = null;
    this.cdr.markForCheck();
  }

  public OnFormFieldNavigate(event: FormNavigationEvent): void {
    if (event.Kind === 'record') {
      const recordObj: Record<string, unknown> = {};
      for (const kv of event.PrimaryKey.KeyValuePairs) {
        recordObj[kv.FieldName] = kv.Value;
      }
      this.OpenRelatedRecord.emit({ entityName: event.EntityName, record: recordObj });
    }
  }

  public OnRelatedRecordNavigate(event: { EntityName: string; RecordID: string }): void {
    const targetEntity = this.EffectiveProvider.EntityByName(event.EntityName);
    const recordObj: Record<string, unknown> = {};
    if (targetEntity) {
      const ck = CompositeKey.FromURLSegment(targetEntity, event.RecordID);
      if (ck.KeyValuePairs.length > 0) {
        for (const kv of ck.KeyValuePairs) {
          recordObj[kv.FieldName] = kv.Value;
        }
      } else if (targetEntity.PrimaryKeys.length === 1) {
        recordObj[targetEntity.FirstPrimaryKey.Name] = event.RecordID; // first-pk-ok: guarded by targetEntity.PrimaryKeys.length === 1
      }
    }
    this.OpenRelatedRecord.emit({
      entityName: event.EntityName,
      record: recordObj,
    });
  }

  public ngOnDestroy(): void {
    this.clearSaveSubscription();
  }

  private async hydrateRecord(): Promise<void> {
    const entity = this.Entity;
    const rawRecord = this.Record;
    if (!entity || !rawRecord) {
      this.clearSaveSubscription();
      this.HydratedEntity = null;
      this.LoadErrorMessage = null;
      this.IsLoading = false;
      this.cdr.markForCheck();
      return;
    }

    const seq = ++this._loadSequence;
    const compositeKey: CompositeKey = BuildCompositeKey(rawRecord, entity);
    if (!compositeKey.HasValue) {
      this.HydratedEntity = null;
      this.LoadErrorMessage = 'Record key is missing.';
      this.IsLoading = false;
      this.cdr.markForCheck();
      return;
    }

    this.IsLoading = true;
    this.LoadErrorMessage = null;
    this.cdr.markForCheck();

    try {
      const provider = this.EffectiveProvider;
      const entityObject = await provider.GetEntityObject(entity.Name, provider.CurrentUser);
      const loaded = await entityObject.InnerLoad(compositeKey);
      if (seq !== this._loadSequence) {
        return;
      }
      if (!loaded) {
        this.HydratedEntity = null;
        this.LoadErrorMessage = `Could not load ${entity.DisplayNameOrName} record.`;
        return;
      }

      this.clearSaveSubscription();
      this.HydratedEntity = entityObject;
      this.SummaryFields = this.computeSummaryFields();
      this._entitySaveSub = entityObject.RegisterEventHandler((evt: BaseEntityEvent) => {
        if (evt?.type === 'save' && this.HydratedEntity === entityObject) {
          this.RecordMutated.emit({ Record: entityObject.GetAll() });
          this.cdr.markForCheck();
        }
      });

      if (this.CommentsCoordinator) {
        this.CommentsCoordinator.BindRecord(entityObject, provider);
      }
    } catch (error) {
      if (seq !== this._loadSequence) {
        return;
      }
      this.HydratedEntity = null;
      this.LoadErrorMessage = error instanceof Error ? error.message : String(error);
    } finally {
      if (seq === this._loadSequence) {
        this.IsLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  private clearSaveSubscription(): void {
    this._entitySaveSub?.unsubscribe();
    this._entitySaveSub = null;
  }

  private computeSummaryFields(): EntityFieldInfo[] {
    const entity = this.Entity;
    if (!entity) {
      return [];
    }
    const user = this.EffectiveProvider?.CurrentUser;
    const denied = user && entity.FieldLevelSecurityApplies
      ? entity.GetDeniedReadFields(user)
      : new Set<string>();

    const eligible = entity.Fields.filter(
      (f) =>
        !f.IsBinaryFieldType &&
        !f.Name.startsWith('__mj_') &&
        !denied.has(f.Name.trim().toLowerCase())
    );

    const prioritized = [...eligible].sort((a, b) => {
      const scoreA = (a.IsNameField ? 0 : 1) + (a.DefaultInView ? 0 : 2);
      const scoreB = (b.IsNameField ? 0 : 1) + (b.DefaultInView ? 0 : 2);
      if (scoreA !== scoreB) {
        return scoreA - scoreB;
      }
      return (a.Sequence ?? 0) - (b.Sequence ?? 0);
    });

    return prioritized.slice(0, INSPECTOR_MAX_SUMMARY_FIELDS);
  }
}

/**
 * Retains {@link RichRecordInspectorDrawerComponent} against tree-shaking so `@RegisterClass`
 * populates `BaseRecordDrawerDriver` -> `RECORD_DRAWER_DRIVER_KEY`.
 */
export function LoadRichRecordInspectorDrawer(): void {
  void RichRecordInspectorDrawerComponent;
}
