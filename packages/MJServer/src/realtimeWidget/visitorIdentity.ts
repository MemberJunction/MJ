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

import { RunView, LogError, LogStatus, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJTourRunEntity, MJTourRunStepEntity } from '@memberjunction/core-entities';
import { CoreVisitorService } from '../visitors/CoreVisitorService.js';

const TOUR_RUNS_ENTITY = 'MJ: Tour Runs';
const TOUR_RUN_STEPS_ENTITY = 'MJ: Tour Run Steps';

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
 * RV4 helper for Guided Tours: re-attributes anonymous `MJ: Tour Runs` rows (`UserID IS NULL`)
 * matching `visitorKey` (optionally scoped to `surfaceId`) to the resolved MJ `userId`.
 * Best-effort; returns count of claimed runs.
 */
export async function ClaimGuestTourRuns(args: {
  visitorKey: string;
  userId: string;
  surfaceId?: string;
  contextUser: UserInfo;
}): Promise<number> {
  try {
    const escapedVk = args.visitorKey.replace(/'/g, "''");
    let filter = `UserID IS NULL AND VisitorKey = '${escapedVk}'`;
    if (args.surfaceId) {
      filter += ` AND SurfaceID = '${args.surfaceId.replace(/'/g, "''")}'`;
    }
    const rv = new RunView();
    const res = await rv.RunView<MJTourRunEntity>(
      {
        EntityName: TOUR_RUNS_ENTITY,
        ExtraFilter: filter,
        ResultType: 'entity_object',
      },
      args.contextUser,
    );
    if (!res.Success || (res.Results ?? []).length === 0) {
      return 0;
    }
    let claimed = 0;
    for (const run of res.Results ?? []) {
      run.UserID = args.userId;
      if (await run.Save()) {
        claimed++;
      } else {
        LogError(`[VisitorIdentity] failed to claim guest TourRun ${run.ID}: ${run.LatestResult?.CompleteMessage ?? 'unknown'}`);
      }
    }
    return claimed;
  } catch (e) {
    LogError(`[VisitorIdentity] ClaimGuestTourRuns failed: ${e instanceof Error ? e.message : String(e)}`);
    return 0;
  }
}

/**
 * Promotes a visitor's anonymous trail to a resolved identity (RV4) via {@link CoreVisitorService}:
 * hashes `visitorKey` with SHA-256 into `MJ: Visitors.VisitorKeyHash`, merges/promotes the visitor
 * record, stamps the resolved pair on conversations sharing the visitor's key, and re-keys
 * anonymous recap notes onto the resolved pair. When the resolved identity is a `Users` record,
 * also claims matching guest `MJ: Tour Runs` rows. Best-effort; never throws.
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
    const usersEntityId = args.provider.EntityByName('Users')?.ID;
    if (usersEntityId && usersEntityId.toLowerCase() === args.identity.entityId.toLowerCase()) {
      await ClaimGuestTourRuns({
        visitorKey: args.visitorKey,
        userId: args.identity.recordId,
        contextUser: args.contextUser,
      });
    }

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
 * and sever the `VisitorKey` linkage on conversations, and also forgets matching `MJ: Tour Runs`
 * (deleting anonymous guest runs & step logs where `UserID IS NULL`, or clearing `VisitorKey` on
 * claimed runs). Best-effort; never throws.
 *
 * @returns a summary of what was archived/cleared.
 */
export async function ForgetVisitor(args: {
  visitorKey: string;
  applicationId?: string;
  surfaceId?: string;
  contextUser: UserInfo;
  provider: IMetadataProvider;
}): Promise<{ notesArchived: number; conversationsCleared: number; tourRunsCleared: number; tourRunsDeleted: number }> {
  let notesArchived = 0;
  let conversationsCleared = 0;
  let tourRunsCleared = 0;
  let tourRunsDeleted = 0;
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
    notesArchived = result.NotesArchived;
    conversationsCleared = result.ConversationsCleared;

    // Forget matching MJ: Tour Runs rows: delete guest-only runs (with child steps) and clear VisitorKey on claimed runs.
    const rvRuns = new RunView();
    const escapedVk = args.visitorKey.replace(/'/g, "''");
    const runFilter = args.surfaceId
      ? `VisitorKey = '${escapedVk}' AND SurfaceID = '${args.surfaceId.replace(/'/g, "''")}'`
      : `VisitorKey = '${escapedVk}'`;
    const runsRes = await rvRuns.RunView<MJTourRunEntity>(
      {
        EntityName: TOUR_RUNS_ENTITY,
        ExtraFilter: runFilter,
        ResultType: 'entity_object',
      },
      args.contextUser,
    );
    if (runsRes.Success && (runsRes.Results ?? []).length > 0) {
      for (const run of runsRes.Results ?? []) {
        if (run.UserID == null) {
          const stepsRes = await rvRuns.RunView<MJTourRunStepEntity>(
            {
              EntityName: TOUR_RUN_STEPS_ENTITY,
              ExtraFilter: `TourRunID = '${run.ID.replace(/'/g, "''")}'`,
              ResultType: 'entity_object',
            },
            args.contextUser,
          );
          if (stepsRes.Success) {
            for (const step of stepsRes.Results ?? []) {
              await step.Delete();
            }
          }
          if (await run.Delete()) {
            tourRunsDeleted++;
          }
        } else {
          run.VisitorKey = null;
          if (await run.Save()) {
            tourRunsCleared++;
          }
        }
      }
    }

    LogStatus(
      `[VisitorIdentity] forgot visitor ${args.visitorKey}: archived ${notesArchived} note(s), cleared ${conversationsCleared} conversation link(s), deleted ${tourRunsDeleted} guest tour run(s), cleared ${tourRunsCleared} claimed tour run link(s)`,
    );
  } catch (e) {
    LogError(`[VisitorIdentity] ForgetVisitor failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  return { notesArchived, conversationsCleared, tourRunsCleared, tourRunsDeleted };
}

/** @deprecated Use {@link ForgetVisitor}. */
export async function forgetVisitor(args: {
  visitorKey: string;
  applicationId?: string;
  surfaceId?: string;
  contextUser: UserInfo;
  provider: IMetadataProvider;
}): Promise<{ notesArchived: number; conversationsCleared: number; tourRunsCleared: number; tourRunsDeleted: number }> {
  return ForgetVisitor(args);
}
