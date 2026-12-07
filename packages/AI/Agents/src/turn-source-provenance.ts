import type { ChatMessage } from '@memberjunction/ai';
import {
    ConversationEngine,
    GetBuiltInConversationDetailSourceTypeMeta,
    UNTRUSTED_EXTERNAL_DETAIL_EXTERNAL_ID_PREFIX,
    type MJConversationDetailEntity,
} from '@memberjunction/core-entities';

/** Optional provenance tuple stamped onto `MJ: Conversation Details` rows for non-chat turns. */
export interface TurnSourceProvenance {
    sourceTypeId?: string | null;
    sourceEntityId?: string | null;
    sourceRecordId?: string | null;
    /** When true, stamps a durable untrusted-external provenance marker on `ExternalID` (P1b). */
    isUntrustedExternal?: boolean;
}

/** Stamps optional `SourceTypeID`, `SourceEntityID`, `SourceRecordID`, and untrusted `ExternalID` onto a conversation detail row. */
export function StampConversationDetailSourceProvenance(
    detail: Pick<MJConversationDetailEntity, 'SourceTypeID' | 'SourceEntityID' | 'SourceRecordID'> & {
        ExternalID?: string | null;
    },
    provenance?: TurnSourceProvenance
): void {
    if (!provenance) {
        return;
    }
    if (provenance.sourceTypeId) {
        detail.SourceTypeID = provenance.sourceTypeId;
    }
    if (provenance.sourceEntityId) {
        detail.SourceEntityID = provenance.sourceEntityId;
    }
    if (provenance.sourceRecordId) {
        detail.SourceRecordID = provenance.sourceRecordId;
    }
    if (provenance.isUntrustedExternal) {
        const suffix = (provenance.sourceRecordId ?? 'inbound').trim() || 'inbound';
        detail.ExternalID = `${UNTRUSTED_EXTERNAL_DETAIL_EXTERNAL_ID_PREFIX}${suffix}`;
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
