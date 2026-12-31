import type { ChatMessage, ChatMessageContentBlock, ChatResult, ChatToolCall } from '@memberjunction/ai';
import {
    ApplyContextBoost, CreateBuiltInRecognizers, DEFAULT_NEGATIVE_CONTEXT_WORDS,
    type PIIUnknownTokenBehavior, type PIIVault, type StructuredScalarContext
} from '@memberjunction/pii-protection';
import type { PIIEgressInterceptor, PIIOutboundResult, PIIProseContextDoc } from './PIIEgressInterceptor.js';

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

/** Unmodified sibling keys take precedence. Match the structured scrubber's _2, _3, ... convention. */
class ObjectKeys {
    private readonly occupied = new Set<string>();
    private readonly suffixes = new Map<string, number>();

    public Reserve(key: string): void {
        this.occupied.add(key);
    }

    public Claim(key: string): string {
        let output = key;
        if (this.occupied.has(output)) {
            let suffix = this.suffixes.get(key) ?? 2; // The unsuffixed name already denotes the first occurrence.
            do { output = `${key}_${suffix++}`; } while (this.occupied.has(output));
            this.suffixes.set(key, suffix);
        }
        this.occupied.add(output);
        return output;
    }
}

/** Half-open UTF-16 offsets in the original text, including the delimiters of string literals. */
interface TextToken {
    start: number;
    end: number;
    value: string;
    kind: 'prose' | 'key' | 'string' | 'number';
    keys?: ObjectKeys;
    field?: string;
}

interface JSONFrame {
    keys?: ObjectKeys;
    parentFieldName?: string;
    field?: string;
    next: 'first' | 'item' | 'colon' | 'value' | 'separator';
}

function openFrame(opening: string, field?: string): JSONFrame {
    return { next: 'first', keys: opening === '{' ? new ObjectKeys() : undefined, parentFieldName: field, field };
}

/** Read a JSON string in runs so the regexp engine never stacks one backtracking frame per character. */
function readString(source: string, start: number): string | undefined {
    const part = /[^"\\\u0000-\u001f]+|\\(?:["\\/bfnrt]|u[\da-fA-F]{4})|"/y;
    part.lastIndex = start + 1; // The caller consumed the opening quote.
    let match: RegExpExecArray | null;
    while ((match = part.exec(source))) {
        if (match[0] === '"') return source.slice(start, part.lastIndex);
    }
    return undefined;
}

/** Advance one JSON grammar token. Array elements inherit the enclosing field's detection hints. */
function acceptToken(stack: JSONFrame[], tokens: TextToken[], raw: string, end: number): boolean {
    const frame = stack.at(-1)!;
    if (raw === '}' || raw === ']') {
        if (frame.next !== 'first' && frame.next !== 'separator') return false;
        if (raw !== (frame.keys ? '}' : ']')) return false;
        stack.pop();
        return true;
    }
    if (frame.next === 'separator') {
        frame.next = 'item';
        return raw === ',';
    }
    if (frame.next === 'colon') {
        frame.next = 'value';
        return raw === ':';
    }
    const start = end - raw.length;
    if (frame.keys && frame.next !== 'value') {
        if (!raw.startsWith('"')) return false;
        frame.field = JSON.parse(raw) as string;
        tokens.push({ start, end, value: frame.field, kind: 'key', keys: frame.keys, field: frame.parentFieldName });
        frame.next = 'colon';
        return true;
    }
    frame.next = 'separator';
    if (raw === '{' || raw === '[') {
        stack.push(openFrame(raw, frame.field));
    } else if (raw.startsWith('"')) {
        tokens.push({ start, end, value: JSON.parse(raw), kind: 'string', field: frame.field });
    } else if (raw === ':' || raw === ',') {
        return false;
    } else if (raw !== 'true' && raw !== 'false' && raw !== 'null') {
        tokens.push({ start, end, value: raw, kind: 'number', field: frame.field });
    }
    return true;
}

/**
 * Scan bare, fenced and inline JSON without parsing objects or numbers. The sticky lexer only
 * advances from the current offset. A failed candidate remains part of the surrounding prose,
 * and searching resumes at the rejected token, never at each nested opening delimiter.
 */
function skipJsonWhitespace(source: string, index: number): number {
    let i = index;
    while (i < source.length) {
        const code = source.charCodeAt(i);
        if (code === 32 || code === 9 || code === 10 || code === 13) i++;
        else break;
    }
    return i;
}

function skipAnyWhitespace(source: string, index: number): number {
    let i = index;
    while (i < source.length && /\s/.test(source[i])) i++;
    return i;
}

function scanText(source: string): TextToken[] {
    const tokens: TextToken[] = [];
    const opening = /[{\[]|(?:^|```(?:json)?)\s*"/gi;
    const lexeme = /"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|[{}[\],:]/y;
    let plainStart = 0; // Include the full prefix before the first JSON document.
    const addProse = (end: number) => {
        if (end > plainStart) tokens.push({ start: plainStart, end, value: source.slice(plainStart, end), kind: 'prose' });
    };
    while (opening.exec(source)) {
        const start = opening.lastIndex - 1; // The final matched character opens the container or string.
        const candidate: TextToken[] = [];
        if (source[start] === '"') {
            // A standalone JSON string needs escaping too. Keep quotes within ordinary prose literal.
            const raw = readString(source, start);
            if (!raw) continue;
            const afterRaw = skipAnyWhitespace(source, start + raw.length);
            if (afterRaw < source.length && !source.startsWith('```', afterRaw)) continue;
            opening.lastIndex = start + raw.length;
            candidate.push({ start, end: opening.lastIndex, value: JSON.parse(raw), kind: 'string' });
        } else {
            const stack = [openFrame(source[start])];
            while (stack.length) {
                const offset = skipJsonWhitespace(source, opening.lastIndex);
                lexeme.lastIndex = offset;
                const head = lexeme.exec(source)?.[0];
                if (!head) break;
                const raw = head === '"' ? readString(source, offset) : head;
                if (!raw || !acceptToken(stack, candidate, raw, offset + raw.length)) break;
                opening.lastIndex = offset + raw.length;
            }
            if (stack.length) continue;
        }
        addProse(start);
        for (const token of candidate) tokens.push(token);
        plainStart = opening.lastIndex;
    }
    addProse(source.length);
    return tokens;
}

/** Copy untouched ranges verbatim, escaping only replacements inside JSON. */
function spliceText(source: string, tokens: TextToken[], replace: (token: TextToken, index: number) => string): string {
    const values = tokens.map(replace);
    tokens.forEach((token, index) => {
        if (token.value === values[index]) token.keys?.Reserve(token.value);
    });
    const parts: string[] = [];
    let cursor = 0; // Copy from the start of the source up to the first replacement.
    tokens.forEach((token, index) => {
        if (token.value === values[index]) return;
        const value = token.keys?.Claim(values[index]) ?? values[index];
        parts.push(source.slice(cursor, token.start), token.kind === 'prose' ? value : JSON.stringify(value));
        cursor = token.end;
    });
    parts.push(source.slice(cursor));
    return parts.join('');
}

function detectionValue(token: TextToken): string | number {
    if (token.kind !== 'number') return token.value;
    const numeric = Number(token.value);
    // Preserve numeric ID handling (including lost leading zeros) and scan larger IDs as exact digits.
    return Number.isSafeInteger(numeric) ? numeric : token.value;
}

type TextContexts = WeakMap<object, readonly StructuredScalarContext[]>;

// Only pass matched labels as hints. Stage 2 can share ContextWords across a batch.
const builtInRecognizers = CreateBuiltInRecognizers();
const contextLabels = builtInRecognizers.flatMap(recognizer => recognizer.PositiveContextWords);
const negativeContextWords = new Set<string>([
    ...DEFAULT_NEGATIVE_CONTEXT_WORDS,
    ...builtInRecognizers.flatMap(recognizer => recognizer.NegativeContextWords ?? [])
].map(word => word.toLowerCase()));

/** Decode escaped sibling values for context only. Padding keeps every token at its original offsets. */
function contextSource(source: string, tokens: TextToken[]): string {
    if (!source.includes('\\u')) return source;
    const parts: string[] = [];
    let cursor = 0;
    for (const token of tokens) {
        if (token.kind !== 'string' || token.value.length === token.end - token.start - 2) continue;
        parts.push(source.slice(cursor, token.start), token.value.padEnd(token.end - token.start));
        cursor = token.end;
    }
    return parts.join('') + source.slice(cursor);
}

/**
 * Build an unsplit view of a mixed prose+JSON message at exact source offsets so prose tokens
 * keep their surrounding labels across brackets/inline JSON while digits, symbols, and negative
 * JSON schema keys (like "version" or "build") cannot suppress or duplicate matches.
 */
function buildProseContextSource(source: string, tokens: readonly TextToken[]): string {
    const parts: string[] = [];
    let cursor = 0;
    for (const token of tokens) {
        parts.push(source.slice(cursor, token.start));
        if (token.kind === 'prose') {
            parts.push(source.slice(token.start, token.end));
        } else if (token.kind === 'number') {
            parts.push(' '.repeat(token.end - token.start));
        } else {
            const rawLen = token.end - token.start;
            const cleaned = token.value
                .replace(/[^A-Za-z]/g, ' ')
                .replace(/[A-Za-z]+/g, word => negativeContextWords.has(word.toLowerCase()) ? ' '.repeat(word.length) : word);
            const innerLen = Math.max(0, rawLen - 2);
            const masked = rawLen >= 2
                ? ' ' + cleaned.slice(0, innerLen).padEnd(innerLen, ' ') + ' '
                : ' '.repeat(rawLen);
            parts.push(masked);
        }
        cursor = token.end;
    }
    parts.push(source.slice(cursor));
    return parts.join('');
}

/** Keep each occurrence independent, including repeated values with different surrounding labels. */
function prepareText(source: string, contexts: TextContexts, proseDocs: PIIProseContextDoc[]) {
    const tokens = scanText(source);
    const proseTokenIndices: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
        if (tokens[i].kind === 'prose') proseTokenIndices.push(i);
    }
    const isMixed = tokens.length > 1 && proseTokenIndices.length > 0;
    let proseDoc: PIIProseContextDoc | undefined;
    let proseSlotByTokenIndex: Map<number, number> | undefined;
    if (isMixed) {
        proseDoc = {
            Source: source,
            ContextText: buildProseContextSource(source, tokens),
            ProseTokens: proseTokenIndices.map(i => ({ Start: tokens[i].start, End: tokens[i].end, Value: tokens[i].value })),
            ScrubbedProseValues: proseTokenIndices.map(i => tokens[i].value)
        };
        proseDocs.push(proseDoc);
        proseSlotByTokenIndex = new Map<number, number>(proseTokenIndices.map((tokenIdx, slot) => [tokenIdx, slot]));
    }
    const data: (string | number | null)[] = tokens.map(token => (isMixed && token.kind === 'prose') ? null : detectionValue(token));
    const context = contextSource(source, tokens);
    contexts.set(data, tokens.map(token => ({
        FieldName: token.field ?? '',
        IsKey: token.kind === 'key',
        // Use the engine's bounded phrase and plural matching. Only the labels matter here.
        ContextWords: token.kind === 'prose' ? [] :
            ApplyContextBoost(context, token.start, token.end, 0, contextLabels, [], 1, 0).MatchedPositiveWords
    })));
    const render = (clean: typeof data) => spliceText(source, tokens, (token, index) => {
        const proseSlot = proseSlotByTokenIndex?.get(index);
        if (proseSlot !== undefined && proseDoc) return proseDoc.ScrubbedProseValues[proseSlot];
        return typeof clean[index] === 'string' ? clean[index] : token.value;
    });
    return { data, render };
}

function extract(message: ChatMessage, contexts: TextContexts, proseDocs: PIIProseContextDoc[]) {
    const texts = typeof message.content === 'string' ? [prepareText(message.content, contexts, proseDocs)]
        : message.content.filter(isText).map(block => prepareText(block.content, contexts, proseDocs));
    const data = {
        Texts: texts.map(text => text.data),
        Arguments: message.toolCalls?.map(call => call.arguments) ?? [],
        Reasoning: message.reasoning?.map(block => block.text ?? '') ?? []
    };
    const render = (clean: typeof data) => {
        let cursor = 0;
        const next = () => texts[cursor].render(clean.Texts[cursor++]);
        const copy = { ...message };
        copy.content = typeof message.content === 'string' ? next()
            : message.content.map(block => isText(block) ? { ...block, content: next() } : block);
        if (message.toolCalls) {
            copy.toolCalls = message.toolCalls.map((call, i) => ({ ...call, arguments: clean.Arguments[i] }));
        }
        // A signed thinking block cannot be edited and replayed with its old signature.
        if (clean.Reasoning.some((text, i) => text !== data.Reasoning[i])) delete copy.reasoning;
        return copy;
    };
    return { data, render };
}

/** Batch only text and arguments. Do not transform opaque provider signatures or media bytes. */
export async function ScrubOutboundChatMessages(messages: ChatMessage[], interceptor: PIIEgressInterceptor): Promise<PIIOutboundResult> {
    // A bypass must not run the detector, even when called directly through the package export.
    if (interceptor.SkipOutboundScrubbing) return { Messages: messages, Blocked: false, FindingsCount: 0, EntityCounts: {} };
    const contexts: TextContexts = new WeakMap();
    const proseDocs: PIIProseContextDoc[] = [];
    const prepared = messages.map(message => extract(message, contexts, proseDocs));
    const batch = await interceptor.ScrubStructured(prepared.map(message => message.data), false, contexts, proseDocs);
    const blocked = interceptor.BlockOnDetect && batch.RedactionCount > 0;
    const cleaned = blocked ? [] : prepared.map((message, index) => message.render(batch.ScrubbedData[index]));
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
    const contexts: TextContexts = new WeakMap();
    const proseDocs: PIIProseContextDoc[] = [];
    const prepared = prepareText(text, contexts, proseDocs);
    const safe = text ? prepared.render((await interceptor.ScrubStructured(prepared.data, true, contexts, proseDocs)).ScrubbedData) : '';
    audits.set(result, { Messages: messages, Result: safe });
}

type Restore = (text: string) => string;
type ToolValue = ChatToolCall['arguments'][string];

function restoreText(text: string, restore: Restore): string {
    if (!text.includes('[[PII:') && !text.includes('\\u')) return text;
    return spliceText(text, scanText(text), token => restore(token.value));
}

function restoreToolValue(value: ToolValue, restore: Restore): ToolValue {
    if (typeof value === 'string') return restoreText(value, restore);
    if (Array.isArray(value)) return value.map(item => restoreToolValue(item, restore));
    if (value && typeof value === 'object') return restoreArguments(value as ChatToolCall['arguments'], restore);
    return value;
}

/** Native tool arguments are already parsed. Object.fromEntries keeps __proto__ an own data property. */
function restoreArguments(args: ChatToolCall['arguments'], restore: Restore): ChatToolCall['arguments'] {
    const keys = new ObjectKeys();
    const entries = Object.entries<ToolValue>(args).map(([key, value]) => {
        const name = restore(key);
        if (name === key) keys.Reserve(key);
        return { key, name, value };
    });
    return Object.fromEntries(entries.map(({ key, name, value }) =>
        [key === name ? key : keys.Claim(name), restoreToolValue(value, restore)]));
}

/** Restore tokens before the runner validates or parses the response. Tool authorization is per call. */
export function RehydrateCompletion(result: ChatResult, vault: PIIVault, restoreTools: boolean | ((name: string) => boolean),
    behavior?: PIIUnknownTokenBehavior): void {
    const shouldRestore = typeof restoreTools === 'function' ? restoreTools : () => restoreTools;
    const restore = (value: string) => vault.Rehydrate(value, { UnknownTokenBehavior: behavior }).Text;
    for (const { message } of result.data?.choices ?? []) {
        if (message.content) message.content = restoreText(message.content, restore);
        if (message.toolCalls) {
            message.toolCalls = message.toolCalls.map(call => shouldRestore(call.name)
                ? { ...call, arguments: restoreArguments(call.arguments, restore) } : call);
        }
    }
}
