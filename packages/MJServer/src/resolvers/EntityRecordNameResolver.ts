import {
  CompositeKey,
  DatabaseProviderBase,
  EntityInfo,
  EntityRecordNameInput as CoreEntityRecordNameInput,
  EntityRecordNameResult as CoreEntityRecordNameResult,
  IsPostRunViewProtectedEntity,
  RunView,
  UserInfo,
  WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import { Arg, Ctx, Field, InputType, ObjectType, Query, Resolver } from 'type-graphql';
import { AppContext, UserPayload } from '../types.js';
import { CompositeKeyInputType, CompositeKeyOutputType } from '../generic/KeyInputOutputTypes.js';
import { ResolverBase } from '../generic/ResolverBase.js';
import { GetReadOnlyProvider } from '../util.js';
import { GetImpersonationSession, IsEntityForbiddenDuringImpersonation } from '../auth/impersonationGuard.js';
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
 * Entity-level read permission is checked here ({@link ResolverBase.CheckUserReadPermissions}); a
 * refusal is thrown with `extensions.code` `FORBIDDEN` (`RecordNameForbiddenError`) and the
 * check's own message, so the client tells a denial from a failed request by code.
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
    RecordNameAccess.AssertCanRead(() => this.CheckUserReadPermissions(EntityName, userPayload, md));

    return await this.InnerGetEntityRecordName(md, EntityName, primaryKey, userPayload);
  }

  @Query(() => [EntityRecordNameResult])
  async GetEntityRecordNames(
    @Arg('info', () => [EntityRecordNameInput]) info: EntityRecordNameInput[],
    @Ctx() {providers, userPayload}: AppContext
  ): Promise<EntityRecordNameResult[]> {
    const md = GetReadOnlyProvider(providers, {allowFallbackToReadWrite: true});
    // Per entity, because the batch spans entities: one entity's grant must never answer for
    // another. Every check runs before any lookup, and a refused entity throws for the whole
    // batch, exactly as GetEntityRecordName throws for one item, so a lookup has the same outcome
    // alone or batched. The client's record-name coalescer re-runs each lookup alone when a batch
    // throws, so the refusal reaches only the caller that asked for that entity (#6278).
    const checked = new Set<string>();
    for (const i of info) {
      const name = (i.EntityName ?? '').trim().toLowerCase();
      if (!checked.has(name)) {
        RecordNameAccess.AssertCanRead(() => this.CheckUserReadPermissions(i.EntityName, userPayload, md));
        checked.add(name);
      }
    }
    return this.InnerGetEntityRecordNames(md, info, userPayload);
  }

  /**
   * Answers a batch whose entities have passed the read-permission check with ONE set-based
   * provider call (`GetEntityRecordNames`) for every item still allowed after the per-entity
   * gates: impersonation, and the conversation visibility probe (one probe per entity, every key
   * at once). Entities are found through the provider's case-insensitive `EntityByName`.
   *
   * A found name answers `Status: 'OK'`; a lookup the provider marks as failed keeps its `'Error'`
   * status; every other miss answers the anti-probe status of {@link InnerGetEntityRecordName}.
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

  async InnerGetEntityRecordName(
    md: DatabaseProviderBase,
    EntityName: string,
    primaryKey: CompositeKeyInputType,
    userPayload?: UserPayload
  ): Promise<EntityRecordNameResult> {
    const pk = new CompositeKey(primaryKey.KeyValuePairs);
    const e = md.Entities.find((e) => e.Name === EntityName);
    if (e) {
      const contextUser = userPayload ? this.GetUserFromPayload(userPayload) : undefined;
      if (
        (GetImpersonationSession(userPayload) || GetImpersonationSession(contextUser)) &&
        IsEntityForbiddenDuringImpersonation(e.Name, contextUser, e)
      ) {
        return {
          Success: false,
          Status: `Name for record, or record ${pk.ToString()} itself not found, could be an access issue`,
          CompositeKey: pk,
          EntityName,
        };
      }
      const isConversationOrProtected =
        IsPostRunViewProtectedEntity(e.Name) ||
        e.Name === 'MJ: Conversations' ||
        e.Name === 'MJ: Conversation Details';
      if (isConversationOrProtected) {
        if (!contextUser) {
          return {
            Success: false,
            Status: `Name for record, or record ${pk.ToString()} itself not found, could be an access issue`,
            CompositeKey: pk,
            EntityName,
          };
        }
        if (!WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
          const deny = (): EntityRecordNameResult => ({
            Success: false,
            Status: `Name for record, or record ${pk.ToString()} itself not found, could be an access issue`,
            CompositeKey: pk,
            EntityName,
          });
          const primaryKeys = Array.isArray(e.PrimaryKeys) ? e.PrimaryKeys : [];
          if (pk.KeyValuePairs.length === 0 || pk.KeyValuePairs.length !== primaryKeys.length) {
            return deny();
          }
          const matchedPkNames = new Set<string>();
          const pkClauses: string[] = [];
          const pkFields: string[] = [];
          for (const kv of pk.KeyValuePairs) {
            const pkField = primaryKeys.find(
              (f) => f.Name.toLowerCase() === (kv.FieldName ?? '').trim().toLowerCase()
            );
            if (!pkField || matchedPkNames.has(pkField.Name)) {
              return deny();
            }
            matchedPkNames.add(pkField.Name);
            const val = kv.Value != null ? String(kv.Value).trim() : '';
            const col = typeof md.QuoteIdentifier === 'function' ? md.QuoteIdentifier(pkField.Name) : pkField.Name;
            pkClauses.push(`${col} = '${EscapeSQLString(val)}'`);
            pkFields.push(pkField.Name);
          }
          const rv = RunView.FromMetadataProvider(md);
          const visRes = await rv.RunView<Record<string, unknown>>(
            {
              EntityName: e.Name,
              ExtraFilter: pkClauses.join(' AND '),
              Fields: pkFields,
              MaxRows: 1,
              SkipTotalRowCount: true,
              ResultType: 'simple',
            },
            contextUser
          );
          if (!visRes.Success || !visRes.Results?.length) {
            return deny();
          }
        }
      }
      // The acting user is what field- and row-level security are applied for.
      const recordName = contextUser ? await md.GetEntityRecordName(e.Name, pk, contextUser) : '';
      if (recordName) return { Success: true, Status: 'OK', CompositeKey: pk, RecordName: recordName, EntityName };
      else
        return {
          Success: false,
          Status: `Name for record, or record ${pk.ToString()} itself not found, could be an access issue`,
          CompositeKey: pk,
          EntityName,
        };
    } else return { Success: false, Status: `Entity ${EntityName} not found`, CompositeKey: pk, EntityName };
  }
}

export default EntityRecordNameResolver;
