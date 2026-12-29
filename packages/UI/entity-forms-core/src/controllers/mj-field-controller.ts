import {
  EntityFieldInfo,
  EntityFieldTSType,
  EntityInfo,
  RunView,
  type PlatformSQL,
} from '@memberjunction/core';
import {
  ComputeFieldLinkHref,
  FormatFieldValue,
  IsFieldValueEmpty,
  ResolveFormEnableRecordLinks,
  type FieldRenderDescriptor,
  type FormFieldSchema,
  type ForeignKeyTargetDescriptor,
} from '@memberjunction/forms-core';
import { EscapeSQLString, NormalizeUUID } from '@memberjunction/global';
import { MJFormSchemaAdapter } from '../schema/mj-form-schema-adapter.js';
import type { MJFormController } from './mj-form-controller.js';

const DEFAULT_FK_LOOKUP_MAX_ROWS = 25; // Bounds autocomplete dropdown option list per search query
const DEFAULT_FK_DEBOUNCE_MS = 200; // Prevents excessive RunView round-trips while typing in FK pickers

export interface ForeignKeyLookupOption {
  RecordId: string;
  DisplayText: string;
  Subtitle?: string;
  EntityName: string;
}

export interface MJFieldLookupState {
  Query: string;
  IsSearching: boolean;
  Options: readonly ForeignKeyLookupOption[];
  Error: string | null;
}

export interface MJFieldControllerOptions {
  MaxLookupRows?: number;
  DebounceMs?: number;
}

/**
 * Headless L2 field state & Foreign-Key lookup controller bound to an `MJFormController`.
 * Zero constructor side effects: lazily attaches to `formController` on first `Subscribe()`
 * and detaches when the last listener unsubscribes, making it React 19 StrictMode & Concurrent safe.
 */
export class MJFieldController {
  private readonly formController: MJFormController;
  private readonly fieldName: string;
  private readonly maxLookupRows: number;
  private readonly debounceMs: number;
  private readonly listeners = new Set<() => void>();
  private readonly fkDisplayCache = new Map<string, string>();

  private lookupQuery = '';
  private lookupIsSearching = false;
  private lookupOptions: ForeignKeyLookupOption[] = [];
  private lookupError: string | null = null;
  private lookupStateCache: MJFieldLookupState | null = null;
  private descriptorCache: FieldRenderDescriptor | null = null;
  private lastFormRevision = -1;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private searchGeneration = 0;
  private unsubscribeForm: (() => void) | null = null;

  constructor(
    formController: MJFormController,
    fieldName: string,
    options: MJFieldControllerOptions = {},
  ) {
    this.formController = formController;
    this.fieldName = fieldName;
    this.maxLookupRows = options.MaxLookupRows ?? DEFAULT_FK_LOOKUP_MAX_ROWS;
    this.debounceMs = options.DebounceMs ?? DEFAULT_FK_DEBOUNCE_MS;
  }

  /** Subscribes to descriptor or FK lookup state changes (lazily attaches to formController). */
  public Subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    if (!this.unsubscribeForm) {
      this.unsubscribeForm = this.formController.Subscribe(() => {
        this.descriptorCache = null;
        this.notifyListeners();
      });
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.detachFormSubscription();
      }
    };
  }

  /** Computes (and caches per form revision) the UI-ready `FieldRenderDescriptor`. */
  public GetDescriptor(): FieldRenderDescriptor | null {
    const snap = this.formController.GetSnapshot();
    if (this.descriptorCache && this.lastFormRevision === snap.Revision) {
      return this.descriptorCache;
    }

    if (!snap.Schema || !snap.EntityInfo || !snap.Record) {
      return null;
    }

    const fieldSchema = this.findFieldSchema(snap.Schema);
    const fieldInfo = snap.EntityInfo.Fields.find((f) => f.Name === this.fieldName);
    if (!fieldSchema || !fieldInfo) {
      return null;
    }

    const canRead = MJFormSchemaAdapter.CanUserReadField(
      fieldInfo,
      snap.EntityInfo,
      this.formController.ContextUser,
    );
    const canWrite = MJFormSchemaAdapter.CanUserWriteField(
      fieldInfo,
      snap.EntityInfo,
      this.formController.ContextUser,
      snap.IsNewRecord,
    );

    const rawValue = canRead ? snap.Record.Get(this.fieldName) : null;
    const isEmpty = IsFieldValueEmpty(rawValue);
    const fkDisplayText = canRead ? this.resolveFkDisplayFromRecord(snap.Record, fieldInfo, rawValue) : null;
    const formattedValue = canRead ? FormatFieldValue(fieldSchema, rawValue, fkDisplayText) : '';
    const isDirty = snap.DirtyFields.includes(this.fieldName);
    const errors = snap.ValidationErrors.filter((err) => err.Source === this.fieldName);

    const enableLinks = ResolveFormEnableRecordLinks(snap.Config);
    let fkTarget: ForeignKeyTargetDescriptor | null = null;
    if (canRead && !isEmpty && fieldSchema.RelatedEntityName && enableLinks) {
      fkTarget = {
        EntityName: fieldSchema.RelatedEntityName,
        RecordId: String(rawValue),
        DisplayText: formattedValue || String(rawValue),
      };
    }

    const descriptor: FieldRenderDescriptor = {
      Field: fieldSchema,
      RawValue: rawValue,
      FormattedValue: formattedValue,
      DisplayValue: isEmpty ? '' : formattedValue,
      EditMode: snap.EditMode,
      EffectiveReadOnly: !snap.EditMode || fieldSchema.ReadOnly || !canWrite,
      CanRead: canRead,
      IsDirty: isDirty,
      IsEmpty: isEmpty,
      IsRequiredEmpty: fieldSchema.Required && isEmpty,
      Errors: errors,
      LinkHref: canRead ? ComputeFieldLinkHref(fieldSchema, rawValue) : null,
      ForeignKeyTarget: fkTarget,
    };

    this.lastFormRevision = snap.Revision;
    this.descriptorCache = descriptor;
    return descriptor;
  }

  /** Returns the current FK autocomplete search state snapshot. */
  public GetLookupState(): MJFieldLookupState {
    if (this.lookupStateCache) {
      return this.lookupStateCache;
    }
    this.lookupStateCache = {
      Query: this.lookupQuery,
      IsSearching: this.lookupIsSearching,
      Options: this.lookupOptions,
      Error: this.lookupError,
    };
    return this.lookupStateCache;
  }

  /** Updates the field value through the bound `MJFormController`. */
  public SetValue(rawInput: unknown, fkDisplayText?: string): boolean {
    if (fkDisplayText && !IsFieldValueEmpty(rawInput)) {
      const cacheKey = this.fkCacheKey(String(rawInput));
      if (cacheKey) {
        this.fkDisplayCache.set(cacheKey, fkDisplayText);
      }
    }
    const changed = this.formController.SetFieldValue(this.fieldName, rawInput);
    if (changed) {
      this.descriptorCache = null;
      this.notifyListeners();
    }
    return changed;
  }

  /** Debounces an FK search request for interactive autocomplete typing. */
  public ScheduleForeignKeySearch(query: string): void {
    this.lookupQuery = query;
    this.lookupStateCache = null;
    this.notifyListeners();

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      void this.SearchForeignKey(query);
    }, this.debounceMs);
  }

  /** Executes an immediate FK search against the related entity using `RunView.FromMetadataProvider`. */
  public async SearchForeignKey(query: string): Promise<readonly ForeignKeyLookupOption[]> {
    const snap = this.formController.GetSnapshot();
    const fieldInfo = snap.EntityInfo?.Fields.find((f) => f.Name === this.fieldName);
    const relatedEntityName = fieldInfo?.RelatedEntity;
    if (!fieldInfo || !relatedEntityName) {
      return [];
    }

    const relatedEntity = this.formController.Provider.EntityByName(relatedEntityName);
    const fkTargetFieldName = fieldInfo.RelatedEntityFieldName || relatedEntity?.FirstPrimaryKey?.Name; // first-pk-ok: MJ foreign-key fields reference a single target column
    if (!relatedEntity || !fkTargetFieldName) {
      return [];
    }

    const generation = ++this.searchGeneration;
    this.lookupQuery = query;
    this.lookupIsSearching = true;
    this.lookupError = null;
    this.lookupStateCache = null;
    this.notifyListeners();

    try {
      const pkFieldName = fkTargetFieldName;
      const nameField = relatedEntity.NameField;
      const searchFields = this.collectSearchableStringFields(relatedEntity);
      const extraFilter = this.buildForeignKeySearchFilter(
        query,
        searchFields,
        fieldInfo.RelatedEntityFilter,
      );

      const fieldsToFetch = Array.from(
        new Set([
          pkFieldName,
          ...(nameField ? [nameField.Name] : []),
          ...searchFields.slice(0, 2),
        ]),
      );

      const rv = RunView.FromMetadataProvider(this.formController.Provider);
      const result = await rv.RunView<Record<string, unknown>>(
        {
          EntityName: relatedEntityName,
          ExtraFilter: extraFilter,
          OrderBy: fieldInfo.RelatedEntityOrderBy || (nameField ? nameField.Name : pkFieldName),
          MaxRows: this.maxLookupRows,
          Fields: fieldsToFetch,
          ResultType: 'simple',
        },
        this.formController.ContextUser ?? undefined,
      );

      if (generation !== this.searchGeneration) {
        return [];
      }

      if (!result.Success) {
        throw new Error(result.ErrorMessage || `Failed to search ${relatedEntityName}`);
      }

      const subtitleField = searchFields.find((f) => f !== nameField?.Name && f !== pkFieldName);
      const options: ForeignKeyLookupOption[] = (result.Results ?? []).map((row) => {
        const recordId = String(row[pkFieldName] ?? '');
        const displayRaw = nameField ? row[nameField.Name] : row[pkFieldName];
        const displayText = IsFieldValueEmpty(displayRaw) ? recordId : String(displayRaw);
        const subRaw = subtitleField ? row[subtitleField] : undefined;
        const subtitle = !IsFieldValueEmpty(subRaw) ? String(subRaw) : undefined;

        const cacheKey = this.fkCacheKey(recordId, relatedEntityName);
        if (cacheKey) {
          this.fkDisplayCache.set(cacheKey, displayText);
        }

        return {
          RecordId: recordId,
          DisplayText: displayText,
          Subtitle: subtitle,
          EntityName: relatedEntityName,
        };
      });

      this.lookupIsSearching = false;
      this.lookupOptions = options;
      this.lookupStateCache = null;
      this.notifyListeners();
      return options;
    } catch (error) {
      if (generation !== this.searchGeneration) {
        return [];
      }
      this.lookupIsSearching = false;
      this.lookupError = error instanceof Error ? error.message : String(error);
      this.lookupOptions = [];
      this.lookupStateCache = null;
      this.notifyListeners();
      return [];
    }
  }

  /** Resolves and caches the display name of an FK record ID via a targeted RunView lookup. */
  public async ResolveForeignKeyDisplayName(recordId: string): Promise<string | null> {
    if (IsFieldValueEmpty(recordId)) return null;
    const snap = this.formController.GetSnapshot();
    const fieldInfo = snap.EntityInfo?.Fields.find((f) => f.Name === this.fieldName);
    const relatedEntityName = fieldInfo?.RelatedEntity;
    if (!relatedEntityName) return null;

    const cacheKey = this.fkCacheKey(recordId, relatedEntityName);
    if (cacheKey && this.fkDisplayCache.has(cacheKey)) {
      return this.fkDisplayCache.get(cacheKey) ?? null;
    }

    const relatedEntity = this.formController.Provider.EntityByName(relatedEntityName);
    const pkFieldName = fieldInfo.RelatedEntityFieldName || relatedEntity?.FirstPrimaryKey?.Name; // first-pk-ok: MJ foreign-key fields reference a single target column
    if (!relatedEntity || !pkFieldName || !relatedEntity.NameField) {
      return null;
    }

    try {
      const nameFieldName = relatedEntity.NameField.Name;
      const escapedId = EscapeSQLString(recordId);

      const rv = RunView.FromMetadataProvider(this.formController.Provider);
      const result = await rv.RunView<Record<string, unknown>>(
        {
          EntityName: relatedEntityName,
          ExtraFilter: `[${pkFieldName}] = '${escapedId}'`,
          Fields: [pkFieldName, nameFieldName],
          MaxRows: 1,
          ResultType: 'simple',
        },
        this.formController.ContextUser ?? undefined,
      );

      if (!result.Success || !result.Results || result.Results.length === 0) {
        return null;
      }

      const firstRow = result.Results[0];
      const displayVal = firstRow ? firstRow[nameFieldName] : null;
      if (IsFieldValueEmpty(displayVal)) return null;
      const text = String(displayVal);
      if (cacheKey) {
        this.fkDisplayCache.set(cacheKey, text);
      }
      this.descriptorCache = null;
      this.notifyListeners();
      return text;
    } catch {
      return null;
    }
  }

  /** Cancels pending debounce timers and in-flight searches without detaching listeners. */
  public CancelPendingSearch(): void {
    this.searchGeneration++;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  /** Cleans up timers, cancels in-flight searches, and detaches subscriptions. */
  public Destroy(): void {
    this.searchGeneration++;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.detachFormSubscription();
    this.listeners.clear();
  }

  private detachFormSubscription(): void {
    if (this.unsubscribeForm) {
      this.unsubscribeForm();
      this.unsubscribeForm = null;
    }
  }

  private resolveFkDisplayFromRecord(
    record: { Get: (name: string) => unknown },
    fieldInfo: EntityFieldInfo,
    rawValue: unknown,
  ): string | null {
    if (IsFieldValueEmpty(rawValue) || !fieldInfo.RelatedEntity) {
      return null;
    }
    const cacheKey = this.fkCacheKey(String(rawValue), fieldInfo.RelatedEntity);
    if (cacheKey && this.fkDisplayCache.has(cacheKey)) {
      return this.fkDisplayCache.get(cacheKey) ?? null;
    }
    if (fieldInfo.RelatedEntityNameFieldMap) {
      const entityInfo = this.formController.GetSnapshot().EntityInfo;
      const joinedFieldInfo = entityInfo?.Fields.find(
        (f) => f.Name.toLowerCase() === fieldInfo.RelatedEntityNameFieldMap?.toLowerCase(),
      );
      if (
        !joinedFieldInfo ||
        !entityInfo ||
        MJFormSchemaAdapter.CanUserReadField(joinedFieldInfo, entityInfo, this.formController.ContextUser)
      ) {
        const joined = record.Get(fieldInfo.RelatedEntityNameFieldMap);
        if (!IsFieldValueEmpty(joined)) {
          return String(joined);
        }
      }
    }
    return null;
  }

  private fkCacheKey(recordId: string, relatedEntityName?: string): string | null {
    const entity =
      relatedEntityName ??
      this.formController.GetSnapshot().EntityInfo?.Fields.find((f) => f.Name === this.fieldName)
        ?.RelatedEntity;
    if (!entity) return null;
    return `${entity.toLowerCase()}::${NormalizeUUID(recordId)}`;
  }

  private collectSearchableStringFields(relatedEntity: EntityInfo): string[] {
    const names: string[] = [];
    if (relatedEntity.NameField && relatedEntity.NameField.TSType === EntityFieldTSType.String) {
      names.push(relatedEntity.NameField.Name);
    }
    for (const f of relatedEntity.Fields) {
      if (
        f.DefaultInView &&
        f.TSType === EntityFieldTSType.String &&
        !f.IsPrimaryKey &&
        !names.includes(f.Name)
      ) {
        names.push(f.Name);
      }
    }
    return names;
  }

  private buildForeignKeySearchFilter(
    query: string,
    searchFields: readonly string[],
    baseFilter?: string | null,
  ): string | PlatformSQL {
    const baseClause = baseFilter && baseFilter.trim().length > 0 ? `(${baseFilter.trim()})` : '';
    const trimmed = query.trim();
    if (trimmed.length === 0 || searchFields.length === 0) {
      return baseClause;
    }
    // Dialect-specific LIKE escaping so PostgreSQL gets case-insensitive ILIKE with backslash ESCAPE
    const sqlServerEscaped = EscapeSQLString(trimmed).replace(/[\[%_]/g, (ch) => `[${ch}]`);
    const pgEscaped = EscapeSQLString(trimmed).replace(/[\\%_]/g, (ch) => `\\${ch}`);
    const sqlServerOr = searchFields.map((field) => `[${field}] LIKE N'%${sqlServerEscaped}%'`).join(' OR ');
    const pgOr = searchFields.map((field) => `"${field}" ILIKE '%${pgEscaped}%' ESCAPE '\\'`).join(' OR ');
    const sqlServerFilter = baseClause ? `${baseClause} AND (${sqlServerOr})` : `(${sqlServerOr})`;
    const pgFilter = baseClause ? `${baseClause} AND (${pgOr})` : `(${pgOr})`;
    return {
      default: sqlServerFilter,
      sqlserver: sqlServerFilter,
      postgresql: pgFilter,
    };
  }

  private findFieldSchema(schema: {
    Sections: readonly { Fields: readonly FormFieldSchema[] }[];
    SystemSection?: { Fields: readonly FormFieldSchema[] };
  }): FormFieldSchema | undefined {
    for (const section of schema.Sections) {
      const found = section.Fields.find((f) => f.Name === this.fieldName);
      if (found) return found;
    }
    return schema.SystemSection?.Fields.find((f) => f.Name === this.fieldName);
  }

  private notifyListeners(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}
