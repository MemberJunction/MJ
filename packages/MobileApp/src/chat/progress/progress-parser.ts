/**
 * @fileoverview Pure parsers for live agent progress / tool-execution status text and
 * plain-text Markdown stripping for conversation previews.
 *
 * Agent progress strings emitted by MJAPI during multi-action or tool runs frequently
 * include lightweight Markdown, e.g.:
 *
 *   Executing **2 actions** in parallel:
 *
 *   1. **Manage My Email Inbox and Drafts**
 *      • **Operation**: `ListMessages`
 *      • **Query**: `is:unread`
 *
 *   2. **List My Connected Chat Channels**
 *      • **Provider**: `teams`
 *
 * Parsing these into structured action items and inline runs ensures raw `**` markers
 * and backticks NEVER appear in the mobile UI.
 */

/** A single inline text run extracted from Markdown-formatted progress copy. */
export type ProgressInlineRun =
    | { readonly Kind: 'text'; readonly Text: string }
    | { readonly Kind: 'bold'; readonly Text: string }
    | { readonly Kind: 'code'; readonly Text: string };

/** One key/value parameter attached to a running agent action. */
export interface ParsedAgentActionParam {
    readonly Key: string;
    readonly Value: string;
}

/** One structured action / tool execution entry inside an agent progress update. */
export interface ParsedAgentAction {
    readonly Index: number;
    readonly Name: string;
    readonly Params: readonly ParsedAgentActionParam[];
}

/** Structured representation of an agent's live progress status. */
export interface ParsedAgentProgress {
    /** Clean, Markdown-free summary headline (e.g. "Executing 2 actions in parallel"). */
    readonly Headline: string;
    /** Inline-formatted runs for the headline or single-line progress message. */
    readonly HeadlineRuns: readonly ProgressInlineRun[];
    /** Structured actions when the progress text describes tool/action calls. */
    readonly Actions: readonly ParsedAgentAction[];
    /** Additional clean detail lines (non-action prose) if present. */
    readonly DetailRuns: ReadonlyArray<readonly ProgressInlineRun[]>;
}

/**
 * Strips inline Markdown syntax (`**bold**`, `*italic*`, `` `code` ``, `[label](url)`,
 * heading hashes, blockquote carets, strikethrough) into clean plain text suitable
 * for single-line previews, headlines, and accessibility labels.
 */
export function StripMarkdownForPreview(input: string | null | undefined): string {
    if (!input) return '';
    return input
        // Remove fenced code block delimiters while keeping inner text compact
        .replace(/```[\w-]*\n?/g, ' ')
        // Links & images: keep readable label
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        // Strip leading heading markers / blockquotes / list bullets on each line
        .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
        .replace(/^[ \t]*>[ \t]?/gm, '')
        // Inline formatting wrappers
        .replace(/(\*\*|__)(.*?)\1/g, '$2')
        .replace(/~~(.*?)~~/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1$2')
        .replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/g, '$1$2')
        // Residual stray formatting markers
        .replace(/\*\*/g, '')
        .replace(/`/g, '')
        // Collapse newlines and whitespace for compact single-line previews
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Splits a single line of lightweight Markdown into plain, bold (`**...**`),
 * and inline-code (`` `...` ``) runs. Any unmatched formatting characters are
 * cleaned so raw `**` or backticks are never rendered literally.
 */
export function ParseInlineMarkdownRuns(input: string): ProgressInlineRun[] {
    if (!input) return [];
    const runs: ProgressInlineRun[] = [];
    const pattern = /\*\*([^*]+)\*\*|`([^`]+)`|__([^_]+)__/g;
    let cursor = 0;
    let match: RegExpExecArray | null = pattern.exec(input);

    while (match !== null) {
        if (match.index > cursor) {
            const plain = cleanStrayMarkers(input.slice(cursor, match.index));
            if (plain) runs.push({ Kind: 'text', Text: plain });
        }
        if (match[1] !== undefined) {
            const bold = cleanStrayMarkers(match[1]);
            if (bold) runs.push({ Kind: 'bold', Text: bold });
        } else if (match[2] !== undefined) {
            const code = match[2].trim();
            if (code) runs.push({ Kind: 'code', Text: code });
        } else if (match[3] !== undefined) {
            const bold = cleanStrayMarkers(match[3]);
            if (bold) runs.push({ Kind: 'bold', Text: bold });
        }
        cursor = match.index + match[0].length;
        match = pattern.exec(input);
    }

    if (cursor < input.length) {
        const tail = cleanStrayMarkers(input.slice(cursor));
        if (tail) runs.push({ Kind: 'text', Text: tail });
    }

    return runs;
}

function cleanStrayMarkers(text: string): string {
    return text.replace(/\*\*/g, '').replace(/`/g, '');
}

const NUMBERED_ACTION_RE = /^\s*(\d+)\.\s+(.+?)\s*$/;
const PARAM_BULLET_RE = /^\s*(?:[•*-])\s+(.+?)\s*$/;
const KEY_VALUE_RE = /^\*{0,2}([^:*`]+?)\*{0,2}\s*:\s*(.+)$/;

/**
 * Parses an agent progress string into a clean headline, structured action items with
 * parameter badges, and any extra formatted detail lines.
 */
export function ParseAgentProgress(raw: string | null | undefined): ParsedAgentProgress {
    const trimmed = (raw ?? '').trim();
    if (!trimmed) {
        return {
            Headline: 'Working…',
            HeadlineRuns: [{ Kind: 'text', Text: 'Working…' }],
            Actions: [],
            DetailRuns: [],
        };
    }

    const lines = trimmed
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);

    const actions: Array<{ Index: number; Name: string; Params: ParsedAgentActionParam[] }> = [];
    const detailLines: string[] = [];
    let rawHeadline: string | null = null;
    let currentAction: { Index: number; Name: string; Params: ParsedAgentActionParam[] } | null = null;

    for (const line of lines) {
        const numberedMatch = NUMBERED_ACTION_RE.exec(line);
        if (numberedMatch) {
            const index = Number.parseInt(numberedMatch[1], 10);
            const rawName = numberedMatch[2];
            // Handle single-line inline params separated by `•` (e.g. `1. **Action** • **Op**: \`List\``)
            const segments = rawName.split(/\s*•\s*/).map((s) => s.trim()).filter(Boolean);
            const name = StripMarkdownForPreview(segments[0] ?? rawName);
            const params: ParsedAgentActionParam[] = [];
            for (const seg of segments.slice(1)) {
                const param = parseParamSegment(seg);
                if (param) params.push(param);
            }
            currentAction = { Index: Number.isFinite(index) ? index : actions.length + 1, Name: name, Params: params };
            actions.push(currentAction);
            continue;
        }

        const bulletMatch = PARAM_BULLET_RE.exec(line);
        if (bulletMatch && currentAction) {
            const body = bulletMatch[1];
            const segments = body.split(/\s*•\s*/).map((s) => s.trim()).filter(Boolean);
            for (const seg of segments) {
                const param = parseParamSegment(seg);
                if (param) {
                    currentAction.Params.push(param);
                } else {
                    const cleaned = StripMarkdownForPreview(seg);
                    if (cleaned) {
                        currentAction.Params.push({ Key: 'Detail', Value: cleaned });
                    }
                }
            }
            continue;
        }

        if (rawHeadline === null && actions.length === 0) {
            // Check if the first line itself packs a colon + inline action/params
            rawHeadline = line;
        } else {
            detailLines.push(line);
        }
    }

    const headlineSource = rawHeadline ?? (actions.length > 0 ? `Executing ${actions.length} ${actions.length === 1 ? 'action' : 'actions'}` : 'Working…');
    const cleanHeadline = StripMarkdownForPreview(headlineSource).replace(/:\s*$/, '') || 'Working…';
    const headlineRuns = ParseInlineMarkdownRuns(headlineSource.replace(/:\s*$/, ''));

    return {
        Headline: cleanHeadline,
        HeadlineRuns: headlineRuns.length > 0 ? headlineRuns : [{ Kind: 'text', Text: cleanHeadline }],
        Actions: actions,
        DetailRuns: detailLines.map((line) => ParseInlineMarkdownRuns(line)).filter((runs) => runs.length > 0),
    };
}

function parseParamSegment(segment: string): ParsedAgentActionParam | null {
    const kv = KEY_VALUE_RE.exec(segment);
    if (!kv) return null;
    const key = StripMarkdownForPreview(kv[1]);
    const value = StripMarkdownForPreview(kv[2]);
    if (!key || !value) return null;
    return { Key: key, Value: value };
}
