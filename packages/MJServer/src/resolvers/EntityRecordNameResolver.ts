import { CompositeKey, DatabaseProviderBase, IsPostRunViewProtectedEntity, RunView, WellKnownUserSource } from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import { Arg, AuthorizationError, Ctx, Field, InputType, ObjectType, Query, Resolver } from 'type-graphql';
import { AppContext, UserPayload } from '../types.js';
import { CompositeKeyInputType, CompositeKeyOutputType } from '../generic/KeyInputOutputTypes.js';
import { ResolverBase } from '../generic/ResolverBase.js';
import { GetReadOnlyProvider } from '../util.js';
import { GetImpersonationSession, IsEntityForbiddenDuringImpersonation } from '../auth/impersonationGuard.js';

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
 * Entity-level read permission is checked here ({@link ResolverBase.CheckUserReadPermissions}).
 * Field- and row-level security are applied by the provider's lookup, for the acting user passed
 * to it: when any field the name is built from is withheld, it answers with no name, and it reads
 * only rows the user's read row filter allows. Without an acting user there is no lookup.
 *
 * A withheld name answers `Success: false` with the same status as a record that does not exist.
 * A record of an entity the caller cannot read answers the same way, in both queries, so a batch
 * still resolves its other items.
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
    // A label for a record of an entity the caller cannot read is a normal UI case (a link to it from a record they
    // can read): it answers as not found, as the batch query does, rather than failing the request.
    if (!this.userCanReadEntity(EntityName, userPayload, md)) {
      return this.notFoundResult(EntityName, new CompositeKey(primaryKey.KeyValuePairs));
    }
    return await this.InnerGetEntityRecordName(md, EntityName, primaryKey, userPayload);
  }

  @Query(() => [EntityRecordNameResult])
  async GetEntityRecordNames(
    @Arg('info', () => [EntityRecordNameInput]) info: EntityRecordNameInput[],
    @Ctx() {providers, userPayload}: AppContext
  ): Promise<EntityRecordNameResult[]> {
    const result: EntityRecordNameResult[] = [];
    const md = GetReadOnlyProvider(providers, {allowFallbackToReadWrite: true});
    for (const i of info) {
      // Per item, because the batch spans entities: one denied entity must not fail the whole
      // batch, and must not be answered from another entity's grant either.
      if (!this.userCanReadEntity(i.EntityName, userPayload, md)) {
        result.push(this.notFoundResult(i.EntityName, new CompositeKey(i.CompositeKey.KeyValuePairs)));
        continue;
      }
      result.push(await this.InnerGetEntityRecordName(md, i.EntityName, i.CompositeKey, userPayload));
    }
    return result;
  }

  /**
   * Whether the caller may read the entity. Only a permission denial answers false; any other failure
   * (no user payload, a user missing from metadata) is rethrown. An entity missing from metadata answers
   * true, so {@link InnerGetEntityRecordName} reports it as an unknown entity rather than as not found.
   */
  private userCanReadEntity(entityName: string, userPayload: UserPayload, md: DatabaseProviderBase): boolean {
    if (!md.EntityByName(entityName)) {
      return true;
    }
    try {
      this.CheckUserReadPermissions(entityName, userPayload, md);
      return true;
    } catch (e) {
      if (EntityRecordNameResolver.isReadDenial(e)) {
        return false;
      }
      throw e;
    }
  }

  /**
   * Whether an error from {@link ResolverBase.CheckUserReadPermissions} is a denial: the impersonation and
   * System-only refusals throw AuthorizationError, the missing read permission a plain Error with this text.
   */
  private static isReadDenial(e: unknown): boolean {
    return e instanceof AuthorizationError || (e instanceof Error && e.message.includes(' does not have read permissions on '));
  }

  /** The answer for a name the caller cannot have: identical for a missing, restricted or unreadable record. */
  private notFoundResult(entityName: string, pk: CompositeKey): EntityRecordNameResult {
    return {
      Success: false,
      Status: `Name for record, or record ${pk.ToString()} itself not found, could be an access issue`,
      CompositeKey: pk,
      EntityName: entityName,
    };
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
        return this.notFoundResult(EntityName, pk);
      }
      const isConversationOrProtected =
        IsPostRunViewProtectedEntity(e.Name) ||
        e.Name === 'MJ: Conversations' ||
        e.Name === 'MJ: Conversation Details';
      if (isConversationOrProtected) {
        if (!contextUser) {
          return this.notFoundResult(EntityName, pk);
        }
        if (!WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
          const deny = (): EntityRecordNameResult => this.notFoundResult(EntityName, pk);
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
      else return this.notFoundResult(EntityName, pk);
    } else return { Success: false, Status: `Entity ${EntityName} not found`, CompositeKey: pk, EntityName };
  }
}

export default EntityRecordNameResolver;
