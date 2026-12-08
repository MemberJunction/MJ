import {
    ConversationEngine,
    GetBuiltInConversationDetailSourceTypeMeta,
    IsProactiveConversationDetailSource,
    MJConversationDetailEntity,
} from '@memberjunction/core-entities';

/**
 * Filter modes for turns inside a primary thread (Master Plan §6.5).
 * - `'all'`: show every turn in the conversation
 * - `'chats'`: show only direct interactive chat turns (`SourceTypeID == null`)
 * - `'proactive'`: show only proactive / externally routed turns (`SourceTypeID != null`)
 */
export type ThreadSourceFilterMode = 'all' | 'chats' | 'proactive';

/** Display metadata rendered as a subtle provenance pill on routed/proactive turns. */
export interface MessageSourceBadge {
    readonly SourceTypeID: string;
    readonly Name: string;
    readonly IconClass: string;
    readonly ContextDetail: string | null;
}

/**
 * Filters a list of conversation messages according to the selected {@link ThreadSourceFilterMode}.
 */
export function FilterMessagesBySourceMode(
    messages: readonly MJConversationDetailEntity[],
    mode: ThreadSourceFilterMode
): MJConversationDetailEntity[] {
    if (mode === 'chats') {
        return messages.filter((m) => !IsProactiveConversationDetailSource(m.SourceTypeID));
    }
    if (mode === 'proactive') {
        return messages.filter((m) => IsProactiveConversationDetailSource(m.SourceTypeID));
    }
    return [...messages];
}

/**
 * Returns true when at least one message in the list has a non-null `SourceTypeID`.
 */
export function HasProactiveMessages(messages: readonly MJConversationDetailEntity[]): boolean {
    return messages.some((m) => IsProactiveConversationDetailSource(m.SourceTypeID));
}

/**
 * Returns true when at least one message in the list is a direct interactive chat turn (`SourceTypeID == null`).
 */
export function HasInteractiveChatMessages(messages: readonly MJConversationDetailEntity[]): boolean {
    return messages.some((m) => !IsProactiveConversationDetailSource(m.SourceTypeID));
}

/**
 * Returns true when the message list contains BOTH direct interactive chat turns and proactive/routed turns.
 */
export function HasMixedMessageSources(messages: readonly MJConversationDetailEntity[]): boolean {
    return HasProactiveMessages(messages) && HasInteractiveChatMessages(messages);
}

/**
 * Extracts a concise, linear-time context hint from a routed turn's message text
 * (e.g. a wake reason, workstream label, or email sender) without regex backtracking.
 */
export function ExtractSourceContextHint(messageText: string | null | undefined): string | null {
    if (!messageText) {
        return null;
    }
    const trimmed = messageText.trim();
    if (!trimmed) {
        return null;
    }
    const firstLineEnd = trimmed.indexOf('\n');
    const firstLine = (firstLineEnd >= 0 ? trimmed.slice(0, firstLineEnd) : trimmed).trim();

    if (firstLine.startsWith('[AgentWake:')) {
        const closeBracket = firstLine.indexOf(']');
        if (closeBracket > '[AgentWake:'.length) {
            const workstream = firstLine.slice('[AgentWake:'.length, closeBracket).trim();
            if (workstream) {
                return workstream.slice(0, 60);
            }
        }
    }
    if (firstLine.startsWith('Scheduled wake:')) {
        const reason = firstLine.slice('Scheduled wake:'.length).trim();
        if (reason) {
            return reason.length > 60 ? `${reason.slice(0, 57)}…` : reason;
        }
    }
    if (firstLine.startsWith('From:')) {
        const sender = firstLine.slice('From:'.length).trim();
        if (sender) {
            return sender.length > 60 ? `${sender.slice(0, 57)}…` : sender;
        }
    }
    return null;
}

/**
 * Resolves the provenance pill for a `MJConversationDetailEntity` turn.
 * Returns `null` for direct interactive chat turns (`SourceTypeID == null`).
 */
export function ResolveMessageSourceBadge(
    message: Pick<MJConversationDetailEntity, 'SourceTypeID' | 'Message'> & { SourceType?: string | null }
): MessageSourceBadge | null {
    const sourceTypeId = message.SourceTypeID?.trim();
    if (!sourceTypeId) {
        return null;
    }
    const cached = ConversationEngine.Instance.SourceTypeByID(sourceTypeId);
    const builtIn = GetBuiltInConversationDetailSourceTypeMeta(sourceTypeId);
    const name = cached?.Name?.trim() || message.SourceType?.trim() || builtIn?.Name || 'Proactive';
    const iconClass = cached?.IconClass?.trim() || builtIn?.IconClass || 'fa-solid fa-bolt';
    return {
        SourceTypeID: sourceTypeId,
        Name: name,
        IconClass: iconClass,
        ContextDetail: ExtractSourceContextHint(message.Message),
    };
}
