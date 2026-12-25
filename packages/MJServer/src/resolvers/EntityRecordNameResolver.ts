import {
  CompositeKey,
  DatabaseProviderBase,
  EntityInfo,
  EntityRecordNameInput as CoreEntityRecordNameInput,
  EntityRecordNameResult as CoreEntityRecordNameResult,
} from '@memberjunction/core';
import { Arg, Ctx, Field, InputType, ObjectType, Query, Resolver } from 'type-graphql';
import { AppContext, UserPayload } from '../types.js';
import { CompositeKeyInputType, CompositeKeyOutputType } from '../generic/KeyInputOutputTypes.js';
import { ResolverBase } from '../generic/ResolverBase.js';
import { GetReadOnlyProvider } from '../util.js';
import { RecordNameAccess } from '../generic/RecordNameAccess.js';

@InputType()
export class EntityRecordNameInput {
  @Field(() => String)
  EntityName: string;

  @Field(() => CompositeKeyInputType)
  CompositeKey: CompositeKey;
}

@ObjectType()
export class EntityRecordNameResult {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String)
  Status: string;

  @Field(() => CompositeKeyOutputType)
  CompositeKey: CompositeKey;

  @Field(() => String)
  EntityName: string;

  @Field(() => String, { nullable: true })
  RecordName?: string;
}

/**
 * Resolves a record's display NAME from its primary key — the lookup behind every foreign-key
 * link, breadcrumb and picker label in the UI.
 *
 * Entity-level read permission is checked here ({@link ResolverBase.CheckUserReadPermissions}). A
 * refused entity is not an error: its lookups answer the same status as a missing record, so the
 * client shows no name and offers no retry.
 * Field- and row-level security are applied by the provider's lookup, for the acting user passed
 * to it: when any field the name is built from is withheld, it answers with no name, and it reads
 * only rows the user's read row filter allows. Without an acting user there is no lookup.
 *
 * A withheld name answers `Success: false` with the same status as a record that does not exist.
 * Callers already treat "no name" as "show the primary key", and the identical answer keeps this
 * query from becoming a probe that distinguishes "restricted" from "missing".
 */
@Resolver(EntityRecordNameResult)
export class EntityRecordNameResolver extends ResolverBase {
  @Query(() => EntityRecordNameResult)
  async GetEntityRecordName(
    @Arg('EntityName', () => String) EntityName: string,
    @Arg('CompositeKey', () => CompositeKeyInputType) primaryKey: CompositeKey,
    @Ctx() { providers, userPayload }: AppContext
  ): Promise<EntityRecordNameResult> {
    const md = GetReadOnlyProvider(providers, {allowFallbackToReadWrite: true});
    if (!RecordNameAccess.MayRead(() => this.CheckUserReadPermissions(EntityName, userPayload, md))) {
      return EntityRecordNameResolver.notFound(EntityName, new CompositeKey(primaryKey.KeyValuePairs));
    }

    return await this.InnerGetEntityRecordName(md, EntityName, primaryKey, userPayload);
  }

  @Query(() => [EntityRecordNameResult])
  async GetEntityRecordNames(
    @Arg('info', () => [EntityRecordNameInput]) info: EntityRecordNameInput[],
    @Ctx() {providers, userPayload}: AppContext
  ): Promise<EntityRecordNameResult[]> {
    const md = GetReadOnlyProvider(providers, {allowFallbackToReadWrite: true});
    const readable = this.readableEntityNames(md, info, userPayload);
    const allowed = info.filter((i) => readable.has(EntityRecordNameResolver.entityNameKey(i.EntityName)));
    const answers = (await this.InnerGetEntityRecordNames(md, allowed, userPayload)).values();
    return info.map((i) =>
      readable.has(EntityRecordNameResolver.entityNameKey(i.EntityName))
        ? answers.next().value
        : EntityRecordNameResolver.notFound(i.EntityName, new CompositeKey(i.CompositeKey?.KeyValuePairs ?? []))
    );
  }

  private static entityNameKey(entityName: string | undefined): string {
    return (entityName ?? '').trim().toLowerCase();
  }

  /**
   * The entities of a batch the caller may read, each checked once. Per entity, because the batch
   * spans entities: one entity's grant must never answer for another, and one refusal must not
   * fail the rest.
   */
  private readableEntityNames(md: DatabaseProviderBase, info: EntityRecordNameInput[], userPayload: UserPayload): Set<string> {
    const names = new Map(info.map((i) => [EntityRecordNameResolver.entityNameKey(i.EntityName), i.EntityName]));
    const readable = [...names].filter(([, entityName]) =>
      RecordNameAccess.MayRead(() => this.CheckUserReadPermissions(entityName, userPayload, md))
    );
    return new Set(readable.map(([key]) => key));
  }

  /**
   * Answers a batch whose entities have passed the read-permission check with ONE set-based
   * provider call (`GetEntityRecordNames`) for every item still allowed after the per-entity
   * gates: impersonation, and the conversation visibility probe (one probe per entity, every key
   * at once). Entities are found through the provider's case-insensitive `EntityByName`.
   *
   * A found name answers `Status: 'OK'`; a lookup the provider marks as failed keeps its `'Error'`
   * status; every other miss answers the anti-probe status (`RecordNameAccess.NotFoundStatus`).
   */
  async InnerGetEntityRecordNames(
    md: DatabaseProviderBase,
    info: EntityRecordNameInput[],
    userPayload?: UserPayload
  ): Promise<EntityRecordNameResult[]> {
    const contextUser = userPayload ? this.GetUserFromPayload(userPayload) : undefined;
    const results: EntityRecordNameResult[] = new Array(info.length);
    const pending = new Map<EntityInfo, Array<{ Index: number; Key: CompositeKey }>>();
    info.forEach((item, index) => {
      const pk = new CompositeKey(item.CompositeKey?.KeyValuePairs ?? []);
      const e = md.EntityByName(item.EntityName);
      if (!e) {
        results[index] = { Success: false, Status: `Entity ${item.EntityName} not found`, CompositeKey: pk, EntityName: item.EntityName };
      } else if (!contextUser || RecordNameAccess.IsForbiddenWhileImpersonating(e, userPayload, contextUser)) {
        results[index] = EntityRecordNameResolver.notFound(item.EntityName, pk);
      } else {
        const group = pending.get(e) ?? [];
        group.push({ Index: index, Key: pk });
        pending.set(e, group);
      }
    });
    const lookups: Array<{ Index: number; Input: CoreEntityRecordNameInput }> = [];
    for (const [e, items] of pending) {
      const visible = await RecordNameAccess.ConversationKeysVisible(md, e, items.map((i) => i.Key), contextUser);
      items.forEach((item, n) => {
        const entityName = info[item.Index].EntityName;
        if (visible === null) {
          results[item.Index] = { Success: false, Status: CoreEntityRecordNameResult.ErrorStatus, CompositeKey: item.Key, EntityName: entityName };
        } else if (!visible[n]) {
          results[item.Index] = EntityRecordNameResolver.notFound(entityName, item.Key);
        } else {
          lookups.push({ Index: item.Index, Input: { EntityName: e.Name, CompositeKey: item.Key } });
        }
      });
    }
    if (lookups.length > 0) {
      const answers = await md.GetEntityRecordNames(lookups.map((l) => l.Input), contextUser);
      lookups.forEach((l, n) => {
        results[l.Index] = EntityRecordNameResolver.fromProviderResult(info[l.Index].EntityName, l.Input.CompositeKey, answers[n]);
      });
    }
    return results;
  }

  /** The anti-probe answer: a missing record and one the caller may not see look the same. */
  private static notFound(entityName: string, pk: CompositeKey): EntityRecordNameResult {
    return {
      Success: false,
      Status: RecordNameAccess.NotFoundStatus(pk),
      CompositeKey: pk,
      EntityName: entityName,
    };
  }

  /** Maps the provider's answer for one item to the resolver's result shape. */
  private static fromProviderResult(entityName: string, pk: CompositeKey, answer: CoreEntityRecordNameResult | undefined): EntityRecordNameResult {
    if (answer?.Success && answer.RecordName) {
      return { Success: true, Status: 'OK', CompositeKey: pk, RecordName: answer.RecordName, EntityName: entityName };
    }
    if (CoreEntityRecordNameResult.IsLookupFailure(answer)) {
      return { Success: false, Status: CoreEntityRecordNameResult.ErrorStatus, CompositeKey: pk, EntityName: entityName };
    }
    return EntityRecordNameResolver.notFound(entityName, pk);
  }

  /**
   * One item of {@link InnerGetEntityRecordNames}: the same gates, the same provider lookup and the
   * same statuses, so a name has one outcome whether it is asked for alone or in a batch.
   */
  async InnerGetEntityRecordName(
    md: DatabaseProviderBase,
    EntityName: string,
    primaryKey: CompositeKeyInputType,
    userPayload?: UserPayload
  ): Promise<EntityRecordNameResult> {
    const [result] = await this.InnerGetEntityRecordNames(
      md,
      [{ EntityName, CompositeKey: new CompositeKey(primaryKey.KeyValuePairs) }],
      userPayload
    );
    return result;
  }
}

export default EntityRecordNameResolver;
