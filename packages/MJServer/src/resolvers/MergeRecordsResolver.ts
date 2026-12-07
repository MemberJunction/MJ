import { LogError, Metadata, CompositeKey } from '@memberjunction/core';
import { Arg, Ctx, Field, InputType, Int, Mutation, ObjectType, PubSub, PubSubEngine, Query, Resolver } from 'type-graphql';
import { AppContext } from '../types.js';
import { CompositeKeyInputType, CompositeKeyOutputType } from '../generic/KeyInputOutputTypes.js';
import { z } from 'zod';
import { GetReadOnlyProvider, GetReadWriteProvider } from '../util.js';
import { ResolverBase } from '../generic/ResolverBase.js';
import { RefuseScopeLimitedPrincipals } from '../auth/scopeLimitedAccess.js';

@ObjectType()
export class EntityDependencyResult {
  @Field(() => String)
  EntityName: string; // required

  @Field(() => String)
  RelatedEntityName: string; // required

  @Field(() => String)
  FieldName: string; // required
}

@RefuseScopeLimitedPrincipals()
@Resolver(EntityDependencyResult)
export class EntityDependencyResolver {
  @Query(() => [EntityDependencyResult])
  async GetEntityDependencies(
    @Arg('entityName', () => String) entityName: string,
    @Ctx() { dataSource, userPayload, providers }: AppContext,
    @PubSub() pubSub: PubSubEngine
  ) {
    try {
      const md = GetReadOnlyProvider(providers);
      return md.GetEntityDependencies(entityName);
    } catch (err) {
      LogError(err);
      const ctx = z.object({ message: z.string() }).catch(null).parse(err)?.message ?? JSON.stringify(err);
      
      throw new Error(ctx);
    }
  }
}

@InputType()
export class RecordDependencyOptionsInput {
  @Field(() => String, { nullable: true })
  LinkType?: 'both' | 'hard' | 'soft';

  @Field(() => Boolean, { nullable: true })
  IncludeSystemEntities?: boolean;

  @Field(() => [String], { nullable: true })
  EntityNames?: string[];
}

@ObjectType()
export class RecordDependencyResult {
  @Field(() => String)
  EntityName: string; // required

  @Field(() => String)
  RelatedEntityName: string; // required

  @Field(() => String)
  FieldName: string; // required

  @Field(() => String, { nullable: true })
  FieldDisplayName?: string;

  @Field(() => CompositeKeyOutputType)
  PrimaryKey: CompositeKey;

  /** The same key under its pre-6.2 name, so older clients keep working. */
  @Field(() => CompositeKeyOutputType, { deprecationReason: 'Use PrimaryKey. CompositeKey will be removed in a future release.' })
  CompositeKey: CompositeKey;

  @Field(() => Boolean, { nullable: true })
  IsSoftLink?: boolean;

  @Field(() => String, { nullable: true })
  EntityIDFieldName?: string;
}

@RefuseScopeLimitedPrincipals()
@Resolver(RecordDependencyResult)
export class RecordDependencyResolver {
  @Query(() => [RecordDependencyResult])
  async GetRecordDependencies(
    @Arg('entityName', () => String) entityName: string,
    @Arg('CompositeKey', () => CompositeKeyInputType) ckInput: CompositeKeyInputType,
    @Ctx() { dataSource, userPayload, providers }: AppContext,
    @PubSub() pubSub: PubSubEngine,
    @Arg('options', () => RecordDependencyOptionsInput, { nullable: true }) options?: RecordDependencyOptionsInput
  ) {
    try {
      const md = GetReadOnlyProvider(providers);
      const ck = new CompositeKey(ckInput.KeyValuePairs);
      const contextUser = userPayload?.userRecord;
      const result =
        options !== undefined || contextUser !== undefined
          ? await md.GetRecordDependencies(entityName, ck, contextUser, options)
          : await md.GetRecordDependencies(entityName, ck);
      
      return result.map(dep => ({
        EntityName: dep.EntityName,
        RelatedEntityName: dep.RelatedEntityName,
        FieldName: dep.FieldName,
        FieldDisplayName: dep.FieldDisplayName,
        PrimaryKey: dep.PrimaryKey,
        CompositeKey: dep.PrimaryKey,
        IsSoftLink: dep.IsSoftLink,
        EntityIDFieldName: dep.EntityIDFieldName,
      }));
    } catch (e) {
      LogError(e);
      throw e;
    }
  }
}

@InputType()
class FieldMapping {
  @Field(() => String)
  FieldName: string;

  @Field(() => String, { nullable: true })
  Value?: string | null;
}

@ObjectType()
class FieldMappingOutput {
  @Field(() => String)
  FieldName: string;

  @Field(() => String, { nullable: true })
  Value?: string | null;
}

@InputType()
class SubtypeFieldMapping {
  @Field(() => String)
  EntityName: string;

  @Field(() => [FieldMapping])
  FieldMap: FieldMapping[];
}

@InputType()
export class RecordMergeRequest {
  @Field(() => String)
  EntityName: string;

  @Field(() => CompositeKeyInputType)
  SurvivingRecordCompositeKey: CompositeKey;

  @Field(() => [CompositeKeyInputType])
  RecordsToMerge: CompositeKey[];

  @Field(() => [FieldMapping], { nullable: true })
  FieldMap?: FieldMapping[];

  @Field(() => [SubtypeFieldMapping], { nullable: true })
  SubtypeFieldMaps?: SubtypeFieldMapping[];
}

@ObjectType()
export class RecordMergeRequestOutput {
  @Field(() => String)
  EntityName: string;

  @Field(() => Int)
  SurvivingRecordID: number;

  @Field(() => [Int])
  RecordsToMerge: number[];

  @Field(() => [FieldMappingOutput], { nullable: true })
  FieldMap?: FieldMappingOutput[];
}

@ObjectType()
export class RecordMergeDetailResult {
  @Field(() => CompositeKeyOutputType)
  CompositeKey: CompositeKeyOutputType;

  @Field(() => Boolean)
  Success: boolean;

  // Record Merge Deletion Log IDs are uniqueidentifiers since the v2 GUID migration
  @Field(() => String, { nullable: true })
  RecordMergeDeletionLogID?: string;

  @Field(() => String, { nullable: true })
  Message?: string;
}

@ObjectType()
export class RecordMergeResult {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  OverallStatus: string;

  // Record Merge Log IDs are uniqueidentifiers since the v2 GUID migration —
  // core's RecordMergeResult.RecordMergeLogID is string | null
  @Field(() => String, { nullable: true })
  RecordMergeLogID: string;

  @Field(() => [RecordMergeDetailResult])
  RecordStatus: RecordMergeDetailResult[];

  @Field(() => RecordMergeRequestOutput)
  Request: RecordMergeRequestOutput;
}

@RefuseScopeLimitedPrincipals()
@Resolver(RecordMergeResult)
export class RecordMergeResolver extends ResolverBase {
  @Mutation(() => RecordMergeResult)
  async MergeRecords(
    @Arg('request', () => RecordMergeRequest) request: RecordMergeRequest,
    @Ctx() { dataSource, userPayload, providers }: AppContext,
    @PubSub() pubSub: PubSubEngine
  ) {
    // Check API key scope authorization for entity merge operation
    await this.CheckAPIKeyScopeAuthorization('entity:merge', request.EntityName, userPayload);

    try {
      const md = GetReadWriteProvider(providers);
      // When merging via an IS-A subtype, MergeRecords normalizes to the root entity,
      // so verify the API key is also authorized to merge the root entity.
      let rootEntity = md.EntityByName(request.EntityName);
      while (rootEntity?.ParentEntityInfo) {
        rootEntity = rootEntity.ParentEntityInfo;
      }
      if (rootEntity && rootEntity.Name.toLowerCase() !== request.EntityName.toLowerCase()) {
        await this.CheckAPIKeyScopeAuthorization('entity:merge', rootEntity.Name, userPayload);
      }

      const options = {};
      // Rehydrate the GraphQL input's plain { KeyValuePairs } objects into CompositeKey
      // class instances — the provider calls CompositeKey methods (.Values(), .GetValueByIndex())
      // on them, so passing the raw input throws
      // "request.SurvivingRecordCompositeKey.Values is not a function".
      const mergeRequest = {
        EntityName: request.EntityName,
        SurvivingRecordCompositeKey: new CompositeKey(request.SurvivingRecordCompositeKey.KeyValuePairs),
        RecordsToMerge: request.RecordsToMerge.map((k) => new CompositeKey(k.KeyValuePairs)),
        ...(request.FieldMap ? { FieldMap: request.FieldMap.map((f) => ({ FieldName: f.FieldName, Value: f.Value })) } : {}),
        ...(request.SubtypeFieldMaps
          ? {
              SubtypeFieldMaps: request.SubtypeFieldMaps.map((s) => ({
                EntityName: s.EntityName,
                FieldMap: s.FieldMap.map((f) => ({ FieldName: f.FieldName, Value: f.Value })),
              })),
            }
          : {}),
      };
      const result = await md.MergeRecords(mergeRequest, userPayload.userRecord, options);
      return result;
    } catch (e) {
      LogError(e);
      throw e;
    }
  }
}

export default EntityDependencyResolver;
