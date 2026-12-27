import { NormalizeUUID } from '@memberjunction/global';

/**
 * Target entity kind for an `@mention` inside a unified comment thread.
 */
export type CommentMentionEntityType = 'user' | 'agent';

/**
 * Execution mode requested when invoking an `@Agent` from a comment composer.
 */
export type CommentAgentMode = 'suggest' | 'edit' | 'comment';

/**
 * Structured representation of a mentionable user (`MJ: Users`) or AI agent (`MJ: AI Agents`).
 */
export interface CommentMentionItem {
    Type: CommentMentionEntityType;
    ID: string;
    Name: string;
    Subtitle?: string | null;
    AvatarUrl?: string | null;
}

/**
 * Discriminated union segment emitted by {@link ParseCommentMentionTokens}.
 */
export type CommentMessageSegment =
    | { Kind: 'text'; Text: string }
    | { Kind: 'mention'; Mention: CommentMentionItem };

/**
 * Payload emitted when a user submits a comment or reply from `<mj-comment-composer>`.
 */
export interface CommentComposerSubmitEvent {
    WireText: string;
    PlainText: string;
    UserMentions: CommentMentionItem[];
    AgentMentions: CommentMentionItem[];
    AgentMode: CommentAgentMode;
}

interface RawWireMentionPayload {
    type?: unknown;
    id?: unknown;
    name?: unknown;
}

/**
 * Finds the index of the closing `}` matching an opening `{` at `openBraceIndex`,
 * respecting JSON string literals (`"..."`) and backslash escapes (`\"`, `\\`, etc.).
 * Returns `-1` if no balanced closing brace is found.
 */
function findMatchingClosingBrace(text: string, openBraceIndex: number): number {
    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = openBraceIndex; i < text.length; i++) {
        const ch = text[i];

        if (inString) {
            if (escaped) {
                escaped = false;
            } else if (ch === '\\') {
                escaped = true;
            } else if (ch === '"') {
                inString = false;
            }
            continue;
        }

        if (ch === '"') {
            inString = true;
            continue;
        }
        if (ch === '{') {
            depth++;
        } else if (ch === '}') {
            depth--;
            if (depth === 0) {
                return i;
            }
        }
    }

    return -1;
}

function parseWireMentionJson(jsonText: string): CommentMentionItem | null {
    try {
        const parsed = JSON.parse(jsonText) as RawWireMentionPayload;
        if (!parsed || typeof parsed !== 'object') {
            return null;
        }
        const rawType = typeof parsed.type === 'string' ? parsed.type.trim().toLowerCase() : '';
        if (rawType !== 'user' && rawType !== 'agent') {
            return null;
        }
        const id = typeof parsed.id === 'string' ? parsed.id.trim() : '';
        const name = typeof parsed.name === 'string' ? parsed.name.trim() : '';
        if (!name) {
            return null;
        }
        return {
            Type: rawType,
            ID: id,
            Name: name
        };
    } catch {
        return null;
    }
}

/**
 * String-aware brace-matching parser that splits a comment message into ordered
 * plain-text and structured `@{"type":"user"|"agent","id":"...","name":"..."}` mention segments.
 *
 * Properly handles escaped quotes (`\"`), backslashes (`\\`), and literal `{`/`}`
 * characters embedded inside user or agent display names. Malformed `@{...` sequences
 * fall back safely to plain text.
 */
export function ParseCommentMentionTokens(text: string | null | undefined): CommentMessageSegment[] {
    const input = text ?? '';
    if (!input) {
        return [];
    }

    const segments: CommentMessageSegment[] = [];
    let bufferStart = 0;
    let cursor = 0;

    while (cursor < input.length) {
        const triggerIdx = input.indexOf('@{', cursor);
        if (triggerIdx === -1) {
            break;
        }

        const closeIdx = findMatchingClosingBrace(input, triggerIdx + 1);
        if (closeIdx === -1) {
            cursor = triggerIdx + 2;
            continue;
        }

        const jsonSlice = input.slice(triggerIdx + 1, closeIdx + 1);
        const mention = parseWireMentionJson(jsonSlice);
        if (!mention) {
            cursor = triggerIdx + 2;
            continue;
        }

        if (triggerIdx > bufferStart) {
            segments.push({
                Kind: 'text',
                Text: input.slice(bufferStart, triggerIdx)
            });
        }
        segments.push({
            Kind: 'mention',
            Mention: mention
        });

        bufferStart = closeIdx + 1;
        cursor = closeIdx + 1;
    }

    if (bufferStart < input.length) {
        segments.push({
            Kind: 'text',
            Text: input.slice(bufferStart)
        });
    }

    return segments;
}

/**
 * Formats a {@link CommentMentionItem} into its canonical JSON wire token:
 * `@{"type":"user"|"agent","id":"<uuid>","name":"<displayName>"}`.
 */
export function FormatCommentMentionWireToken(mention: CommentMentionItem): string {
    return `@{"type":${JSON.stringify(mention.Type)},"id":${JSON.stringify(mention.ID)},"name":${JSON.stringify(mention.Name)}}`;
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function replacePlainMentionsInText(
    text: string,
    sortedMentions: ReadonlyArray<CommentMentionItem>
): string {
    let result = text;
    for (const mention of sortedMentions) {
        const trimmedName = mention.Name.trim();
        if (!trimmedName) {
            continue;
        }
        const pattern = new RegExp(`@${escapeRegExp(trimmedName)}(?=$|[\\s.,!?;:)])`, 'gi');
        const wireToken = FormatCommentMentionWireToken(mention);
        result = result.replace(pattern, () => wireToken);
    }
    return result;
}

/**
 * Converts human-readable `@Name` mentions in a composer draft into canonical wire tokens
 * while preserving any existing wire tokens already present in the text.
 */
export function SerializeCommentMentionsToWire(
    draftText: string,
    selectedMentions: ReadonlyArray<CommentMentionItem>
): string {
    if (!draftText || !draftText.includes('@') || selectedMentions.length === 0) {
        return draftText;
    }

    // Deduplicate by lowercase name (preferring earlier/explicit entries) and sort longest first
    // so "@Alice Smith" matches before "@Alice".
    const byName = new Map<string, CommentMentionItem>();
    for (const item of selectedMentions) {
        const key = item.Name.trim().toLowerCase();
        if (key && !byName.has(key)) {
            byName.set(key, item);
        }
    }
    const sorted = Array.from(byName.values()).sort((a, b) => b.Name.length - a.Name.length);
    if (sorted.length === 0) {
        return draftText;
    }

    const segments = ParseCommentMentionTokens(draftText);
    return segments
        .map((seg) => {
            if (seg.Kind === 'mention') {
                return FormatCommentMentionWireToken(seg.Mention);
            }
            return replacePlainMentionsInText(seg.Text, sorted);
        })
        .join('');
}

/**
 * Extracts deduplicated `@User` and `@Agent` mentions separately from a wire-encoded message.
 */
export function ExtractCommentMentionsByType(wireText: string | null | undefined): {
    UserMentions: CommentMentionItem[];
    AgentMentions: CommentMentionItem[];
} {
    const userMentions: CommentMentionItem[] = [];
    const agentMentions: CommentMentionItem[] = [];
    const seen = new Set<string>();

    for (const seg of ParseCommentMentionTokens(wireText)) {
        if (seg.Kind !== 'mention') {
            continue;
        }
        const m = seg.Mention;
        const identity = m.ID ? NormalizeUUID(m.ID) : m.Name.trim().toLowerCase();
        const dedupeKey = `${m.Type}:${identity}`;
        if (seen.has(dedupeKey)) {
            continue;
        }
        seen.add(dedupeKey);
        if (m.Type === 'agent') {
            agentMentions.push(m);
        } else {
            userMentions.push(m);
        }
    }

    return {
        UserMentions: userMentions,
        AgentMentions: agentMentions
    };
}

/**
 * Converts a wire-encoded comment message into clean human-readable plain text
 * with `@Name` mentions in place of JSON wire tokens.
 */
export function FormatCommentMentionsPlainText(wireText: string | null | undefined): string {
    if (!wireText) {
        return '';
    }
    return ParseCommentMentionTokens(wireText)
        .map((seg) => (seg.Kind === 'mention' ? `@${seg.Mention.Name}` : seg.Text))
        .join('');
}
