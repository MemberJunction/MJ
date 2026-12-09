/**
 * @fileoverview Who may act on ONE realtime session.
 *
 * One pure decision ({@link AuthorizeSessionAccess}) shared by every gate that addresses a realtime
 * session on behalf of a caller (close, heartbeat, relay/execute, remote browser, prior-session restore).
 *
 * ## The two ownership rules
 *
 * 1. **Owner.** The session's `UserID` must be the caller's user.
 * 2. **Scope.** A *named* user is fully identified by (1). An **anonymous visitor** (widget guest or
 *    anonymous magic-link invitee) is not: every one authenticates as the one shared Anonymous user, so
 *    (1) alone would let any visitor address any other visitor's session. What separates them is the
 *    scope identity {@link ResolveSessionScopeIdentity} reads off the signed token — the resource scope
 *    (`MagicLinkScope.ResourceID`) when the token carries one, else the per-token `mj_sid`
 *    (`AnonymousVisitorID`). `SessionManager` stamps that same value onto the session's Conversation as
 *    `ExternalID`, so a principal with a scope identity must match it, and an anonymous principal with
 *    none is refused outright — it cannot be told apart from every other anonymous principal.
 *    One allowance: a NAMED principal with a resource scope may also use its own session whose
 *    conversation carries no stamp at all, when it could read that conversation (see the comment in
 *    {@link AuthorizeSessionAccess}).
 *
 * Backported from MJ `next` (#5997); the decision is identical, the I/O helpers are trimmed to what
 * this line's gates use.
 *
 * @module @memberjunction/server/realtimeSessions
 */

import { IMetadataProvider, LogError, UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import type { MJAIAgentSessionEntity, MJConversationEntity } from '@memberjunction/core-entities';

const CONVERSATION_ENTITY = 'MJ: Conversations';

/** What the decision needs to know about the session. */
export interface SessionAccessSubject {
    /** `AIAgentSession.UserID`. */
    SessionUserID: string;
    /**
     * `Conversation.ExternalID` of the session's conversation — the scope identity of an anonymous
     * visitor. `null`/`undefined` when the conversation has none or could not be loaded.
     */
    ConversationExternalID: string | null | undefined;
    /**
     * True when the conversation was loaded under the CALLER's identity (so its row-level security allowed
     * the read). Only consulted for a named principal with a resource scope on a conversation that carries
     * no `ExternalID`; omitted means unknown and is treated as unreadable (fail closed).
     */
    ConversationReadable?: boolean;
}

/** What the decision needs to know about the caller (a subset of `UserInfo`). */
export interface SessionAccessPrincipal {
    /** The caller's user id. */
    ID: string;
    /** True for the shared-Anonymous-user principal of a public-widget guest or anonymous magic-link invitee. */
    IsMagicLinkAnonymous?: boolean;
    /** Per-visitor session identity (`mj_sid`) for an anonymous principal. */
    AnonymousVisitorID?: string;
    /** The signed per-session scope carried by the caller's token, when any. */
    MagicLinkScope?: { ResourceID?: string } | undefined;
}

/** Why access was refused. Callers log the reason; clients get a uniform refusal. */
export type SessionAccessRefusal = 'not_owner' | 'scope_missing' | 'scope_mismatch';

/** Outcome of {@link AuthorizeSessionAccess}. */
export type SessionAccessDecision =
    | { Allowed: true; Reason?: undefined }
    | { Allowed: false; Reason: SessionAccessRefusal };

/**
 * The scope identity a session is keyed on for `principal` — the one value `SessionManager` stamps as
 * the session conversation's `ExternalID` and {@link AuthorizeSessionAccess} compares against it.
 *
 * - The token's resource scope (`MagicLinkScope.ResourceID`) when it carries one. A widget guest's
 *   resource scope IS its `mj_sid`; an anonymous magic-link invite with a `ResourceID` shares that scope
 *   across its redemptions by design, and the `{{ScopeResourceID}}` RLS filters key on the same value.
 * - Otherwise, for an anonymous principal, the per-token `mj_sid` (`AnonymousVisitorID`), which tells two
 *   redemptions of an unscoped multi-use invite apart.
 * - Otherwise `undefined` (a named user without a resource scope).
 */
export function ResolveSessionScopeIdentity(principal: SessionAccessPrincipal): string | undefined {
    const resourceId = principal.MagicLinkScope?.ResourceID;
    if (resourceId) {
        return resourceId;
    }
    return principal.IsMagicLinkAnonymous ? principal.AnonymousVisitorID || undefined : undefined;
}

/**
 * Decides whether `principal` may address the session described by `subject`.
 *
 * Fails closed: anything that cannot be positively matched is refused.
 *
 * @param subject - owner + scope of the session
 * @param principal - the authenticated caller (from the server-built `UserInfo`, never from client args)
 */
export function AuthorizeSessionAccess(
    subject: SessionAccessSubject,
    principal: SessionAccessPrincipal | null | undefined,
): SessionAccessDecision {
    if (!principal?.ID || !subject.SessionUserID || !UUIDsEqual(subject.SessionUserID, principal.ID)) {
        return { Allowed: false, Reason: 'not_owner' };
    }
    const scopeId = ResolveSessionScopeIdentity(principal);
    if (!scopeId) {
        // A named user without a scope is identified by the owner check alone; an anonymous principal
        // without one cannot be told apart from any other anonymous principal.
        return principal.IsMagicLinkAnonymous ? { Allowed: false, Reason: 'scope_missing' } : { Allowed: true };
    }
    // Scope ids are opaque base64url strings (case-significant), so compare exactly — not UUIDsEqual.
    if (subject.ConversationExternalID === scopeId) {
        return { Allowed: true };
    }
    // A named user is identified by the owner check; its scope only keeps one link's sessions apart from
    // the same person's other links (magic links resolve the user by email, so one person can hold several).
    // A conversation with no stamp belongs to no link (one started from the Conversations app), so the owner
    // may use it when its own row-level security let it read the conversation.
    // An anonymous visitor gets no such allowance: the stamp is the only thing that identifies it.
    if (!principal.IsMagicLinkAnonymous && subject.ConversationExternalID === null && subject.ConversationReadable === true) {
        return { Allowed: true };
    }
    return { Allowed: false, Reason: 'scope_mismatch' };
}

/** What the caller could learn about a session's conversation: the scope half of {@link SessionAccessSubject}. */
export interface SessionConversationScope {
    /** The conversation's `ExternalID` (the anonymous scope id), or null when it has none or was not read. */
    ExternalID: string | null;
    /** Whether the caller could read the conversation (false when the session has none). */
    Readable: boolean;
}

/**
 * Reads an already-loaded session's conversation under `contextUser` (so its row-level security applies).
 * A missing conversation, a refused read and a failed read (logged) all report `Readable: false`.
 */
export async function LoadSessionConversationScope(
    session: MJAIAgentSessionEntity,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<SessionConversationScope> {
    const unreadable: SessionConversationScope = { ExternalID: null, Readable: false };
    if (!session.ConversationID) {
        return unreadable;
    }
    try {
        const conversation = await provider.GetEntityObject<MJConversationEntity>(CONVERSATION_ENTITY, contextUser);
        if (!(await conversation.Load(session.ConversationID))) {
            return unreadable;
        }
        return { ExternalID: conversation.ExternalID ?? null, Readable: true };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        LogError(`LoadSessionConversationScope: could not read conversation ${session.ConversationID} of session ${session.ID}: ${message}`);
        return unreadable;
    }
}

/**
 * Applies {@link AuthorizeSessionAccess} to an already-loaded session: reads its conversation as the caller,
 * then decides. Every realtime-session gate calls this after loading the row.
 */
export async function AuthorizeLoadedSession(
    session: MJAIAgentSessionEntity,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<SessionAccessDecision> {
    const conversation = await LoadSessionConversationScope(session, contextUser, provider);
    return AuthorizeSessionAccess(
        { SessionUserID: session.UserID, ConversationExternalID: conversation.ExternalID, ConversationReadable: conversation.Readable },
        contextUser,
    );
}
