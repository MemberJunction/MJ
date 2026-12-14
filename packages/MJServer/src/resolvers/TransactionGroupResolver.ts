import { Arg, Ctx, Field, InputType, Int, Mutation, ObjectType, registerEnumType } from 'type-graphql';
import { AppContext } from '../types.js';
import { CompositeKey, IMetadataProvider, KeyValuePair, LogError, Metadata, TransactionVariable, TransactionGroupBase, BaseEntity, EntityDeleteOptions, EntitySaveOptions } from '@memberjunction/core';
import { SafeJSONParse } from '@memberjunction/global';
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
            // an Update or Delete item whose record the read hooks remove: the group is not submitted
            let refused = false;

            // instantiate an entity object for every item first, so the group's variables are known
            // BEFORE any Save()/Delete() runs below: a 'Use' variable sets its field at Submit(), after
            // every server-side write check has passed, so an entity whose check depends on a field's
            // final value must be able to see that a variable will set it.
            for (const item of group.Items) {
                entityObjects.push(await md.GetEntityObject(item.EntityName, context.userPayload.userRecord));
            }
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
                        objectValues.push(entity.GetDataObject());
                        entity.TransactionGroup = tg;
                        await entity.Delete();
                        break;
                }
            }

            // Nothing is written before Submit(), so returning here leaves the database unchanged.
            if (refused) {
                return await this.PrepareReturnValue(false, entityObjects, objectValues, group);
            }

            // after all that, we are ready to roll, so let's run the TG
            if (await tg.Submit()) {
                // success!
                return await this.PrepareReturnValue(true, entityObjects, objectValues, group);
            }
            else {
                // failure, send back the results
                return await this.PrepareReturnValue(false, entityObjects, objectValues, group);
            }
        } 
        catch (err) {
            LogError(err);
            throw new Error('TransactionResolver::ExecuteTransactionGroup --- Error\n\n' + err);
        }
    }

    /**
     * Adds the network payload's variables to the group, mapping each one's item index to the entity
     * object built for that item.
     */
    protected AddNetworkVariables(group: TransactionInputType, entityObjects: BaseEntity[], tg: TransactionGroupBase): void {
        for (const networkVar of group.Variables ?? []) {
            if (networkVar.ItemIndex >= 0 && networkVar.ItemIndex < entityObjects.length) {
                const entityObject = entityObjects[networkVar.ItemIndex];
                tg.AddVariable(new TransactionVariable(networkVar.Name, entityObject, networkVar.FieldName, networkVar.Type));
            }
            else {
                throw new Error(`TransactionResolver::ExecuteTransactionGroup --- Error\n\n' + 'Invalid ItemIndex ${networkVar.ItemIndex} in TransactionVariable "${JSON.stringify(networkVar)}"`);
            }
        }
    }

    protected async PrepareReturnValue(success: boolean, entityObjects: BaseEntity[], objectValues: any[], group: TransactionInputType): Promise<TransactionOutputType> {
        const jsonResults = [];
        for (let i = 0; i < group.Items.length; i++) {
            const item = group.Items[i];
            if (item.OperationType==='Delete') {
                jsonResults.push(JSON.stringify(objectValues[i]));
            }
            else {
                // create or update, return what is in the database
                jsonResults.push(await entityObjects[i].GetDataObjectJSON());
            }
        }

        return {
            Success: success,
            ErrorMessages: entityObjects.map(e => JSON.stringify(e.LatestResult)),
            ResultsJSON: jsonResults
        }
    }
 
}
 