/**
 * @fileoverview Unified, UI-agnostic parser for MemberJunction in-app link tokens.
 *
 * ONE source of truth for every surface that stores or renders inline chips — Chat
 * (`ng-conversations`), multi-line / rich-text form fields, Tasks, Comments, MobileApp,
 * server-side search indexing and notifications. Recognizes exactly the canonical syntaxes
 * Chat already persists (zero competing formats):
 *
 * - JSON mention tokens: `@{"_mode":"mention","type":"record","entityName":"Accounts","name":"Acme","ID":"…"}`,
 *   `@{"_mode":"mention","type":"app","app":"Inbox","nav":"Inbox","params":{…},"label":"…"}`
 *   (plus the relaxed unquoted-key app form agents emit), and agent / user / entity / query /
 *   skill mentions `@{"type":"agent","id":"…","name":"Sage"}`.
 * - Wiki tokens: `[[Entity|RecordID|Label]]`, `[[Entity|RecordID]]`, `[[app:App|Nav|params|Label]]`.
 *
 * Tokens inside fenced code blocks / inline code spans are left as literal text. Acceptance
 * rules mirror `ConversationUtility.ParseSpecialContent` (strict JSON first; relaxed keys for
 * app tokens only; `_mode` must be absent or `"mention"`), so a token renders as a chip here
 * if and only if it renders as a chip in Chat.
 *
 * ### Offsets
 * Every offset is a UTF-16 code-unit index (the native JS string index), so it can be used
 * directly with `String.prototype.slice`, `HTMLTextAreaElement.selectionStart`, DOM `Range`
 * offsets and React Native `TextInput` selections. Each token reports:
 * - `SourceStart` / `SourceEnd` — `[start, end)` in the raw stored text.
 * - `RenderedStart` / `RenderedEnd` — `[start, end)` in {@link InAppLinkParseResult.RenderedText},
 *   the plain text a user sees when every token is replaced by its chip text.
 *
 * Edit helpers treat tokens as atomic and never split a UTF-16 surrogate pair.
 *
 * @module @memberjunction/global
 */

import { FindMarkdownCodeRanges, IsIndexInCodeRange, ScanWikiCitationTokens, type TextRange } from './MarkdownCodeAndWikiTokens';
import {
    BuildBraceScanIndex,
    FindMatchingClosingBrace,
    NormalizeAppNavPayload,
    QuoteUnquotedJsonObjectKeys,
    ScanWikiAppNavTokens,
} from './AppNavTokens';
import { IsSafeInAppLinkIdentifier } from './LinkSafety';
import { BuildRecordIdFromKeyMap, ExtractRecordLinkKeys } from './RecordLinkTokens';

// ─────────────────────────────────────────────────────────────────────────────
// Public types
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Category of an in-app link token. `mention` covers any other typed JSON mention
 * (e.g. `skill`) — its raw type is on {@link InAppLinkToken.MentionType}.
 */
export type InAppLinkTokenKind = 'record' | 'app' | 'agent' | 'user' | 'entity' | 'query' | 'mention';

/** Token syntax that produced an {@link InAppLinkToken}. */
export type InAppLinkTokenSyntax = 'json' | 'wiki';

/** A single parsed in-app link token with exact source + rendered offsets. */
export interface InAppLinkToken {
    /** Token category. */
    Kind: InAppLinkTokenKind;
    /** `json` for `@{...}` tokens, `wiki` for `[[...]]` tokens. */
    Syntax: InAppLinkTokenSyntax;
    /** Raw `type` discriminator (`record`, `app`, `agent`, `skill`, …). */
    MentionType: string;
    /** Entity name (Kind `record`). */
    EntityName?: string;
    /** Compact record ID: bare value for a single key, `K1=V1;K2=V2` for composite keys (Kind `record`). */
    RecordID?: string;
    /** Primary-key field map (Kind `record`). */
    Keys?: Record<string, string | number>;
    /** Target application name, path slug, or UUID (Kind `app`). */
    AppNameOrID?: string;
    /** Navigation item inside the target application (Kind `app`). */
    NavItemName?: string;
    /** Sanitized query parameters (Kind `app`). */
    QueryParams?: Record<string, string>;
    /** Mentioned object ID (agent / user / entity / query / other mentions). */
    MentionID?: string;
    /** Optional agent configuration preset ID. */
    ConfigurationID?: string;
    /** Optional agent configuration preset name. */
    ConfigurationName?: string;
    /** Chip label without any `@` / `#` prefix. */
    DisplayLabel: string;
    /** True when the token supplied its own label (vs. a fallback such as the entity name). */
    HasExplicitLabel: boolean;
    /** Exact text this token occupies in {@link InAppLinkParseResult.RenderedText} (e.g. `@Sage`, `#Accounts`, `Acme`). */
    RenderedText: string;
    /** Exact raw token substring from the source text. */
    RawToken: string;
    /** Inclusive start offset in the source text. */
    SourceStart: number;
    /** Exclusive end offset in the source text. */
    SourceEnd: number;
    /** Inclusive start offset in the rendered text. */
    RenderedStart: number;
    /** Exclusive end offset in the rendered text. */
    RenderedEnd: number;
}

/** Result of {@link ParseInAppLinkTokens}. */
export interface InAppLinkParseResult {
    /** The exact input text. */
    SourceText: string;
    /** Input text with every token replaced by its {@link InAppLinkToken.RenderedText}. */
    RenderedText: string;
    /** Non-overlapping tokens in ascending source order. */
    Tokens: readonly InAppLinkToken[];
}

/** Options for {@link ParseInAppLinkTokens}. */
export interface InAppLinkParseOptions {
    /** Restrict results to these kinds (others stay as literal text). Default: all kinds. */
    Kinds?: readonly InAppLinkTokenKind[];
    /** When true, tokens inside markdown code blocks / spans are also parsed. Default: false. */
    IncludeCodeRanges?: boolean;
}

/** Plain-text segment produced by {@link SplitInAppLinkSegments}. */
export interface InAppLinkTextSegment {
    Kind: 'text';
    Text: string;
    SourceStart: number;
    SourceEnd: number;
}

/** Token segment produced by {@link SplitInAppLinkSegments}. */
export interface InAppLinkTokenSegment {
    Kind: 'token';
    Token: InAppLinkToken;
}

/** Ordered text / token segment for renderers. */
export type InAppLinkSegment = InAppLinkTextSegment | InAppLinkTokenSegment;

/** Which side of an atomic token (or surrogate pair) an offset snaps to when it lands inside one. */
export type InAppLinkAffinity = 'before' | 'after';

/** Result of a pure edit helper: the new source text and the caret position (source offset). */
export interface InAppLinkEditResult {
    Text: string;
    Cursor: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// Safety
// ─────────────────────────────────────────────────────────────────────────────

// Scheme / identifier safety lives in ./LinkSafety (shared with the App Navigation validator).

// ─────────────────────────────────────────────────────────────────────────────
// Parsing
// ─────────────────────────────────────────────────────────────────────────────

/** Token data before rendered offsets are assigned. */
type TokenDraft = Omit<InAppLinkToken, 'RenderedStart' | 'RenderedEnd'>;

/** A recognized `@{...}` / `[[...]]` span; `Token` is null for non-link structured tokens (forms, attachments) that still occupy their range. */
interface Candidate {
    Start: number;
    End: number;
    /** Which scanner produced it — drives Chat's cross-syntax precedence in {@link resolveOverlaps}. */
    Source: 'json' | 'wiki-app' | 'wiki-record';
    Token: TokenDraft | null;
}

const MENTION_PREFIX_HASH: ReadonlySet<string> = new Set(['entity', 'query']);
const DIRECT_MENTION_KINDS: ReadonlySet<string> = new Set(['agent', 'user', 'entity', 'query']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Parses an `@{...}` token exactly like Chat's `ConversationUtility.parseToken`: the text between
 * `@{` and the final `}` is used as-is when it already starts with `{` (the double-braced
 * `@{{...}}` form), otherwise re-wrapped in braces; strict JSON first, then relaxed keys.
 */
function parseJsonBody(raw: string): { Value: Record<string, unknown>; Relaxed: boolean } | null {
    const inner = raw.slice(2, -1);
    const body = inner.trim().startsWith('{') ? inner : `{${inner}}`;
    try {
        const parsed: unknown = JSON.parse(body);
        return isPlainObject(parsed) ? { Value: parsed, Relaxed: false } : null;
    } catch {
        try {
            const parsed: unknown = JSON.parse(QuoteUnquotedJsonObjectKeys(body));
            return isPlainObject(parsed) ? { Value: parsed, Relaxed: true } : null;
        } catch {
            return null;
        }
    }
}

function base(raw: string, start: number, end: number, kind: InAppLinkTokenKind, syntax: InAppLinkTokenSyntax, mentionType: string): Pick<TokenDraft, 'Kind' | 'Syntax' | 'MentionType' | 'RawToken' | 'SourceStart' | 'SourceEnd'> {
    return { Kind: kind, Syntax: syntax, MentionType: mentionType, RawToken: raw, SourceStart: start, SourceEnd: end };
}

function buildJsonRecordToken(obj: Record<string, unknown>, raw: string, start: number, end: number): TokenDraft | null {
    const entityName = nonEmptyString(obj['entityName'])?.trim();
    if (!entityName || !IsSafeInAppLinkIdentifier(entityName)) {
        return null;
    }
    const keys = ExtractRecordLinkKeys(obj);
    const explicit = typeof obj['name'] === 'string' ? obj['name'].trim() : '';
    const label = explicit || entityName || 'record';
    return {
        ...base(raw, start, end, 'record', 'json', 'record'),
        EntityName: entityName,
        RecordID: BuildRecordIdFromKeyMap(keys),
        Keys: Object.keys(keys).length > 0 ? keys : undefined,
        DisplayLabel: label,
        HasExplicitLabel: explicit.length > 0,
        RenderedText: label,
    };
}

function buildJsonAppToken(obj: Record<string, unknown>, raw: string, start: number, end: number): TokenDraft | null {
    const payload = NormalizeAppNavPayload(obj);
    if (!payload) {
        return null;
    }
    const explicit = obj['label'] ?? obj['name'] ?? obj['Label'];
    return {
        ...base(raw, start, end, 'app', 'json', 'app'),
        AppNameOrID: payload.AppNameOrID,
        NavItemName: payload.NavItemName,
        QueryParams: payload.QueryParams,
        DisplayLabel: payload.Label,
        HasExplicitLabel: typeof explicit === 'string' && explicit.trim().length > 0,
        RenderedText: payload.Label,
    };
}

function buildJsonMentionToken(obj: Record<string, unknown>, raw: string, start: number, end: number): TokenDraft | null {
    const type = nonEmptyString(obj['type']);
    const id = nonEmptyString(obj['id']);
    const name = nonEmptyString(obj['name']);
    if (!type || !id || !name) {
        return null;
    }
    const kind: InAppLinkTokenKind = DIRECT_MENTION_KINDS.has(type) ? (type as InAppLinkTokenKind) : 'mention';
    const prefix = MENTION_PREFIX_HASH.has(type) ? '#' : '@';
    return {
        ...base(raw, start, end, kind, 'json', type),
        MentionID: id,
        ConfigurationID: nonEmptyString(obj['configurationId']) ?? nonEmptyString(obj['configId']),
        ConfigurationName: nonEmptyString(obj['configurationName']) ?? nonEmptyString(obj['config']),
        DisplayLabel: name,
        HasExplicitLabel: true,
        RenderedText: `${prefix}${name}`,
    };
}

/** Chat's `isFormResponseContent`: a non-empty `action` and a `fields` array. */
function isValidFormBlocker(obj: Record<string, unknown>): boolean {
    return nonEmptyString(obj['action']) !== undefined && Array.isArray(obj['fields']);
}

/** Chat's `isAttachmentContent`: non-empty `id`, `type` and `mimeType`. */
function isValidAttachmentBlocker(obj: Record<string, unknown>): boolean {
    return [obj['id'], obj['type'], obj['mimeType']].every(v => typeof v === 'string' && v.length > 0);
}

/**
 * Classifies one `@{...}` body. Returns a link token, `'blocker'` for a structurally valid
 * non-link token (form / attachment — occupies its range but is not a chip), or `null` for
 * anything Chat's `ConversationUtility.parseToken` rejects (unknown `_mode`, malformed form /
 * attachment) — those leave their contents scannable, exactly as in Chat.
 */
function classifyJsonToken(raw: string, start: number, end: number): TokenDraft | 'blocker' | null {
    const parsed = parseJsonBody(raw);
    if (!parsed) {
        return null;
    }
    const obj = parsed.Value;
    const mode = obj['_mode'];
    if (mode !== undefined && typeof mode !== 'string') {
        return null;
    }
    if (mode !== undefined && mode !== 'mention') {
        if (parsed.Relaxed) {
            return null;
        }
        const valid = (mode === 'form' && isValidFormBlocker(obj)) || (mode === 'attachment' && isValidAttachmentBlocker(obj));
        return valid ? 'blocker' : null;
    }
    if (obj['type'] === 'app') {
        return buildJsonAppToken(obj, raw, start, end);
    }
    if (parsed.Relaxed) {
        return null; // relaxed unquoted keys are accepted for app tokens only (Chat parity)
    }
    return obj['type'] === 'record'
        ? buildJsonRecordToken(obj, raw, start, end)
        : buildJsonMentionToken(obj, raw, start, end);
}

/** Collects `@{...}` candidates using the same balanced-brace scanner Chat uses. */
function collectJsonCandidates(text: string, includeCode: boolean, out: Candidate[]): void {
    if (!text.includes('@{')) {
        return;
    }
    const scanIndex = BuildBraceScanIndex(text, !includeCode);
    let index = 0;
    while (index < text.length) {
        const at = text.indexOf('@{', index);
        if (at === -1) {
            break;
        }
        const close = FindMatchingClosingBrace(text, at + 1, scanIndex);
        if (close === -1) {
            index = at + 2;
            continue;
        }
        const raw = text.slice(at, close + 1);
        const result = classifyJsonToken(raw, at, close + 1);
        if (result) {
            out.push({ Start: at, End: close + 1, Source: 'json', Token: result === 'blocker' ? null : result });
        }
        index = close + 1;
    }
}

/** Collects `[[app:...]]` and `[[Entity|ID|Label]]` candidates. */
function collectWikiCandidates(text: string, codeRanges: readonly TextRange[], out: Candidate[]): void {
    if (!text.includes('[[')) {
        return;
    }
    for (const m of ScanWikiAppNavTokens(text, codeRanges)) {
        const p = m.Payload;
        out.push({
            Start: m.StartIndex,
            End: m.EndIndex,
            Source: 'wiki-app',
            Token: {
                ...base(m.RawToken, m.StartIndex, m.EndIndex, 'app', 'wiki', 'app'),
                AppNameOrID: p.AppNameOrID,
                NavItemName: p.NavItemName,
                QueryParams: p.QueryParams,
                DisplayLabel: p.Label,
                HasExplicitLabel: p.Label !== (p.NavItemName ?? p.AppNameOrID),
                RenderedText: p.Label,
            },
        });
    }
    for (const m of ScanWikiCitationTokens(text, codeRanges)) {
        out.push({
            Start: m.StartIndex,
            End: m.EndIndex,
            Source: 'wiki-record',
            Token: {
                ...base(m.RawToken, m.StartIndex, m.EndIndex, 'record', 'wiki', 'record'),
                EntityName: m.EntityName,
                RecordID: m.RecordID,
                Keys: m.Keys,
                DisplayLabel: m.DisplayName,
                HasExplicitLabel: m.HasExplicitDisplayName,
                RenderedText: m.DisplayName,
            },
        });
    }
}

/**
 * Drops each `items` entry that `conflicts` with a `blockers` span. Both lists come from a single
 * left-to-right scanner, so they are sorted and internally non-overlapping — an advancing cursor
 * keeps this O(N + M), exactly like Chat's `ParseMessageCitations`.
 */
function dropConflicting(items: readonly Candidate[], blockers: readonly Candidate[], conflicts: (blocker: Candidate, item: Candidate) => boolean): Candidate[] {
    const kept: Candidate[] = [];
    let cursor = 0;
    for (const item of items) {
        while (cursor < blockers.length && blockers[cursor].End <= item.Start) {
            cursor++;
        }
        const blocker = blockers[cursor];
        if (!(blocker && conflicts(blocker, item))) {
            kept.push(item);
        }
    }
    return kept;
}

/**
 * Resolves overlapping candidates with Chat's exact precedence (`ParseMessageCitations`):
 * 1. an `@{...}` span fully inside a `[[app:...]]` token is dropped (it is part of the label);
 * 2. a `[[Entity|ID]]` record token overlapping any remaining `@{...}` span (chip or form /
 *    attachment blocker) is dropped — structured tokens beat wiki record citations;
 *    `@{...}` spans that start inside markdown code never block a citation (Chat skips them first);
 * 3. among what remains, the outer / earlier span wins.
 */
function resolveOverlaps(input: Candidate[], codeRanges: readonly TextRange[]): Candidate[] {
    const bySource = (source: Candidate['Source']): Candidate[] => input.filter(c => c.Source === source);
    const wikiApps = bySource('wiki-app');
    const json = dropConflicting(bySource('json'), wikiApps, (app, j) => j.Start >= app.Start && j.End <= app.End);
    const recordBlockers = json.filter(j => !IsIndexInCodeRange(j.Start, codeRanges));
    const records = dropConflicting(bySource('wiki-record'), recordBlockers, (j, r) => j.Start < r.End && r.Start < j.End);
    const candidates = [...wikiApps, ...json, ...records];
    candidates.sort((a, b) => a.Start - b.Start || b.End - a.End);
    const kept: Candidate[] = [];
    let lastEnd = -1;
    for (const c of candidates) {
        if (c.Start < lastEnd) {
            continue;
        }
        lastEnd = c.End;
        kept.push(c);
    }
    return kept;
}

/** Assigns rendered offsets and builds the rendered text in a single pass. */
function assignRenderedOffsets(text: string, drafts: readonly TokenDraft[]): InAppLinkParseResult {
    const parts: string[] = [];
    const tokens: InAppLinkToken[] = [];
    let cursor = 0;
    let rendered = 0;
    for (const d of drafts) {
        const gap = text.slice(cursor, d.SourceStart);
        parts.push(gap, d.RenderedText);
        rendered += gap.length;
        tokens.push({ ...d, RenderedStart: rendered, RenderedEnd: rendered + d.RenderedText.length });
        rendered += d.RenderedText.length;
        cursor = d.SourceEnd;
    }
    parts.push(text.slice(cursor));
    return { SourceText: text, RenderedText: parts.join(''), Tokens: tokens };
}

/**
 * Parses every in-app link token in `text` with exact source and rendered offsets.
 *
 * @example
 * ```ts
 * const r = ParseInAppLinkTokens('See [[Accounts|42|Acme]] now');
 * r.RenderedText;              // 'See Acme now'
 * r.Tokens[0].SourceStart;     // 4
 * r.Tokens[0].RenderedEnd;     // 8
 * ```
 */
export function ParseInAppLinkTokens(text: string | null | undefined, options?: InAppLinkParseOptions): InAppLinkParseResult {
    const source = text ?? '';
    if (!source || (!source.includes('@{') && !source.includes('[['))) {
        return { SourceText: source, RenderedText: source, Tokens: [] };
    }
    const codeRanges = options?.IncludeCodeRanges ? [] : FindMarkdownCodeRanges(source);
    const candidates: Candidate[] = [];
    collectJsonCandidates(source, Boolean(options?.IncludeCodeRanges), candidates);
    collectWikiCandidates(source, codeRanges, candidates);

    // JSON openers inside code were already skipped by the brace scanner (exactly like Chat's
    // ParseSpecialContent); Chat additionally drops app chips that start in code — BEFORE they can
    // occupy a range (ParseMessageCitations), so filter them ahead of overlap resolution.
    const live = candidates.filter(c => !(c.Token?.Kind === 'app' && c.Source === 'json' && IsIndexInCodeRange(c.Start, codeRanges)));
    const kinds = options?.Kinds ? new Set<InAppLinkTokenKind>(options.Kinds) : null;
    const drafts: TokenDraft[] = [];
    for (const c of resolveOverlaps(live, codeRanges)) {
        if (!c.Token) {
            continue;
        }
        if (kinds && !kinds.has(c.Token.Kind)) {
            continue;
        }
        drafts.push(c.Token);
    }
    return assignRenderedOffsets(source, drafts);
}

/** Quick check: true when `text` contains at least one in-app link token (of the given kinds). */
export function HasInAppLinkTokens(text: string | null | undefined, options?: InAppLinkParseOptions): boolean {
    if (!text || (!text.includes('@{') && !text.includes('[['))) {
        return false;
    }
    return ParseInAppLinkTokens(text, options).Tokens.length > 0;
}

/** Splits a parse result into ordered text / token segments for renderers. Empty text runs are omitted. */
export function SplitInAppLinkSegments(result: InAppLinkParseResult): InAppLinkSegment[] {
    const segments: InAppLinkSegment[] = [];
    let cursor = 0;
    const text = result.SourceText;
    for (const token of result.Tokens) {
        if (token.SourceStart > cursor) {
            segments.push({ Kind: 'text', Text: text.slice(cursor, token.SourceStart), SourceStart: cursor, SourceEnd: token.SourceStart });
        }
        segments.push({ Kind: 'token', Token: token });
        cursor = token.SourceEnd;
    }
    if (cursor < text.length) {
        segments.push({ Kind: 'text', Text: text.slice(cursor), SourceStart: cursor, SourceEnd: text.length });
    }
    return segments;
}

// ─────────────────────────────────────────────────────────────────────────────
// Offset mapping
// ─────────────────────────────────────────────────────────────────────────────

function clamp(value: number, max: number): number {
    if (!Number.isFinite(value) || value < 0) {
        return 0;
    }
    return value > max ? max : Math.floor(value);
}

function isHighSurrogate(code: number): boolean {
    return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
    return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * Moves `offset` off the middle of a UTF-16 surrogate pair (e.g. inside an emoji) toward
 * `affinity`. Offsets are clamped to `[0, text.length]`.
 */
export function SnapToCodePointBoundary(text: string, offset: number, affinity: InAppLinkAffinity = 'after'): number {
    const o = clamp(offset, text.length);
    if (o > 0 && o < text.length && isHighSurrogate(text.charCodeAt(o - 1)) && isLowSurrogate(text.charCodeAt(o))) {
        return affinity === 'before' ? o - 1 : o + 1;
    }
    return o;
}

type Span = { Start: number; End: number };

/** Binary search: index of the last token whose `start` is `<= offset`, or -1. */
function lastTokenStartingAtOrBefore(tokens: readonly InAppLinkToken[], offset: number, span: (t: InAppLinkToken) => Span): number {
    let lo = 0;
    let hi = tokens.length - 1;
    let found = -1;
    while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        if (span(tokens[mid]).Start <= offset) {
            found = mid;
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    return found;
}

const sourceSpan = (t: InAppLinkToken): Span => ({ Start: t.SourceStart, End: t.SourceEnd });
const renderedSpan = (t: InAppLinkToken): Span => ({ Start: t.RenderedStart, End: t.RenderedEnd });

/** Returns the token strictly containing `sourceOffset` (`SourceStart < offset < SourceEnd`), or null. */
export function FindTokenAtSourceOffset(result: InAppLinkParseResult, sourceOffset: number): InAppLinkToken | null {
    const i = lastTokenStartingAtOrBefore(result.Tokens, sourceOffset, sourceSpan);
    const t = i >= 0 ? result.Tokens[i] : null;
    return t && sourceOffset > t.SourceStart && sourceOffset < t.SourceEnd ? t : null;
}

/** Returns the token whose chip text strictly contains `renderedOffset`, or null. */
export function FindTokenAtRenderedOffset(result: InAppLinkParseResult, renderedOffset: number): InAppLinkToken | null {
    const i = lastTokenStartingAtOrBefore(result.Tokens, renderedOffset, renderedSpan);
    const t = i >= 0 ? result.Tokens[i] : null;
    return t && renderedOffset > t.RenderedStart && renderedOffset < t.RenderedEnd ? t : null;
}

/** Shared mapper between the two coordinate spaces. */
function mapOffset(
    result: InAppLinkParseResult,
    offset: number,
    affinity: InAppLinkAffinity,
    from: (t: InAppLinkToken) => Span,
    to: (t: InAppLinkToken) => Span,
    fromLength: number
): number {
    const o = clamp(offset, fromLength);
    const i = lastTokenStartingAtOrBefore(result.Tokens, o, from);
    if (i < 0) {
        return o; // before the first token the two spaces are identical
    }
    const t = result.Tokens[i];
    const f = from(t);
    const g = to(t);
    if (o === f.Start) {
        return g.Start;
    }
    if (o < f.End) {
        return affinity === 'before' ? g.Start : g.End; // inside an atomic token
    }
    return g.End + (o - f.End);
}

/**
 * Converts a source (stored-text) offset to the matching rendered-text offset. Offsets that
 * land inside a token snap to the chip's start (`before`) or end (`after`).
 */
export function SourceToRenderedOffset(result: InAppLinkParseResult, sourceOffset: number, affinity: InAppLinkAffinity = 'after'): number {
    return mapOffset(result, sourceOffset, affinity, sourceSpan, renderedSpan, result.SourceText.length);
}

/**
 * Converts a rendered-text offset (e.g. a caret in a plain-text view) to the matching source
 * offset. Offsets inside a chip's text snap to the token's start (`before`) or end (`after`).
 */
export function RenderedToSourceOffset(result: InAppLinkParseResult, renderedOffset: number, affinity: InAppLinkAffinity = 'after'): number {
    return mapOffset(result, renderedOffset, affinity, renderedSpan, sourceSpan, result.RenderedText.length);
}

// ─────────────────────────────────────────────────────────────────────────────
// Pure edit helpers (tokens are atomic)
// ─────────────────────────────────────────────────────────────────────────────

/** Snaps a source offset out of any token and off any surrogate pair. */
export function SnapSourceOffset(text: string, offset: number, affinity: InAppLinkAffinity = 'after'): number {
    const o = clamp(offset, text.length);
    const token = FindTokenAtSourceOffset(ParseInAppLinkTokens(text), o);
    if (token) {
        return affinity === 'before' ? token.SourceStart : token.SourceEnd;
    }
    return SnapToCodePointBoundary(text, o, affinity);
}

/**
 * Inserts `insertion` (plain text or a serialized token) at `sourceOffset`, snapped outside
 * any existing token. The caret lands immediately after the inserted text.
 */
export function InsertAtSourceOffset(text: string, sourceOffset: number, insertion: string, affinity: InAppLinkAffinity = 'after'): InAppLinkEditResult {
    const at = SnapSourceOffset(text, sourceOffset, affinity);
    return { Text: text.slice(0, at) + insertion + text.slice(at), Cursor: at + insertion.length };
}

/**
 * Replaces the source range `[start, end)` with `replacement`. The range is widened to fully
 * cover any token it partially overlaps (tokens are never split) and off surrogate pairs.
 */
export function ReplaceSourceRange(text: string, start: number, end: number, replacement: string): InAppLinkEditResult {
    let s = clamp(Math.min(start, end), text.length);
    let e = clamp(Math.max(start, end), text.length);
    if (s === e) {
        return InsertAtSourceOffset(text, s, replacement); // collapsed caret: insert, never widen over a chip / emoji
    }
    const parsed = ParseInAppLinkTokens(text);
    const startToken = FindTokenAtSourceOffset(parsed, s);
    const endToken = FindTokenAtSourceOffset(parsed, e);
    s = startToken ? startToken.SourceStart : SnapToCodePointBoundary(text, s, 'before');
    e = endToken ? endToken.SourceEnd : SnapToCodePointBoundary(text, e, 'after');
    return { Text: text.slice(0, s) + replacement + text.slice(e), Cursor: s + replacement.length };
}

/**
 * Replaces a range expressed in rendered-text coordinates (e.g. a selection in a plain
 * `TextInput` showing {@link InAppLinkParseResult.RenderedText}). Partially selected chips are
 * removed whole.
 */
export function ReplaceRenderedRange(text: string, renderedStart: number, renderedEnd: number, replacement: string): InAppLinkEditResult {
    const parsed = ParseInAppLinkTokens(text);
    const max = parsed.RenderedText.length;
    const rs = clamp(Math.min(renderedStart, renderedEnd), max);
    const re = clamp(Math.max(renderedStart, renderedEnd), max);
    if (rs === re) {
        return InsertAtSourceOffset(text, RenderedToSourceOffset(parsed, rs, 'after'), replacement);
    }
    const s = RenderedToSourceOffset(parsed, rs, 'before');
    const e = RenderedToSourceOffset(parsed, re, 'after');
    return ReplaceSourceRange(text, s, e, replacement);
}

/**
 * Removes `token` from `text`. Uses the token's offsets when they still match its raw text,
 * otherwise falls back to the first occurrence of the raw token. Returns the text unchanged
 * (caret at the end) when the token is no longer present.
 */
export function RemoveInAppLinkToken(text: string, token: Pick<InAppLinkToken, 'RawToken' | 'SourceStart' | 'SourceEnd'>): InAppLinkEditResult {
    let start = token.SourceStart;
    if (text.slice(token.SourceStart, token.SourceEnd) !== token.RawToken) {
        start = text.indexOf(token.RawToken);
        if (start === -1) {
            return { Text: text, Cursor: text.length };
        }
    }
    return { Text: text.slice(0, start) + text.slice(start + token.RawToken.length), Cursor: start };
}

/**
 * Backspace semantics: removes the whole token that ends at (or contains) the caret, otherwise
 * the previous code point (an entire emoji surrogate pair, never half of one).
 */
export function DeleteBackwardAtSourceOffset(text: string, sourceOffset: number): InAppLinkEditResult {
    // A caret inside a surrogate pair sits "after" that code point, so Backspace removes it whole.
    const o = SnapToCodePointBoundary(text, clamp(sourceOffset, text.length), 'after');
    if (o === 0) {
        return { Text: text, Cursor: 0 };
    }
    const parsed = ParseInAppLinkTokens(text);
    const token = FindTokenAtSourceOffset(parsed, o) ?? parsed.Tokens.find(t => t.SourceEnd === o) ?? null;
    if (token) {
        return RemoveInAppLinkToken(text, token);
    }
    const start = SnapToCodePointBoundary(text, o - 1, 'before');
    return { Text: text.slice(0, start) + text.slice(o), Cursor: start };
}

/**
 * Forward-delete semantics: removes the whole token that starts at (or contains) the caret,
 * otherwise the next code point.
 */
export function DeleteForwardAtSourceOffset(text: string, sourceOffset: number): InAppLinkEditResult {
    // A caret inside a surrogate pair sits "before" that code point, so Delete removes it whole.
    const o = SnapToCodePointBoundary(text, clamp(sourceOffset, text.length), 'before');
    if (o >= text.length) {
        return { Text: text, Cursor: text.length };
    }
    const parsed = ParseInAppLinkTokens(text);
    const token = FindTokenAtSourceOffset(parsed, o) ?? parsed.Tokens.find(t => t.SourceStart === o) ?? null;
    if (token) {
        return RemoveInAppLinkToken(text, token);
    }
    const end = SnapToCodePointBoundary(text, o + 1, 'after');
    return { Text: text.slice(0, o) + text.slice(end), Cursor: o };
}

/**
 * Converts `text` to plain readable text (every token replaced by its chip text) — equivalent
 * to {@link InAppLinkParseResult.RenderedText}.
 */
export function InAppLinkTokensToPlainText(text: string | null | undefined, options?: InAppLinkParseOptions): string {
    return ParseInAppLinkTokens(text, options).RenderedText;
}
