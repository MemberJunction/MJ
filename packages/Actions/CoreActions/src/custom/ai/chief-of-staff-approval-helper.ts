import { IMetadataProvider, RunView, UserInfo } from '@memberjunction/core';
import {
    MJAIAgentRequestEntity,
    MJAIAgentRhythmTemplateEntity,
} from '@memberjunction/core-entities';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';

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
 * Deduplicates non-empty agent IDs eligible to satisfy `VerifyApprovedAgentRequest` —
 * typically `[targetAgentId, callingAgentId]` so an action verifies approvals issued for
 * either the resolved target agent or the executing user-instance agent (without widening
 * to unrelated sibling instances).
 */
export function ResolveAllowedApprovalAgentIds(
    targetAgentId: string | null | undefined,
    callingAgentId?: string | null
): string[] {
    const allowed: string[] = [];
    for (const raw of [targetAgentId, callingAgentId]) {
        const trimmed = (raw ?? '').trim();
        if (trimmed && !allowed.some((existing) => UUIDsEqual(existing, trimmed))) {
            allowed.push(trimmed);
        }
    }
    return allowed;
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
    const visited = new Set<string>();
    let currentId: string | null | undefined = agentId;
    while (currentId) {
        const key = currentId.trim().toLowerCase();
        if (visited.has(key)) {
            break;
        }
        visited.add(key);
        const current = agents.find((a) => UUIDsEqual(a.ID, currentId));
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
    const rawAllowed = (Array.isArray(targetAgentIdOrAllowed) ? targetAgentIdOrAllowed : [targetAgentIdOrAllowed])
        .map((id) => (id ?? '').trim())
        .filter((id) => id.length > 0);
    const allowedIds: string[] = [];
    for (const id of rawAllowed) {
        if (!allowedIds.some((existing) => UUIDsEqual(existing, id))) {
            allowedIds.push(id);
        }
    }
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
        allowedIds.some((id) => UUIDsEqual(row.AgentID, id))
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
