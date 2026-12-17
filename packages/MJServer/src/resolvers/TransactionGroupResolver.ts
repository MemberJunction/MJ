import { Arg, Ctx, Field, InputType, Int, Mutation, ObjectType, registerEnumType } from 'type-graphql';
import { AppContext } from '../types.js';
import { AssertClientInputWritableForUser, BaseEntityResult, CompositeKey, EntityFieldInfo, EntityInfo, EntitySaveOptions, IMetadataProvider, KeyValuePair, LogError, Metadata, RecordChangeMetadataSource, ServerOperationScopeManager, TransactionVariable, TransactionGroupBase, BaseEntity, UserInfo } from '@memberjunction/core';
import { SafeJSONParse, UUIDsEqual, ValuesEqual } from '@memberjunction/global';
import { FieldMapper } from '@memberjunction/graphql-dataprovider';
import { GraphQLError } from 'graphql';
import { FindEntityFieldByCodeNameOrName } from '@memberjunction/generic-database-provider';
import { KeyValuePairInput } from '../generic/KeyValuePairInput.js';
import { GetReadWriteProvider } from '../util.js';
import { ResolverBase } from '../generic/ResolverBase.js';
import { ProjectValuesForCaller } from '../generic/fieldSecurityTransport.js';

export enum TransactionVariableType {
    Define = "Define",
    Use = "Use",
}

registerEnumType(TransactionVariableType, {
    name: "TransactionVariableType",  
    description: "Specifies the type of variable: Define or Use",
});

export enum TransactionOperationType {
    Create = "Create",
    Update = "Update",
    Delete = "Delete"
}

registerEnumType(TransactionOperationType, {
    name: "TransactionOperationType",  
    description: "Specifies the type of operation: Create, Update, or Delete",
});


@InputType() 
export class TransactionVariableInputType {
    @Field(() => String)
    Name!: string;

    @Field(() => Int)
    ItemIndex!: number;

    @Field(() => String)
    FieldName!: string;
  
    @Field(() => TransactionVariableType) 
    Type!: TransactionVariableType;
}
  
@InputType() 
export class TransactionItemInputType {
    @Field(() => String)
    EntityName: string;

    @Field(() => String)
    EntityObjectJSON: string;

    @Field(() => TransactionOperationType)
    OperationType: TransactionOperationType;

    /**
     * For an Update, the values the client loaded for the fields it changed (plus the primary
     * key), in the same form as a single-record update's `OldValues___`. When present, the server
     * rejects the update if another writer changed any of those fields since the client loaded
     * them.
     */
    @Field(() => [KeyValuePairInput], { nullable: true })
    OldValues?: KeyValuePairInput[] | null;
}
  
@InputType() 
export class TransactionInputType {
    @Field(() => [TransactionItemInputType])
    Items: TransactionItemInputType[];

    @Field(() => [TransactionVariableInputType], {nullable: true})
    Variables?: TransactionVariableInputType[] | null;
}


@ObjectType()
export class TransactionOutputType {
    @Field(() => Boolean)
    Success: boolean;

    @Field(() => [String])
    ErrorMessages: string[];

    @Field(() => [String])
    ResultsJSON: string[];
}



/**
 * Renders one refused transaction-group item for the server log, naming the position, entity and
 * operation so an operator can tie the refusal back to the row the client sent.
 *
 * `CompleteMessage` rather than `Message` because a refusal can report itself through any of
 * `Message`, `Error` or the `Errors` array — a validation failure populates only the last of the
 * three, so reading `Message` alone logs an empty reason for exactly the case that matters most.
 */
function describeRefusedItem(index: number, item: TransactionItemInputType, entity: BaseEntity): string {
    const reason = entity.LatestResult?.CompleteMessage?.trim();
    return `  [${index}] ${item.OperationType} '${item.EntityName}': ${reason || 'refused without a reported reason'}`;
}

export class TransactionResolver extends ResolverBase {
    /**
     * Maps a TransactionGroup item's operation type onto the SAME API-key scope path the singular
     * CRUD mutations enforce (ResolverBase.CreateRecord/UpdateRecord/DeleteRecord), so the
     * transaction path cannot be used to sidestep a key's scope ceiling.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected GetScopePathForOperation(operationType: TransactionOperationType): string {
        switch (operationType) {
            case TransactionOperationType.Create:
                return 'entity:create';
            case TransactionOperationType.Update:
                return 'entity:update';
            case TransactionOperationType.Delete:
                return 'entity:delete';
        }
    }

    @Mutation(() => TransactionOutputType)
    async ExecuteTransactionGroup(
    @Arg('group', () => TransactionInputType ) group: TransactionInputType,
    @Ctx() context: AppContext
    ) {
        return ServerOperationScopeManager.Instance.RunInClientCrudBoundary(async () => {
        // SECURITY (bug-register B1 / catalog SEC1): route every transaction item through the same
        // API-key scope gate the singular CRUD resolvers use, BEFORE any entity work happens.
        // Without this pre-pass, a restricted API key (e.g. view:run-only) could Create/Update/
        // Delete over the wire by wrapping the mutation in a TransactionGroup — the scope ceiling
        // was simply never consulted on this path. No-op for OAuth/JWT sessions (no apiKeyHash),
        // and full_access keys short-circuit inside CheckAPIKeyScopeAuthorization, so legitimate
        // callers are unaffected; only keys that would already be denied on the singular CRUD
        // mutations are now equally denied here. Deliberately OUTSIDE the try below so the
        // AuthorizationError propagates to the client unwrapped.
        for (const item of group.Items) {
            await this.CheckAPIKeyScopeAuthorization(
                this.GetScopePathForOperation(item.OperationType),
                item.EntityName,
                context.userPayload
            );
        }

        try {
            // we have received the transaction group information via the network, now we need to reconstruct our TransactionGroup object and run it
            const md = (GetReadWriteProvider(context.providers, { allowFallbackToReadOnly: true }) as unknown as IMetadataProvider) ?? new Metadata();
            const tg = await md.CreateTransactionGroup();
            const entityObjects: BaseEntity[] = [];
            const objectValues: any[] = [];
            // #4309: Save()/Delete() report a LOGICAL refusal by returning false — they do not throw —
            // and a refused row is never enrolled, because TransactionGroup.AddTransaction() is reached
            // only from inside ProviderToUse.Save()/Delete(). Discarding that boolean let a group whose
            // rows were all refused arrive at Submit() empty, take its legitimate "nothing to do"
            // branch, and report success for writes that never happened.
            const refusals: string[] = [];
            const preUpdateValues = new Map<number, Record<string, unknown>>();

            // instantiate an entity object for every item first, so the group's variables are known
            // BEFORE any Save()/Delete() runs below: a 'Use' variable sets its field at Submit(), after
            // every server-side write check has passed, so an entity whose check depends on a field's
            // final value must be able to see that a variable will set it.
            const user: UserInfo = context.userPayload.userRecord;
            for (const item of group.Items) {
                entityObjects.push(await md.GetEntityObject(item.EntityName, user));
            }
            this.AssertNetworkInputWritable(group, entityObjects, user);
            this.AssertNetworkVariablesLinkNewRecords(group, entityObjects);
            this.AssertNetworkUseFieldsWritable(group, entityObjects, user);
            this.AddNetworkVariables(group, entityObjects, tg);

            for (const [index, item] of group.Items.entries()) {
                const entity = entityObjects[index];

                // get the values from the payload
                const itemValues = SafeJSONParse<Record<string, unknown>>(item.EntityObjectJSON) ?? {};
                // build a primary key for the item
                const pkey = new CompositeKey(entity.PrimaryKeys.map(pk => {
                    const kv = new KeyValuePair();
                    kv.FieldName = pk.Name;
                    kv.Value = itemValues[pk.Name];
                    return kv;
                }));
                switch (item.OperationType) {
                    case "Update":
                    case "Create":
                        if (item.OperationType === "Update") {
                            if (await this.LoadRecordForWrite(entity, pkey, user, 'update') === 'refused') {
                                objectValues.push(itemValues);
                                refusals.push(describeRefusedItem(index, item, entity));
                                break;
                            }
                            if (typeof entity.GetDataObject === 'function') {
                                // fls-guard: pre-update snapshot; projected before the delta is built
                                preUpdateValues.set(index, await entity.GetDataObject());
                            } else if (typeof entity.GetAll === 'function') {
                                // fls-guard: pre-update snapshot; projected before the delta is built
                                preUpdateValues.set(index, { ...(entity.GetAll() as Record<string, unknown>) });
                            }
                        }
                        objectValues.push(itemValues);
                        const saveOptions = await this.ApplyItemValues(item, entity, itemValues, user);
                        if (!saveOptions) {
                            refusals.push(describeRefusedItem(index, item, entity));
                            break;
                        }
                        entity.TransactionGroup = tg;
                        if (!await entity.Save(saveOptions)) {
                            refusals.push(describeRefusedItem(index, item, entity));
                        }
                        break;
                    case "Delete":
                        if (await this.LoadRecordForWrite(entity, pkey, user, 'delete') === 'refused') {
                            // fls-guard: the entity was reset to a new record and holds no stored value
                            objectValues.push(await entity.GetDataObject());
                            refusals.push(describeRefusedItem(index, item, entity));
                            break;
                        }
                        // AWAITED: GetDataObject() is async, and pushing the un-awaited Promise put
                        // one into `objectValues` — which is `any[]`, so neither tsc nor a
                        // floating-promise lint could see it. PrepareReturnValue's Delete branch
                        // then stringified that Promise, and JSON.stringify(Promise) is "{}", so
                        // EVERY Delete in a transaction group reported an empty payload, successful
                        // ones included. Worse than losing the payload: GraphQLDataProvider's Delete
                        // transaction callback validates the commit with
                        // `pk.Value !== results[pk.FieldName]`, so "{}" made every key mismatch and
                        // reported 'Transaction failed to commit' for a delete that DID commit.
                        // Awaiting costs nothing here — DataObjectParams defaults
                        // includeRelatedEntityData to false, which guards the method's only awaited
                        // work, so with no params this is GetAll() plus a filter loop.
                        // fls-guard: projected in PrepareReturnValue
                        objectValues.push(await entity.GetDataObject());
                        entity.TransactionGroup = tg;
                        if (!await entity.Delete()) {
                            refusals.push(describeRefusedItem(index, item, entity));
                        }
                        break;
                }
            }

            // A refused row never enrolled, so submitting now would commit only the SURVIVORS and
            // still report unqualified success. Nothing has been written at this point — enrolment
            // is deferral, and the provider does not touch the database until Submit() — so
            // returning here leaves the database exactly as we found it.
            //
            // The predicate is the RETURN VALUE, not whether the group ended up empty: a row that
            // is not dirty also fails to enrol and correctly returns true, and an empty group
            // legitimately means "nothing to do" for a caller that enrolled nothing. That is also
            // why this belongs here rather than in TransactionGroupBase.Submit() — this is the only
            // layer that still knows which row was refused and why.
            if (refusals.length > 0) {
                LogError(
                    `TransactionResolver::ExecuteTransactionGroup --- ${refusals.length} of ${group.Items.length} ` +
                    `item(s) were refused, so the group was not submitted:\n${refusals.join('\n')}`
                );
                return await this.PrepareReturnValue(false, entityObjects, objectValues, group, preUpdateValues, md, user);
            }

            // after all that, we are ready to roll, so let's run the TG
            if (await tg.Submit()) {
                // success!
                return await this.PrepareReturnValue(true, entityObjects, objectValues, group, preUpdateValues, md, user);
            }
            else {
                await this.LogConcurrencyConflicts(entityObjects, user);
                // failure, send back the results
                return await this.PrepareReturnValue(false, entityObjects, objectValues, group, preUpdateValues, md, user);
            }
        } 
        catch (err) {
            LogError(err);
            throw new Error('TransactionResolver::ExecuteTransactionGroup --- Error\n\n' + err);
        }
        });
    }

    /**
     * Applies one Create or Update item's values to its entity and returns the options to save it
     * with.
     *
     * An Update that carries `OldValues` is handled like a single-record update: the client's old
     * values are compared with the row just loaded, and the save runs with `ConcurrencyCheck:
     * 'enforce'` and the client's baseline, so the provider repeats the comparison under a row lock
     * when the group submits. A conflict found here is recorded on the entity's result and
     * `null` is returned, so the caller refuses the item without submitting the group.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected async ApplyItemValues(
        item: TransactionItemInputType,
        entity: BaseEntity,
        itemValues: Record<string, unknown>,
        user: UserInfo,
    ): Promise<EntitySaveOptions | null> {
        const saveOptions = new EntitySaveOptions();
        if (item.OperationType !== TransactionOperationType.Update || !item.OldValues?.length) {
            entity.SetMany(itemValues, true);
            return saveOptions;
        }
        const oldValues = this.MapOldValues(item.OldValues);
        const fieldValues = this.OnlyEntityFieldValues(entity.EntityInfo, itemValues);
        try {
            const baseline = await this.TestAndSetClientOldValuesToDBValues({ OldValues___: oldValues }, fieldValues, entity, user);
            saveOptions.ConcurrencyCheck = 'enforce';
            if (Object.keys(baseline).length > 0) {
                saveOptions.ConcurrencyBaseline = baseline;
            }
            return saveOptions;
        } catch (err) {
            if (!this.RecordConcurrencyConflict(entity, err)) {
                throw err;
            }
            return null;
        }
    }

    /**
     * An item's `OldValues` with each key mapped back from its GraphQL form to the field's name.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected MapOldValues(oldValues: KeyValuePairInput[]): Array<{ Key: string; Value: string | null }> {
        const mapper = new FieldMapper();
        return oldValues.map((kv) => ({ Key: mapper.ReverseMapFieldName(kv.Key), Value: kv.Value ?? null }));
    }

    /**
     * The entries of a client payload that name a field of the entity. The group path has always
     * ignored any other key, which a single-record update's typed input cannot carry.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected OnlyEntityFieldValues(entityInfo: EntityInfo, values: Record<string, unknown>): Record<string, unknown> {
        const fieldValues: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(values)) {
            if (FindEntityFieldByCodeNameOrName(entityInfo, key)) {
                fieldValues[key] = value;
            }
        }
        return fieldValues;
    }

    /**
     * When `err` is the concurrency-conflict error a single-record update returns, records it on
     * the entity as a failed update result carrying the conflicting fields, and returns `true`.
     * Any other error is left for the caller.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected RecordConcurrencyConflict(entity: BaseEntity, err: unknown): boolean {
        if (!(err instanceof GraphQLError) || err.extensions?.code !== 'CONCURRENT_MODIFICATION_CONFLICT') {
            return false;
        }
        const fields = err.extensions.conflictingFields;
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = 'update';
        result.Message = err.message;
        result.ConcurrencyConflict = {
            ConflictingFields: Array.isArray(fields) ? fields.filter((f): f is string => typeof f === 'string') : [],
        };
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        entity.RegisterResultHistoryEntry(result);
        return true;
    }

    /**
     * Writes the same `SAVE_INCONSISTENCY` error log a single-record update writes, for each item
     * the provider rejected at submit because its row changed after the group loaded it.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected async LogConcurrencyConflicts(entityObjects: BaseEntity[], user: UserInfo): Promise<void> {
        for (const entity of entityObjects) {
            const conflict = entity.LatestResult?.ConcurrencyConflict;
            if (conflict) {
                await this.persistSaveInconsistencyErrorLog(entity, user, {
                    Message: entity.LatestResult?.CompleteMessage ?? 'Concurrent modification conflict detected inside the transaction group.',
                    ConflictingFields: conflict.ConflictingFields,
                });
            }
        }
    }

    /**
     * Field-level security gate on everything the client sent, run before any item is applied.
     *
     * Each create or update payload must name only fields the caller may read, and so must an update's
     * `OldValues` (they are compared with the stored row) and every transaction variable: a `Define` on a denied field would copy its value into another item's readable
     * field at `Submit()`, and a `Use` would write it. A key that names no field is refused with
     * the same message as a denied one (see `AssertClientInputWritableForUser`). Callers denied
     * nothing on an entity are not affected. A delete payload is not gated: only its primary key
     * is read, and the record is loaded from the database.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected AssertNetworkInputWritable(group: TransactionInputType, entityObjects: BaseEntity[], user: UserInfo): void {
        for (const [index, item] of group.Items.entries()) {
            if (item.OperationType === TransactionOperationType.Delete) {
                continue;
            }
            const values = SafeJSONParse<Record<string, unknown>>(item.EntityObjectJSON);
            AssertClientInputWritableForUser(entityObjects[index]?.EntityInfo, values, user);
            if (item.OldValues?.length) {
                const oldValueKeys: Record<string, unknown> = {};
                for (const kv of this.MapOldValues(item.OldValues)) {
                    oldValueKeys[kv.Key] = null;
                }
                AssertClientInputWritableForUser(entityObjects[index]?.EntityInfo, oldValueKeys, user);
            }
        }
        for (const networkVar of group.Variables ?? []) {
            const target = entityObjects[networkVar.ItemIndex];
            if (target && networkVar.FieldName) {
                AssertClientInputWritableForUser(target.EntityInfo, { [networkVar.FieldName]: null }, user);
            }
        }
    }

    /**
     * Accepts a network caller's transaction variables only when they link a new record to the
     * records that refer to it. A `Use` value is written at `Submit()`, after each item's save checks
     * have run, so every other shape is refused before any item is saved:
     *
     * - each `Define` reads a primary key field of an item the group creates;
     * - each `Use` has a `Define` of the same name;
     * - each `Use` writes a foreign key field of a different item that the group creates, either a
     *   direct foreign key to the `Define` item's entity and key field or a polymorphic foreign key
     *   (`EntityIDFieldName`) whose sibling entity-ID field in the `Use` item's payload matches the
     *   `Define` item's entity.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected AssertNetworkVariablesLinkNewRecords(group: TransactionInputType, entityObjects: BaseEntity[]): void {
        const variables = group.Variables ?? [];
        const defines = variables.filter((v) => v.Type === TransactionVariableType.Define);
        for (const def of defines) {
            this.assertDefineReadsNewPrimaryKey(def, group, entityObjects);
        }
        for (const useVar of variables.filter((v) => v.Type === TransactionVariableType.Use)) {
            if (group.Items[useVar.ItemIndex]?.OperationType !== TransactionOperationType.Create) {
                this.refuseVariable(useVar, 'a Use must write an item that the group creates');
            }
            const matches = defines.filter((d) => this.sameVariableName(d.Name, useVar.Name));
            if (matches.length === 0) {
                this.refuseVariable(useVar, 'it has no Define');
            }
            for (const def of matches) {
                this.assertUseWritesForeignKeyTo(useVar, def, group, entityObjects);
            }
        }
    }

    /**
     * Refuses a `Use` on a field the caller may not set when creating a record. A `Use` writes only
     * an item the group creates, and its value is set after the save-time field checks, so they do
     * not see it.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected AssertNetworkUseFieldsWritable(group: TransactionInputType, entityObjects: BaseEntity[], user: UserInfo): void {
        for (const useVar of (group.Variables ?? []).filter((v) => v.Type === TransactionVariableType.Use)) {
            const entityInfo = entityObjects[useVar.ItemIndex]?.EntityInfo;
            const field = this.findVariableField(entityObjects[useVar.ItemIndex], useVar);
            if (!entityInfo || !field) {
                this.refuseVariable(useVar, 'it names no field of its item');
            }
            if (!entityInfo.IsFieldCreatableByUser(field.Name, user)) {
                this.refuseVariable(useVar, 'the caller may not set this field on create');
            }
        }
    }

    /** Refuses a `Define` that does not read a primary key field of an item the group creates. */
    private assertDefineReadsNewPrimaryKey(def: TransactionVariableInputType, group: TransactionInputType, entityObjects: BaseEntity[]): void {
        const item = group.Items[def.ItemIndex];
        if (!item || item.OperationType !== TransactionOperationType.Create) {
            this.refuseVariable(def, 'a Define must read an item that the group creates');
        }
        const field = this.findVariableField(entityObjects[def.ItemIndex], def);
        if (!field?.IsPrimaryKey) {
            this.refuseVariable(def, 'a Define must read a primary key field');
        }
    }

    /** Refuses a `Use` that does not write a direct or polymorphic foreign key of another item to the `Define` item's entity. */
    private assertUseWritesForeignKeyTo(
        useVar: TransactionVariableInputType,
        def: TransactionVariableInputType,
        group: TransactionInputType,
        entityObjects: BaseEntity[],
    ): void {
        if (useVar.ItemIndex === def.ItemIndex) {
            this.refuseVariable(useVar, 'a Use must write a different item than its Define');
        }
        const useEntity = entityObjects[useVar.ItemIndex];
        const field = this.findVariableField(useEntity, useVar);
        const defineEntity = entityObjects[def.ItemIndex]?.EntityInfo;
        const defineField = this.findVariableField(entityObjects[def.ItemIndex], def);
        if (!field || !defineEntity) {
            this.refuseVariable(useVar, `a Use must write a foreign key field that relates to '${defineEntity?.Name ?? 'the Define item'}'`);
        }
        if (field.RelatedEntityID && UUIDsEqual(field.RelatedEntityID, defineEntity.ID)) {
            if (field.RelatedEntityFieldName && defineField && field.RelatedEntityFieldName.trim().toLowerCase() !== defineField.Name.trim().toLowerCase()) {
                this.refuseVariable(useVar, 'a Use must write a foreign key field that relates to the field its Define reads');
            }
            return;
        }
        if (this.matchesPolymorphicForeignKey(field, useVar, group, useEntity, defineEntity)) {
            return;
        }
        this.refuseVariable(useVar, `a Use must write a foreign key field that relates to '${defineEntity.Name}'`);
    }

    /**
     * True when `field` declares a polymorphic foreign key (`EntityIDFieldName`) whose sibling
     * entity-ID field on the `Use` item carries `defineEntity.ID` in the item's payload and is not
     * overwritten by another `Use` variable.
     */
    private matchesPolymorphicForeignKey(
        field: EntityFieldInfo,
        useVar: TransactionVariableInputType,
        group: TransactionInputType,
        useEntity: BaseEntity | undefined,
        defineEntity: EntityInfo,
    ): boolean {
        const entityIdFieldName = field.EntityIDFieldName?.trim();
        if (!entityIdFieldName || !useEntity?.EntityInfo) {
            return false;
        }
        const siblingField = FindEntityFieldByCodeNameOrName(useEntity.EntityInfo, entityIdFieldName);
        if (!siblingField) {
            return false;
        }
        const siblingOverwrittenByUse = (group.Variables ?? []).some((v) =>
            v.Type === TransactionVariableType.Use &&
            v.ItemIndex === useVar.ItemIndex &&
            this.findVariableField(useEntity, v)?.Name === siblingField.Name
        );
        if (siblingOverwrittenByUse) {
            return false;
        }
        const payload = SafeJSONParse<Record<string, unknown>>(group.Items[useVar.ItemIndex]?.EntityObjectJSON);
        if (!payload || typeof payload !== 'object') {
            return false;
        }
        let rawValue: unknown = undefined;
        for (const [key, value] of Object.entries(payload)) {
            if (FindEntityFieldByCodeNameOrName(useEntity.EntityInfo, key)?.Name === siblingField.Name) {
                rawValue = value;
            }
        }
        return typeof rawValue === 'string' && rawValue.trim().length > 0 && UUIDsEqual(rawValue, defineEntity.ID);
    }

    /** The entity field a variable names, by name or code name. */
    private findVariableField(entity: BaseEntity | undefined, variable: TransactionVariableInputType): EntityFieldInfo | undefined {
        if (!entity?.EntityInfo || !variable.FieldName) {
            return undefined;
        }
        return FindEntityFieldByCodeNameOrName(entity.EntityInfo, variable.FieldName);
    }

    /** Variable names match the way the transaction group matches them: trimmed, any case. */
    private sameVariableName(a: string, b: string): boolean {
        return (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();
    }

    private refuseVariable(variable: TransactionVariableInputType, reason: string): never {
        throw new Error(`Transaction variable "${variable.Name}" (${variable.Type} on item ${variable.ItemIndex}, field '${variable.FieldName}') was refused: ${reason}.`);
    }

    /**
     * Adds the network payload's variables to the group, mapping each one's item index to the entity
     * object built for that item and its field name to the entity's own field name, which the group
     * uses to read and write the value.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected AddNetworkVariables(group: TransactionInputType, entityObjects: BaseEntity[], tg: TransactionGroupBase): void {
        for (const networkVar of group.Variables ?? []) {
            if (networkVar.ItemIndex >= 0 && networkVar.ItemIndex < entityObjects.length) {
                const entityObject = entityObjects[networkVar.ItemIndex];
                const field = this.findVariableField(entityObject, networkVar);
                if (!field) {
                    this.refuseVariable(networkVar, 'it names no field of its item');
                }
                tg.AddVariable(new TransactionVariable(networkVar.Name, entityObject, field.Name, networkVar.Type));
            }
            else {
                throw new Error(`TransactionResolver::ExecuteTransactionGroup --- Error\n\n' + 'Invalid ItemIndex ${networkVar.ItemIndex} in TransactionVariable "${JSON.stringify(networkVar)}"`);
            }
        }
    }

    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected async PrepareReturnValue(
        success: boolean,
        entityObjects: BaseEntity[],
        objectValues: unknown[],
        group: TransactionInputType,
        preUpdateValues?: Map<number, Record<string, unknown>>,
        provider?: RecordChangeMetadataSource,
        user?: UserInfo
    ): Promise<TransactionOutputType> {
        const jsonResults = [];
        for (let i = 0; i < group.Items.length; i++) {
            const item = group.Items[i];
            const project = (values: Record<string, unknown>) =>
                ProjectValuesForCaller(entityObjects[i]?.EntityInfo, values, user, provider);
            if (item.OperationType === 'Delete') {
                const deleted = objectValues[i];
                jsonResults.push(JSON.stringify(deleted && typeof deleted === 'object' ? project(deleted as Record<string, unknown>) : deleted));
            }
            else if (item.OperationType === 'Update') {
                jsonResults.push(
                    await this.serializeUpdateReturnValue(
                        entityObjects[i],
                        objectValues[i],
                        preUpdateValues?.get(i),
                        group,
                        i,
                        project
                    )
                );
            }
            else {
                // create, return what is in the database, as the caller may read it
                // fls-guard: projected by project()
                jsonResults.push(JSON.stringify(project(await entityObjects[i].GetDataObject())));
            }
        }

        return {
            Success: success,
            ErrorMessages: entityObjects.map(e => JSON.stringify(e.LatestResult)),
            ResultsJSON: jsonResults
        }
    }

    /**
     * Serializes a delta return payload for an `Update` transaction group item containing:
     * - Primary key fields
     * - All keys sent by the client in `sentValues` (`objectValues[i]`)
     * - Any `TransactionVariable` fields targeting this item
     * - `__mj_CreatedAt` and `__mj_UpdatedAt`
     * - Virtual fields when any foreign key field was in `sentValues`
     * - Any field whose post-save value differs from its pre-update DB snapshot (`preSaveValues`),
     *   capturing virtual fields, triggers, or server-side `BeforeSave()` mutations automatically
     *   while omitting unchanged columns.
     *
     * Both rows are projected for the caller BEFORE they are compared. Comparing a full-width
     * post-save row against a snapshot taken from a narrowed load would count every denied value
     * as changed, and the delta would then deliver exactly the values the caller may not read.
     */
    private async serializeUpdateReturnValue(
        entity: BaseEntity,
        sentValues: unknown,
        preSaveValues: Record<string, unknown> | undefined,
        group: TransactionInputType,
        itemIndex: number,
        project: (values: Record<string, unknown>) => Record<string, unknown>
    ): Promise<string> {
        const rawDataObj: Record<string, unknown> | null = typeof entity.GetDataObject === 'function'
            // fls-guard: projected by project() below
            ? (await entity.GetDataObject() as Record<string, unknown>)
            // fls-guard: projected by project() below
            : SafeJSONParse<Record<string, unknown>>(await entity.GetDataObjectJSON());
        if (!rawDataObj || typeof rawDataObj !== 'object') {
            return JSON.stringify(rawDataObj);
        }
        const fullDataObj = project(rawDataObj);
        if (!sentValues || typeof sentValues !== 'object') {
            return JSON.stringify(fullDataObj);
        }
        preSaveValues = preSaveValues ? project(preSaveValues) : preSaveValues;

        const sentRecord = sentValues as Record<string, unknown>;
        const includeKeys = new Set<string>([
            EntityInfo.CreatedAtFieldName,
            EntityInfo.UpdatedAtFieldName,
        ]);

        for (const pk of entity.PrimaryKeys ?? []) {
            if (pk?.Name) {
                includeKeys.add(pk.Name);
            }
        }
        for (const key of Object.keys(sentRecord)) {
            includeKeys.add(key);
        }
        for (const v of group.Variables ?? []) {
            if (v.ItemIndex === itemIndex && v.FieldName) {
                includeKeys.add(v.FieldName);
            }
        }
        if (Array.isArray(entity.Fields)) {
            for (const f of entity.Fields) {
                if (
                    f.EntityFieldInfo?.IsSpecialDateField ||
                    Boolean(f.EntityFieldInfo?.IsVirtual) ||
                    Boolean(f.EntityFieldInfo?.IsComputed) ||
                    f.ReadOnly
                ) {
                    includeKeys.add(f.Name);
                }
            }
        }
        if (preSaveValues) {
            for (const key of Object.keys(fullDataObj)) {
                if (!ValuesEqual(fullDataObj[key], preSaveValues[key])) {
                    includeKeys.add(key);
                }
            }
        }

        const deltaObj: Record<string, unknown> = {};
        for (const key of Object.keys(fullDataObj)) {
            if (includeKeys.has(key)) {
                deltaObj[key] = fullDataObj[key];
            }
        }
        return JSON.stringify(deltaObj);
    }

}
 