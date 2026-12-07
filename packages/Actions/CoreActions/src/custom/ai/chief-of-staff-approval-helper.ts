import { IMetadataProvider, RunView, UserInfo } from '@memberjunction/core';
import {
    MJAIAgentRequestEntity,
    MJAIAgentRhythmTemplateEntity,
} from '@memberjunction/core-entities';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';
import { EscapeSQLString, IndexByUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';

/** Input options for resolving a caller-anchored agent target without cross-agent spoofing. */
export interface ResolveCallerAnchoredAgentInput<
    TAgent extends { ID: string; Name?: string | null; BaseAgentID?: string | null }
> {
    Agents: ReadonlyArray<TAgent>;
    CallingAgentId: string | null | undefined;
    ExplicitAgentId?: string | null;
    ExplicitAgentName?: string | null;
    DefaultAgentName?: string;
    ResolveByName?: (name: string) => TAgent | undefined;
    ResolvePrototypeFallback?: (prototypeAgent: TAgent) => TAgent;
}

/** Result of resolving an agent with caller-context pinning and prototype inheritance checks. */
export type ResolveCallerAnchoredAgentOutcome<TAgent> =
    | { Status: 'resolved'; Agent: TAgent }
    | { Status: 'denied'; ResultCode: 'PERMISSION_DENIED'; Message: string }
    | { Status: 'not_found'; RequestedLabel: string };

/**
 * Safely reads `AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID()`, returning `null`
 * if the singleton or method is absent (e.g. in partial unit-test mocks).
 */
export function GetSafeActiveExecutingAgentID(): string | null {
    const engine = AgentUserPolicyEngine.Instance;
    if (engine && typeof engine.GetActiveExecutingAgentID === 'function') {
        const id = engine.GetActiveExecutingAgentID();
        return typeof id === 'string' && id.trim().length > 0 ? id.trim() : null;
    }
    return null;
}

/**
 * Resolves the target agent strictly anchored to `CallingAgentId` when executing inside an
 * active agent context, refusing mismatched `ExplicitAgentId` or non-ancestor `ExplicitAgentName`
 * parameters instead of falling through to another agent (e.g. Chief of Staff).
 */
export function ResolveCallerAnchoredTargetAgent<
    TAgent extends { ID: string; Name?: string | null; BaseAgentID?: string | null }
>(input: ResolveCallerAnchoredAgentInput<TAgent>): ResolveCallerAnchoredAgentOutcome<TAgent> {
    const callingId = (input.CallingAgentId ?? '').trim() || null;
    const explicitId = (input.ExplicitAgentId ?? '').trim() || null;
    const explicitName = (input.ExplicitAgentName ?? '').trim() || null;
    const agentsById = IndexByUUID(input.Agents);

    if (callingId) {
        const callingAgent = agentsById.Get(callingId);
        if (!callingAgent) {
            return { Status: 'not_found', RequestedLabel: callingId };
        }
        if (explicitId && !UUIDsEqual(explicitId, callingAgent.ID)) {
            return {
                Status: 'denied',
                ResultCode: 'PERMISSION_DENIED',
                Message: `Agent "${callingAgent.Name || callingAgent.ID}" cannot target AgentID "${explicitId}" while running in agent context.`,
            };
        }
        if (explicitName && !DoesAgentMatchNameOrPrototype(callingAgent.ID, explicitName, input.Agents)) {
            return {
                Status: 'denied',
                ResultCode: 'PERMISSION_DENIED',
                Message: `Agent "${callingAgent.Name || callingAgent.ID}" cannot target AgentName "${explicitName}" while running in agent context.`,
            };
        }
        return { Status: 'resolved', Agent: callingAgent };
    }

    if (explicitId) {
        const byId = agentsById.Get(explicitId);
        if (byId) {
            return { Status: 'resolved', Agent: byId };
        }
    }

    const nameLookup = explicitName ?? input.DefaultAgentName?.trim() ?? null;
    if (nameLookup) {
        const resolved =
            input.ResolveByName?.(nameLookup) ??
            input.Agents.find((a) => (a.Name ?? '').trim().toLowerCase() === nameLookup.toLowerCase());
        if (resolved) {
            return {
                Status: 'resolved',
                Agent: input.ResolvePrototypeFallback ? input.ResolvePrototypeFallback(resolved) : resolved,
            };
        }
        if (explicitName) {
            return { Status: 'not_found', RequestedLabel: explicitName };
        }
    }

    return {
        Status: 'not_found',
        RequestedLabel: explicitId ?? explicitName ?? input.DefaultAgentName ?? 'unknown',
    };
}

function deduplicateUUIDs(rawIds: ReadonlyArray<string | null | undefined>): { ids: string[]; set: UUIDSet } {
    const ids: string[] = [];
    const set = new UUIDSet();
    for (const raw of rawIds) {
        const trimmed = (raw ?? '').trim();
        if (trimmed && !set.Has(trimmed)) {
            set.Add(trimmed);
            ids.push(trimmed);
        }
    }
    return { ids, set };
}

/**
 * Deduplicates non-empty agent IDs eligible to satisfy `VerifyApprovedAgentRequest` —
 * typically `[targetAgentId, callingAgentId]` so an action verifies approvals issued for
 * either the resolved target agent or the executing user-instance agent (without widening
 * to unrelated sibling instances).
 */
export function ResolveAllowedApprovalAgentIds(
    targetAgentId: string | null | undefined,
    callingAgentId?: string | null
): string[] {
    return deduplicateUUIDs([targetAgentId, callingAgentId]).ids;
}

/**
 * Returns `true` when `agentId` itself OR any prototype ancestor along its `BaseAgentID`
 * inheritance chain matches `targetName` (case-insensitive).
 */
export function DoesAgentMatchNameOrPrototype(
    agentId: string,
    targetName: string,
    agents: ReadonlyArray<{ ID: string; Name?: string | null; BaseAgentID?: string | null }>
): boolean {
    const normalizedTarget = targetName.trim().toLowerCase();
    if (!normalizedTarget || !agentId.trim()) {
        return false;
    }
    const agentsById = IndexByUUID(agents);
    const visited = new UUIDSet();
    let currentId: string | null | undefined = agentId;
    while (currentId) {
        if (visited.Has(currentId)) {
            break;
        }
        visited.Add(currentId);
        const current = agentsById.Get(currentId);
        if (!current) {
            break;
        }
        if ((current.Name ?? '').trim().toLowerCase() === normalizedTarget) {
            return true;
        }
        currentId = current.BaseAgentID ?? null;
    }
    return false;
}

/**
 * Verifies that `approvalRequestId` refers to a real `MJ: AI Agent Requests` row in the database
 * whose `Status === 'Approved'`, `RequestForUserID` matches `ownerUserId`, and `AgentID` matches
 * `targetAgentIdOrAllowed`. Never trusts self-attested boolean flags supplied by an executing LLM.
 */
export async function VerifyApprovedAgentRequest(
    approvalRequestId: string | null | undefined,
    ownerUserId: string,
    targetAgentIdOrAllowed: string | readonly string[],
    contextUser: UserInfo,
    md: IMetadataProvider
): Promise<boolean> {
    const trimmedId = (approvalRequestId ?? '').trim();
    const rawAllowed = Array.isArray(targetAgentIdOrAllowed) ? targetAgentIdOrAllowed : [targetAgentIdOrAllowed];
    const { ids: allowedIds, set: allowedSet } = deduplicateUUIDs(rawAllowed);
    if (!trimmedId || !ownerUserId.trim() || allowedIds.length === 0) {
        return false;
    }

    const agentFilter =
        allowedIds.length === 1
            ? `AgentID='${EscapeSQLString(allowedIds[0])}'`
            : `AgentID IN (${allowedIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`;

    const rv = RunView.FromMetadataProvider(md);
    const res = await rv.RunView<MJAIAgentRequestEntity>(
        {
            EntityName: 'MJ: AI Agent Requests',
            ExtraFilter: `ID='${EscapeSQLString(trimmedId)}' AND RequestForUserID='${EscapeSQLString(
                ownerUserId
            )}' AND ${agentFilter} AND Status='Approved'`,
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'entity_object',
        },
        contextUser
    );
    if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
        return false;
    }

    const row = res.Results[0];
    return (
        row.Status === 'Approved' &&
        UUIDsEqual(row.RequestForUserID, ownerUserId) &&
        allowedSet.Has(row.AgentID)
    );
}

/**
 * Verifies that `rhythmTemplateId` refers to an `Active` `MJ: AI Agent Rhythm Templates` row
 * owned by `targetAgentIdOrChain` (either the target agent itself or any prototype ancestor in its
 * `BaseAgentID` inheritance chain). Returns the verified template entity or `null` if invalid,
 * inactive, or belonging to an unrelated agent.
 */
export async function VerifyActiveRhythmTemplate(
    rhythmTemplateId: string | null | undefined,
    targetAgentIdOrChain: string | readonly string[],
    contextUser: UserInfo,
    md: IMetadataProvider
): Promise<MJAIAgentRhythmTemplateEntity | null> {
    const trimmedId = (rhythmTemplateId ?? '').trim();
    const allowedIds = (Array.isArray(targetAgentIdOrChain) ? targetAgentIdOrChain : [targetAgentIdOrChain])
        .map((id) => (id ?? '').trim())
        .filter((id) => id.length > 0);
    if (!trimmedId || allowedIds.length === 0) {
        return null;
    }

    const agentFilter =
        allowedIds.length === 1
            ? `AgentID='${EscapeSQLString(allowedIds[0])}'`
            : `AgentID IN (${allowedIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`;

    const rv = RunView.FromMetadataProvider(md);
    const res = await rv.RunView<MJAIAgentRhythmTemplateEntity>(
        {
            EntityName: 'MJ: AI Agent Rhythm Templates',
            ExtraFilter: `ID='${EscapeSQLString(trimmedId)}' AND ${agentFilter} AND Status='Active'`,
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'entity_object',
        },
        contextUser
    );
    if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
        return null;
    }

    const template = res.Results[0];
    if (template.Status !== 'Active' || !allowedIds.some((id) => UUIDsEqual(template.AgentID, id))) {
        return null;
    }
    return template;
}
