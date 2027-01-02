/**
 * @fileoverview Helpers for identifying elevated widget-guest / anonymous magic-link agent runs
 * and enforcing guest principal isolation on tool calls and memory injection (M6 / M7).
 *
 * When a public web-widget guest runs its pinned agent, `RunAIAgentResolver` elevates
 * `params.contextUser` to the System user so AI run entities can be persisted, while preserving
 * the real guest identity in `params.clientToolOwnerUser` (`userPayload.ElevatedFrom`).
 *
 * Tool calls and memory injection MUST NOT inherit ambient `systemUser` authority:
 * - Actions and agent tools execute under the guest principal (`GetElevatedFromPrincipal`) and
 *   cannot target cross-scope `ConversationID`, `ConversationDetailID`, `ChannelID`, or `LastRunID`.
 * - Memory injection is forced to `SharedOnly` with no user-level memory lookup so System-owned
 *   or other-guest notes are never injected into a widget guest run.
 *
 * @module @memberjunction/ai-agents
 */

import type { ActionResult, MJActionEntityExtended, RunActionParams } from '@memberjunction/actions-base';
import type { ExecuteAgentParams } from '@memberjunction/ai-core-plus';
import {
    IsAnonymousPrincipal,
    IsAnonymousUserIdentity,
    IsOwnerOrSystemUser,
    IsSystemUserIdentity,
    RunView,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import type { MJAIAgentUserPolicyEntity, MJConversationEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';

/** Action context keys stamped when an agent run executes on behalf of an elevated widget/anonymous guest. */
export const ELEVATED_GUEST_ACTION_CONTEXT_KEYS = {
    IsElevatedGuestRun: 'IsElevatedGuestRun',
    ElevatedFromUserID: 'ElevatedFromUserID',
    AllowedConversationID: 'AllowedConversationID',
    AllowedConversationDetailID: 'AllowedConversationDetailID',
} as const;

/** Normalized parameter names that identify an Agent Channel and are always forbidden for elevated guest runs. */
const FORBIDDEN_GUEST_CHANNEL_PARAM_NAMES: ReadonlySet<string> = new Set([
    'channelid',
    'agentchannelid',
]);

/** Normalized parameter names for run-chain / conversation references checked against the guest's current run scope. */
const GUEST_SCOPED_CONVERSATION_PARAM_NAMES: ReadonlySet<string> = new Set([
    'conversationid',
    'conversationdetailid',
    'lastrunid',
]);

/**
 * Returns `true` when `user` is an anonymous, widget-guest, or magic-link-scoped principal.
 */
export function IsGuestOrScopeLimitedUser(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    return Boolean(
        IsAnonymousPrincipal(user) ||
        user.IsMagicLinkAnonymous === true ||
        user.WidgetGuestContext ||
        user.MagicLinkScope
    );
}

/**
 * Returns the original guest `UserInfo` when an agent run was elevated from a widget-guest or
 * anonymous magic-link principal (`params.clientToolOwnerUser`) to a different execution principal
 * (`params.contextUser`, typically the System user). Returns `null` for ordinary runs.
 */
export function GetElevatedFromPrincipal(
    params: Pick<ExecuteAgentParams, 'contextUser' | 'clientToolOwnerUser'> | null | undefined
): UserInfo | null {
    const owner = params?.clientToolOwnerUser;
    const ctxUser = params?.contextUser;
    if (!owner || !ctxUser) {
        return null;
    }
    if (IsGuestOrScopeLimitedUser(owner) && !UUIDsEqual(owner.ID, ctxUser.ID)) {
        return owner;
    }
    return null;
}

/**
 * Returns `true` when the run is either elevated from a guest principal OR running directly as
 * an anonymous / widget-guest / magic-link-scoped user.
 */
export function IsElevatedOrAnonymousGuestRun(
    params: Pick<ExecuteAgentParams, 'contextUser' | 'clientToolOwnerUser'> | null | undefined
): boolean {
    if (!params) {
        return false;
    }
    return GetElevatedFromPrincipal(params) !== null || IsGuestOrScopeLimitedUser(params.contextUser);
}

/**
 * Inspects model-supplied action parameters during an elevated guest run and returns a refusal
 * reason if any parameter attempts to reference an Agent Channel, a cross-scope Conversation or
 * ConversationDetail, or an arbitrary `LastRunID`. Returns `null` when allowed.
 */
export function FindForbiddenGuestCrossScopeActionParam(args: {
    actionParams: Record<string, unknown> | null | undefined;
    boundParamNames?: ReadonlySet<string>;
    allowedConversationId?: string | null;
    allowedConversationDetailId?: string | null;
}): string | null {
    const raw = args.actionParams;
    if (!raw || typeof raw !== 'object') {
        return null;
    }
    for (const [key, value] of Object.entries(raw)) {
        if (value == null) {
            continue;
        }
        const strVal = String(value).trim();
        if (strVal.length === 0) {
            continue;
        }
        const normalized = key.trim().toLowerCase();
        if (args.boundParamNames?.has(normalized)) {
            continue;
        }
        if (FORBIDDEN_GUEST_CHANNEL_PARAM_NAMES.has(normalized)) {
            return `Elevated guest runs cannot pass '${key}' to access Agent Channels.`;
        }
        if (!GUEST_SCOPED_CONVERSATION_PARAM_NAMES.has(normalized)) {
            continue;
        }
        if (normalized === 'lastrunid') {
            return `Elevated guest runs cannot pass model-supplied '${key}' to actions.`;
        }
        if (normalized === 'conversationid') {
            if (!args.allowedConversationId || !UUIDsEqual(strVal, args.allowedConversationId)) {
                return `Elevated guest runs cannot pass cross-scope '${key}' outside the guest's active conversation.`;
            }
        }
        if (normalized === 'conversationdetailid') {
            if (!args.allowedConversationDetailId || !UUIDsEqual(strVal, args.allowedConversationDetailId)) {
                return `Elevated guest runs cannot pass cross-scope '${key}' outside the guest's active conversation detail.`;
            }
        }
    }
    return null;
}

/**
 * Evaluates elevated-guest cross-scope action parameters and returns a `PERMISSION_DENIED`
 * {@link ActionResult} when forbidden, or `null` when allowed (M6).
 */
export function CheckElevatedGuestActionScopeRefusal(args: {
    ElevatedFrom: UserInfo | null;
    ActionEntity: MJActionEntityExtended;
    ActionParams: Record<string, unknown> | null | undefined;
    BoundParams: Record<string, unknown> | null | undefined;
    AllowedConversationId: string | null;
    AllowedConversationDetailId: string | null;
    EffectiveActionUser: UserInfo | undefined;
    Filters?: RunActionParams['Filters'];
}): ActionResult | null {
    if (!args.ElevatedFrom) {
        return null;
    }
    const boundNames = new Set(Object.keys(args.BoundParams ?? {}).map((k) => k.trim().toLowerCase()));
    const refusal = FindForbiddenGuestCrossScopeActionParam({
        actionParams: args.ActionParams,
        boundParamNames: boundNames,
        allowedConversationId: args.AllowedConversationId,
        allowedConversationDetailId: args.AllowedConversationDetailId,
    });
    if (!refusal) {
        return null;
    }
    return {
        Success: false,
        ResultCode: 'PERMISSION_DENIED',
        Message: refusal,
        Params: [],
        RunParams: {
            Action: args.ActionEntity,
            Params: [],
            ContextUser: args.EffectiveActionUser,
            Filters: args.Filters ?? [],
        },
    };
}

/**
 * Merges elevated-guest principal and scope metadata into the action execution context (M6).
 */
export function MergeElevatedGuestActionContext(
    baseContext: Record<string, unknown> | null | undefined,
    elevatedFrom: UserInfo | null,
    allowedConversationId: string | null,
    allowedConversationDetailId: string | null
): Record<string, unknown> {
    const merged: Record<string, unknown> = { ...(baseContext ?? {}) };
    if (!elevatedFrom) {
        return merged;
    }
    merged[ELEVATED_GUEST_ACTION_CONTEXT_KEYS.IsElevatedGuestRun] = true;
    merged[ELEVATED_GUEST_ACTION_CONTEXT_KEYS.ElevatedFromUserID] = elevatedFrom.ID;
    merged[ELEVATED_GUEST_ACTION_CONTEXT_KEYS.AllowedConversationID] = allowedConversationId;
    merged[ELEVATED_GUEST_ACTION_CONTEXT_KEYS.AllowedConversationDetailID] = allowedConversationDetailId;
    return merged;
}

/**
 * M7: Returns `true` when `ownerUserId` identifies the built-in System principal or the shared
 * Anonymous/widget-guest/magic-link principal. Memory extraction skips such runs so guest PII
 * is never persisted as System-owned notes or cross-leaked across guests.
 */
export function IsNonExtractableSystemOrGuestOwner(ownerUserId: string | null | undefined): boolean {
    if (!ownerUserId) {
        return false;
    }
    if (IsSystemUserIdentity(ownerUserId) || IsAnonymousUserIdentity(ownerUserId)) {
        return true;
    }
    try {
        const cachedSystemUser = UserCache.Instance.GetSystemUser();
        if (cachedSystemUser?.ID && UUIDsEqual(ownerUserId, cachedSystemUser.ID)) {
            return true;
        }
    } catch {
        // UserCache may be uninitialized in isolated unit tests; canonical ID checks above still apply.
    }
    return false;
}

function isSystemPrincipal(user: UserInfo | null | undefined): boolean {
    if (!user?.ID) {
        return false;
    }
    if (IsSystemUserIdentity(user.ID)) {
        return true;
    }
    try {
        const cachedSystemUser = UserCache.Instance.GetSystemUser();
        if (cachedSystemUser?.ID && UUIDsEqual(user.ID, cachedSystemUser.ID)) {
            return true;
        }
    } catch {
        // UserCache may be uninitialized in isolated unit tests; canonical ID check above still applies.
    }
    return false;
}

/**
 * P0-4: Evaluates whether a target user's `MJ: AI Agent User Policies` row explicitly permits
 * inter-agent coordination from `senderUserId`. Fails closed unless `Status === 'Active'` and
 * `AllowInterAgentCoordination === true`, and enforces `Settings.allowedInterAgentSenderUserIDs`
 * whenever configured on cross-user triggers.
 */
export function IsSenderAllowedByInterAgentPolicy(
    policy:
        | (Pick<MJAIAgentUserPolicyEntity, 'Status' | 'AllowInterAgentCoordination' | 'Settings'> & {
              SettingsObject?: unknown;
          })
        | null
        | undefined,
    senderUserId: string,
    isCrossUser: boolean
): boolean {
    if (!policy || policy.Status !== 'Active' || policy.AllowInterAgentCoordination !== true) {
        return false;
    }
    if (!isCrossUser) {
        return true;
    }
    const settingsObj: object | null =
        policy.SettingsObject && typeof policy.SettingsObject === 'object'
            ? policy.SettingsObject
            : typeof policy.Settings === 'string'
              ? SafeJSONParse<Record<string, unknown>>(policy.Settings)
              : policy.Settings && typeof policy.Settings === 'object'
                ? policy.Settings
                : null;
    const allowlist = settingsObj
        ? (Reflect.get(settingsObj, 'allowedInterAgentSenderUserIDs') ??
           Reflect.get(settingsObj, 'AllowedInterAgentSenderUserIDs'))
        : undefined;
    if (Array.isArray(allowlist) && allowlist.length > 0) {
        return allowlist.some((id) => typeof id === 'string' && UUIDsEqual(id, senderUserId));
    }
    return true;
}

interface PriorConversationOwnershipRow {
    ID?: string | null;
    UserID?: string | null;
    ExternalID?: string | null;
    VisitorKey?: string | null;
}

/**
 * P0-6 / P1-3: Verifies that `currentConversation.LastConversationID` legitimately belongs to the same
 * user or returning-visitor identity before binding `PrimaryScopeRecordID = LastConversationID`
 * for recap memory injection. Reads only narrow ownership metadata under the System principal so
 * cross-visit returning-visitor recaps (whose prior visit had a different `mj_sid` / `ExternalID`)
 * are not blocked by per-session RLS, while strictly enforcing VisitorKey / UserID parity and
 * rejecting self-cycles or missing/mismatched ownership.
 */
export async function VerifyPriorConversationOwnershipForRecap(
    currentConversation: Pick<MJConversationEntity, 'ID' | 'UserID' | 'VisitorKey' | 'LastConversationID'>,
    provider: IMetadataProvider,
    contextUser: UserInfo | undefined
): Promise<boolean> {
    const lastConversationId = currentConversation.LastConversationID?.trim();
    if (!lastConversationId) {
        return false;
    }
    if (currentConversation.ID && UUIDsEqual(lastConversationId, currentConversation.ID)) {
        return false;
    }
    try {
        let readUser: UserInfo | undefined;
        try {
            readUser = UserCache.Instance.GetSystemUser() ?? contextUser;
        } catch {
            // UserCache may be uninitialized in isolated unit tests; fall back to caller context.
            readUser = contextUser;
        }
        const rv = RunView.FromMetadataProvider(provider);
        const queryResult = await rv.RunView<PriorConversationOwnershipRow>(
            {
                EntityName: 'MJ: Conversations',
                ExtraFilter: `ID='${EscapeSQLString(lastConversationId)}'`,
                Fields: ['ID', 'UserID', 'ExternalID', 'VisitorKey'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            readUser
        );
        const priorConvo = queryResult.Success ? queryResult.Results?.[0] : undefined;
        if (!priorConvo?.ID || !UUIDsEqual(priorConvo.ID, lastConversationId)) {
            return false;
        }
        const currentUserId = currentConversation.UserID?.trim();
        const priorUserId = priorConvo.UserID?.trim();
        if (!currentUserId || !priorUserId) {
            return false;
        }
        if (IsAnonymousUserIdentity(currentUserId)) {
            const jwtVisitorKey = contextUser?.ReturningVisitorContext?.VisitorKey?.trim() || '';
            const currentConvVisitorKey = currentConversation.VisitorKey?.trim() || '';
            if (jwtVisitorKey && currentConvVisitorKey && jwtVisitorKey !== currentConvVisitorKey) {
                return false;
            }
            const expectedVisitorKey = jwtVisitorKey || currentConvVisitorKey;
            const priorVisitorKey = priorConvo.VisitorKey?.trim() || '';
            if (!expectedVisitorKey || !priorVisitorKey) {
                return false;
            }
            return IsAnonymousUserIdentity(priorUserId) && priorVisitorKey === expectedVisitorKey;
        }
        if (!UUIDsEqual(priorUserId, currentUserId)) {
            return false;
        }
        if (
            contextUser?.ID &&
            !isSystemPrincipal(contextUser) &&
            !IsOwnerOrSystemUser(contextUser) &&
            !UUIDsEqual(priorUserId, contextUser.ID)
        ) {
            return false;
        }
        return true;
    } catch {
        return false;
    }
}
