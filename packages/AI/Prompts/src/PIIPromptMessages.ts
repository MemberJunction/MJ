import type { ChatMessage, ChatMessageContentBlock, ChatResult, ChatToolCall } from '@memberjunction/ai';
import type { PIIUnknownTokenBehavior, PIIVault } from '@memberjunction/pii-protection';
import type { PIIEgressInterceptor, PIIOutboundResult } from './PIIEgressInterceptor.js';

interface PIIAuditPayload {
    Messages: string;
    Result: string;
}

// Keep immutable wire snapshots separate from the live, rehydrated ChatResult and its provider metadata.
const audits = new WeakMap<ChatResult, PIIAuditPayload>();

export function GetPIIAudit(result?: ChatResult): PIIAuditPayload | undefined {
    return result && audits.get(result);
}

function isText(block: ChatMessageContentBlock): boolean {
    return block.type === 'text' || block.type === 'tool_result';
}

type JSONValue = string | number | boolean | null | JSONValue[] | { [key: string]: JSONValue };

/** Decode complete JSON containers so escaped strings and numeric identifiers are scanned as values. */
function decode(text: string): JSONValue {
    if (/^\s*[{[]/.test(text)) {
        try { return JSON.parse(text) as JSONValue; } catch { /* Ordinary text or a partial JSON document. */ }
    }
    return text;
}

function encode(value: JSONValue, original: JSONValue, text: string): string {
    if (typeof value === 'string') return value;
    const encoded = JSON.stringify(value);
    return encoded === JSON.stringify(original) ? text : encoded;
}

function extract(message: ChatMessage) {
    return {
        Texts: typeof message.content === 'string' ? [decode(message.content)]
            : message.content.filter(isText).map(block => decode(block.content)),
        Arguments: message.toolCalls?.map(call => call.arguments) ?? [],
        Reasoning: message.reasoning?.map(block => block.text ?? '') ?? []
    };
}

/** Batch only text and arguments. Do not transform opaque provider signatures or media bytes. */
export async function ScrubOutboundChatMessages(messages: ChatMessage[], interceptor: PIIEgressInterceptor): Promise<PIIOutboundResult> {
    const original = messages.map(extract);
    const batch = await interceptor.ScrubStructured(original);
    const blocked = interceptor.BlockOnDetect && batch.RedactionCount > 0;
    const cleaned = blocked ? [] : messages.map((message, index) => {
        const clean = batch.ScrubbedData[index];
        let cursor = 0;
        const next = (text: string) => encode(clean.Texts[cursor], original[index].Texts[cursor++], text);
        const copy = { ...message };
        copy.content = typeof message.content === 'string' ? next(message.content)
            : message.content.map(block => isText(block) ? { ...block, content: next(block.content) } : block);
        if (message.toolCalls) {
            copy.toolCalls = message.toolCalls.map((call, i) => ({ ...call, arguments: clean.Arguments[i] }));
        }
        // A signed thinking block cannot be edited and replayed with its old signature.
        if (clean.Reasoning.some((text, i) => text !== original[index].Reasoning[i])) delete copy.reasoning;
        return copy;
    });
    return { Messages: cleaned, Blocked: blocked, FindingsCount: batch.RedactionCount, EntityCounts: batch.EntityCounts };
}

/** Snapshot before handing the array to the driver, which can append a response or mutate a turn. */
export function SerializePIIAuditMessages(messages: ChatMessage[]): string {
    return JSON.stringify(messages.map(({ role, content, toolCalls }) => ({
        role, content: typeof content === 'string' ? content : content.filter(isText).map(block =>
            ({ type: block.type, content: block.content })),
        toolCalls: toolCalls?.map(call => ({ arguments: call.arguments }))
    })));
}

export async function CapturePIIAudit(result: ChatResult, messages: string, interceptor: PIIEgressInterceptor): Promise<void> {
    const text = result.data?.choices?.[0]?.message?.content ?? '';
    // The model may generate fresh identifiers. Scan those too, without adding them to the caller vault.
    const original = decode(text);
    const safe = text ? (await interceptor.ScrubStructured(original, true)).ScrubbedData : '';
    audits.set(result, { Messages: messages, Result: encode(safe, original, text) });
}

function restoreJSON<T>(json: string, restore: (text: string) => string): T {
    return JSON.parse(json, (_key: string, value: JSONValue) => typeof value === 'string' ? restore(value) : value) as T;
}

/** Restore string values before the runner validates or parses the response. JSON escaping is owned by JSON.stringify. */
export function RehydrateCompletion(result: ChatResult, vault: PIIVault, restoreTools: boolean,
    behavior?: PIIUnknownTokenBehavior): void {
    const restore = (value: string) => vault.Rehydrate(value, { UnknownTokenBehavior: behavior }).Text;
    for (const { message } of result.data?.choices ?? []) {
        if (message.content?.includes('[[PII:')) {
            const text = message.content;
            try {
                message.content = JSON.stringify(restoreJSON<JSONValue>(text, restore));
            } catch {
                message.content = restore(text);
            }
        }
        if (restoreTools && message.toolCalls) {
            message.toolCalls = message.toolCalls.map(call => ({
                ...call, arguments: restoreJSON<ChatToolCall['arguments']>(JSON.stringify(call.arguments), restore)
            }));
        }
    }
}
