/**
 * @fileoverview Shared branch-scoped conversation history and artifact context loader used by both
 * client-direct (`RealtimeClientSessionResolver`) and server-bridged LiveKit (`RealtimeBridgeResolver`)
 * realtime voice sessions so a voice call started from a chat gets identical visibility, branch path,
 * turn/character caps, and artifact permission filtering.
 *
 * @module @memberjunction/server
 */
import type { ChatMessage } from '@memberjunction/ai';
import type { ConversationArtifactSummary } from '@memberjunction/ai-agents';
import { LogError, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { ArtifactPermissionEngine, ConversationEngine } from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';

const CONVERSATION_DETAIL_ENTITY = 'MJ: Conversation Details';
const CONVERSATION_DETAIL_ARTIFACT_ENTITY = 'MJ: Conversation Detail Artifacts';

/** Maximum number of prior turns seeded into a realtime voice session from its parent conversation. */
export const MAX_REALTIME_CONVERSATION_HISTORY_TURNS = 30;
/** Maximum total character budget across seeded turns (oldest dropped first). */
export const MAX_REALTIME_CONVERSATION_HISTORY_CHARS = 8_000;
/** Maximum number of recent detail rows inspected for linked artifacts. */
const MAX_ARTIFACT_DETAIL_SCAN = 200;
/** Maximum number of deduplicated artifact summaries surfaced to a realtime voice session. */
const MAX_CONVERSATION_ARTIFACT_SUMMARIES = 15;

export interface LoadedRealtimeConversationContext {
    Messages: ChatMessage[];
    Artifacts: ConversationArtifactSummary[];
}

/**
 * Loads both the branch-scoped conversation turn history AND deduplicated, permission-checked artifact
 * summaries linked to visible details on that branch path (`MJ: Conversation Detail Artifacts`), so a
 * voice call started mid-thread knows what messages were typed and what artifacts already exist.
 *
 * Strictly tolerant — no conversation, a failed read, or any throw yields empty arrays so a session
 * start still succeeds cold rather than failing.
 */
export async function LoadRealtimeConversationHistoryAndArtifacts(
    conversationId: string | undefined,
    coveredSessionIDs: string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
    branchId: string | null,
    logPrefix: string,
): Promise<LoadedRealtimeConversationContext> {
    if (!conversationId) {
        return { Messages: [], Artifacts: [] };
    }
    const rv = RunView.FromMetadataProvider(provider);
    let pathFilter: string;
    try {
        pathFilter = await ConversationEngine.BranchPathFilterFresh(conversationId, branchId, contextUser, provider);
    } catch (error) {
        LogError(
            `${logPrefix}: could not build the path of the session's view for conversation ${conversationId}: ${(error as Error).message}`,
        );
        return { Messages: [], Artifacts: [] };
    }
    try {
        const result = await rv.RunView<{
            ID: string;
            Role: string;
            Message: string | null;
            HiddenToUser: boolean;
            AgentSessionID: string | null;
        }>(
            {
                EntityName: CONVERSATION_DETAIL_ENTITY,
                ExtraFilter: ConversationEngine.LiveRowsFilter(pathFilter),
                Fields: ['ID', 'Role', 'Message', 'HiddenToUser', 'AgentSessionID', '__mj_CreatedAt'],
                OrderBy: 'Sequence ASC',
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!result.Success) {
            LogError(`${logPrefix}: conversation-history query failed: ${result.ErrorMessage}`);
            return { Messages: [], Artifacts: [] };
        }
        const visibleRows = (result.Results ?? []).filter((row) => !row.HiddenToUser);
        const covered = new Set(coveredSessionIDs.map((id) => id.trim().toLowerCase()));
        const turns = visibleRows.filter(
            (row) =>
                (row.Role === 'User' || row.Role === 'AI') &&
                typeof row.Message === 'string' &&
                row.Message.trim().length > 0 &&
                !covered.has((row.AgentSessionID ?? '').trim().toLowerCase()),
        );
        const visibleDetailIDs = visibleRows.map((row) => row.ID).filter((id) => typeof id === 'string' && id.length > 0);
        const artifacts = await LoadRealtimeConversationArtifacts(rv, visibleDetailIDs, contextUser, provider, logPrefix);
        return { Messages: CapRealtimeConversationHistory(turns), Artifacts: artifacts };
    } catch (error) {
        LogError(
            `${logPrefix}: conversation-history hydration failed for conversation ${conversationId}: ${(error as Error).message}`,
        );
        return { Messages: [], Artifacts: [] };
    }
}

/**
 * Loads deduplicated, permission-respecting artifact summaries attached to the conversation's
 * visible detail rows, ordered most recently referenced last and capped at 15 entries.
 */
export async function LoadRealtimeConversationArtifacts(
    rv: RunView,
    detailIDs: string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
    logPrefix: string,
): Promise<ConversationArtifactSummary[]> {
    if (detailIDs.length === 0) {
        return [];
    }
    try {
        const recentDetailIDs = detailIDs.slice(-MAX_ARTIFACT_DETAIL_SCAN);
        const detailIdList = recentDetailIDs.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const junctionRes = await rv.RunView<{
            ConversationDetailID: string;
            ArtifactVersionID: string;
        }>(
            {
                EntityName: CONVERSATION_DETAIL_ARTIFACT_ENTITY,
                ExtraFilter: `ConversationDetailID IN (${detailIdList})`,
                Fields: ['ConversationDetailID', 'ArtifactVersionID', '__mj_CreatedAt'],
                OrderBy: '__mj_CreatedAt ASC',
                ResultType: 'simple',
            },
            contextUser,
        );
        const junctionRows = junctionRes.Success ? (junctionRes.Results ?? []) : [];
        const versionIDs = Array.from(
            new Set(junctionRows.map((r) => r.ArtifactVersionID).filter((id) => typeof id === 'string' && id.length > 0)),
        );
        if (versionIDs.length === 0) {
            return [];
        }

        const versionIdList = versionIDs.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const verRes = await rv.RunView<{
            ID: string;
            ArtifactID: string;
            VersionNumber: number;
            Name: string | null;
        }>(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: `ID IN (${versionIdList})`,
                Fields: ['ID', 'ArtifactID', 'VersionNumber', 'Name'],
                ResultType: 'simple',
            },
            contextUser,
        );
        const versionMap = new Map<string, { ID: string; ArtifactID: string; VersionNumber: number; Name: string | null }>();
        for (const ver of verRes.Success ? (verRes.Results ?? []) : []) {
            versionMap.set(ver.ID.toLowerCase(), ver);
        }

        const artifactIDs = Array.from(
            new Set(Array.from(versionMap.values()).map((v) => v.ArtifactID).filter((id) => typeof id === 'string' && id.length > 0)),
        );
        if (artifactIDs.length === 0) {
            return [];
        }

        const permChecks = await Promise.all(
            artifactIDs.map(async (id) => {
                try {
                    const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(provider, id, contextUser);
                    return { id, canRead: perms.CanRead };
                } catch {
                    return { id, canRead: false };
                }
            }),
        );
        const readableArtifactIDs = permChecks.filter((p) => p.canRead).map((p) => p.id);
        if (readableArtifactIDs.length === 0) {
            return [];
        }

        const artifactIdList = readableArtifactIDs.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const artRes = await rv.RunView<{
            ID: string;
            Name: string;
            Type: string | null;
        }>(
            {
                EntityName: 'MJ: Artifacts',
                ExtraFilter: `ID IN (${artifactIdList})`,
                Fields: ['ID', 'Name', 'Type'],
                ResultType: 'simple',
            },
            contextUser,
        );
        const artifactMap = new Map<string, { ID: string; Name: string; Type: string | null }>();
        for (const art of artRes.Success ? (artRes.Results ?? []) : []) {
            artifactMap.set(art.ID.toLowerCase(), art);
        }

        const byArtifact = new Map<string, ConversationArtifactSummary>();
        for (const row of junctionRows) {
            const ver = versionMap.get(row.ArtifactVersionID.toLowerCase());
            if (!ver) {
                continue;
            }
            const art = artifactMap.get(ver.ArtifactID.toLowerCase());
            if (!art) {
                continue;
            }
            const key = art.ID.toLowerCase();
            const existing = byArtifact.get(key);
            if (!existing || (existing.LatestVersionNumber ?? 0) <= ver.VersionNumber) {
                // Delete and re-insert so iteration order reflects the most recently touched artifacts.
                byArtifact.delete(key);
                byArtifact.set(key, {
                    ArtifactID: art.ID,
                    Name: art.Name || ver.Name || 'Artifact',
                    Type: art.Type || undefined,
                    LatestVersionID: ver.ID,
                    LatestVersionNumber: ver.VersionNumber,
                });
            }
        }
        return Array.from(byArtifact.values()).slice(-MAX_CONVERSATION_ARTIFACT_SUMMARIES);
    } catch (error) {
        LogError(
            `${logPrefix}: conversation-artifact hydration failed: ${(error as Error).message}`,
        );
        return [];
    }
}

/**
 * Applies the history caps and maps to `ChatMessage[]`: the newest
 * {@link MAX_REALTIME_CONVERSATION_HISTORY_TURNS} turns, then a total budget of
 * {@link MAX_REALTIME_CONVERSATION_HISTORY_CHARS} characters with the oldest dropped first.
 */
export function CapRealtimeConversationHistory(turns: Array<{ Role: string; Message: string | null }>): ChatMessage[] {
    const newest = turns.slice(-MAX_REALTIME_CONVERSATION_HISTORY_TURNS);
    const messages: ChatMessage[] = newest.map((t) => ({
        role: t.Role === 'AI' ? 'assistant' : 'user',
        content: (t.Message ?? '').trim(),
    }));
    let total = messages.reduce((sum, m) => sum + String(m.content).length + 1, 0);
    while (messages.length > 0 && total > MAX_REALTIME_CONVERSATION_HISTORY_CHARS) {
        const dropped = messages.shift() as ChatMessage;
        total -= String(dropped.content).length + 1;
    }
    return messages;
}
