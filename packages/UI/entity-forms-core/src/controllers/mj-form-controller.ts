import {
  BaseEntity,
  CompositeKey,
  EntityInfo,
  EntityPermissionType,
  Metadata,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import {
  BeforeCancelFormEventArgs,
  BeforeDeleteFormEventArgs,
  BeforeNavigateFormEventArgs,
  BeforeRefreshFormEventArgs,
  BeforeSaveFormEventArgs,
  CoerceFieldValue,
  IsFieldValueEmpty,
  MergeFieldValidationResults,
  type AfterDeleteFormEventArgs,
  type AfterSaveFormEventArgs,
  type FieldValidationError,
  type FieldValueChangedEventArgs,
  type FormConfigSpec,
  type FormNotificationPayload,
  type FormSaveResult,
  type FormValidationResult,
  type IFormLayoutSchema,
} from '@memberjunction/forms-core';
import { MJFormSchemaAdapter } from '../schema/mj-form-schema-adapter.js';

const DEFAULT_NOTIFICATION_DURATION_MS = 3500; // Standard transient toast visibility duration

export type FormValidatorFn = () => FormValidationResult | Promise<FormValidationResult>;

export interface MJFormEventMap {
  BeforeSave: BeforeSaveFormEventArgs;
  AfterSave: AfterSaveFormEventArgs;
  BeforeDelete: BeforeDeleteFormEventArgs;
  AfterDelete: AfterDeleteFormEventArgs;
  BeforeCancel: BeforeCancelFormEventArgs;
  BeforeRefresh: BeforeRefreshFormEventArgs;
  BeforeNavigate: BeforeNavigateFormEventArgs;
  FieldValueChanged: FieldValueChangedEventArgs;
  Notification: FormNotificationPayload;
}

export type MJFormEventName = keyof MJFormEventMap;
export type MJFormEventHandler<K extends MJFormEventName> = (args: MJFormEventMap[K]) => void;

export interface MJFormPermissionsSnapshot {
  CanRead: boolean;
  CanCreate: boolean;
  CanEdit: boolean;
  CanDelete: boolean;
}

export interface MJFormStateSnapshot {
  EntityName: string;
  RecordId: string;
  RecordDisplayName: string;
  Record: BaseEntity | null;
  EntityInfo: EntityInfo | null;
  Schema: IFormLayoutSchema | null;
  IsLoading: boolean;
  IsSaving: boolean;
  IsDeleting: boolean;
  IsNewRecord: boolean;
  EditMode: boolean;
  IsDirty: boolean;
  DirtyFields: readonly string[];
  ValidationErrors: readonly FieldValidationError[];
  ValidationRevision: number;
  LoadError: string | null;
  Permissions: MJFormPermissionsSnapshot;
  Config: FormConfigSpec;
  Revision: number;
}

export interface MJFormControllerOptions {
  Provider?: IMetadataProvider;
  ContextUser?: UserInfo | null;
  Config?: FormConfigSpec;
  HiddenFieldNames?: readonly string[];
  ClaimedFields?: ReadonlyMap<string, string>;
}

/**
 * Headless L2 record lifecycle state machine wrapping MemberJunction `BaseEntity`
 * and `IMetadataProvider`. Framework-agnostic; exposes `GetSnapshot()` + `Subscribe()`
 * for Angular, React (`useSyncExternalStore`), and Svelte 5 (`$state`).
 */
export class MJFormController {
  private readonly provider: IMetadataProvider;
  private readonly contextUser: UserInfo | null;
  private hiddenFieldNames: readonly string[];
  private claimedFields: ReadonlyMap<string, string>;
  private readonly listeners = new Set<() => void>();
  private readonly validators = new Map<string, FormValidatorFn>();
  private readonly eventHandlers = new Map<MJFormEventName, Set<(args: unknown) => void>>();

  private record: BaseEntity | null = null;
  private entityInfo: EntityInfo | null = null;
  private schema: IFormLayoutSchema | null = null;
  private config: FormConfigSpec;
  private isLoading = false;
  private isSaving = false;
  private isDeleting = false;
  private editMode = false;
  private validationErrors: FieldValidationError[] = [];
  private validationRevision = 0;
  private loadError: string | null = null;
  private revision = 0;
  private loadGeneration = 0;
  private snapshotCache: MJFormStateSnapshot | null = null;
  private permissionsCache: MJFormPermissionsSnapshot | null = null;
  private destroyed = false;

  constructor(options: MJFormControllerOptions = {}) {
    this.provider = options.Provider ?? Metadata.Provider;
    this.contextUser = options.ContextUser ?? this.provider.CurrentUser ?? null;
    this.config = options.Config ?? {};
    this.hiddenFieldNames = options.HiddenFieldNames ?? [];
    this.claimedFields = options.ClaimedFields ?? new Map();
  }

  /** Active metadata provider bound to this controller instance. */
  public get Provider(): IMetadataProvider {
    return this.provider;
  }

  /** Active user used for permission and FLS checks. */
  public get ContextUser(): UserInfo | null {
    return this.contextUser;
  }

  /** Subscribes to immutable state snapshot updates. Returns an unsubscribe callback. */
  public Subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Subscribes to a typed lifecycle event (`BeforeSave`, `AfterSave`, `BeforeNavigate`, etc.). */
  public On<K extends MJFormEventName>(eventName: K, handler: MJFormEventHandler<K>): () => void {
    let set = this.eventHandlers.get(eventName);
    if (!set) {
      set = new Set();
      this.eventHandlers.set(eventName, set);
    }
    const wrapped = handler as (args: unknown) => void;
    set.add(wrapped);
    return () => {
      set?.delete(wrapped);
    };
  }

  /** Registers an external contribution/panel validator folded into `Validate()`. */
  public RegisterValidator(key: string, validator: FormValidatorFn): () => void {
    this.validators.set(key, validator);
    return () => {
      this.validators.delete(key);
    };
  }

  /** Unregisters a previously registered contribution validator. */
  public UnregisterValidator(key: string): void {
    this.validators.delete(key);
  }

  /** Updates form configuration without tearing down the bound record. */
  public UpdateConfig(config: FormConfigSpec): void {
    this.config = config;
    this.emitChange();
  }

  /** Updates hidden and claimed field metadata, rebuilding the schema if a record is bound. */
  public UpdateFieldVisibility(
    hiddenFieldNames: readonly string[],
    claimedFields: ReadonlyMap<string, string>,
  ): void {
    this.hiddenFieldNames = hiddenFieldNames;
    this.claimedFields = claimedFields;
    if (this.entityInfo && this.record) {
      this.schema = this.buildSchema(this.entityInfo, !this.record.IsSaved);
      this.emitChange();
    }
  }

  /** Cancels any in-flight Load/CreateNew async requests without permanently destroying the controller. */
  public CancelPendingLoads(): void {
    this.loadGeneration++;
  }

  /** Returns a referentially stable snapshot until the next state mutation. */
  public GetSnapshot(): MJFormStateSnapshot {
    if (this.snapshotCache) {
      return this.snapshotCache;
    }

    const dirtyFields = this.computeDirtyFields();
    const recordId = this.computeRecordId();
    const displayName = this.computeDisplayName(recordId);
    const permissions = this.getPermissions();

    this.snapshotCache = {
      EntityName: this.entityInfo?.Name ?? '',
      RecordId: recordId,
      RecordDisplayName: displayName,
      Record: this.record,
      EntityInfo: this.entityInfo,
      Schema: this.schema,
      IsLoading: this.isLoading,
      IsSaving: this.isSaving,
      IsDeleting: this.isDeleting,
      IsNewRecord: this.record ? !this.record.IsSaved : false,
      EditMode: this.editMode,
      IsDirty: Boolean(this.record?.Dirty),
      DirtyFields: dirtyFields,
      ValidationErrors: this.validationErrors,
      ValidationRevision: this.validationRevision,
      LoadError: this.loadError,
      Permissions: permissions,
      Config: this.config,
      Revision: this.revision,
    };

    return this.snapshotCache;
  }

  /** Loads an existing record by entity name and primary key (`string | CompositeKey`). */
  public async Load(
    entityName: string,
    primaryKey: string | CompositeKey,
    startInEditMode?: boolean,
  ): Promise<boolean> {
    if (this.destroyed) return false;
    const gen = ++this.loadGeneration;
    this.isLoading = true;
    this.loadError = null;
    this.validationErrors = [];
    this.emitChange();

    try {
      const entityInfo = this.provider.EntityByName(entityName);
      if (!entityInfo) {
        throw new Error(`Entity "${entityName}" not found in metadata.`);
      }

      const entity = await this.provider.GetEntityObject<BaseEntity>(
        entityName,
        this.contextUser ?? undefined,
      );
      if (this.destroyed || gen !== this.loadGeneration) return false;

      const compositeKey = this.toCompositeKey(entityInfo, primaryKey);
      const loaded = await entity.InnerLoad(compositeKey);
      if (this.destroyed || gen !== this.loadGeneration) return false;

      if (!loaded) {
        throw new Error(`Record not found for entity "${entityName}".`);
      }

      this.record = entity;
      this.entityInfo = entityInfo;
      this.permissionsCache = null;
      this.schema = this.buildSchema(entityInfo, false);
      const perms = this.getPermissions();
      const desiredEdit = startInEditMode ?? this.config.StartInEditMode ?? false;
      this.editMode = desiredEdit && perms.CanEdit;
      this.isLoading = false;
      this.emitChange();
      return true;
    } catch (error) {
      if (this.destroyed || gen !== this.loadGeneration) return false;
      this.isLoading = false;
      this.loadError = error instanceof Error ? error.message : String(error);
      this.emitChange();
      return false;
    }
  }

  /** Binds an already-loaded (or newly initialized) `BaseEntity` instance directly. */
  public BindRecord(record: BaseEntity, startInEditMode?: boolean): void {
    if (this.destroyed) return;
    this.loadGeneration++;
    this.record = record;
    this.entityInfo = record.EntityInfo;
    this.permissionsCache = null;
    this.loadError = null;
    this.validationErrors = [];
    this.isLoading = false;
    const isNew = !record.IsSaved;
    this.schema = this.buildSchema(record.EntityInfo, isNew);
    const perms = this.getPermissions();
    const desiredEdit = startInEditMode ?? this.config.StartInEditMode ?? isNew;
    this.editMode = desiredEdit && (isNew ? perms.CanCreate : perms.CanEdit);
    this.emitChange();
  }

  /** Initializes a new unsaved `BaseEntity` with optional default field values, checking CanCreate. */
  public async CreateNew(
    entityName: string,
    defaultValues?: Record<string, unknown>,
  ): Promise<boolean> {
    if (this.destroyed) return false;
    const gen = ++this.loadGeneration;
    this.isLoading = true;
    this.loadError = null;
    this.validationErrors = [];
    this.emitChange();

    try {
      const entityInfo = this.provider.EntityByName(entityName);
      if (!entityInfo) {
        throw new Error(`Entity "${entityName}" not found in metadata.`);
      }
      const entity = await this.provider.GetEntityObject<BaseEntity>(
        entityName,
        this.contextUser ?? undefined,
      );
      if (this.destroyed || gen !== this.loadGeneration) return false;

      if (!entityInfo.AllowCreateAPI || !entity.CheckPermissions(EntityPermissionType.Create, false)) {
        throw new Error(`You do not have permission to create records in "${entityInfo.DisplayNameOrName}".`);
      }

      entity.NewRecord();

      if (defaultValues) {
        for (const [fieldName, value] of Object.entries(defaultValues)) {
          const fieldInfo = entityInfo.Fields.find(
            (f) => f.Name.toLowerCase() === fieldName.toLowerCase(),
          );
          if (fieldInfo && MJFormSchemaAdapter.CanUserWriteField(fieldInfo, entityInfo, this.contextUser, true)) {
            entity.Set(fieldInfo.Name, value);
          }
        }
      }

      this.record = entity;
      this.entityInfo = entityInfo;
      this.permissionsCache = null;
      this.schema = this.buildSchema(entityInfo, true);
      this.editMode = true;
      this.isLoading = false;
      this.emitChange();
      return true;
    } catch (error) {
      if (this.destroyed || gen !== this.loadGeneration) return false;
      this.isLoading = false;
      this.loadError = error instanceof Error ? error.message : String(error);
      this.emitChange();
      return false;
    }
  }

  /** Toggles between read and edit mode (enforcing permissions when entering edit mode). */
  public SetEditMode(nextEditMode: boolean): boolean {
    if (!this.record) return false;
    if (nextEditMode) {
      const perms = this.getPermissions();
      const allowed = this.record.IsSaved ? perms.CanEdit : perms.CanCreate;
      if (!allowed) return false;
    }
    this.editMode = nextEditMode;
    this.emitChange();
    return true;
  }

  /** Updates a dynamic metadata-driven field value with schema coercion and FLS write checks. */
  public SetFieldValue(fieldName: string, rawInput: unknown): boolean {
    if (!this.record || !this.entityInfo || !this.schema || !this.editMode) return false;
    const fieldInfo = this.entityInfo.Fields.find((f) => f.Name === fieldName);
    if (!fieldInfo) return false;

    const isNew = !this.record.IsSaved;
    if (!MJFormSchemaAdapter.CanUserWriteField(fieldInfo, this.entityInfo, this.contextUser, isNew)) {
      return false;
    }

    const fieldSchema = this.findFieldSchema(fieldName);
    const coerced = fieldSchema ? CoerceFieldValue(fieldSchema, rawInput) : rawInput;
    const oldValue = this.record.Get(fieldName);
    if (Object.is(oldValue, coerced)) {
      return false;
    }

    this.record.Set(fieldName, coerced);
    this.emitEvent('FieldValueChanged', {
      FieldName: fieldName,
      OldValue: oldValue,
      NewValue: coerced,
    });

    if (this.validationErrors.some((e) => e.Source === fieldName)) {
      this.validationErrors = this.validationErrors.filter((e) => e.Source !== fieldName);
    }

    this.emitChange();
    return true;
  }

  /** Runs entity validation plus all registered contribution validators safely. */
  public async Validate(): Promise<FormValidationResult> {
    if (!this.record) {
      return { Success: false, Errors: [{ Source: 'Form', Message: 'No record bound.', Type: 'Failure' }] };
    }

    const validationGen = this.loadGeneration;
    const baseResult = this.record.Validate();
    const baseNormalized: FormValidationResult = {
      Success: baseResult.Success,
      Errors: baseResult.Errors.map((err) => ({
        Source: err.Source ?? 'Form',
        Message: err.Message,
        Type: err.Type === 'Warning' ? 'Warning' : 'Failure',
      })),
    };

    const panelResults: FormValidationResult[] = [];
    for (const [key, validator] of this.validators.entries()) {
      try {
        panelResults.push(await validator());
      } catch (error) {
        panelResults.push({
          Success: false,
          Errors: [
            {
              Source: key,
              Message: error instanceof Error ? error.message : String(error),
              Type: 'Failure',
            },
          ],
        });
      }
    }

    const merged = MergeFieldValidationResults(baseNormalized, panelResults);
    if (this.destroyed || this.loadGeneration !== validationGen) {
      return merged;
    }
    this.validationErrors = merged.Errors;
    this.validationRevision++;
    this.emitChange();
    return merged;
  }

  /** Validates and saves the bound record with re-entry, permission, and error guards. */
  public async Save(validateBeforeSave = true): Promise<FormSaveResult> {
    if (this.isSaving) {
      return { Success: false, ErrorMessage: 'Save is already in progress.' };
    }
    if (!this.record || !this.entityInfo) {
      return { Success: false, ErrorMessage: 'No record bound to save.' };
    }
    if (!this.editMode) {
      return { Success: false, ErrorMessage: 'Form is not in edit mode.' };
    }

    const perms = this.getPermissions();
    const allowed = this.record.IsSaved ? perms.CanEdit : perms.CanCreate;
    if (!allowed) {
      return { Success: false, ErrorMessage: 'Insufficient permissions to save this record.' };
    }

    const beforeArgs = new BeforeSaveFormEventArgs(validateBeforeSave);
    this.emitEvent('BeforeSave', beforeArgs);
    if (beforeArgs.Cancel) {
      return {
        Success: false,
        ErrorMessage: beforeArgs.CancelReason ?? 'Save canceled.',
      };
    }

    const saveGen = this.loadGeneration;
    const targetRecord = this.record;
    const targetEntityInfo = this.entityInfo;
    this.isSaving = true;
    this.emitChange();
    const startTime = Date.now();

    try {
      if (beforeArgs.ValidateBeforeSave) {
        const validation = await this.Validate();
        if (this.destroyed || saveGen !== this.loadGeneration) {
          this.isSaving = false;
          if (!this.destroyed) this.emitChange();
          return { Success: false, ErrorMessage: 'Record changed while validating.', DurationMs: Date.now() - startTime };
        }
        if (!validation.Success) {
          this.isSaving = false;
          const message = validation.Errors.map((e) => e.Message).join('; ') || 'Validation failed.';
          this.emitNotification(message, 'error');
          this.emitChange();
          return { Success: false, ErrorMessage: message, DurationMs: Date.now() - startTime };
        }
      }

      const saved = await targetRecord.Save();
      const durationMs = Date.now() - startTime;
      if (this.destroyed || saveGen !== this.loadGeneration) {
        this.isSaving = false;
        if (!this.destroyed) this.emitChange();
        return { Success: saved, DurationMs: durationMs };
      }
      this.isSaving = false;

      if (!saved) {
        const errorMessage =
          targetRecord.LatestResult?.CompleteMessage ||
          targetRecord.LatestResult?.Message ||
          'Failed to save record.';
        this.emitNotification(errorMessage, 'error');
        this.emitChange();
        return { Success: false, ErrorMessage: errorMessage, DurationMs: durationMs };
      }

      this.permissionsCache = null;
      this.schema = this.buildSchema(targetEntityInfo, false);
      this.validationErrors = [];
      this.editMode = false;
      this.emitChange();

      const snap = this.GetSnapshot();
      const result: FormSaveResult = { Success: true, DurationMs: durationMs };
      this.emitEvent('AfterSave', {
        EntityName: snap.EntityName,
        RecordId: snap.RecordId,
        RecordDisplayName: snap.RecordDisplayName,
        Result: result,
      });
      this.emitNotification(`Saved ${snap.RecordDisplayName || snap.EntityName}.`, 'success');
      return result;
    } catch (error) {
      this.isSaving = false;
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.emitNotification(errorMessage, 'error');
      this.emitChange();
      return { Success: false, ErrorMessage: errorMessage, DurationMs: Date.now() - startTime };
    }
  }

  /** Reverts unsaved changes and exits edit mode (cancellable via `BeforeCancel`). */
  public Cancel(): boolean {
    if (!this.record) return false;
    const beforeArgs = new BeforeCancelFormEventArgs();
    this.emitEvent('BeforeCancel', beforeArgs);
    if (beforeArgs.Cancel) return false;

    this.record.Revert();
    this.validationErrors = [];
    if (this.record.IsSaved) {
      this.editMode = false;
    }
    this.emitChange();
    return true;
  }

  /** Deletes the saved record (cancellable via `BeforeDelete`). */
  public async Delete(): Promise<boolean> {
    if (this.isDeleting || !this.record || !this.entityInfo || !this.record.IsSaved) return false;
    const perms = this.getPermissions();
    if (!perms.CanDelete) return false;

    const beforeArgs = new BeforeDeleteFormEventArgs();
    this.emitEvent('BeforeDelete', beforeArgs);
    if (beforeArgs.Cancel) return false;

    const entityName = this.entityInfo.Name;
    const recordId = this.computeRecordId();

    this.isDeleting = true;
    this.emitChange();

    try {
      const deleted = await this.record.Delete();
      this.isDeleting = false;
      if (!deleted) {
        const msg =
          this.record.LatestResult?.CompleteMessage ||
          this.record.LatestResult?.Message ||
          'Failed to delete record.';
        this.emitNotification(msg, 'error');
        this.emitChange();
        return false;
      }

      this.editMode = false;
      this.emitChange();
      this.emitEvent('AfterDelete', { EntityName: entityName, RecordId: recordId });
      this.emitNotification(`Deleted ${entityName} record.`, 'success');
      return true;
    } catch (error) {
      this.isDeleting = false;
      this.emitNotification(error instanceof Error ? error.message : String(error), 'error');
      this.emitChange();
      return false;
    }
  }

  /** Reloads the currently bound saved record from the provider (cancellable via `BeforeRefresh`). */
  public async Refresh(): Promise<boolean> {
    if (!this.record || !this.entityInfo || !this.record.IsSaved) return false;
    const beforeArgs = new BeforeRefreshFormEventArgs();
    this.emitEvent('BeforeRefresh', beforeArgs);
    if (beforeArgs.Cancel) return false;

    return this.Load(this.entityInfo.Name, this.record.PrimaryKey, this.editMode);
  }

  /** Emits a cancellable navigation intent (never routes directly). */
  public Navigate(entityName: string, recordId: string): boolean {
    const args = new BeforeNavigateFormEventArgs(entityName, recordId);
    this.emitEvent('BeforeNavigate', args);
    return !args.Cancel;
  }

  /** Releases all listeners and prevents late async state writes after unmount. */
  public Destroy(): void {
    this.destroyed = true;
    this.loadGeneration++;
    this.listeners.clear();
    this.validators.clear();
    this.eventHandlers.clear();
  }

  private buildSchema(entityInfo: EntityInfo, isNewRecord: boolean): IFormLayoutSchema {
    return MJFormSchemaAdapter.BuildFromEntityInfo(entityInfo, {
      ContextUser: this.contextUser,
      IsNewRecord: isNewRecord,
      HiddenFieldNames: this.hiddenFieldNames,
      ClaimedFields: this.claimedFields,
    });
  }

  private toCompositeKey(entityInfo: EntityInfo, primaryKey: string | CompositeKey): CompositeKey {
    if (primaryKey instanceof CompositeKey) {
      return primaryKey;
    }
    if (entityInfo.PrimaryKeys.length === 0) {
      throw new Error(`Entity "${entityInfo.Name}" does not define a primary key.`);
    }
    return CompositeKey.FromURLSegment(entityInfo, primaryKey);
  }

  private computeRecordId(): string {
    if (!this.record || !this.entityInfo) return '';
    const pkFields = this.entityInfo.PrimaryKeys;
    if (pkFields.length === 0) return '';
    if (pkFields.length === 1) {
      const singleField = pkFields[0];
      if (!singleField) return '';
      const raw = this.record.Get(singleField.Name);
      return IsFieldValueEmpty(raw) ? '' : String(raw);
    }
    const pairs = pkFields
      .map((f) => {
        const val = this.record?.Get(f.Name);
        return IsFieldValueEmpty(val) ? '' : `${f.Name}|${String(val)}`;
      })
      .filter((part) => part.length > 0);
    return pairs.join('||');
  }

  private computeDisplayName(recordId: string): string {
    if (!this.record || !this.entityInfo) return '';
    if (!this.record.IsSaved) {
      return `New ${this.entityInfo.DisplayNameOrName}`;
    }
    const nameField = this.entityInfo.NameField;
    if (nameField) {
      const nameVal = this.record.Get(nameField.Name);
      if (!IsFieldValueEmpty(nameVal)) {
        return String(nameVal);
      }
    }
    return recordId ? `${this.entityInfo.DisplayNameOrName} (${recordId})` : this.entityInfo.DisplayNameOrName;
  }

  private computeDirtyFields(): string[] {
    if (!this.record) return [];
    return this.record.Fields.filter((f) => f.Dirty).map((f) => f.Name);
  }

  private getPermissions(): MJFormPermissionsSnapshot {
    if (this.permissionsCache) {
      return this.permissionsCache;
    }
    if (!this.record || !this.entityInfo) {
      return { CanRead: false, CanCreate: false, CanEdit: false, CanDelete: false };
    }
    this.permissionsCache = {
      CanRead: this.record.CheckPermissions(EntityPermissionType.Read, false),
      CanCreate: this.entityInfo.AllowCreateAPI && this.record.CheckPermissions(EntityPermissionType.Create, false),
      CanEdit: this.entityInfo.AllowUpdateAPI && this.record.CheckPermissions(EntityPermissionType.Update, false),
      CanDelete: this.entityInfo.AllowDeleteAPI && this.record.CheckPermissions(EntityPermissionType.Delete, false),
    };
    return this.permissionsCache;
  }

  private findFieldSchema(fieldName: string) {
    if (!this.schema) return undefined;
    for (const sec of this.schema.Sections) {
      const match = sec.Fields.find((f) => f.Name === fieldName);
      if (match) return match;
    }
    return this.schema.SystemSection?.Fields.find((f) => f.Name === fieldName);
  }

  private emitNotification(message: string, type: FormNotificationPayload['Type']): void {
    this.emitEvent('Notification', {
      Message: message,
      Type: type,
      Duration: DEFAULT_NOTIFICATION_DURATION_MS,
    });
  }

  private emitEvent<K extends MJFormEventName>(eventName: K, args: MJFormEventMap[K]): void {
    const handlers = this.eventHandlers.get(eventName);
    if (!handlers) return;
    for (const handler of handlers) {
      handler(args);
    }
  }

  private emitChange(): void {
    this.revision++;
    this.snapshotCache = null;
    for (const listener of this.listeners) {
      listener();
    }
  }
}
