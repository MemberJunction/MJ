/**
 * @fileoverview `EmbeddedRecord<T>` — a 1:1 peer `BaseEntity` that loads, validates
 * and persists as one unit with its owner, joined by an **owner-held** foreign key.
 *
 * This is the third composition axis on `BaseEntity`, next to IS-A (shared PK) and
 * related-record collections (FK on the related row). The FK lives on the owner
 * (`Deal.OrderID`), so the save order inverts: the peer persists first, the owner
 * stamps the FK, then the owner persists.
 *
 * Callers never hold this class. They see `owner.OrderID_Object` (the entity) and
 * `owner.OrderID_EnsureObject()` (sync provision for a nullable FK).
 *
 * @module @memberjunction/core
 */

import type { BaseEntity } from './baseEntity';
import { CompositeKey, KeyValuePair } from './compositeKey';
import { EntityCompanion, EntityCompanionDeserializeMode, EntityCompanionPayload } from './entityCompanion';
import type { EntitySavePlan } from './entitySavePlan';
import { ValidationErrorInfo, ValidationErrorType, ValidationResult } from './entityInfo';
import type { EntitySaveOptions, IEntityDataProvider, IMetadataProvider } from './interfaces';
import type { UserInfo } from './securityInfo';
import { AssertClientInputWritableForUser, OmitFieldsUnreadableByActiveUser } from './entityValueFieldSecurity';

/** What clearing the relationship does to the embedded row. */
export type EmbeddedRecordClearMode = 'delete' | 'orphan' | 'refuse';

/** How far `owner.Load()` walks into the embedded record. */
export type EmbeddedRecordLoadNested = 'inherit' | 'related';

/**
 * Declaration for an {@link EmbeddedRecord}, supplied to `BaseEntity.DeclareEmbeddedRecord()`.
 *
 * `RelatedEntity` and `ForeignKeyField` are the only required values — they are the
 * join. Everything else has a default that matches the Deal → Order case.
 */
export type EmbeddedRecordOptions = {
    /**
     * The owner's field holding the foreign key, e.g. `'OrderID'`.
     * The generated property names are derived from this: `{Field}_Object`,
     * `{Field}_EnsureObject`.
     */
    ForeignKeyField: string;
    /** The related entity's name in MJ metadata, e.g. `'MJ_BizApps_Orders: Order Headers'`. */
    RelatedEntity: string;
    /** Defaults to `'orphan'`. */
    OnClear?: EmbeddedRecordClearMode;
    /** Defaults to `'inherit'`. */
    LoadNested?: EmbeddedRecordLoadNested;
};

/** Wire shape. Nested companions travel so a browser save does not drop the peer's graph. */
export type EmbeddedRecordWire = {
    /**
     * Entity name in metadata for polymorphic IS-A subtypes.
     * If omitted, defaults to the embedded record's declared RelatedEntityName.
     */
    EntityName?: string | null;
    Fields: Record<string, unknown>;
    IsNew: boolean;
    Cleared: boolean;
    Companions: EntityCompanionPayload[] | null;
};

/**
 * Internal companion for one owner-held 1:1 peer.
 *
 * @typeParam T - The embedded entity type.
 */
export class EmbeddedRecord<T extends BaseEntity = BaseEntity> extends EntityCompanion<EmbeddedRecordWire> {
    public readonly Name: string;
    public readonly ForeignKeyField: string;
    public readonly RelatedEntityName: string;
    public readonly ClearMode: EmbeddedRecordClearMode;
    public readonly LoadNested: EmbeddedRecordLoadNested;

    private instance: T | null = null;
    private exposed = false;
    private cleared = false;
    private constructing = false;

    constructor(owner: BaseEntity, options: EmbeddedRecordOptions) {
        super(owner);
        this.ForeignKeyField = options.ForeignKeyField;
        this.RelatedEntityName = options.RelatedEntity;
        const fieldInfo = owner.EntityInfo?.Fields.find(f => f.Name === options.ForeignKeyField);
        this.Name = `${fieldInfo?.CodeName ?? options.ForeignKeyField}_Object`;
        this.ClearMode = options.OnClear ?? 'orphan';
        this.LoadNested = options.LoadNested ?? 'inherit';
    }

    /** The live peer, or `null` when a nullable FK is not yet provisioned. */
    public get Value(): T | null {
        return this.exposed ? this.instance : null;
    }

    /** True when the getter will return an object. */
    public get IsProvisioned(): boolean {
        return this.exposed && this.instance !== null;
    }

    /** True when the owner's FK column refuses null. */
    public get IsRequired(): boolean {
        const field = this.Owner.GetFieldByName(this.ForeignKeyField);
        return field?.EntityFieldInfo.AllowsNull === false;
    }

    /**
     * Constructs the related entity instance without `NewRecord` / `Load`.
     * Called from `BaseEntity.InitializeEmbeddedRecords` during `GetEntityObject`.
     *
     * @param visited - Entity names already being constructed, for cycle detection.
     */
    public async InitializeInstance(visited: Set<string>): Promise<void> {
        if (this.instance || this.constructing) {
            return;
        }
        // Path-set, not a global set: a sibling targeting the same entity
        // (BillTo + ShipTo) is not a cycle — InitializeEmbeddedRecords copies
        // `visited` per sibling so they never see each other in-flight. A
        // self-FK or A→B→A ancestor is on this path and must stop here, or
        // ConstructUninitializedEntity's recurse would construct forever.
        if (visited.has(this.RelatedEntityName)) {
            return;
        }
        this.constructing = true;
        visited.add(this.RelatedEntityName);
        try {
            this.instance = await this.Owner.ConstructUninitializedEntity<T>(
                this.RelatedEntityName,
                visited,
            );
        } finally {
            visited.delete(this.RelatedEntityName);
            this.constructing = false;
        }
    }

    /**
     * Sync provision. Idempotent. For a required FK this is a no-op after `NewRecord`.
     */
    public Ensure(): T {
        if (!this.instance) {
            throw new Error(
                `EmbeddedRecord '${this.Name}' on ${this.Owner.EntityInfo?.Name}: the related ` +
                `'${this.RelatedEntityName}' instance was not constructed. GetEntityObject must ` +
                `run InitializeEmbeddedRecords before Ensure().`,
            );
        }
        if (this.exposed) {
            return this.instance;
        }
        // Always mint a new peer. After Clear()+Save() the leftover instance is
        // the orphaned row (still IsSaved). Restamping its PK would silently
        // re-attach it. Re-attachment is an explicit FK set, not Ensure's job.
        this.instance.NewRecord();
        this.stampOwnerKey();
        this.exposed = true;
        this.cleared = false;
        return this.instance;
    }

    /**
     * Marks the relationship for removal on the next save. Does not persist by itself.
     */
    public Clear(): void {
        if (this.ClearMode === 'refuse') {
            throw new Error(
                `EmbeddedRecord '${this.Name}' on ${this.Owner.EntityInfo?.Name}: Clear() is refused ` +
                `(OnClear: 'refuse'). Detaching this relationship is not allowed.`,
            );
        }
        this.exposed = false;
        this.cleared = true;
        this.Owner.Set(this.ForeignKeyField, null);
    }

    /**
     * Called when the owner is given a different user: the embedded record gets the same one,
     * which narrows what it already holds to that user (see `BaseEntity.ContextCurrentUser`).
     */
    public override OnOwnerContextUserChanged(user: UserInfo): void {
        if (this.instance) {
            this.instance.ContextCurrentUser = user;
        }
    }

    /**
     * Called from the owner's `NewRecord()`. Required FKs are provisioned here so
     * `owner.OrderID_Object` is usable immediately after `GetEntityObject`.
     */
    public OnOwnerNewRecord(): void {
        this.cleared = false;
        if (!this.instance) {
            return;
        }
        if (this.IsRequired) {
            const existingFk = this.Owner.Get(this.ForeignKeyField);
            if (existingFk !== null && existingFk !== undefined && existingFk !== '') {
                // Caller passed NewRecord({ [FK]: existingId }). Do not mint a
                // new peer and overwrite that FK. The owner points at an existing
                // row; Load() will hydrate it.
                this.exposed = false;
            } else {
                this.instance.NewRecord();
                this.stampOwnerKey();
                this.exposed = true;
            }
        } else {
            this.exposed = false;
        }
    }

    /** @inheritdoc */
    public override get Dirty(): boolean {
        if (this.cleared) {
            return true;
        }
        if (!this.exposed || !this.instance) {
            return false;
        }
        return this.instance.Dirty;
    }

    /** @inheritdoc */
    public override Validate(result: ValidationResult): void {
        if (!this.exposed || !this.instance) {
            return;
        }
        const inner = this.instance.Validate();
        if (!inner.Success) {
            result.Success = false;
            for (const err of inner.Errors) {
                result.Errors.push(this.prefixError(err));
            }
        }
    }

    /** @inheritdoc */
    public override async ValidateAsync(result: ValidationResult): Promise<void> {
        if (!this.exposed || !this.instance) {
            return;
        }
        const inner = await this.instance.ValidateAsync();
        if (!inner.Success) {
            result.Success = false;
            for (const err of inner.Errors) {
                result.Errors.push(this.prefixError(err));
            }
        }
    }

    /** @inheritdoc */
    public override ContributeSaveWork(plan: EntitySavePlan, options?: EntitySaveOptions): void {
        if (this.cleared) {
            this.contributeClearWork(plan);
            return;
        }
        if (!this.exposed || !this.instance) {
            return;
        }
        if (this.instance.IsSaved && !this.instance.Dirty && !options?.IgnoreDirtyState) {
            return;
        }
        plan.AddSaveBeforeRoot(this.instance, this.Name);
        plan.AddRootPrepare(() => this.stampOwnerKey());
    }

    /** @inheritdoc */
    public override ContributePostDeleteWork(plan: EntitySavePlan): void {
        if (this.ClearMode !== 'delete') {
            return;
        }
        if ((!this.exposed && !this.cleared) || !this.instance || !this.instance.IsSaved) {
            return;
        }
        plan.AddDelete(this.instance, `${this.Name}.OnOwnerDelete`);
    }

    /** @inheritdoc */
    public override async LoadEager(visited: Set<string> = new Set<string>()): Promise<void> {
        if (!this.instance) {
            return;
        }
        const fk = this.Owner.Get(this.ForeignKeyField);
        if (fk === null || fk === undefined || fk === '') {
            this.exposed = false;
            this.cleared = false;
            // A reused owner instance can still hold the previous record's
            // saved peer. Reset it so Ensure() does not restamp that PK and
            // OnClear:'delete' does not delete the previous peer.
            if (this.instance.IsSaved) {
                this.instance.NewRecord();
            }
            return;
        }
        const token = `${this.RelatedEntityName}:${String(fk)}`;
        if (visited.has(token)) {
            throw new Error(
                `EmbeddedRecord '${this.Name}' on ${this.Owner.EntityInfo?.Name}: load cycle at ` +
                `${token}. A self-parented or mutually-referential embed cannot inherit forever.`,
            );
        }
        const next = new Set(visited);
        next.add(token);
        // Nested embeds of a different entity were constructed with the owner.
        // Self-FK / cycle peers stay unconstructed until this load walk; init
        // them now so InnerLoad's loadEagerCompanions can inherit.
        await this.instance.InitializeEmbeddedRecords();
        this.instance.SetEmbeddedLoadVisited(next);
        try {
            const loaded = await this.instance.InnerLoad(this.keyFromForeignKey(fk));
            if (!loaded) {
                if (this.IsRequired) {
                    throw new Error(
                        `EmbeddedRecord '${this.Name}' on ${this.Owner.EntityInfo?.Name}: required ` +
                        `FK ${this.ForeignKeyField}='${fk}' does not resolve to a ${this.RelatedEntityName} row.`,
                    );
                }
                this.exposed = false;
                return;
            }
            this.exposed = true;
            this.cleared = false;
            if (this.LoadNested === 'related') {
                await this.instance.LoadRelatedRecords();
            }
        } finally {
            this.instance.SetEmbeddedLoadVisited(undefined);
        }
    }

    /** @inheritdoc */
    public override AcceptChanges(): void {
        if (this.cleared && this.ClearMode === 'delete' && this.instance?.IsSaved) {
            this.instance.NewRecord();
        }
        this.cleared = false;
    }

    /** @inheritdoc */
    public override CapturePreRpcSnapshot(): unknown {
        const fields = this.instance
            ? new Map<string, unknown>(this.instance.Fields.map(f => [f.Name, f.Value]))
            : null;
        return {
            exposed: this.exposed,
            cleared: this.cleared,
            instance: this.instance,
            fields,
        };
    }

    /** @inheritdoc */
    public override AcceptChangesAfterRpc(preRpcSnapshot?: unknown): void {
        const snap = preRpcSnapshot as { cleared: boolean } | undefined;
        if (snap && !snap.cleared && this.cleared) {
            return;
        }
        this.AcceptChanges();
    }

    /** @inheritdoc */
    public override async PrepareResultDeserialize(
        data: EmbeddedRecordWire,
        preRpcSnapshot?: unknown,
    ): Promise<() => void> {
        if (!data) {
            return () => {};
        }
        if (data.Cleared) {
            return () => {
                const snap = preRpcSnapshot as { exposed: boolean; cleared: boolean; instance: T | null } | undefined;
                if (snap && snap.cleared && !this.cleared && this.exposed) {
                    return;
                }
                this.exposed = false;
                this.cleared = true;
                this.Owner.Set(this.ForeignKeyField, null);
            };
        }

        let target: T | null = this.instance;
        if (data.EntityName && data.EntityName !== this.RelatedEntityName && (!target || target.EntityInfo?.Name !== data.EntityName)) {
            const provider = this.Owner.ProviderToUse as unknown as IMetadataProvider;
            if (provider) {
                target = (await provider.GetEntityObject<T>(
                    data.EntityName,
                    this.Owner.ContextCurrentUser,
                )) as T;
            }
        }
        if (!target) {
            target = await this.Owner.ConstructUninitializedEntity<T>(
                this.RelatedEntityName,
                new Set<string>(),
            );
        }
        if (!target) {
            throw new Error(
                `EmbeddedRecord '${this.Name}': cannot deserialize — no instance of ${data.EntityName ?? this.RelatedEntityName}.`,
            );
        }

        const nestedCommits = data.Companions && data.Companions.length > 0
            ? await target.PrepareResultDeserializeCompanions(data.Companions)
            : [];

        const stagedTarget = target;
        return () => {
            const snap = preRpcSnapshot as {
                exposed: boolean;
                cleared: boolean;
                instance: T | null;
                fields: Map<string, unknown> | null;
            } | undefined;

            const concurrentEdits: Array<{ name: string; value: unknown }> = [];
            if (snap && snap.instance === stagedTarget && snap.fields) {
                for (const f of stagedTarget.Fields) {
                    const prev = snap.fields.get(f.Name);
                    if (!embeddedFieldValuesEqual(f.Value, prev)) {
                        concurrentEdits.push({ name: f.Name, value: f.Value });
                    }
                }
            }

            stagedTarget.Hydrate(data.Fields);
            for (const edit of concurrentEdits) {
                stagedTarget.Set(edit.name, edit.value);
            }
            for (const commit of nestedCommits) {
                commit();
            }

            this.instance = stagedTarget;
            if (snap && !snap.cleared && this.cleared) {
                return;
            }
            this.exposed = true;
            this.cleared = false;
        };
    }

    /** @inheritdoc */
    public override async Serialize(mode: EntityCompanionDeserializeMode = 'request'): Promise<EmbeddedRecordWire | null> {
        if (this.cleared) {
            return { Fields: {}, IsNew: false, Cleared: true, Companions: null };
        }
        if (!this.exposed || !this.instance) {
            return null;
        }
        // Request: omit a clean saved peer so a header-only edit does not ship it.
        // Result: always ship an exposed peer so the client can mark it saved.
        // Skipping result-serialize left the client IsSaved=false; the next Save
        // re-sent IsNew:true and the server re-INSERTed the same UUID.
        if (mode !== 'result' && this.instance.IsSaved && !this.instance.Dirty) {
            return null;
        }
        const companions = await this.instance.SerializeCompanions(mode);
        return {
            EntityName: this.instance.EntityInfo?.Name ?? this.RelatedEntityName,
            Fields: OmitFieldsUnreadableByActiveUser(this.instance, this.instance.GetAll()),
            IsNew: !this.instance.IsSaved,
            Cleared: false,
            Companions: companions.length > 0 ? companions : null,
        };
    }

    /** @inheritdoc */
    public override async Deserialize(
        data: EmbeddedRecordWire,
        mode: EntityCompanionDeserializeMode = 'request',
    ): Promise<void> {
        if (!data) {
            return;
        }
        if (data.Cleared) {
            this.exposed = false;
            this.cleared = true;
            this.Owner.Set(this.ForeignKeyField, null);
            return;
        }
        if (data.EntityName && data.EntityName !== this.RelatedEntityName && (!this.instance || this.instance.EntityInfo?.Name !== data.EntityName)) {
            const provider = this.Owner.ProviderToUse as unknown as IMetadataProvider;
            if (provider) {
                this.instance = (await provider.GetEntityObject<T>(
                    data.EntityName,
                    this.Owner.ContextCurrentUser,
                )) as T;
            }
        }
        if (!this.instance) {
            await this.InitializeInstance(new Set<string>());
        }
        if (!this.instance) {
            throw new Error(
                `EmbeddedRecord '${this.Name}': cannot deserialize — no instance of ${data.EntityName ?? this.RelatedEntityName}.`,
            );
        }
        await this.applyWire(data, mode);
        this.exposed = true;
        this.cleared = false;
    }

    private async applyWire(data: EmbeddedRecordWire, mode: EntityCompanionDeserializeMode): Promise<void> {
        const target = this.instance!;
        if (mode === 'result') {
            await target.LoadFromData(data.Fields, true);
            if (data.Companions && data.Companions.length > 0) {
                await target.DeserializeCompanions(data.Companions, 'result');
            }
            return;
        }
        // A request carries client input: a caller with any field denial may send only the fields
        // they can read, and a denied key and an unknown key get the same refusal. A no-op without
        // a context user (no server-side caller).
        AssertClientInputWritableForUser(target.EntityInfo, data.Fields, this.Owner.ContextCurrentUser);
        if (data.IsNew) {
            target.NewRecord();
            target.SetMany(data.Fields, true);
        } else {
            await this.loadExistingThenApply(target, data.Fields);
        }
        if (data.Companions && data.Companions.length > 0) {
            await target.DeserializeCompanions(data.Companions, mode);
        }
    }

    private async loadExistingThenApply(target: T, fields: Record<string, unknown>): Promise<void> {
        const key = new CompositeKey(
            target.EntityInfo.PrimaryKeys.map(pk => new KeyValuePair(pk.Name, fields[pk.Name])),
        );
        const loaded = await target.InnerLoad(key);
        if (!loaded) {
            throw new Error(
                `EmbeddedRecord '${this.Name}': cannot load existing ${this.RelatedEntityName} ` +
                `record ${key.ToString()} referenced by the incoming payload.`,
            );
        }
        target.SetMany(fields, true);
    }

    private contributeClearWork(plan: EntitySavePlan): void {
        plan.AddRootPrepare(() => this.Owner.Set(this.ForeignKeyField, null));
        if (this.ClearMode === 'delete' && this.instance?.IsSaved) {
            plan.AddDelete(this.instance, `${this.Name}.Cleared`);
        }
    }

    private stampOwnerKey(): void {
        const key = this.instance?.FirstPrimaryKey?.Value; // first-pk-ok: ForeignKeyField is one FK column, so it holds a single-column key by design
        if (key === null || key === undefined || key === '') {
            return;
        }
        this.Owner.Set(this.ForeignKeyField, key);
    }

    private keyFromForeignKey(fk: unknown): CompositeKey {
        const pks = this.instance!.EntityInfo.PrimaryKeys;
        if (pks.length === 1) {
            // The embedded entity's single key column can have any name — `FromID` would build an
            // `ID` key and Load() would reject it for any entity whose key is called something else.
            return CompositeKey.FromKeyValuePair(pks[0].Name, fk);
        }
        return new CompositeKey(pks.map(pk => new KeyValuePair(pk.Name, fk)));
    }

    private prefixError(err: ValidationErrorInfo): ValidationErrorInfo {
        return new ValidationErrorInfo(
            `${this.Name}.${err.Source ?? ''}`.replace(/\.$/, ''),
            err.Message,
            err.Value,
            err.Type ?? ValidationErrorType.Failure,
        );
    }

    public override BindProvider(provider: IEntityDataProvider | null): void {
        if (this.instance && this.instance.BoundProvider !== provider) {
            this.instance.BindProvider(provider);
        }
    }
}

function embeddedFieldValuesEqual(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
    if (a == null && b == null) return true;
    return false;
}