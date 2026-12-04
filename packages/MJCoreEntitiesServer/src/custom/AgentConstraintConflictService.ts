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
    BaseEntity,
    BaseEntityResult,
    DatabaseProviderBase,
    FormatVisibilityNodeKey,
    type IMetadataProvider,
    LogError,
    ResolveVisibility,
    RunView,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    WellKnownUserSource,
    type VisibilityNodeRef,
} from '@memberjunction/core';
import { EscapeSQLString, IndexByUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    DetectInstanceConstraintConflicts,
    FindConflictingAgentInstancesForConstraint,
    GraphEngine,
    IsConstraintConceptTypeName,
    IsPersonApprovedCanonConstraintConcept,
    LoadCoreVisibilityRules,
    RedactHiddenConstraintConflict,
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

/** Fixed non-raw save warning attached when D62 constraint conflict evaluation fails (Finding 529). */
export const D62_CONFLICT_EVALUATION_FAILED_WARNING =
    'Could not evaluate organizational constraint conflicts during save; check server logs for details.';

const MAX_ANCESTOR_HOPS = 6; // Matches MAX_AGENT_INHERITANCE_DEPTH + 1 guard against cycles
const OWNER_VISIBILITY_BATCH_SIZE = 8; // Bounds concurrent ResolveVisibility checks per constraint scan

/**
 * Shared helper attaching {@link D62_CONFLICT_EVALUATION_FAILED_WARNING} onto `entity.LatestResult`
 * so a post-save D62 scan failure warns the saving user without failing the persisted save
 * (Findings 529, 537 & 540).
 */
export function AttachD62ConstraintScanWarning(
    entity: BaseEntity,
    fieldName: string,
    fieldValue: string | null | undefined,
    wasNewRecord: boolean,
): void {
    const warn = new ValidationErrorInfo(
        fieldName,
        D62_CONFLICT_EVALUATION_FAILED_WARNING,
        fieldValue,
        ValidationErrorType.Warning,
    );
    if (entity.LatestResult) {
        if (!Array.isArray(entity.LatestResult.Errors)) {
            entity.LatestResult.Errors = [];
        }
        entity.LatestResult.Errors.push(warn);
        entity.LatestResult.Message = entity.LatestResult.Message
            ? `${entity.LatestResult.Message} ${D62_CONFLICT_EVALUATION_FAILED_WARNING}`
            : D62_CONFLICT_EVALUATION_FAILED_WARNING;
    } else {
        const warnResult = new BaseEntityResult(true, D62_CONFLICT_EVALUATION_FAILED_WARNING, wasNewRecord ? 'create' : 'update');
        warnResult.StartedAt = new Date();
        warnResult.EndedAt = new Date();
        warnResult.Errors = [warn];
        entity.RegisterResultHistoryEntry(warnResult);
    }
}

function quoteColumnForProvider(provider: IMetadataProvider, columnName: string): string {
    if (provider instanceof DatabaseProviderBase) {
        return provider.QuoteIdentifier(columnName);
    }
    const withQuote = provider as { QuoteIdentifier?: (name: string) => string; PlatformKey?: string };
    if (typeof withQuote.QuoteIdentifier === 'function') {
        return withQuote.QuoteIdentifier(columnName);
    }
    return withQuote.PlatformKey === 'postgresql' ? `"${columnName}"` : columnName;
}

/**
 * Evaluates a personal agent instance's `AdditionalInstructions` against all approved Constraints
 * (canonical `Constraint` notes + visible person-approved Policy/Constraint concepts).
 *
 * Used at save time (D62 point #1) to attach a non-blocking warning without refusing:
 * - Hidden Policy/Constraint concepts are excluded completely (zero existence oracle).
 * - Canonical `Constraint` notes unreadable by `contextUser` (entity/RLS/FLS) are redacted via
 *   {@link RedactHiddenConstraintConflict} so the warning states a constraint conflicts without
 *   naming or quoting any hidden text (Finding 509).
 * - Throws after logging via `LogError` if any backing `RunView` fails (Finding 511); callers on
 *   the save path catch and emit a non-blocking warning so saves still succeed.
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
    const loaded = await loadApprovedConstraintsForSaveCheck(contextUser, instance.OwnerUserID ?? contextUser.ID, provider);
    if (loaded.Constraints.length === 0) {
        return [];
    }
    const rawConflicts = DetectInstanceConstraintConflicts(instance, loaded.Constraints, ancestorAgentIds);
    return rawConflicts.map((conflict) => {
        if (conflict.ConstraintKind === 'AgentNote' && !loaded.ReadableNoteIds.Has(conflict.ConstraintID)) {
            return RedactHiddenConstraintConflict(conflict);
        }
        return conflict;
    });
}

/**
 * Scans all active personal agent instances (`BaseAgentID IS NOT NULL AND Status = 'Active' AND
 * AdditionalInstructions IS NOT NULL`) against a newly approved or modified Constraint (D62
 * detection point #2) and raises ONE deduplicated non-waking `Canon Instance Constraint Conflict`
 * request to each contradicting instance's `OwnerUserID` (0 requests to stewards).
 *
 * Visibility & zero-leak rules (Finding 509):
 * - For `GraphConcept` constraints, verifies via `ResolveVisibility` that each contradicting
 *   instance's owner can see the concept before sending any conflict notice (zero leak).
 * - For `AgentNote` constraints, enforces `UserID` scope and verifies via `ResolveVisibility`
 *   (entity read + RLS + `Note` FLS) whether each contradicting instance's owner can read the
 *   note; if unreadable, raises a neutral conflict notice naming zero text/title from the note.
 *
 * Cost note (Finding 517):
 * - Runs 1 `RunView` on `MJ: AI Agents` (`Status = 'Active'`) as system user (needed because
 *   personal agent instances are private to each owner, so a steward approving an org Constraint
 *   would otherwise have zero visibility into other users' instances). At 1,000 active agents,
 *   that is 1 read query to scan all instances + 1 visibility check + 1 dedup check (+ 1 insert)
 *   per contradicting instance only.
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
        const msg = `AgentConstraintConflictService: cannot run D62 scan for ${constraint.Kind} '${constraint.ID}' without an authenticated or system user.`;
        LogError(msg);
        throw new Error(msg);
    }

    const { PersonalInstances, AncestorsByAgentId } = await loadActivePersonalAgentInstances(constraint.ID, readUser, provider);
    if (PersonalInstances.length === 0) {
        return [];
    }

    const candidates = FindConflictingAgentInstancesForConstraint(constraint, PersonalInstances, AncestorsByAgentId);
    const { EligibleCandidates, DistinctOwnerIds } = collectEligibleConflictCandidates(constraint, candidates);
    if (EligibleCandidates.length === 0) {
        return [];
    }

    const ownerUsersById = await resolveOwnerUsersForVisibilityBatch(DistinctOwnerIds, provider);
    const ownerVisibilityCache = await resolveOwnerVisibilityBatch(constraint, DistinctOwnerIds, ownerUsersById, provider);
    return notifyConflictingInstanceOwners(constraint, EligibleCandidates, ownerVisibilityCache, readUser, provider);
}

interface LoadedPersonalAgentInstances {
    readonly PersonalInstances: AgentInstanceInstructionInput[];
    readonly AncestorsByAgentId: Map<string, ReadonlySet<string>>;
}

async function loadActivePersonalAgentInstances(
    constraintId: string,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<LoadedPersonalAgentInstances> {
    const rv = RunView.FromMetadataProvider(provider);
    const agentsRes = await rv.RunView<
        Pick<MJAIAgentEntity, 'ID' | 'Name' | 'BaseAgentID' | 'OwnerUserID' | 'AdditionalInstructions' | 'Status'>
    >(
        {
            EntityName: AI_AGENTS_ENTITY,
            Fields: ['ID', 'Name', 'BaseAgentID', 'OwnerUserID', 'AdditionalInstructions', 'Status'],
            ExtraFilter: `${quoteColumnForProvider(provider, 'Status')} = 'Active'`,
            ResultType: 'simple',
            IgnoreMaxRows: true,
            BypassCache: true,
        },
        readUser,
    );
    if (!agentsRes.Success) {
        const msg = `AgentConstraintConflictService: failed loading active AI Agents for D62 constraint scan ('${constraintId}'): ${agentsRes.ErrorMessage || 'unknown error'}`;
        LogError(msg);
        throw new Error(msg);
    }

    const rows = agentsRes.Results ?? [];
    const allAgentsById = IndexByUUID(rows, (a) => a.ID);
    const personalInstances: AgentInstanceInstructionInput[] = [];
    const ancestorsByAgentId = new Map<string, ReadonlySet<string>>();

    for (const row of rows) {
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
            cursorId = allAgentsById.Get(cursorId)?.BaseAgentID ?? null;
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

    return { PersonalInstances: personalInstances, AncestorsByAgentId: ancestorsByAgentId };
}

function collectEligibleConflictCandidates(
    constraint: ApprovedConstraintInput,
    candidates: readonly AgentConstraintConflict[],
): { readonly EligibleCandidates: AgentConstraintConflict[]; readonly DistinctOwnerIds: string[] } {
    const eligibleCandidates: AgentConstraintConflict[] = [];
    const distinctOwnerIds: string[] = [];
    const seenOwners = new UUIDSet();
    for (const conflict of candidates) {
        if (!conflict.OwnerUserID) {
            continue;
        }
        if (constraint.Kind === 'AgentNote' && constraint.UserID && !UUIDsEqual(constraint.UserID, conflict.OwnerUserID)) {
            continue;
        }
        eligibleCandidates.push(conflict);
        if (!seenOwners.Has(conflict.OwnerUserID)) {
            seenOwners.Add(conflict.OwnerUserID);
            distinctOwnerIds.push(conflict.OwnerUserID);
        }
    }
    return { EligibleCandidates: eligibleCandidates, DistinctOwnerIds: distinctOwnerIds };
}

/**
 * Evaluates owner visibility in bounded parallel batches (Finding 537) rather than sequentially
 * awaiting one owner at a time.
 */
async function resolveOwnerVisibilityBatch(
    constraint: ApprovedConstraintInput,
    distinctOwnerIds: readonly string[],
    ownerUsersById: UUIDMap<UserInfo>,
    provider: IMetadataProvider,
): Promise<UUIDMap<boolean>> {
    const ownerVisibilityCache = new UUIDMap<boolean>();
    for (let i = 0; i < distinctOwnerIds.length; i += OWNER_VISIBILITY_BATCH_SIZE) {
        const chunk = distinctOwnerIds.slice(i, i + OWNER_VISIBILITY_BATCH_SIZE);
        const results = await Promise.all(
            chunk.map(async (ownerId): Promise<readonly [string, boolean]> => {
                const ownerUser = ownerUsersById.Get(ownerId);
                if (!ownerUser) {
                    return [ownerId, false] as const;
                }
                const canSee =
                    constraint.Kind === 'GraphConcept'
                        ? await canOwnerSeeGraphConcept(ownerUser, constraint.ID, provider)
                        : await canOwnerSeeAgentNote(ownerUser, constraint.ID, provider);
                return [ownerId, canSee] as const;
            }),
        );
        for (const [ownerId, canSee] of results) {
            ownerVisibilityCache.Set(ownerId, canSee);
        }
    }
    return ownerVisibilityCache;
}

async function notifyConflictingInstanceOwners(
    constraint: ApprovedConstraintInput,
    eligibleCandidates: readonly AgentConstraintConflict[],
    ownerVisibilityCache: UUIDMap<boolean>,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<AgentConstraintConflict[]> {
    const notified: AgentConstraintConflict[] = [];
    const failures: string[] = [];
    for (const conflict of eligibleCandidates) {
        const ownerId = conflict.OwnerUserID;
        if (!ownerId) {
            continue;
        }
        const canSee = ownerVisibilityCache.Get(ownerId) === true;
        let conflictToNotify = conflict;
        if (constraint.Kind === 'GraphConcept') {
            if (!canSee) {
                continue;
            }
        } else if (constraint.Kind === 'AgentNote' && !canSee) {
            conflictToNotify = RedactHiddenConstraintConflict(conflict);
        }
        try {
            await RaiseDeduplicatedInstanceConstraintConflictRequest(conflictToNotify, 'ConstraintChange', readUser, provider);
            notified.push(conflictToNotify);
        } catch (err: unknown) {
            const msg = `AgentConstraintConflictService: failed raising owner conflict request for instance '${conflict.InstanceAgentID}' / constraint '${conflict.ConstraintID}': ${err instanceof Error ? err.message : String(err)}`;
            LogError(msg);
            failures.push(msg);
        }
    }
    // Finding 537: surface failure after attempting all other owners so the entity server warns the saver.
    if (failures.length > 0) {
        throw new Error(
            `AgentConstraintConflictService: failed raising ${failures.length} of ${eligibleCandidates.length} D62 owner conflict request(s) for constraint '${constraint.ID}': ${failures[0]}`,
        );
    }
    return notified;
}

/**
 * Resolves the `MJ: Graph Concept Types.Name` for a `ConceptTypeID` (used by
 * `MJGraphConceptEntityServer` to check whether a newly approved/modified concept is a Policy or
 * Constraint before running the D62 scan). Fails loudly on query error (Finding 511).
 */
export async function ResolveConceptTypeNameForConstraintScan(
    conceptTypeId: string | null | undefined,
    contextUser: UserInfo | undefined,
    provider: IMetadataProvider | null | undefined,
): Promise<string | null> {
    if (!conceptTypeId || !provider?.EntityByName?.(GRAPH_CONCEPT_TYPES_ENTITY)) {
        return null;
    }
    const cachedTypes = GraphEngine.Instance?.ConceptTypes;
    if (Array.isArray(cachedTypes) && cachedTypes.length > 0) {
        const cached = cachedTypes.find((t) => t?.ID && UUIDsEqual(t.ID, conceptTypeId));
        if (cached?.Name) {
            return cached.Name;
        }
    }
    const readUser = (await resolveSystemUser(provider)) ?? contextUser;
    if (!readUser) {
        const msg = `AgentConstraintConflictService: cannot resolve ConceptType '${conceptTypeId}' without an authenticated or system user.`;
        LogError(msg);
        throw new Error(msg);
    }
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<Pick<MJGraphConceptTypeEntity, 'ID' | 'Name'>>(
        {
            EntityName: GRAPH_CONCEPT_TYPES_ENTITY,
            Fields: ['ID', 'Name'],
            ExtraFilter: `${quoteColumnForProvider(provider, 'ID')} = '${EscapeSQLString(conceptTypeId)}'`,
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        },
        readUser,
    );
    if (!res.Success) {
        const msg = `AgentConstraintConflictService: failed resolving Graph Concept Type '${conceptTypeId}': ${res.ErrorMessage || 'unknown error'}`;
        LogError(msg);
        throw new Error(msg);
    }
    return res.Results?.[0]?.Name ?? null;
}

interface LoadedSaveTimeConstraints {
    readonly Constraints: ApprovedConstraintInput[];
    readonly ReadableNoteIds: UUIDSet;
}

async function loadApprovedConstraintsForSaveCheck(
    contextUser: UserInfo,
    targetOwnerUserId: string,
    provider: IMetadataProvider,
): Promise<LoadedSaveTimeConstraints> {
    const readUser = (await resolveSystemUser(provider)) ?? contextUser;
    const rv = RunView.FromMetadataProvider(provider);
    const constraints: ApprovedConstraintInput[] = [];
    const readableNoteIds = new UUIDSet();

    // 1. Canonical active Constraint notes (`MJ: AI Agent Notes`) — evaluate reader visibility
    //    through `ResolveVisibility` (entity Read + RLS + `Note` FLS) so unreadable notes NEVER
    //    have their text quoted in save-time warnings (Finding 509).
    const noteEntity = provider.EntityByName?.(AI_AGENT_NOTES_ENTITY);
    if (noteEntity) {
        const notesRes = await rv.RunView<
            Pick<MJAIAgentNoteEntity, 'ID' | 'AgentID' | 'UserID' | 'Note' | 'Type' | 'Status' | 'IsCanonical'>
        >(
            {
                EntityName: AI_AGENT_NOTES_ENTITY,
                Fields: ['ID', 'AgentID', 'UserID', 'Note', 'Type', 'Status', 'IsCanonical'],
                ExtraFilter: `[IsCanonical] = 1 AND [Status] = 'Active' AND [Type] = 'Constraint'`,
                ResultType: 'simple',
                IgnoreMaxRows: true,
                BypassCache: true,
            },
            readUser,
        );
        if (!notesRes.Success) {
            const msg = `AgentConstraintConflictService: failed loading canonical Constraint notes for save-time conflict check: ${notesRes.ErrorMessage || 'unknown error'}`;
            LogError(msg);
            throw new Error(msg);
        }
        const applicableNotes = (notesRes.Results ?? []).filter(
            (n) => Boolean(n.Note?.trim()) && (!n.UserID || UUIDsEqual(n.UserID, targetOwnerUserId)),
        );
        if (applicableNotes.length > 0) {
            LoadCoreVisibilityRules();
            const noteRefs: VisibilityNodeRef[] = applicableNotes.map((n) => ({
                EntityName: AI_AGENT_NOTES_ENTITY,
                EntityID: noteEntity.ID,
                RecordID: n.ID,
            }));
            const noteDecisions = await ResolveVisibility(noteRefs, contextUser, {
                Provider: provider,
                Caller: 'AgentConstraintConflictService.SaveTimeWarning.Notes',
                CheckFields: ['Note'],
                SkipBaseRowCheck: false,
            });
            for (const n of applicableNotes) {
                const text = n.Note?.trim();
                if (!text) continue;
                const key = FormatVisibilityNodeKey(
                    { EntityName: AI_AGENT_NOTES_ENTITY, EntityID: noteEntity.ID, RecordID: n.ID },
                    provider,
                );
                if (noteDecisions.get(key)?.Outcome === 'Allowed') {
                    readableNoteIds.Add(n.ID);
                }
                constraints.push({
                    Kind: 'AgentNote',
                    ID: n.ID,
                    Title: null,
                    Text: text,
                    AgentID: n.AgentID ?? null,
                    UserID: n.UserID ?? null,
                });
            }
        }
    }

    // 2. Person-approved Policy / Constraint concepts (`MJ: Graph Concepts`) — unified via
    //    `IsPersonApprovedCanonConstraintConcept` (Finding 510) and filtered strictly through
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
        if (!typesRes.Success) {
            const msg = `AgentConstraintConflictService: failed loading Graph Concept Types for save-time conflict check: ${typesRes.ErrorMessage || 'unknown error'}`;
            LogError(msg);
            throw new Error(msg);
        }
        const typeNameById = new UUIDMap<string>();
        const policyTypeIds: string[] = [];
        for (const t of typesRes.Results ?? []) {
            if (IsConstraintConceptTypeName(t.Name)) {
                policyTypeIds.push(t.ID);
                typeNameById.Set(t.ID, t.Name);
            }
        }
        if (policyTypeIds.length > 0) {
            const conceptsRes = await rv.RunView<
                Pick<MJGraphConceptEntity, 'ID' | 'GraphID' | 'Name' | 'Description' | 'Specification' | 'ConceptTypeID' | 'Status' | 'ApprovalMode'>
            >(
                {
                    EntityName: GRAPH_CONCEPTS_ENTITY,
                    Fields: ['ID', 'GraphID', 'Name', 'Description', 'Specification', 'ConceptTypeID', 'Status', 'ApprovalMode'],
                    ExtraFilter:
                        `[Status] = 'Approved' AND [ApprovalMode] = 'Person' AND [ConceptTypeID] IN (${policyTypeIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                    BypassCache: true,
                },
                readUser,
            );
            if (!conceptsRes.Success) {
                const msg = `AgentConstraintConflictService: failed loading approved Policy/Constraint concepts for save-time conflict check: ${conceptsRes.ErrorMessage || 'unknown error'}`;
                LogError(msg);
                throw new Error(msg);
            }
            const rawConcepts = (conceptsRes.Results ?? []).filter((c) =>
                IsPersonApprovedCanonConstraintConcept({
                    Status: c.Status,
                    ConceptType: typeNameById.Get(c.ConceptTypeID),
                    ApprovalMode: c.ApprovalMode,
                }),
            );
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

    return { Constraints: constraints, ReadableNoteIds: readableNoteIds };
}

async function resolveOwnerUsersForVisibilityBatch(
    ownerUserIds: readonly string[],
    provider: IMetadataProvider,
): Promise<UUIDMap<UserInfo>> {
    const resolved = new UUIDMap<UserInfo>();
    const missingIds: string[] = [];
    const cachedById = IndexByUUID(UserCache.Instance?.Users ?? []);
    for (const ownerUserId of ownerUserIds) {
        const cached = cachedById.Get(ownerUserId);
        if (cached) {
            resolved.Set(ownerUserId, cached);
        } else {
            missingIds.push(ownerUserId);
        }
    }
    if (missingIds.length === 0 || !provider.EntityByName?.('MJ: Users')) {
        return resolved;
    }
    const sysUser = await resolveSystemUser(provider);
    if (!sysUser) {
        const msg = 'AgentConstraintConflictService: cannot batch-load users for D62 visibility check without system user.';
        LogError(msg);
        throw new Error(msg);
    }
    const inList = missingIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    const idCol = quoteColumnForProvider(provider, 'ID');
    const userIdCol = quoteColumnForProvider(provider, 'UserID');
    const rv = RunView.FromMetadataProvider(provider);
    const [uRes, rRes] = await rv.RunViews(
        [
            {
                EntityName: 'MJ: Users',
                Fields: ['ID', 'Name', 'Email', 'Type', 'IsActive'],
                ExtraFilter: `${idCol} IN (${inList})`,
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
            {
                EntityName: 'MJ: User Roles',
                Fields: ['UserID', 'RoleID', 'Role'],
                ExtraFilter: `${userIdCol} IN (${inList})`,
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
        ],
        sysUser,
    );
    if (!uRes?.Success) {
        const msg = `AgentConstraintConflictService: failed batch-loading users for visibility check: ${uRes?.ErrorMessage || 'unknown error'}`;
        LogError(msg);
        throw new Error(msg);
    }
    if (!rRes?.Success) {
        const msg = `AgentConstraintConflictService: failed batch-loading roles for visibility check: ${rRes?.ErrorMessage || 'unknown error'}`;
        LogError(msg);
        throw new Error(msg);
    }
    const rolesByUserId = new UUIDMap<Array<{ UserID: string; RoleID: string; Role: string }>>();
    for (const r of (rRes.Results ?? []) as Array<{ UserID: string; RoleID: string; Role: string }>) {
        const list = rolesByUserId.Get(r.UserID) ?? [];
        list.push(r);
        rolesByUserId.Set(r.UserID, list);
    }
    for (const uRow of (uRes.Results ?? []) as Array<{ ID: string; Name: string; Email: string; Type: string; IsActive: boolean }>) {
        resolved.Set(
            uRow.ID,
            new UserInfo(provider, {
                ID: uRow.ID,
                Name: uRow.Name,
                Email: uRow.Email,
                Type: uRow.Type,
                IsActive: uRow.IsActive,
                UserRoles: rolesByUserId.Get(uRow.ID) ?? [],
            }),
        );
    }
    return resolved;
}

async function canOwnerSeeAgentNote(
    ownerUser: UserInfo,
    noteId: string,
    provider: IMetadataProvider,
): Promise<boolean> {
    const noteEntity = provider.EntityByName?.(AI_AGENT_NOTES_ENTITY);
    if (!noteEntity) {
        return false;
    }
    LoadCoreVisibilityRules();
    const ref: VisibilityNodeRef = {
        EntityName: AI_AGENT_NOTES_ENTITY,
        EntityID: noteEntity.ID,
        RecordID: noteId,
    };
    const decisions = await ResolveVisibility([ref], ownerUser, {
        Provider: provider,
        Caller: 'AgentConstraintConflictService.ConstraintChangeScan.Notes',
        CheckFields: ['Note'],
        SkipBaseRowCheck: false,
    });
    const key = FormatVisibilityNodeKey(ref, provider);
    return decisions.get(key)?.Outcome === 'Allowed';
}

async function canOwnerSeeGraphConcept(
    ownerUser: UserInfo,
    conceptId: string,
    provider: IMetadataProvider,
): Promise<boolean> {
    const conceptEntity = provider.EntityByName?.(GRAPH_CONCEPTS_ENTITY);
    if (!conceptEntity) {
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

async function resolveSystemUser(provider: IMetadataProvider): Promise<UserInfo | null> {
    try {
        return (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? null;
    } catch (err: unknown) {
        LogError(`AgentConstraintConflictService: failed resolving system user: ${err instanceof Error ? err.message : String(err)}`);
        return null;
    }
}
