import { ChangeDetectorRef, EventEmitter } from '@angular/core';
import {
  BaseEntity,
  CompositeKey,
  EntityInfo,
  EntityRelationshipInfo,
  IMetadataProvider,
  IRunQueryProvider,
  IRunViewProvider,
  RunQuery,
  RunView,
  RunViewParams,
  ValidationResult,
} from '@memberjunction/core';
import type { FormDetailNavigationEvent } from '@memberjunction/viewing-core';
import type { FormCompositionSnapshot } from '../chrome/form-composition-snapshot';
import type { BaseFormPanel } from '../panel-slot/base-form-panel';
import type { IFormPanelHost } from '../panel-slot/form-panel-host.interface';
import type { FormToolbarItemConfig, FormToolbarItemKey } from '../types/form-toolbar-item';
import type { FormContext, FormWidthMode, RecordSavedEvent } from '../types/form-types';
import type { FormNavigationEvent } from '../types/navigation-events';

/** Options configuring an {@link EmbeddedFormPanelHostAdapter}. */
export interface EmbeddedFormPanelHostAdapterOptions {
  readonly Record: BaseEntity;
  readonly Provider: IMetadataProvider;
  readonly FormContext: FormContext;
  readonly Cdr?: ChangeDetectorRef | null;
  readonly OnNavigate?: (event: FormDetailNavigationEvent) => void;
  readonly OnRowCountChange?: (rowCount: number) => void;
}

function extractRecordKeyInfo(pk: CompositeKey): { RecordKey: string; PrimaryKeyField?: string } {
  const pairs = pk.KeyValuePairs ?? [];
  if (pairs.length > 1) {
    return {
      RecordKey: pk.ToConcatenatedString(),
      PrimaryKeyField: pairs[0]?.FieldName,
    };
  }
  const first = pairs[0];
  if (first && first.Value !== null && first.Value !== undefined && String(first.Value).trim().length > 0) {
    return {
      RecordKey: String(first.Value),
      PrimaryKeyField: first.FieldName,
    };
  }
  return { RecordKey: pk.ToConcatenatedString() };
}

function stripJoinBrackets(value: string | null | undefined): string {
  return (value ?? '').trim().replace(/^[\["]|[\]"]$/g, '');
}

function isRunViewProvider(provider: IMetadataProvider): provider is IMetadataProvider & IRunViewProvider {
  return 'RunView' in provider && 'RunViews' in provider;
}

function isRunQueryProvider(provider: IMetadataProvider): provider is IMetadataProvider & IRunQueryProvider {
  return 'RunQuery' in provider && 'RunQueries' in provider;
}

/**
 * Lightweight host adapter satisfying the full `BaseFormComponent` contract that
 * standalone `BaseFormPanel`, `RelatedEntityGridPanelComponent`, and
 * `InteractiveFormPanelComponent` instances call when embedded inside a Grid Master-Detail row.
 *
 * Keeps panels strictly read-only (`EditMode = false`), expands all sections
 * unconditionally (`IsSectionExpanded() => true`), handles toolbar registrations cleanly
 * as no-ops, delegates relationship view params to `EntityInfo`, aggregates section row counts
 * to the detail tab badge, and forwards record navigation events to the grid host.
 */
export class EmbeddedFormPanelHostAdapter implements IFormPanelHost {
  public Record: BaseEntity;
  public readonly Provider: IMetadataProvider;
  public readonly EditMode = false;
  public readonly ChromeLayout: 'accordion' | 'left-nav' = 'accordion';
  public readonly UserCanEdit = false;
  public readonly UserCanDelete = false;
  public readonly UserCanCreate = false;
  public readonly OwnsEntireFormBody = false;
  public readonly DefaultWidthMode: FormWidthMode = 'full-width';
  public readonly HasUnsavedChangesBeyondRecord = false;
  public readonly EmbeddedFormContext: FormContext;
  public Cdr: ChangeDetectorRef | null;

  public readonly Navigate = new EventEmitter<FormNavigationEvent>();
  public readonly EditModeChanged = new EventEmitter<boolean>();
  public readonly RecordSaved = new EventEmitter<RecordSavedEvent>();
  public readonly CompositionChanged = new EventEmitter<FormCompositionSnapshot>();
  public readonly SectionRowCountChanged = new EventEmitter<{
    SectionKey: string;
    RowCount: number;
    Previous: number | undefined;
  }>();

  private readonly onNavigate?: (event: FormDetailNavigationEvent) => void;
  private readonly onRowCountChange?: (rowCount: number) => void;
  private readonly sectionRowCounts = new Map<string, number>();
  private readonly panels = new Set<BaseFormPanel>();
  private readonly navSubscription: { unsubscribe: () => void };

  constructor(options: EmbeddedFormPanelHostAdapterOptions) {
    this.Record = options.Record;
    this.Provider = options.Provider;
    this.EmbeddedFormContext = options.FormContext;
    this.Cdr = options.Cdr ?? null;
    this.onNavigate = options.OnNavigate;
    this.onRowCountChange = options.OnRowCountChange;

    this.navSubscription = this.Navigate.subscribe((event) => {
      this.forwardNavigation(event);
    });
  }

  /** @deprecated BaseFormComponent legacy camelCase contract — use {@link Record}. */
  public get record(): BaseEntity {
    return this.Record;
  }
  /** @deprecated BaseFormComponent legacy camelCase contract — use {@link Record}. */
  public set record(value: BaseEntity) {
    this.Record = value;
  }

  /** @deprecated BaseFormComponent legacy camelCase contract — use {@link Cdr}. */
  public get cdr(): ChangeDetectorRef | null {
    return this.Cdr;
  }

  /** @deprecated BaseFormComponent legacy camelCase contract — use {@link EmbeddedFormContext}. */
  public get formContext(): FormContext {
    return this.EmbeddedFormContext;
  }

  public get EntityInfo(): EntityInfo | undefined {
    return this.Record?.EntityInfo;
  }

  public get ProviderToUse(): IMetadataProvider {
    return this.Provider;
  }

  public get RunViewToUse(): IRunViewProvider {
    return isRunViewProvider(this.Provider) ? this.Provider : RunView.Provider;
  }

  public get RunQueryToUse(): IRunQueryProvider {
    return isRunQueryProvider(this.Provider) ? this.Provider : RunQuery.Provider;
  }

  public SetCdr(cdr: ChangeDetectorRef | null): void {
    this.Cdr = cdr;
  }

  public UpdateRecord(nextRecord: BaseEntity): void {
    this.Record = nextRecord;
    this.Cdr?.markForCheck();
  }

  public OnFormNavigate(event: FormNavigationEvent): void {
    this.Navigate.emit(event);
  }

  public SetSectionRowCount(sectionKey: string, rowCount: number): void {
    const previous = this.sectionRowCounts.get(sectionKey);
    this.sectionRowCounts.set(sectionKey, rowCount);
    if (previous !== rowCount) {
      this.SectionRowCountChanged.emit({ SectionKey: sectionKey, RowCount: rowCount, Previous: previous });
    }
    let total = 0;
    for (const count of this.sectionRowCounts.values()) {
      if (Number.isFinite(count) && count >= 0) {
        total += count;
      }
    }
    this.onRowCountChange?.(total);
  }

  public GetSectionRowCount(sectionKey: string): number | undefined {
    return this.sectionRowCounts.get(sectionKey);
  }

  public PeekSectionRowCount(sectionKey: string): number | undefined {
    return this.sectionRowCounts.get(sectionKey);
  }

  public IsSectionExpanded(_sectionKey: string, _defaultExpanded?: boolean): boolean {
    return true;
  }

  public SetSectionExpanded(_sectionKey: string, _isExpanded: boolean): void {
    // Embedded detail panels remain expanded; no persisted form state mutation
  }

  public RegisterFormPanel(panel: BaseFormPanel): void {
    this.panels.add(panel);
  }

  public UnregisterFormPanel(panel: BaseFormPanel): void {
    this.panels.delete(panel);
  }

  // ---- Toolbar APIs (no-op in read-only embedded detail row) ----

  public RegisterToolbarItem(_item: FormToolbarItemConfig): void {}
  public UnregisterToolbarItem(_key: string): void {}
  public ConfigureToolbarItem(_key: FormToolbarItemKey, _overrides: Partial<FormToolbarItemConfig>): void {}
  public HideToolbarItem(_key: FormToolbarItemKey): void {}
  public ShowToolbarItem(_key: FormToolbarItemKey): void {}
  public DisableToolbarItem(_key: FormToolbarItemKey, _reason?: string): void {}
  public EnableToolbarItem(_key: FormToolbarItemKey): void {}
  public SetToolbarItemOrder(_key: FormToolbarItemKey, _order: number): void {}

  // ---- Relationship RunViewParam builders (used by RelatedEntityGridPanelComponent and BizApps panels) ----

  public GetEntityRelationshipByRelatedEntityName(
    relatedEntityName: string,
    relatedEntityJoinField?: string,
  ): EntityRelationshipInfo | undefined {
    const relationships = this.Record?.EntityInfo?.RelatedEntities ?? [];
    const targetEntity = relatedEntityName.trim().toLowerCase();
    const targetJoin = stripJoinBrackets(relatedEntityJoinField).toLowerCase();
    return relationships.find((r) => {
      if ((r.RelatedEntity ?? '').trim().toLowerCase() !== targetEntity) {
        return false;
      }
      if (!targetJoin) {
        return true;
      }
      return stripJoinBrackets(r.RelatedEntityJoinField).toLowerCase() === targetJoin;
    });
  }

  public BuildRelationshipViewParams(
    relationship: EntityRelationshipInfo,
    filter?: string,
    maxRecords?: number,
  ): RunViewParams {
    if (!this.Record) {
      return {};
    }
    return EntityInfo.BuildRelationshipViewParams(this.Record, relationship, filter, maxRecords);
  }

  public BuildRelationshipViewParamsByEntityName(
    relatedEntityName: string,
    relatedEntityJoinField?: string,
  ): RunViewParams {
    const eri = this.GetEntityRelationshipByRelatedEntityName(relatedEntityName, relatedEntityJoinField);
    if (eri) {
      return this.BuildRelationshipViewParams(eri);
    }
    return {};
  }

  public BuildRelationshipViewParamsForJoinFields(
    relatedEntityName: string,
    joinFields: readonly string[],
  ): RunViewParams {
    if (!this.Record) {
      return {};
    }
    return EntityInfo.BuildRelationshipViewParamsForJoinFields(this.Record, relatedEntityName, [...joinFields]);
  }

  public NewRecordValues(relatedEntityName: string, relatedEntityJoinField?: string): Record<string, unknown> {
    if (!this.Record) {
      return {};
    }
    if (relatedEntityJoinField) {
      const eri = this.GetEntityRelationshipByRelatedEntityName(relatedEntityName, relatedEntityJoinField);
      if (eri) {
        return EntityInfo.BuildRelationshipNewRecordValues(this.Record, eri);
      }
      return EntityInfo.BuildRelationshipNewRecordValuesForJoinFields(this.Record, [relatedEntityJoinField]);
    }
    const matches = (this.Record.EntityInfo?.RelatedEntities ?? []).filter(
      (x) => (x.RelatedEntity ?? '').trim().toLowerCase() === relatedEntityName.trim().toLowerCase(),
    );
    if (matches.length === 0) {
      return {};
    }
    if (matches.length === 1) {
      return EntityInfo.BuildRelationshipNewRecordValues(this.Record, matches[0]!);
    }
    return EntityInfo.BuildRelationshipNewRecordValuesForJoinFields(
      this.Record,
      matches.map((m) => m.RelatedEntityJoinField),
    );
  }

  // ---- Layout / Lifecycle APIs ----

  public GetFormWidthMode(): FormWidthMode {
    return this.DefaultWidthMode;
  }

  /** @deprecated BaseFormComponent legacy camelCase contract — use {@link GetFormWidthMode}. */
  public getFormWidthMode(): FormWidthMode {
    return this.GetFormWidthMode();
  }

  public GetSectionDisplayOrder(_sectionKey: string): number {
    return 0;
  }

  /** @deprecated BaseFormComponent legacy camelCase contract — use {@link GetSectionDisplayOrder}. */
  public getSectionDisplayOrder(sectionKey: string): number {
    return this.GetSectionDisplayOrder(sectionKey);
  }

  public GetSectionOrderIndex(_sectionKey: string): number | null {
    return null;
  }

  /** @deprecated BaseFormComponent legacy camelCase contract — use {@link GetSectionOrderIndex}. */
  public getSectionOrderIndex(sectionKey: string): number | null {
    return this.GetSectionOrderIndex(sectionKey);
  }

  public GetSectionPanelHeight(_sectionKey: string): number | undefined {
    return undefined;
  }

  public async RefreshRecord(): Promise<boolean> {
    return true;
  }

  public async SaveRecord(_stopEditModeAfterSave?: boolean): Promise<boolean> {
    return false;
  }

  public CancelEdit(): void {}

  public EndEditMode(): void {}

  public Validate(): ValidationResult {
    return new ValidationResult();
  }

  public NotifyRecordChanged(): void {
    this.Cdr?.markForCheck();
  }

  public Dispose(): void {
    this.navSubscription.unsubscribe();
    this.panels.clear();
    this.sectionRowCounts.clear();
  }

  private forwardNavigation(event: FormNavigationEvent): void {
    if (!this.onNavigate) {
      return;
    }
    if (event.Kind === 'record' || event.Kind === 'entity-hierarchy') {
      const keyInfo = extractRecordKeyInfo(event.PrimaryKey);
      this.onNavigate({
        EntityName: event.EntityName,
        RecordKey: keyInfo.RecordKey,
        ...(keyInfo.PrimaryKeyField ? { PrimaryKeyField: keyInfo.PrimaryKeyField } : {}),
        PrimaryKey: event.PrimaryKey,
      });
    }
  }
}
