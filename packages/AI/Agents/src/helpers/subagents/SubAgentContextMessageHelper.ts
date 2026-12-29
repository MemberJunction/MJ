/**
 * @fileoverview Sub-agent message preparation helpers for {@link AgentSubAgentExecutionHelper}:
 * message cloning, tool-turn window self-consistency repair, and recipient-scoped
 * `SubAgentContextPaths` context message stamping and deduplication.
 *
 * Extracted from {@link AgentSubAgentExecutionHelper} to keep it within the 1000-line file limit
 * while isolating message-level rules in one focused module.
 *
 * @module @memberjunction/ai-agents
 */

import type { AgentChatMessage, AgentChatMessageMetadata } from '@memberjunction/ai-core-plus';
import type { ChatMessage } from '@memberjunction/ai';
import { UUIDsEqual } from '@memberjunction/global';
import _ from 'lodash';
import { SUB_AGENT_CONTEXT_PREFIX } from '../../constants';

/**
 * Checks whether a message carries the generated `SubAgentContextPaths` prefix on a
 * non-persisted `user` or `system` message, excluding typed agent lifecycle messages
 * (such as `sub-agent-consult` and `sub-agent-result`).
 */
function isSubAgentContextMessageContent(message: ChatMessage): boolean {
    if (message.role !== 'user' && message.role !== 'system') {
        return false;
    }
    const meta = (message as AgentChatMessage).metadata;
    if (meta?.conversationDetailId || meta?.userId) {
        return false;
    }
    if (meta?.messageType && meta.messageType !== 'system' && meta.messageType !== 'user') {
        return false;
    }
    return typeof message.content === 'string' && message.content.startsWith(SUB_AGENT_CONTEXT_PREFIX);
}

/**
 * Clones an outgoing `contextMessage` via `cloneMessage` and ensures generated
 * `SubAgentContextPaths` messages carry `metadata.subAgentId` identifying their recipient,
 * without mutating the caller's object or altering custom non-prefix context messages.
 */
export function PrepareContextMessageForSubAgent(
    contextMessage: ChatMessage,
    subAgentId: string,
    cloneMessage: (msg: ChatMessage) => ChatMessage
): ChatMessage {
    const cloned = cloneMessage(contextMessage) as AgentChatMessage;
    if (subAgentId && isSubAgentContextMessageContent(cloned) && !UUIDsEqual(cloned.metadata?.subAgentId, subAgentId)) {
        cloned.metadata = {
            ...cloned.metadata,
            subAgentId,
        };
    }
    return cloned;
}

/**
 * Identifies a prior context message in `params.conversationMessages` that is superseded by
 * `incomingContextMessage` for `targetSubAgentId`:
 * - a prior generated `SubAgentContextPaths` message explicitly addressed to the same
 *   recipient (`metadata.subAgentId` matches `targetSubAgentId` via `UUIDsEqual`), or
 * - a non-persisted, non-lifecycle message with identical `role` and `content`.
 *
 * Inherited `SubAgentContextPaths` messages addressed to a different sub-agent (e.g. a
 * `Root -> A -> B` chain with distinct paths) and unstamped messages with different content
 * are preserved.
 */
export function IsPriorSubAgentContextMessage(
    message: ChatMessage,
    incomingContextMessage: ChatMessage,
    targetSubAgentId: string
): boolean {
    if (message.role !== 'user' && message.role !== 'system') {
        return false;
    }
    const meta = (message as AgentChatMessage).metadata;
    // Never strip persisted human conversation messages or typed agent lifecycle messages
    // (such as `sub-agent-consult` / `sub-agent-result`, which also carry `metadata.subAgentId`).
    if (meta?.conversationDetailId || meta?.userId) {
        return false;
    }
    if (meta?.messageType && meta.messageType !== 'system' && meta.messageType !== 'user') {
        return false;
    }
    if (
        isSubAgentContextMessageContent(message) &&
        meta?.subAgentId &&
        UUIDsEqual(meta.subAgentId, targetSubAgentId)
    ) {
        return true;
    }
    return message.role === incomingContextMessage.role && _.isEqual(message.content, incomingContextMessage.content);
}

/**
 * Repairs a sliced conversation window so tool calls and tool results remain paired:
 * orphan tool results without a matching assistant `toolCalls` entry are dropped, and
 * assistant messages whose tool calls are not all answered in the window are demoted to
 * plain assistant text messages.
 */
export function MakeSubAgentToolTurnsSelfConsistent(window: ChatMessage[]): ChatMessage[] {
    const declared = new Set<string>();
    const resolved = new Set<string>();
    for (const message of window) {
        const typed = message as AgentChatMessage;
        if (typed.role === 'assistant') {
            for (const call of typed.toolCalls ?? []) {
                if (call.id) declared.add(call.id);
            }
        }
        if (typed.role === 'tool' && Array.isArray(typed.content)) {
            for (const block of typed.content) {
                if (block.type === 'tool_result' && block.toolCallId) resolved.add(block.toolCallId);
            }
        }
    }
    const kept: ChatMessage[] = [];
    for (const message of window) {
        const typed = message as AgentChatMessage;
        if (typed.role === 'tool') {
            const blocks = Array.isArray(typed.content) ? typed.content : [];
            const pairable = blocks.some(
                (b) => b.type === 'tool_result' && b.toolCallId && declared.has(b.toolCallId)
            );
            if (!pairable) continue;
        }
        if (typed.role === 'assistant' && typed.toolCalls?.length) {
            const answered = typed.toolCalls.every((call) => call.id && resolved.has(call.id));
            if (!answered) {
                const { toolCalls: _dropped, reasoning: _reasoning, ...rest } = typed;
                kept.push({
                    ...rest,
                    content: typed.content || '[tool call omitted for context management]',
                } as ChatMessage);
                continue;
            }
        }
        kept.push(message);
    }
    return kept;
}

/**
 * Shallow-clones a conversation message and isolates its `metadata` (including `artifactIds`)
 * so sub-agent execution cannot mutate the parent run's message array entries.
 */
export function CloneSubAgentMessage(msg: ChatMessage): ChatMessage {
    const agentMsg = msg as AgentChatMessage;
    if (!agentMsg.metadata) {
        return { ...msg };
    }
    const meta = agentMsg.metadata;
    const clonedMeta: AgentChatMessageMetadata = {
        ...meta,
        ...(meta.artifactIds ? { artifactIds: [...meta.artifactIds] } : {}),
    };
    return {
        ...agentMsg,
        metadata: clonedMeta,
    };
}
