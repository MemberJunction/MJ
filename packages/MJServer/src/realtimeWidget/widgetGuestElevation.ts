/**
 * @fileoverview Privileged-dispatch elevation for public web-widget guests (public-web-widget.md
 * Phase 0). A widget guest's session JWT authorizes ONLY its own Conversation + Conversation
 * Details (RLS-scoped). The agent itself runs under a TRUSTED SERVER PRINCIPAL — so a guest needs
 * no grants to WRITE the AI run entities, and cannot run an arbitrary agent under the elevated
 * principal: the pinned agent is resolved AUTHORITATIVELY from the widget instance named by the
 * signed `mj_widget_id` claim, never from a client-supplied agent id.
 *
 * The companion read-side control is the `Widget Guest: Own Agent Runs` RLS filter (seeded in the
 * Phase 0 migration), which confines a guest to reading only its own session's run rows — closing
 * the cross-guest leak for the voice path, where runs are still written under the guest principal.
 *
 * @module @memberjunction/server/widget
 */

import { RunView, LogError, type UserInfo, type DatabaseProviderBase } from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import type { MJConversationWidgetInstanceEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import type { UserPayload } from '../types.js';

const WIDGET_ENTITY = 'MJ: Conversation Widget Instances';

/**
 * Resolved elevation context for a widget-guest agent run. Returned only when the request is a
 * widget guest; the dispatch resolver runs the agent under {@link WidgetGuestRunContext.ElevatedUser}
 * with {@link WidgetGuestRunContext.PinnedAgentId} (authoritative), keeping ownership checks under
 * the guest principal.
 */
export interface WidgetGuestRunContext {
  /** The trusted server principal under which the agent run (and its run-entity writes) executes. */
  ElevatedUser: UserInfo;
  /** The widget instance the guest session is bound to (authoritative config). */
  Widget: MJConversationWidgetInstanceEntity;
  /** The authoritative pinned support agent id — overrides any client-supplied agent id (D5). */
  PinnedAgentId: string;
  /** The guest's per-session scope id (Conversation.ExternalID), used to validate conversation ownership. */
  SessionScopeId?: string;
}

/**
 * Returns elevation context when the request is a public web-widget guest, else `null` (the common
 * case — every non-widget request). A widget guest is identified by the synthesized principal's
 * `IsMagicLinkAnonymous` flag plus a `WidgetGuestContext.WidgetID` (sourced from the signed
 * `mj_widget_id` claim by `BuildMagicLinkSessionUser`). The widget instance is loaded under the
 * SYSTEM principal so resolving the pinned agent does not depend on the guest's narrow grants.
 *
 * Never throws: a resolution failure (no system user, widget not found, read error) returns `null`.
 * The caller then treats the request as an ordinary one — and since a guest is a scope-limited
 * principal, `RunAIAgentFromConversationDetail` refuses it rather than dispatching a client-chosen
 * agent under the guest principal.
 */
export async function ResolveWidgetGuestRunContext(
  userPayload: UserPayload,
  provider: DatabaseProviderBase,
): Promise<WidgetGuestRunContext | null> {
  const guest = userPayload?.userRecord as UserInfo | undefined;
  const widgetId = guest?.WidgetGuestContext?.WidgetID;
  if (!guest?.IsMagicLinkAnonymous || !widgetId) {
    return null;
  }

  const elevatedUser = UserCache.Instance.GetSystemUser();
  if (!elevatedUser) {
    LogError('[Widget] Cannot elevate widget-guest agent run: no system user available.');
    return null;
  }

  const widget = await loadWidgetById(widgetId, elevatedUser, provider);
  if (!widget) {
    LogError(`[Widget] Widget instance ${widgetId} (from token) not found; cannot elevate dispatch.`);
    return null;
  }

  return {
    ElevatedUser: elevatedUser,
    Widget: widget,
    PinnedAgentId: widget.PinnedAgentID,
    SessionScopeId: guest.MagicLinkScope?.ResourceID,
  };
}

/** @deprecated Use {@link ResolveWidgetGuestRunContext}. */
export async function resolveWidgetGuestRunContext(
  userPayload: UserPayload,
  provider: DatabaseProviderBase,
): Promise<WidgetGuestRunContext | null> {
  return ResolveWidgetGuestRunContext(userPayload, provider);
}

/**
 * Returns the identity a realtime session's AI-RUN-ENTITY work (delegated tool dispatch +
 * observability run creation/append/finalize) should execute as: the trusted SYSTEM principal when
 * the caller is a SCOPED anonymous magic-link session, else the caller unchanged (issue #3371).
 *
 * A scoped anonymous session (`IsMagicLinkAnonymous` + `MagicLinkScope.ResourceID`) holds only the
 * narrow relay grants its invite's role carries — deliberately NOT the AI run entities, whose rows
 * leak the rendered system prompt. Unlike {@link resolveWidgetGuestRunContext} no widget instance is
 * required: the realtime target is the session config's `targetAgentID`, which the owner can edit, so
 * the relay re-checks `CanRun` on it for the CALLER before this elevation. Direct actions are refused
 * for these callers before elevation, so only the delegated agent run and the run-entity writes
 * execute as the system user.
 *
 * PUBLIC WEB-WIDGET guests are deliberately EXCLUDED (returned unchanged): their seeded role writes
 * run rows under the guest principal, which the `Widget Guest: Own Agent Runs` RLS read filter
 * depends on — elevating them here would silently break that read-side control.
 *
 * Fails CLOSED: when no system user is available the caller is returned unchanged, so the request
 * fails exactly as it would today rather than proceeding unelevated-but-assumed-elevated.
 *
 * Ownership/RLS gates must NEVER use this — they stay on the caller; this only changes who the
 * work RUNS AS after ownership is proven.
 */
export function ResolveScopedAnonymousRunUser(contextUser: UserInfo): UserInfo {
  const scopeId = contextUser?.MagicLinkScope?.ResourceID;
  if (!contextUser?.IsMagicLinkAnonymous || !scopeId || contextUser.WidgetGuestContext?.WidgetID) {
    return contextUser;
  }

  const systemUser = UserCache.Instance.GetSystemUser();
  if (!systemUser) {
    LogError(
      '[Realtime] Cannot elevate scoped-anonymous run work: no system user available; ' +
        `falling back to the anonymous caller for scope ${scopeId}.`,
    );
    return contextUser;
  }

  // Deliberately silent on success — callers include per-utterance/per-usage-delta relays, so a
  // per-call log line would flood a live session's log. The dispatch path logs the elevation once.
  return systemUser;
}

/**
 * The principal a client-direct call's consolidated RECORDING STORE runs as, once the caller has
 * already passed the session-ownership and consent gates (#5195).
 *
 * The store writes `MJ: Files`, the file↔session link and the session's recording stamp — server
 * plumbing attributed through the session link, never through the caller. A signed-in user whose only
 * role is the stock UI role cannot create `MJ: Files`, so running the store as the caller lost every
 * such user's recording (the object landed in storage, the row never did). It therefore runs as the
 * system user for signed-in owners, and anonymous sessions keep exactly the
 * {@link ResolveScopedAnonymousRunUser} behaviour (PUBLIC WEB-WIDGET guests stay on the caller for the
 * same RLS reason documented there).
 *
 * Fails CLOSED: with no system user available the caller is returned, i.e. today's behaviour.
 * Ownership/consent gates must NEVER use this.
 */
export function ResolveRecordingStoreUser(contextUser: UserInfo): UserInfo {
  if (contextUser?.IsMagicLinkAnonymous || contextUser?.WidgetGuestContext?.WidgetID) {
    return ResolveScopedAnonymousRunUser(contextUser);
  }
  const systemUser = UserCache.Instance.GetSystemUser();
  if (!systemUser) {
    LogError(
      `[Realtime] Cannot elevate the recording store for user ${contextUser?.ID}: no system user available; ` +
        'storing as the caller.',
    );
    return contextUser;
  }
  return systemUser;
}

/**
 * Returns `true` when `userPayload` represents an elevated widget-guest / anonymous run where
 * `ElevatedFrom` preserves the original guest principal (M6).
 */
export function IsElevatedWidgetGuestPayload(userPayload: UserPayload | null | undefined): boolean {
  return Boolean(userPayload?.ElevatedFrom);
}

/**
 * Builds an elevated {@link UserPayload} that runs subsequent agent work as `elevatedUser` while
 * preserving the guest's `sessionId` and original guest principal (`ElevatedFrom`) — so progress
 * PubSub, conversation writes, action/tool execution, and memory isolation all stay bound to the
 * guest principal while AI run-entity writes execute under the trusted server principal.
 */
export function ElevateUserPayload(userPayload: UserPayload, elevatedUser: UserInfo): UserPayload {
  if (!userPayload?.userRecord) {
    throw new Error('Cannot elevate a widget-guest payload without a source guest userRecord.');
  }
  return {
    ...userPayload,
    email: elevatedUser.Email,
    userRecord: elevatedUser,
    isSystemUser: true,
    ElevatedFrom: userPayload.userRecord,
  };
}

/** @deprecated Use {@link ElevateUserPayload}. */
export function elevateUserPayload(userPayload: UserPayload, elevatedUser: UserInfo): UserPayload {
  return ElevateUserPayload(userPayload, elevatedUser);
}

/** Loads a single widget instance by id under the elevated principal (read-only). */
async function loadWidgetById(
  widgetId: string,
  elevatedUser: UserInfo,
  provider: DatabaseProviderBase,
): Promise<MJConversationWidgetInstanceEntity | null> {
  const rv = new RunView(provider);
  const result = await rv.RunView<MJConversationWidgetInstanceEntity>(
    {
      EntityName: WIDGET_ENTITY,
      ExtraFilter: `ID = '${EscapeSQLString(widgetId)}'`,
      MaxRows: 1,
      SkipTotalRowCount: true,
      ResultType: 'entity_object',
    },
    elevatedUser,
  );
  if (!result.Success) {
    LogError(`[Widget] Failed to load widget instance ${widgetId}: ${result.ErrorMessage}`);
    return null;
  }
  return result.Results?.[0] ?? null;
}
