import { GraphQLError } from 'graphql';
import { Arg, Ctx, Field, InputType, Int, Mutation, ObjectType, registerEnumType } from 'type-graphql';
import { AppContext } from '../types.js';
import { IsClientSafeRefusal, FieldSecurityError, DatabaseProviderBase, CompositeKey, EntityFieldInfo, EntityInfo, IMetadataProvider, KeyValuePair, LogError, Metadata, ProjectEntityValuesForUser, RecordChangeMetadataSource, TransactionVariable, TransactionGroupBase, BaseEntity, EntityDeleteOptions, EntitySaveOptions, UserInfo } from '@memberjunction/core';
import { SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { configInfo } from '../config.js';
import { HasValidTenantContext } from '../multiTenancy/index.js';
import { GetReadWriteProvider } from '../util.js';
import { ResolverBase } from '../generic/ResolverBase.js';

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



/** Field names and value types depend on each item's entity metadata. */
type TransactionValues = Record<string, unknown>;

interface TransactionExecutionContext {
    readonly User: UserInfo;
    readonly Provider: DatabaseProviderBase;
}

function requireTransactionContext(context: AppContext): TransactionExecutionContext {
    const user: UserInfo | undefined = context?.userPayload?.userRecord;
    if (typeof user?.ID !== 'string' || !user.ID.trim()) {
        throw new GraphQLError('An authenticated user is required for transactions.');
    }
    const provider = GetReadWriteProvider(context.providers, { allowFallbackToReadOnly: false });
    if (!provider) {
        throw new GraphQLError('A read-write request provider is required for transactions.');
    }
    if (configInfo.multiTenancy?.enabled && !HasValidTenantContext(user, configInfo.multiTenancy)) {
        throw new GraphQLError('A valid tenant context is required for transactions.');
    }
    return { User: user, Provider: provider };
}

export class TransactionResolver extends ResolverBase {
    /**
     * Maps a TransactionGroup item's operation type onto the SAME API-key scope path the singular
     * CRUD mutations enforce (ResolverBase.CreateRecord/UpdateRecord/DeleteRecord), so the
     * transaction path cannot be used to sidestep a key's scope ceiling.
     */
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
        const { User: user, Provider: md } = requireTransactionContext(context);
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

            const tg = await md.CreateTransactionGroup();
            const entityObjects: BaseEntity[] = [];
            const objectValues: any[] = [];
            // an Update or Delete item whose record the read hooks remove: the group is not submitted
            let refused = false;

            // instantiate an entity object for every item first, so the group's variables are known
            // BEFORE any Save()/Delete() runs below: a 'Use' variable sets its field at Submit(), after
            // every server-side write check has passed, so an entity whose check depends on a field's
            // final value must be able to see that a variable will set it.
            for (const item of group.Items) {
                entityObjects.push(await md.GetEntityObject(item.EntityName, context.userPayload.userRecord));
            }
            this.AssertNetworkVariablesLinkNewRecords(group, entityObjects);
            this.AddNetworkVariables(group, entityObjects, tg);

            for (const [index, item] of group.Items.entries()) {
                const entity = entityObjects[index];

                // get the values from the payload
                const itemValues = SafeJSONParse(item.EntityObjectJSON);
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
                            if (await this.LoadRecordForWrite(entity, pkey, context.userPayload.userRecord, 'update') === 'refused') {
                                objectValues.push(itemValues);
                                refused = true;
                                break;
                            }
                        }
                        objectValues.push(itemValues);
                        entity.SetMany(itemValues, true);
                        entity.TransactionGroup = tg;
                        await entity.Save();
                        break;
                    case "Delete":
                        if (await this.LoadRecordForWrite(entity, pkey, context.userPayload.userRecord, 'delete') === 'refused') {
                            // the entity was reset to a new record and holds no stored value
                            objectValues.push(await entity.GetDataObject());
                            refused = true;
                            break;
                        }
                        objectValues.push(await entity.GetDataObject());
                        entity.TransactionGroup = tg;
                        await entity.Delete();
                        break;
                }
            }

            // Nothing is written before Submit(), so returning here leaves the database unchanged.
            if (refused) {
                return await this.PrepareReturnValue(false, entityObjects, objectValues, group, md, context.userPayload.userRecord);
            }

            // after all that, we are ready to roll, so let's run the TG
            if (await tg.Submit()) {
                // success!
                return await this.PrepareReturnValue(true, entityObjects, objectValues, group, md, context.userPayload.userRecord);
            }
            else {
                // failure, send back the results
                return await this.PrepareReturnValue(false, entityObjects, objectValues, group, md, context.userPayload.userRecord);
            }
        } 
        catch (err) {
            LogError(err);
            if (err instanceof Error && (err.name === FieldSecurityError.ErrorName || IsClientSafeRefusal(err))) {
                throw err;
            }
            throw new Error('TransactionResolver::ExecuteTransactionGroup --- Error\n\n' + err);
        }
    }

    /**
     * Accepts a network caller's transaction variables only when they link a new record to the
     * records that refer to it:
     *
     * - each `Define` reads a primary key field of an item the group creates;
     * - each `Use` has a `Define` of the same name;
     * - each `Use` writes a foreign key field of a different item that the group creates, either a
     *   direct foreign key to the `Define` item's entity and key field or a polymorphic foreign key
     *   (`EntityIDFieldName`) whose sibling entity-ID field in the `Use` item's payload matches the
     *   `Define` item's entity.
     *
     * Any other variable refuses the group before any item is saved.
     */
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
     * set by another `Use` variable.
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
        const siblingField = this.findFieldByCodeNameOrName(useEntity.EntityInfo, entityIdFieldName);
        if (!siblingField) {
            return false;
        }
        const siblingSetByUse = (group.Variables ?? []).some((v) =>
            v.Type === TransactionVariableType.Use &&
            v.ItemIndex === useVar.ItemIndex &&
            this.findVariableField(useEntity, v)?.Name === siblingField.Name
        );
        if (siblingSetByUse) {
            return false;
        }
        const payload = SafeJSONParse<Record<string, unknown>>(group.Items[useVar.ItemIndex]?.EntityObjectJSON);
        if (!payload || typeof payload !== 'object') {
            return false;
        }
        let rawValue: unknown = undefined;
        for (const [key, value] of Object.entries(payload)) {
            if (this.findFieldByCodeNameOrName(useEntity.EntityInfo, key)?.Name === siblingField.Name) {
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
        return this.findFieldByCodeNameOrName(entity.EntityInfo, variable.FieldName);
    }

    /** A field by its code name, else by its name (trimmed, any case). */
    private findFieldByCodeNameOrName(entityInfo: EntityInfo, key: string): EntityFieldInfo | undefined {
        return (entityInfo.Fields ?? []).find((f) => f.CodeName === key) ?? entityInfo.FieldByName(key);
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

    protected async PrepareReturnValue(
        success: boolean,
        entityObjects: BaseEntity[],
        objectValues: any[],
        group: TransactionInputType,
        provider: RecordChangeMetadataSource,
        user: UserInfo
    ): Promise<TransactionOutputType> {
        const jsonResults = [];
        for (let i = 0; i < group.Items.length; i++) {
            const item = group.Items[i];
            if (item.OperationType==='Delete') {
                // the record as loaded before the delete, projected for the caller
                const deleted = objectValues[i];
                jsonResults.push(JSON.stringify(
                    deleted && typeof deleted === 'object'
                        ? ProjectEntityValuesForUser(provider, entityObjects[i].EntityInfo, deleted, user)
                        : deleted
                ));
            }
            else {
                // create or update, return what is in the database, projected for the caller
                const saved = await entityObjects[i].GetDataObject();
                jsonResults.push(JSON.stringify(ProjectEntityValuesForUser(provider, entityObjects[i].EntityInfo, saved, user)));
            }
        }

        return {
            Success: success,
            ErrorMessages: entityObjects.map(e => JSON.stringify(e.LatestResult)),
            ResultsJSON: jsonResults
        }
    }
 
}
 