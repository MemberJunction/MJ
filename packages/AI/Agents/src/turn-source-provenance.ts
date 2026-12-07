import type { ChatMessage } from '@memberjunction/ai';
import {
    ConversationEngine,
    GetBuiltInConversationDetailSourceTypeMeta,
    type MJConversationDetailEntity,
    type MJConversationDetailEntityExtended,
} from '@memberjunction/core-entities';

/** Optional provenance tuple stamped onto `MJ: Conversation Details` rows for non-chat turns. */
export interface TurnSourceProvenance {
    sourceTypeId?: string | null;
    sourceEntityId?: string | null;
    sourceRecordId?: string | null;
}

/**
 * Stamps optional `SourceTypeID`, `SourceEntityID`, and `SourceRecordID` onto a conversation detail row.
 * When any provenance field is stamped, calls {@link MJConversationDetailEntityExtended.MarkServerProvenance}
 * so the server-only provenance gate accepts saves executed under a non-System `contextUser` (for example,
 * Wake Now, scheduled routines, or inbound channel turns).
 */
export function StampConversationDetailSourceProvenance(
    detail: Pick<MJConversationDetailEntity, 'SourceTypeID' | 'SourceEntityID' | 'SourceRecordID'> &
        Partial<Pick<MJConversationDetailEntityExtended, 'MarkServerProvenance'>>,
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
}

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

    const messages =
        conversationMessages.length > 0
            ? conversationMessages.map((msg, idx) => {
                  if (
                      idx === conversationMessages.length - 1 &&
                      msg.role === 'user' &&
                      typeof msg.content === 'string' &&
                      !msg.content.startsWith('[Source:')
                  ) {
                      return { ...msg, content: `[Source: ${sourceName}] ${msg.content}` };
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
