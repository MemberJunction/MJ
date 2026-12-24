import type { ChangeDetectorRef, EventEmitter } from '@angular/core';
import type {
  BaseEntity,
  EntityRelationshipInfo,
  IMetadataProvider,
  IRunQueryProvider,
  IRunViewProvider,
  RunViewParams,
  ValidationResult,
} from '@memberjunction/core';
import type { FormCompositionSnapshot } from '../chrome/form-composition-snapshot';
import type { FormToolbarItemConfig, FormToolbarItemKey } from '../types/form-toolbar-item';
import type { FormContext, FormWidthMode, RecordSavedEvent } from '../types/form-types';
import type { FormNavigationEvent } from '../types/navigation-events';
import type { BaseFormPanel } from './base-form-panel';

/**
 * Compile-time contract satisfied by both {@link BaseFormComponent} and
 * {@link EmbeddedFormPanelHostAdapter}, guaranteeing that every method and property
 * read by `BaseFormPanel`, `RelatedEntityGridPanelComponent`, and `InteractiveFormPanelComponent`
 * exists on embedded Grid Master-Detail hosts with zero type casts.
 */
export interface IFormPanelHost {
  /** @deprecated Legacy BaseFormComponent camelCase contract. */
  record: BaseEntity;
  readonly EditMode: boolean;
  readonly ChromeLayout: 'accordion' | 'left-nav';
  readonly UserCanEdit: boolean;
  readonly UserCanDelete: boolean;
  readonly UserCanCreate: boolean;
  readonly OwnsEntireFormBody: boolean;
  readonly DefaultWidthMode: FormWidthMode;
  readonly HasUnsavedChangesBeyondRecord: boolean;
  readonly ProviderToUse: IMetadataProvider;
  readonly RunViewToUse: IRunViewProvider;
  readonly RunQueryToUse: IRunQueryProvider;
  /** @deprecated Legacy BaseFormComponent camelCase contract. */
  readonly formContext: FormContext;
  /** @deprecated Legacy BaseFormComponent camelCase contract. */
  readonly cdr: ChangeDetectorRef | null;
  readonly Navigate: EventEmitter<FormNavigationEvent>;
  readonly EditModeChanged: EventEmitter<boolean>;
  readonly RecordSaved: EventEmitter<RecordSavedEvent>;
  readonly CompositionChanged: EventEmitter<FormCompositionSnapshot>;

  OnFormNavigate(event: FormNavigationEvent): void;
  SetSectionRowCount(sectionKey: string, rowCount: number): void;
  GetSectionRowCount(sectionKey: string): number | undefined;
  PeekSectionRowCount(sectionKey: string): number | undefined;
  IsSectionExpanded(sectionKey: string, defaultExpanded?: boolean): boolean;
  SetSectionExpanded(sectionKey: string, isExpanded: boolean): void;
  RegisterFormPanel(panel: BaseFormPanel): void;
  UnregisterFormPanel(panel: BaseFormPanel): void;

  RegisterToolbarItem(item: FormToolbarItemConfig): void;
  UnregisterToolbarItem(key: string): void;
  ConfigureToolbarItem(key: FormToolbarItemKey, overrides: Partial<FormToolbarItemConfig>): void;
  HideToolbarItem(key: FormToolbarItemKey): void;
  ShowToolbarItem(key: FormToolbarItemKey): void;
  DisableToolbarItem(key: FormToolbarItemKey, reason?: string): void;
  EnableToolbarItem(key: FormToolbarItemKey): void;
  SetToolbarItemOrder(key: FormToolbarItemKey, order: number): void;

  GetEntityRelationshipByRelatedEntityName(
    relatedEntityName: string,
    relatedEntityJoinField?: string,
  ): EntityRelationshipInfo | undefined;
  BuildRelationshipViewParams(
    relationship: EntityRelationshipInfo,
    filter?: string,
    maxRecords?: number,
  ): RunViewParams;
  BuildRelationshipViewParamsByEntityName(
    relatedEntityName: string,
    relatedEntityJoinField?: string,
  ): RunViewParams;
  BuildRelationshipViewParamsForJoinFields(
    relatedEntityName: string,
    joinFields: readonly string[],
  ): RunViewParams;
  NewRecordValues(relatedEntityName: string, relatedEntityJoinField?: string): Record<string, unknown>;

  /** @deprecated Legacy BaseFormComponent camelCase contract. */
  getFormWidthMode(): FormWidthMode;
  /** @deprecated Legacy BaseFormComponent camelCase contract. */
  getSectionDisplayOrder(sectionKey: string): number;
  /** @deprecated Legacy BaseFormComponent camelCase contract. */
  getSectionOrderIndex(sectionKey: string): number | null;
  GetSectionPanelHeight(sectionKey: string): number | undefined;
  RefreshRecord(): Promise<boolean>;
  SaveRecord(stopEditModeAfterSave?: boolean): Promise<boolean>;
  CancelEdit(): void;
  EndEditMode(): void;
  Validate(): ValidationResult;
}
