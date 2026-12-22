import {
  CompositeKey,
  EntityInfo,
  IMetadataProvider,
  IsPostRunViewProtectedEntity,
  LogError,
  ReadableRecordKeyTexts,
  RecordKeyText,
  UserInfo,
  WellKnownUserSource,
} from '@memberjunction/core';
import { GraphQLError } from 'graphql';
import { AuthorizationError } from 'type-graphql';
import { UserPayload } from '../types.js';
import { EntityReadPermissionError } from './EntityReadPermissionError.js';
import { GetImpersonationSession, IsEntityForbiddenDuringImpersonation } from '../auth/impersonationGuard.js';

/** The GraphQL `extensions.code` of {@link RecordNameForbiddenError}. */
export const RECORD_NAME_FORBIDDEN_CODE = 'FORBIDDEN';

/**
 * A record-name query refused because the caller may not read the entity. It keeps the message of
 * the check that refused it and adds `extensions.code` {@link RECORD_NAME_FORBIDDEN_CODE}, so a
 * client can tell a denial (drop what it cached) from a failed request (keep it) by code.
 */
export class RecordNameForbiddenError extends GraphQLError {
  constructor(message: string) {
    super(message, { extensions: { code: RECORD_NAME_FORBIDDEN_CODE } });
    this.name = 'RecordNameForbiddenError';
  }
}

/**
 * The record-name gates every transport applies before it asks the provider for names (the
 * GraphQL `EntityRecordNameResolver` and the REST `/entities/:entityName/:id/name` route), and
 * the anti-probe status they answer a miss with.
 */
export class RecordNameAccess {
  /** The anti-probe status: a missing record and one the caller may not see look the same. */
  public static NotFoundStatus(pk: CompositeKey | string): string {
    const label = typeof pk === 'string' ? pk : pk.ToString();
    return `Name for record, or record ${label} itself not found, could be an access issue`;
  }

  /**
   * Runs `check` (the resolver's entity read-permission check) and rethrows an authorization
   * refusal from it — a role without read ({@link EntityReadPermissionError}) or an
   * impersonation/system-only refusal (`AuthorizationError`) — as a {@link RecordNameForbiddenError}
   * with the same message. Any other error (no payload, unknown user or entity) passes through.
   */
  public static AssertCanRead(check: () => void): void {
    try {
      check();
    } catch (err) {
      if (err instanceof EntityReadPermissionError || err instanceof AuthorizationError) {
        throw new RecordNameForbiddenError(err.message);
      }
      throw err;
    }
  }

  /** Whether an impersonation session (on the payload or the user) forbids names of `e`. */
  public static IsForbiddenWhileImpersonating(e: EntityInfo, userPayload: UserPayload | undefined, contextUser: UserInfo): boolean {
    return !!(GetImpersonationSession(userPayload) || GetImpersonationSession(contextUser)) &&
      IsEntityForbiddenDuringImpersonation(e.Name, contextUser, e);
  }

  /**
   * For the conversation entities, whose single-record reads are checked by server code the
   * provider's lookup does not run, which of `keys` the caller may read: one ordinary read as the
   * caller for all of them. Every key for any other entity (the provider probes entities guarded by
   * `PostRunView` hooks itself) and for the system user. Null when the probe fails.
   */
  public static async ConversationKeysVisible(md: IMetadataProvider, e: EntityInfo, keys: CompositeKey[], contextUser: UserInfo): Promise<boolean[] | null> {
    const isConversation = e.Name === 'MJ: Conversations' || e.Name === 'MJ: Conversation Details';
    if (!isConversation || IsPostRunViewProtectedEntity(e.Name) || WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
      return keys.map(() => true);
    }
    const canonical = keys.map((k) => RecordNameAccess.canonicalKey(e, k));
    let readable: Set<string> | null;
    try {
      readable = await ReadableRecordKeyTexts(md, contextUser, e, canonical.filter((k): k is CompositeKey => k !== null));
    } catch (err) {
      LogError(`Record name visibility check on ${e.Name} failed: ${err instanceof Error ? err.message : String(err)}`);
      readable = null;
    }
    if (readable === null) {
      return null;
    }
    const visible = readable;
    return canonical.map((k) => k !== null && visible.has(RecordKeyText(e, k)));
  }

  /**
   * `key` rewritten with the entity's own primary-key names, in key order, or null unless it names
   * each primary key of `e` exactly once (case-insensitively) with a non-blank value.
   */
  private static canonicalKey(e: EntityInfo, key: CompositeKey): CompositeKey | null {
    const pairs = key.KeyValuePairs;
    if (pairs.length === 0 || pairs.length !== e.PrimaryKeys.length) {
      return null;
    }
    const canonical: Array<{ FieldName: string; Value: unknown }> = [];
    for (const pk of e.PrimaryKeys) {
      const matches = pairs.filter((p) => (p.FieldName ?? '').trim().toLowerCase() === pk.Name.toLowerCase());
      if (matches.length !== 1 || matches[0].Value == null || String(matches[0].Value).trim() === '') {
        return null;
      }
      canonical.push({ FieldName: pk.Name, Value: matches[0].Value });
    }
    return new CompositeKey(canonical);
  }

}
