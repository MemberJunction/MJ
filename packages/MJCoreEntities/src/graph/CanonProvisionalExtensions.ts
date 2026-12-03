/**
 * @fileoverview Configurable D28 Provisional extension cap and stored-row extension counter
 * (Finding 841, amending Decision A54).
 *
 * Reads `canon.provisional.maxExtensions` (default `2`) from Knowledge Hub `MJ: Application Settings`
 * under server system-user authority and counts prior extensions strictly from stored
 * `MJ: AI Agent Learning Cycle Proposals` rows — never from client input.
 *
 * @module @memberjunction/core-entities
 */

import {
    LogError,
    RunView,
    ServerOperationScopeManager,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, NormalizeUUID, UUIDSet } from '@memberjunction/global';
import type { MJAIAgentLearningCycleProposalEntity } from '../generated/entity_subclasses';
import { ReadKnowledgeHubSettingsWithSystemAuthority } from './CanonKnowledgeHubSettings';
import {
    GRAPH_PROPOSAL_PROVISIONAL_EXTENSION_READ_OPERATION,
    PROPOSAL_LEDGER_ENTITY,
} from './CanonProposalLedger';
import { RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE } from './CanonProposalOverrule';

/** Host setting key in `Knowledge Hub` (`MJ: Application Settings`) for max Provisional extensions per item (Finding 841). */
export const PROVISIONAL_MAX_EXTENSIONS_SETTING_KEY = 'canon.provisional.maxExtensions';

/** Default maximum number of D28 Provisional extensions allowed per Provisional item (Finding 841). */
export const DEFAULT_MAX_PROVISIONAL_EXTENSIONS = 2;

/** Target selector for counting stored Provisional extensions of a single concept or edge (Finding 841). */
export interface ProvisionalExtensionTarget {
    readonly AppliedGraphConceptID?: string | null;
    readonly AppliedGraphEdgeID?: string | null;
    readonly ExcludeProposalID?: string | null;
}

/**
 * Reads `canon.provisional.maxExtensions` from Knowledge Hub under server system-user authority,
 * defaulting to `2` and logging any invalid/negative setting value (Finding 841).
 */
export async function ReadProvisionalMaxExtensions(
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<number> {
    const map = await ReadKnowledgeHubSettingsWithSystemAuthority(
        [PROVISIONAL_MAX_EXTENSIONS_SETTING_KEY],
        contextUser,
        provider,
        'ReadProvisionalMaxExtensions',
    );
    const rawStr = map.get(PROVISIONAL_MAX_EXTENSIONS_SETTING_KEY);
    if (rawStr === undefined) {
        return DEFAULT_MAX_PROVISIONAL_EXTENSIONS;
    }
    const parsed = Number(rawStr);
    if (Number.isFinite(parsed) && parsed >= 0) {
        return Math.floor(parsed);
    }
    LogError(
        `ReadProvisionalMaxExtensions: ignoring invalid '${PROVISIONAL_MAX_EXTENSIONS_SETTING_KEY}' value '${rawStr}' ` +
            `(expected finite number >= 0); using default ${DEFAULT_MAX_PROVISIONAL_EXTENSIONS}.`,
    );
    return DEFAULT_MAX_PROVISIONAL_EXTENSIONS;
}

/**
 * Counts prior D28 Provisional extensions for a Provisional concept or edge strictly from stored
 * `MJ: AI Agent Learning Cycle Proposals` rows (`ProposalType = 'Ratify Provisional Item'`,
 * `Status = 'Applied'`, `ReviewByDate IS NOT NULL`), never trusting client input (Finding 841).
 *
 * Fails closed (throws) if the database read fails so an unreachable ledger never permits
 * unbounded extensions.
 */
export async function CountStoredProvisionalExtensions(
    target: ProvisionalExtensionTarget,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<number> {
    const conceptId = target.AppliedGraphConceptID?.trim() || null;
    const edgeId = target.AppliedGraphEdgeID?.trim() || null;
    if (!conceptId && !edgeId) {
        return 0;
    }
    const targetClause = conceptId
        ? `[AppliedGraphConceptID] = '${EscapeSQLString(conceptId)}'`
        : `[AppliedGraphEdgeID] = '${EscapeSQLString(edgeId!)}'`;
    const excludeClause = target.ExcludeProposalID?.trim()
        ? ` AND [ID] <> '${EscapeSQLString(target.ExcludeProposalID.trim())}'`
        : '';

    const rv = RunView.FromMetadataProvider(provider);
    const res = await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_PROPOSAL_PROVISIONAL_EXTENSION_READ_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [PROPOSAL_LEDGER_ENTITY],
            userId: contextUser.ID,
        },
        () =>
            rv.RunView<Pick<MJAIAgentLearningCycleProposalEntity, 'ID'>>(
                {
                    EntityName: PROPOSAL_LEDGER_ENTITY,
                    Fields: ['ID'],
                    ExtraFilter:
                        `[ProposalType] = '${EscapeSQLString(RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE)}' ` +
                        `AND [Status] = 'Applied' AND [ReviewByDate] IS NOT NULL ` +
                        `AND ${targetClause}${excludeClause}`,
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                    BypassCache: true,
                },
                contextUser,
            ),
    );
    if (!res.Success) {
        throw new Error(
            `CountStoredProvisionalExtensions failed querying prior extensions for ` +
                `${conceptId ? `concept '${conceptId}'` : `edge '${edgeId}'`}: ${res.ErrorMessage ?? 'unknown error'}`,
        );
    }
    return (res.Results ?? []).length;
}

/** Canonical normalized key identifying a Provisional concept or edge target (`c:<uuid>` or `e:<uuid>`). */
export function BuildProvisionalTargetKey(
    conceptId: string | null | undefined,
    edgeId: string | null | undefined,
): string | null {
    const c = conceptId?.trim();
    if (c) return `c:${NormalizeUUID(c)}`;
    const e = edgeId?.trim();
    if (e) return `e:${NormalizeUUID(e)}`;
    return null;
}

const PROVISIONAL_COUNT_CHUNK_SIZE = 100; // Bounds SQL IN clause width when batch-counting stored extensions

/**
 * Batch-counts prior stored D28 Provisional extensions across many Provisional concepts/edges in
 * minimal SQL queries (`ProposalType = 'Ratify Provisional Item'`, `Status = 'Applied'`,
 * `ReviewByDate IS NOT NULL`), keyed by {@link BuildProvisionalTargetKey} (Findings 841, 1124 & 1157).
 * Fails closed (throws) on any database read failure.
 */
export async function CountStoredProvisionalExtensionsBatch(
    targets: readonly ProvisionalExtensionTarget[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    const conceptIds = Array.from(
        new UUIDSet(
            targets
                .map((t) => t.AppliedGraphConceptID?.trim() ?? '')
                .filter((id) => id.length > 0),
        ),
    );
    const edgeIds = Array.from(
        new UUIDSet(
            targets
                .map((t) => t.AppliedGraphEdgeID?.trim() ?? '')
                .filter((id) => id.length > 0),
        ),
    );
    if (conceptIds.length === 0 && edgeIds.length === 0) {
        return counts;
    }
    const excludeSet = new UUIDSet(
        targets
            .map((t) => t.ExcludeProposalID?.trim() ?? '')
            .filter((id) => id.length > 0),
    );
    const rv = RunView.FromMetadataProvider(provider);
    const runColumnChunks = async (
        col: 'AppliedGraphConceptID' | 'AppliedGraphEdgeID',
        ids: readonly string[],
    ): Promise<void> => {
        for (let i = 0; i < ids.length; i += PROVISIONAL_COUNT_CHUNK_SIZE) {
            const chunk = ids.slice(i, i + PROVISIONAL_COUNT_CHUNK_SIZE);
            const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            const res = await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: GRAPH_PROPOSAL_PROVISIONAL_EXTENSION_READ_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                    userId: contextUser.ID,
                },
                () =>
                    rv.RunView<Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'AppliedGraphConceptID' | 'AppliedGraphEdgeID'>>(
                        {
                            EntityName: PROPOSAL_LEDGER_ENTITY,
                            Fields: ['ID', 'AppliedGraphConceptID', 'AppliedGraphEdgeID'],
                            ExtraFilter:
                                `[ProposalType] = '${EscapeSQLString(RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE)}' ` +
                                `AND [Status] = 'Applied' AND [ReviewByDate] IS NOT NULL ` +
                                `AND [${col}] IN (${inList})`,
                            ResultType: 'simple',
                            IgnoreMaxRows: true,
                            BypassCache: true,
                        },
                        contextUser,
                    ),
            );
            if (!res.Success) {
                throw new Error(
                    `CountStoredProvisionalExtensionsBatch failed querying prior extensions by ${col}: ${res.ErrorMessage ?? 'unknown error'}`,
                );
            }
            for (const row of res.Results ?? []) {
                if (row.ID && excludeSet.Has(row.ID)) continue;
                const key = BuildProvisionalTargetKey(row.AppliedGraphConceptID, row.AppliedGraphEdgeID);
                if (key) {
                    counts.set(key, (counts.get(key) ?? 0) + 1);
                }
            }
        }
    };
    await runColumnChunks('AppliedGraphConceptID', conceptIds);
    await runColumnChunks('AppliedGraphEdgeID', edgeIds);
    return counts;
}

/** Formats the canonical per-item refusal message when a Provisional item hits `canon.provisional.maxExtensions` (Finding 841). */
export function FormatProvisionalExtensionCapError(
    proposalId: string,
    priorExtensionCount: number,
    maxExtensions: number,
): string {
    return (
        `Cannot extend Provisional ratification proposal '${proposalId}': target has already been extended ` +
        `${priorExtensionCount} time(s), reaching the maximum of ${maxExtensions} extensions ` +
        `(${PROVISIONAL_MAX_EXTENSIONS_SETTING_KEY}, Finding 841). Approve to ratify or Reject to retire.`
    );
}
