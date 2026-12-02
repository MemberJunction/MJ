/**
 * @fileoverview Server-side D62 agent instance vs. approved Constraint conflict detection service.
 *
 * Implements D62 detection points #1 and #2:
 *   1. Save-time warning (NEVER refusal) when saving a personal agent instance's
 *      `AdditionalInstructions` (or `DefaultPromptID`/persona). Only evaluates approved Constraints
 *      visible to the saving user so hidden Policy concepts can never be probed via save warnings.
 *   2. Constraint approval/change scan when a canonical `Constraint` note (`MJ: AI Agent Notes`)
 *      or approved Policy/Constraint concept (`MJ: Graph Concepts`) is approved or modified: scans
 *      active personal agent instances in one batched `RunView`, checks visibility per instance
 *      owner for graph concepts (zero hidden-concept leak), and raises ONE deduplicated non-waking
 *      owner-first request (`Canon Instance Constraint Conflict`) to each contradicting instance's
 *      `OwnerUserID` (0 requests to stewards).
 *
 * @module @memberjunction/core-entities-server
 */

import {
    FormatVisibilityNodeKey,
    type IMetadataProvider,
    LogError,
    ResolveVisibility,
    RunView,
    UserInfo,
    WellKnownUserSource,
    type VisibilityNodeRef,
} from '@memberjunction/core';
import { EscapeSQLString, IndexByUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    DetectInstanceConstraintConflicts,
    FindConflictingAgentInstancesForConstraint,
    LoadCoreVisibilityRules,
    type AgentConstraintConflict,
    type AgentInstanceInstructionInput,
    type ApprovedConstraintInput,
    type MJAIAgentEntity,
    type MJAIAgentNoteEntity,
    type MJGraphConceptEntity,
    type MJGraphConceptTypeEntity,
    RaiseDeduplicatedInstanceConstraintConflictRequest,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';

const AI_AGENTS_ENTITY = 'MJ: AI Agents';
const AI_AGENT_NOTES_ENTITY = 'MJ: AI Agent Notes';
const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_CONCEPT_TYPES_ENTITY = 'MJ: Graph Concept Types';

const CONSTRAINT_CONCEPT_TYPE_NAMES_LOWER: ReadonlySet<string> = new Set(['policy', 'constraint']);
const MAX_ANCESTOR_HOPS = 6; // Matches MAX_AGENT_INHERITANCE_DEPTH + 1 guard against cycles

/** Returns true when a `MJ: Graph Concept Types` name represents an organizational Policy/Constraint. */
export function IsConstraintConceptTypeName(conceptTypeName: string | null | undefined): boolean {
    if (!conceptTypeName) {
        return false;
    }
    return CONSTRAINT_CONCEPT_TYPE_NAMES_LOWER.has(conceptTypeName.trim().toLowerCase());
}

/**
 * Evaluates a personal agent instance's `AdditionalInstructions` against all approved Constraints
 * visible to `contextUser` (canonical `Constraint` notes + visible approved Policy/Constraint
 * concepts). Used at save time (D62 point #1) to attach a non-blocking warning without refusing.
 */
export async function EvaluateSaveTimeInstanceConstraintConflicts(
    instance: AgentInstanceInstructionInput,
    ancestorAgentIds: ReadonlySet<string>,
    contextUser: UserInfo | undefined,
    provider: IMetadataProvider | null | undefined,
): Promise<AgentConstraintConflict[]> {
    const instructions = instance.AdditionalInstructions?.trim();
    if (!instructions || !contextUser || !provider) {
        return [];
    }
    const constraints = await loadVisibleApprovedConstraints(contextUser, provider);
    if (constraints.length === 0) {
        return [];
    }
    return DetectInstanceConstraintConflicts(instance, constraints, ancestorAgentIds);
}

/**
 * Scans all active personal agent instances (`BaseAgentID IS NOT NULL AND Status = 'Active' AND
 * AdditionalInstructions IS NOT NULL`) against a newly approved or modified Constraint (D62
 * detection point #2) and raises ONE deduplicated non-waking `Canon Instance Constraint Conflict`
 * request to each contradicting instance's `OwnerUserID` (0 requests to stewards).
 *
 * For `GraphConcept` constraints, verifies via `ResolveVisibility` that each contradicting
 * instance's owner can actually see the concept before sending them a conflict notice (zero leak).
 */
export async function ScanAndNotifyConflictingInstancesForConstraint(
    constraint: ApprovedConstraintInput,
    contextUser: UserInfo | undefined,
    provider: IMetadataProvider | null | undefined,
): Promise<AgentConstraintConflict[]> {
    if (!constraint.Text?.trim() || !provider || !provider.EntityByName?.(AI_AGENTS_ENTITY)) {
        return [];
    }
    const readUser = (await resolveSystemUser(provider)) ?? contextUser;
    if (!readUser) {
        return [];
    }

    const rv = RunView.FromMetadataProvider(provider);
    const agentsRes = await rv.RunView<
        Pick<MJAIAgentEntity, 'ID' | 'Name' | 'BaseAgentID' | 'OwnerUserID' | 'AdditionalInstructions' | 'Status'>
    >(
        {
            EntityName: AI_AGENTS_ENTITY,
            Fields: ['ID', 'Name', 'BaseAgentID', 'OwnerUserID', 'AdditionalInstructions', 'Status'],
            ExtraFilter: `[Status] = 'Active'`,
            ResultType: 'simple',
            IgnoreMaxRows: true,
            BypassCache: true,
        },
        readUser,
    );
    if (!agentsRes.Success || !agentsRes.Results || agentsRes.Results.length === 0) {
        return [];
    }

    const allAgentsById = IndexByUUID(agentsRes.Results, (a) => a.ID);
    const personalInstances: AgentInstanceInstructionInput[] = [];
    const ancestorsByAgentId = new Map<string, ReadonlySet<string>>();

    for (const row of agentsRes.Results) {
        if (!row.BaseAgentID || !row.AdditionalInstructions || row.AdditionalInstructions.trim().length === 0) {
            continue;
        }
        const ancestors = new Set<string>();
        let cursorId: string | null = row.BaseAgentID;
        let hops = 0;
        while (cursorId && hops < MAX_ANCESTOR_HOPS) {
            const key = cursorId.toLowerCase();
            if (ancestors.has(key)) break;
            ancestors.add(key);
            const parent = allAgentsById.Get(cursorId);
            cursorId = parent?.BaseAgentID ?? null;
            hops++;
        }
        ancestorsByAgentId.set(row.ID.toLowerCase(), ancestors);
        personalInstances.push({
            AgentID: row.ID,
            AgentName: row.Name,
            BaseAgentID: row.BaseAgentID,
            OwnerUserID: row.OwnerUserID,
            AdditionalInstructions: row.AdditionalInstructions,
        });
    }

    if (personalInstances.length === 0) {
        return [];
    }

    const candidates = FindConflictingAgentInstancesForConstraint(constraint, personalInstances, ancestorsByAgentId);
    if (candidates.length === 0) {
        return [];
    }

    const notified: AgentConstraintConflict[] = [];
    for (const conflict of candidates) {
        if (!conflict.OwnerUserID) {
            continue;
        }
        if (constraint.Kind === 'GraphConcept') {
            const canSee = await canOwnerSeeGraphConcept(conflict.OwnerUserID, constraint.ID, provider);
            if (!canSee) {
                continue;
            }
        }
        try {
            await RaiseDeduplicatedInstanceConstraintConflictRequest(conflict, 'ConstraintChange', readUser, provider);
            notified.push(conflict);
        } catch (err: unknown) {
            LogError(
                `AgentConstraintConflictService: failed raising owner conflict request for instance '${conflict.InstanceAgentID}' / constraint '${conflict.ConstraintID}': ${err instanceof Error ? err.message : String(err)}`,
            );
        }
    }

    return notified;
}

/**
 * Resolves the `MJ: Graph Concept Types.Name` for a `ConceptTypeID` (used by
 * `MJGraphConceptEntityServer` to check whether a newly approved/modified concept is a Policy or
 * Constraint before running the D62 scan).
 */
export async function ResolveConceptTypeNameForConstraintScan(
    conceptTypeId: string | null | undefined,
    contextUser: UserInfo | undefined,
    provider: IMetadataProvider | null | undefined,
): Promise<string | null> {
    if (!conceptTypeId || !provider?.EntityByName?.(GRAPH_CONCEPT_TYPES_ENTITY)) {
        return null;
    }
    const readUser = (await resolveSystemUser(provider)) ?? contextUser;
    if (!readUser) {
        return null;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<Pick<MJGraphConceptTypeEntity, 'ID' | 'Name'>>(
        {
            EntityName: GRAPH_CONCEPT_TYPES_ENTITY,
            Fields: ['ID', 'Name'],
            ExtraFilter: `[ID] = '${EscapeSQLString(conceptTypeId)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        readUser,
    );
    return res.Success ? (res.Results?.[0]?.Name ?? null) : null;
}

async function loadVisibleApprovedConstraints(
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ApprovedConstraintInput[]> {
    const readUser = (await resolveSystemUser(provider)) ?? contextUser;
    const rv = RunView.FromMetadataProvider(provider);
    const constraints: ApprovedConstraintInput[] = [];

    // 1. Canonical active Constraint notes (`MJ: AI Agent Notes`)
    if (provider.EntityByName?.(AI_AGENT_NOTES_ENTITY)) {
        const notesRes = await rv.RunView<Pick<MJAIAgentNoteEntity, 'ID' | 'AgentID' | 'Note' | 'Type' | 'Status' | 'IsCanonical'>>(
            {
                EntityName: AI_AGENT_NOTES_ENTITY,
                Fields: ['ID', 'AgentID', 'Note', 'Type', 'Status', 'IsCanonical'],
                ExtraFilter: `[IsCanonical] = 1 AND [Status] = 'Active' AND [Type] = 'Constraint'`,
                ResultType: 'simple',
                IgnoreMaxRows: true,
                BypassCache: true,
            },
            readUser,
        );
        if (notesRes.Success && notesRes.Results) {
            for (const n of notesRes.Results) {
                if (n.Note?.trim()) {
                    constraints.push({
                        Kind: 'AgentNote',
                        ID: n.ID,
                        Title: null,
                        Text: n.Note.trim(),
                        AgentID: n.AgentID ?? null,
                    });
                }
            }
        }
    }

    // 2. Approved Policy / Constraint concepts (`MJ: Graph Concepts`) — filtered strictly through
    //    `ResolveVisibility` for `contextUser` so hidden Policy concepts NEVER leak via save warnings!
    const conceptEntity = provider.EntityByName?.(GRAPH_CONCEPTS_ENTITY);
    if (conceptEntity && provider.EntityByName?.(GRAPH_CONCEPT_TYPES_ENTITY)) {
        const typesRes = await rv.RunView<Pick<MJGraphConceptTypeEntity, 'ID' | 'Name'>>(
            {
                EntityName: GRAPH_CONCEPT_TYPES_ENTITY,
                Fields: ['ID', 'Name'],
                ResultType: 'simple',
            },
            readUser,
        );
        const policyTypeIds = (typesRes.Results ?? [])
            .filter((t) => IsConstraintConceptTypeName(t.Name))
            .map((t) => t.ID);
        if (policyTypeIds.length > 0) {
            const conceptsRes = await rv.RunView<
                Pick<MJGraphConceptEntity, 'ID' | 'GraphID' | 'Name' | 'Description' | 'Specification' | 'ConceptTypeID'>
            >(
                {
                    EntityName: GRAPH_CONCEPTS_ENTITY,
                    Fields: ['ID', 'GraphID', 'Name', 'Description', 'Specification', 'ConceptTypeID'],
                    ExtraFilter:
                        `[Status] = 'Approved' AND [ConceptTypeID] IN (${policyTypeIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                    BypassCache: true,
                },
                readUser,
            );
            const rawConcepts = conceptsRes.Success ? (conceptsRes.Results ?? []) : [];
            if (rawConcepts.length > 0) {
                LoadCoreVisibilityRules();
                const refs: VisibilityNodeRef[] = rawConcepts.map((c) => ({
                    EntityName: GRAPH_CONCEPTS_ENTITY,
                    EntityID: conceptEntity.ID,
                    RecordID: c.ID,
                }));
                const decisions = await ResolveVisibility(refs, contextUser, {
                    Provider: provider,
                    Caller: 'AgentConstraintConflictService.SaveTimeWarning',
                    SkipBaseRowCheck: true,
                });
                const allowedIds = new UUIDSet();
                for (const c of rawConcepts) {
                    const key = FormatVisibilityNodeKey(
                        { EntityName: GRAPH_CONCEPTS_ENTITY, EntityID: conceptEntity.ID, RecordID: c.ID },
                        provider,
                    );
                    if (decisions.get(key)?.Outcome === 'Allowed') {
                        allowedIds.Add(c.ID);
                    }
                }
                for (const c of rawConcepts) {
                    if (!allowedIds.Has(c.ID)) {
                        continue;
                    }
                    const text = [c.Specification?.trim(), c.Description?.trim()].filter(Boolean).join(' ');
                    if (text || c.Name?.trim()) {
                        constraints.push({
                            Kind: 'GraphConcept',
                            ID: c.ID,
                            Title: c.Name?.trim() || null,
                            Text: text || c.Name.trim(),
                            GraphID: c.GraphID,
                        });
                    }
                }
            }
        }
    }

    return constraints;
}

async function canOwnerSeeGraphConcept(
    ownerUserId: string,
    conceptId: string,
    provider: IMetadataProvider,
): Promise<boolean> {
    const conceptEntity = provider.EntityByName?.(GRAPH_CONCEPTS_ENTITY);
    if (!conceptEntity) {
        return false;
    }
    let ownerUser = UserCache.Instance?.Users?.find((u) => UUIDsEqual(u.ID, ownerUserId));
    if (!ownerUser) {
        ownerUser = await loadUserInfoForVisibility(ownerUserId, provider);
    }
    if (!ownerUser) {
        return false;
    }
    LoadCoreVisibilityRules();
    const ref: VisibilityNodeRef = {
        EntityName: GRAPH_CONCEPTS_ENTITY,
        EntityID: conceptEntity.ID,
        RecordID: conceptId,
    };
    const decisions = await ResolveVisibility([ref], ownerUser, {
        Provider: provider,
        Caller: 'AgentConstraintConflictService.ConstraintChangeScan',
        SkipBaseRowCheck: true,
    });
    const key = FormatVisibilityNodeKey(ref, provider);
    return decisions.get(key)?.Outcome === 'Allowed';
}

async function loadUserInfoForVisibility(
    userId: string,
    provider: IMetadataProvider,
): Promise<UserInfo | undefined> {
    if (!provider.EntityByName?.('MJ: Users')) {
        return undefined;
    }
    const sysUser = await resolveSystemUser(provider);
    if (!sysUser) {
        return undefined;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const [uRes, rRes] = await rv.RunViews(
        [
            {
                EntityName: 'MJ: Users',
                Fields: ['ID', 'Name', 'Email', 'Type', 'IsActive'],
                ExtraFilter: `[ID] = '${EscapeSQLString(userId)}'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: User Roles',
                Fields: ['UserID', 'RoleID', 'Role'],
                ExtraFilter: `[UserID] = '${EscapeSQLString(userId)}'`,
                ResultType: 'simple',
            },
        ],
        sysUser,
    );
    const uRow = uRes?.Success ? (uRes.Results?.[0] as { ID: string; Name: string; Email: string; Type: string; IsActive: boolean } | undefined) : undefined;
    if (!uRow) {
        return undefined;
    }
    const roles = rRes?.Success
        ? ((rRes.Results ?? []) as Array<{ UserID: string; RoleID: string; Role: string }>)
        : [];
    return new UserInfo(provider, {
        ID: uRow.ID,
        Name: uRow.Name,
        Email: uRow.Email,
        Type: uRow.Type,
        IsActive: uRow.IsActive,
        UserRoles: roles,
    });
}

async function resolveSystemUser(provider: IMetadataProvider): Promise<UserInfo | null> {
    try {
        return (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? null;
    } catch (err: unknown) {
        LogError(`AgentConstraintConflictService: failed resolving system user: ${err instanceof Error ? err.message : String(err)}`);
        return null;
    }
}
