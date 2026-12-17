/**
 * @fileoverview Returning-visitor identity resolution + merge (RV4) and "forget me" (RV5).
 *
 * Delegates directly to {@link CoreVisitorService} so Realtime Widget visitors share the unified
 * SHA-256 `VisitorKeyHash` identity store (`MJ: Visitors`), conservative resolution, attribution-preserving
 * merge, and GDPR right-to-be-forgotten erasure alongside MJ Pages, Forms, and Orders.
 *
 * Everything here is BEST-EFFORT and multi-provider-safe (it takes the request/session
 * `IMetadataProvider`, never the global `Metadata`). A failure never blocks the auth flow.
 *
 * @module @memberjunction/server/widget
 */

import { LogError, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { CoreVisitorService } from '../visitors/CoreVisitorService.js';

/** A resolved polymorphic identity: the entity the visitor maps to, and that record's id. */
export interface ResolvedVisitorIdentity {
  entityId: string; // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  recordId: string; // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
}

/** The deployment-configurable resolution target (defaults to the core `Users` entity keyed by `Email`). */
export interface IdentityResolutionTarget {
  entityName?: string; // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
  EmailField?: string;
}

/**
 * Resolves a verified email to a polymorphic `(entityId, recordId)` pair via {@link CoreVisitorService}.
 * Returns undefined when no record matches — the visitor simply stays anonymous. Never throws.
 */
export async function ResolveIdentityByEmail(
  email: string,
  contextUser: UserInfo,
  provider: IMetadataProvider,
  target?: IdentityResolutionTarget,
): Promise<ResolvedVisitorIdentity | undefined> {
  const resolved = await CoreVisitorService.Instance.ResolveIdentityByEmail(
    email,
    contextUser,
    provider,
    target
      ? {
          EntityName: target.entityName,
          EmailField: target.EmailField,
        }
      : undefined,
  );
  if (!resolved) {
    return undefined;
  }
  return {
    entityId: resolved.EntityID,
    recordId: resolved.RecordID,
  };
}

/** @deprecated Use {@link ResolveIdentityByEmail}. */
export async function resolveIdentityByEmail(
  email: string,
  contextUser: UserInfo,
  provider: IMetadataProvider,
  target?: IdentityResolutionTarget,
): Promise<ResolvedVisitorIdentity | undefined> {
  return ResolveIdentityByEmail(email, contextUser, provider, target);
}

/**
 * Promotes a visitor's anonymous trail to a resolved identity (RV4) via {@link CoreVisitorService}:
 * hashes `visitorKey` with SHA-256 into `MJ: Visitors.VisitorKeyHash`, merges/promotes the visitor
 * record, stamps the resolved pair on conversations sharing the visitor's key, and re-keys
 * anonymous recap notes onto the resolved pair. Best-effort; never throws.
 *
 * @returns the number of conversations stamped (0 when nothing matched the key).
 */
export async function MergeVisitorIdentity(args: {
  visitorKey: string;
  applicationId: string;
  identity: ResolvedVisitorIdentity;
  contextUser: UserInfo;
  provider: IMetadataProvider;
}): Promise<number> {
  try {
    const result = await CoreVisitorService.Instance.MergeWidgetVisitorIdentity(
      {
        RawVisitorKey: args.visitorKey,
        ApplicationID: args.applicationId,
        Principal: {
          EntityID: args.identity.entityId,
          RecordID: args.identity.recordId,
        },
        ResolutionSource: 'Widget Upgrade',
      },
      args.contextUser,
      args.provider,
    );
    return result.StampedConversations;
  } catch (e) {
    LogError(`[VisitorIdentity] MergeVisitorIdentity failed: ${e instanceof Error ? e.message : String(e)}`);
    return 0;
  }
}

/** @deprecated Use {@link MergeVisitorIdentity}. */
export async function mergeVisitorIdentity(args: {
  visitorKey: string;
  applicationId: string;
  identity: ResolvedVisitorIdentity;
  contextUser: UserInfo;
  provider: IMetadataProvider;
}): Promise<number> {
  return MergeVisitorIdentity(args);
}

/**
 * "Forget me" (RV5): delegates to {@link CoreVisitorService.ForgetVisitor} to erase the visitor's
 * `MJ: Visitors` PII/enrichment (`IsErased = true`), archive auto-generated widget memory notes,
 * and sever the `VisitorKey` linkage on conversations. Best-effort; never throws.
 *
 * @returns a summary of what was archived/cleared.
 */
export async function ForgetVisitor(args: {
  visitorKey: string;
  applicationId: string;
  contextUser: UserInfo;
  provider: IMetadataProvider;
}): Promise<{ notesArchived: number; conversationsCleared: number }> {
  try {
    const result = await CoreVisitorService.Instance.ForgetVisitor(
      {
        RawVisitorKey: args.visitorKey,
        ApplicationID: args.applicationId,
      },
      args.contextUser,
      args.provider,
    );
    if (!result.Success) {
      LogError(`[VisitorIdentity] ForgetVisitor failed: ${result.Errors.join('; ') || 'erasure unsuccessful'}`);
    }
    return {
      notesArchived: result.NotesArchived,
      conversationsCleared: result.ConversationsCleared,
    };
  } catch (e) {
    LogError(`[VisitorIdentity] ForgetVisitor failed: ${e instanceof Error ? e.message : String(e)}`);
    return { notesArchived: 0, conversationsCleared: 0 };
  }
}

/** @deprecated Use {@link ForgetVisitor}. */
export async function forgetVisitor(args: {
  visitorKey: string;
  applicationId: string;
  contextUser: UserInfo;
  provider: IMetadataProvider;
}): Promise<{ notesArchived: number; conversationsCleared: number }> {
  return ForgetVisitor(args);
}
