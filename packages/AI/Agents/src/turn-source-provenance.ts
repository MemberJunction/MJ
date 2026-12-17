import type { ChatMessage } from '@memberjunction/ai';
import { type IMetadataProvider, LogError, RunView, type UserInfo } from '@memberjunction/core';
import {
    ConversationEngine,
    GetBuiltInConversationDetailSourceTypeMeta,
    IsUntrustedExternalConversationDetailRow,
    UNTRUSTED_EXTERNAL_DETAIL_EXTERNAL_ID_PREFIX,
    type MJConversationDetailEntity,
    type MJConversationDetailEntityExtended,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, UUIDSet } from '@memberjunction/global';

/** Optional provenance tuple stamped onto `MJ: Conversation Details` rows for non-chat turns. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface TurnSourceProvenance {
    sourceTypeId?: string | null;
    sourceEntityId?: string | null;
    sourceRecordId?: string | null;
    /** When true, stamps a durable untrusted-external provenance marker on `ExternalID` (P1b). */
    isUntrustedExternal?: boolean;
    /** Optional role segment when stamping untrusted `ExternalID` (e.g. `'reply'` -> `untrusted_external:reply:<suffix>`). */
    untrustedExternalRole?: 'inbound' | 'reply';
}

/**
 * Stamps optional `SourceTypeID`, `SourceEntityID`, `SourceRecordID`, and untrusted `ExternalID`
 * onto a conversation detail row. When any provenance field is stamped, calls
 * {@link MJConversationDetailEntityExtended.MarkServerProvenance} so the server-only provenance
 * gate accepts saves executed under a non-System `contextUser` (for example, Wake Now, scheduled
 * routines, or inbound channel turns).
 */
export function StampConversationDetailSourceProvenance(
    detail: Pick<MJConversationDetailEntity, 'SourceTypeID' | 'SourceEntityID' | 'SourceRecordID'> &
        Partial<Pick<MJConversationDetailEntityExtended, 'MarkServerProvenance'>> & {
            ExternalID?: string | null;
        },
    provenance?: TurnSourceProvenance
): void {
    if (!provenance) {
        return;
    }
    let stamped = false;
    if (provenance.sourceTypeId) {
        detail.SourceTypeID = provenance.sourceTypeId;
        stamped = true;
    }
    if (provenance.sourceEntityId) {
        detail.SourceEntityID = provenance.sourceEntityId;
        stamped = true;
    }
    if (provenance.sourceRecordId) {
        detail.SourceRecordID = provenance.sourceRecordId;
        stamped = true;
    }
    if (stamped && typeof detail.MarkServerProvenance === 'function') {
        detail.MarkServerProvenance();
    }
    if (provenance.isUntrustedExternal) {
        const suffix = (provenance.sourceRecordId ?? 'inbound').trim() || 'inbound';
        const rolePrefix = provenance.untrustedExternalRole === 'reply' ? 'reply:' : '';
        detail.ExternalID = `${UNTRUSTED_EXTERNAL_DETAIL_EXTERNAL_ID_PREFIX}${rolePrefix}${suffix}`;
    }
}

/**
 * Tracks `ChatMessage` objects already stamped by {@link ApplyTurnSourceProvenanceToRun}
 * so repeated server-side invocations on the same message object remain idempotent without
 * ever skipping a fresh message whose user-supplied text starts with `[Source:`.
 */
const PROVENANCE_STAMPED_MESSAGES = new WeakSet<ChatMessage>();

/**
 * Resolves the source display name, prefixes `[Source: <Name>] ` onto the final user message
 * (so the agent never mistakes a wake/routine/inbound turn for direct chat), and returns
 * provenance fields to merge into `ExecuteAgentParams.data`.
 */
export function ApplyTurnSourceProvenanceToRun(
    conversationMessages: ChatMessage[],
    provenance?: TurnSourceProvenance
): {
    messages: ChatMessage[];
    dataFields: Record<string, string>;
} {
    const sourceTypeId = provenance?.sourceTypeId?.trim();
    if (!sourceTypeId) {
        return { messages: conversationMessages, dataFields: {} };
    }
    const sourceName =
        ConversationEngine.Instance.SourceTypeByID(sourceTypeId)?.Name ??
        GetBuiltInConversationDetailSourceTypeMeta(sourceTypeId)?.Name ??
        'System';

    const prefix = `[Source: ${sourceName}] `;
    const messages =
        conversationMessages.length > 0
            ? conversationMessages.map((msg, idx) => {
                  if (idx !== conversationMessages.length - 1 || msg.role !== 'user') {
                      return msg;
                  }
                  if (PROVENANCE_STAMPED_MESSAGES.has(msg)) {
                      return msg;
                  }
                  if (typeof msg.content === 'string') {
                      const stamped: ChatMessage = { ...msg, content: `${prefix}${msg.content}` };
                      PROVENANCE_STAMPED_MESSAGES.add(stamped);
                      return stamped;
                  }
                  if (Array.isArray(msg.content)) {
                      const stamped: ChatMessage = {
                          ...msg,
                          content: [{ type: 'text', content: prefix }, ...msg.content],
                      };
                      PROVENANCE_STAMPED_MESSAGES.add(stamped);
                      return stamped;
                  }
                  return msg;
              })
            : conversationMessages;

    const dataFields: Record<string, string> = {
        turnSourceTypeId: sourceTypeId,
        turnSourceTypeName: sourceName,
    };
    if (provenance?.sourceEntityId) {
        dataFields['turnSourceEntityId'] = provenance.sourceEntityId;
    }
    if (provenance?.sourceRecordId) {
        dataFields['turnSourceRecordId'] = provenance.sourceRecordId;
    }
    return { messages, dataFields };
}

const UNTRUSTED_DETAIL_LOOKUP_BATCH_SIZE = 100; // Bounds SQL IN-list size per lookup batch

/**
 * Strips persisted untrusted external `MJ: Conversation Details` rows (`ExternalID` prefixed
 * with `untrusted_external:` or carrying untrusted provenance/envelope) from loaded Memory
 * Manager conversations in-place so untrusted inbound content is never extracted into agent
 * memory notes or examples (P1a-2). Drops conversations whose remaining messages are empty.
 */
export async function ExcludeUntrustedMessagesForMemoryExtraction<
    TMessage extends {
        id: string;
        message: string;
        externalId?: string | null;
        sourceTypeId?: string | null;
    },
    TConversation extends {
        conversationId: string;
        messages: TMessage[];
    },
>(conversations: TConversation[], contextUser: UserInfo, provider?: IMetadataProvider): Promise<void> {
    if (conversations.length === 0) {
        return;
    }

    // 1. In-memory filter using ExternalID, SourceTypeID, and untrusted envelope detection
    for (const conv of conversations) {
        conv.messages = conv.messages.filter(
            (m) =>
                !IsUntrustedExternalConversationDetailRow({
                    ExternalID: m.externalId ?? null,
                    SourceTypeID: m.sourceTypeId ?? null,
                    Message: m.message,
                })
        );
    }

    // 2. DB-backed ExternalID safety net for deployments where GetConversationsForMemoryManager
    //    has not yet been updated to project ExternalID into MessagesJSON. Fails closed per batch
    //    if the lookup fails so unverified conversations are skipped rather than extracted.
    const validConvIds = Array.from(
        new Set(conversations.map((c) => c.conversationId).filter((id) => IsValidUUID(id)))
    );
    if (validConvIds.length > 0) {
        const untrustedDetailIds = new UUIDSet();
        const failedConvIds = new UUIDSet();
        const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
        const prefix = EscapeSQLString(UNTRUSTED_EXTERNAL_DETAIL_EXTERNAL_ID_PREFIX);
        for (let i = 0; i < validConvIds.length; i += UNTRUSTED_DETAIL_LOOKUP_BATCH_SIZE) {
            const chunk = validConvIds.slice(i, i + UNTRUSTED_DETAIL_LOOKUP_BATCH_SIZE);
            const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            try {
                const res = await rv.RunView<{
                    ID: string;
                    ExternalID: string | null;
                    SourceTypeID: string | null;
                }>(
                    {
                        EntityName: 'MJ: Conversation Details',
                        ExtraFilter: `ConversationID IN (${inList}) AND ExternalID LIKE '${prefix}%'`,
                        Fields: ['ID', 'ExternalID', 'SourceTypeID'],
                        ResultType: 'simple',
                        IgnoreMaxRows: true,
                    },
                    contextUser
                );
                if (!res.Success) {
                    LogError(
                        `Memory Manager: Untrusted ExternalID verification query failed (${res.ErrorMessage || 'unknown error'}); failing closed and skipping ${chunk.length} conversation(s).`
                    );
                    for (const id of chunk) {
                        failedConvIds.Add(id);
                    }
                    continue;
                }
                if (Array.isArray(res.Results)) {
                    for (const row of res.Results) {
                        if (
                            row.ID &&
                            IsUntrustedExternalConversationDetailRow({
                                ExternalID: row.ExternalID,
                                SourceTypeID: row.SourceTypeID,
                                Message: null,
                            })
                        ) {
                            untrustedDetailIds.Add(row.ID);
                        }
                    }
                }
            } catch (error) {
                LogError(
                    `Memory Manager: Failed to verify untrusted ExternalID rows; failing closed and skipping ${chunk.length} conversation(s):`,
                    undefined,
                    error
                );
                for (const id of chunk) {
                    failedConvIds.Add(id);
                }
            }
        }

        if (failedConvIds.Size > 0) {
            for (let i = conversations.length - 1; i >= 0; i--) {
                if (failedConvIds.Has(conversations[i].conversationId)) {
                    conversations.splice(i, 1);
                }
            }
        }
        if (untrustedDetailIds.Size > 0) {
            for (const conv of conversations) {
                conv.messages = conv.messages.filter((m) => !m.id || !untrustedDetailIds.Has(m.id));
            }
        }
    }

    // Remove conversations that contain no remaining trusted messages
    for (let i = conversations.length - 1; i >= 0; i--) {
        if (conversations[i].messages.length === 0) {
            conversations.splice(i, 1);
        }
    }
}
