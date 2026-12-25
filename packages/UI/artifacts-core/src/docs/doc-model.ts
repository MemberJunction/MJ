/**
 * Pure L0 MJ Docs model, `:::mj-block` directive parser, hierarchical heading outline extractor,
 * document stats calculator, and Markdown-to-HTML bridge backed by `@memberjunction/markdown-core`.
 */

import { MarkdownEngine } from '@memberjunction/markdown-core';
import {
    NormalizeArtifactEmbedSlotRequest,
    type ArtifactEmbedSlotRequest,
} from '../embed/embed-slot-contract.js';

export interface ArtifactDocOutlineItem {
    ID: string;
    Slug: string;
    Level: 1 | 2 | 3 | 4 | 5 | 6;
    Text: string;
    LineNumber: number;
}

export type ArtifactDocSegment =
    | {
        Kind: 'markdown';
        SegmentID: string;
        Markdown: string;
        StartLine: number;
        EndLine: number;
    }
    | {
        Kind: 'mj-block';
        SegmentID: string;
        Block: ArtifactEmbedSlotRequest;
        RawDirective: string;
        StartLine: number;
        EndLine: number;
    };

export interface ArtifactDocStats {
    WordCount: number;
    ReadingTimeMinutes: number;
    HeadingCount: number;
    LiveBlockCount: number;
    CharacterCount: number;
}

export interface ArtifactDocModel {
    Title: string;
    Markdown: string;
    Segments: ArtifactDocSegment[];
    Outline: ArtifactDocOutlineItem[];
    Stats: ArtifactDocStats;
}

const DIRECTIVE_OPEN_RE = /^:::\s*mj-block(?:\s+(\{.*\}))?\s*$/;
const DIRECTIVE_CLOSE_RE = /^:::\s*$/;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*$/;
const OPEN_FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const WORDS_PER_MINUTE_READING_RATE = 220; // Standard adult prose reading rate for reading-time estimate

const sharedMarkdownEngine = new MarkdownEngine();

function matchFenceLine(
    line: string,
    activeFence: { Char: string; Length: number } | null,
): { Kind: 'open'; Fence: { Char: string; Length: number } } | { Kind: 'close' } | null {
    if (activeFence) {
        const closeRe = new RegExp(`^ {0,3}${activeFence.Char}{${activeFence.Length},}[ \\t]*$`);
        return closeRe.test(line) ? { Kind: 'close' } : null;
    }
    const m = OPEN_FENCE_RE.exec(line);
    if (!m) {
        return null;
    }
    const marker = m[1];
    const info = m[2];
    // CommonMark §4.5: backtick fence info strings cannot contain backtick characters
    if (marker[0] === '`' && info.includes('`')) {
        return null;
    }
    return { Kind: 'open', Fence: { Char: marker[0], Length: marker.length } };
}

/** Convert heading text into a stable, URL-safe slug matching GFM anchor conventions. */
export function SlugifyDocHeading(text: string): string {
    return text
        .toLowerCase()
        .replace(/[`*_~[\]()]/g, '')
        .replace(/[^a-z0-9\s-]/g, '')
        .trim()
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-') || 'section';
}

/**
 * Parse an MJ Docs markdown document into alternating `'markdown'` prose segments and
 * structured `'mj-block'` live/frozen embed directives (`:::mj-block ... :::`).
 */
export function ParseDocumentDirectives(markdown: string): ArtifactDocSegment[] {
    const normalized = (markdown ?? '').replace(/\r\n/g, '\n');
    const lines = normalized.split('\n');
    const segments: ArtifactDocSegment[] = [];

    let buffer: string[] = [];
    let bufferStartLine = 1;
    let activeFence: { Char: string; Length: number } | null = null;
    let segmentIndex = 0;

    const flushMarkdown = (endLine: number): void => {
        const joined = buffer.join('\n');
        if (joined.trim().length > 0) {
            segments.push({
                Kind: 'markdown',
                SegmentID: `seg-md-${++segmentIndex}`,
                Markdown: joined,
                StartLine: bufferStartLine,
                EndLine: endLine,
            });
        }
        buffer = [];
    };

    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const lineNo = i + 1;
        const trimmed = line.trim();

        const fenceAction = matchFenceLine(line, activeFence);
        if (fenceAction) {
            activeFence = fenceAction.Kind === 'open' ? fenceAction.Fence : null;
            if (buffer.length === 0) bufferStartLine = lineNo;
            buffer.push(line);
            continue;
        }

        if (activeFence !== null) {
            if (buffer.length === 0) bufferStartLine = lineNo;
            buffer.push(line);
            continue;
        }

        const openMatch = DIRECTIVE_OPEN_RE.exec(trimmed);
        if (openMatch) {
            const inlineJson = openMatch[1];
            let closeIdx = -1;
            const bodyLines: string[] = [];
            for (let j = i + 1; j < lines.length; j += 1) {
                if (DIRECTIVE_CLOSE_RE.test(lines[j].trim())) {
                    closeIdx = j;
                    break;
                }
                bodyLines.push(lines[j]);
            }

            if (closeIdx !== -1) {
                flushMarkdown(lineNo - 1);
                const payloadText = (inlineJson ?? bodyLines.join('\n')).trim();
                const parsed = tryParseJsonRecord(payloadText);
                const blockIndex = ++segmentIndex;
                const block = NormalizeArtifactEmbedSlotRequest(
                    parsed ?? { Kind: 'EntityView', Title: 'Embedded Block' },
                    `block-${blockIndex}`,
                );
                segments.push({
                    Kind: 'mj-block',
                    SegmentID: `seg-block-${blockIndex}`,
                    Block: block,
                    RawDirective: lines.slice(i, closeIdx + 1).join('\n'),
                    StartLine: lineNo,
                    EndLine: closeIdx + 1,
                });
                i = closeIdx;
                bufferStartLine = closeIdx + 2;
                continue;
            }
        }

        if (buffer.length === 0) {
            bufferStartLine = lineNo;
        }
        buffer.push(line);
    }

    flushMarkdown(lines.length);
    return segments;
}

/** Allocate a collision-free heading slug and record it in `usedSlugs`. */
export function AllocateUniqueHeadingSlug(text: string, usedSlugs: Set<string>): string {
    const baseSlug = SlugifyDocHeading(text);
    if (!usedSlugs.has(baseSlug)) {
        usedSlugs.add(baseSlug);
        return baseSlug;
    }
    let suffix = 1;
    let candidate = `${baseSlug}-${suffix}`;
    while (usedSlugs.has(candidate)) {
        suffix += 1;
        candidate = `${baseSlug}-${suffix}`;
    }
    usedSlugs.add(candidate);
    return candidate;
}

/** Extract a deduplicated hierarchical heading outline from an MJ Docs markdown string. */
export function ExtractDocumentOutline(markdown: string): ArtifactDocOutlineItem[] {
    const segments = ParseDocumentDirectives(markdown);
    const items: ArtifactDocOutlineItem[] = [];
    const usedSlugs = new Set<string>();

    for (const seg of segments) {
        if (seg.Kind !== 'markdown') {
            continue;
        }
        const lines = seg.Markdown.split('\n');
        let activeFence: { Char: string; Length: number } | null = null;
        for (let i = 0; i < lines.length; i += 1) {
            const rawLine = lines[i];
            const fenceAction = matchFenceLine(rawLine, activeFence);
            if (fenceAction) {
                activeFence = fenceAction.Kind === 'open' ? fenceAction.Fence : null;
                continue;
            }
            if (activeFence !== null) {
                continue;
            }
            if (/^(?: {4}|\t)/.test(rawLine)) {
                continue;
            }
            const trimmed = rawLine.trim();
            const m = HEADING_RE.exec(trimmed);
            if (!m) {
                continue;
            }
            const level = Math.min(6, Math.max(1, m[1].length)) as 1 | 2 | 3 | 4 | 5 | 6;
            const text = m[2].replace(/\s+#*$/, '').trim();
            const slug = AllocateUniqueHeadingSlug(text, usedSlugs);
            items.push({
                ID: `heading-${items.length + 1}`,
                Slug: slug,
                Level: level,
                Text: text,
                LineNumber: seg.StartLine + i,
            });
        }
    }

    return items;
}

/** Compute word count, reading time, heading count, and live block count for an MJ Doc. */
export function ComputeDocumentStats(markdown: string, segments?: readonly ArtifactDocSegment[], outline?: readonly ArtifactDocOutlineItem[]): ArtifactDocStats {
    const resolvedSegments = segments ?? ParseDocumentDirectives(markdown);
    const resolvedOutline = outline ?? ExtractDocumentOutline(markdown);
    let words = 0;
    let liveBlocks = 0;
    for (const seg of resolvedSegments) {
        if (seg.Kind === 'mj-block') {
            liveBlocks += 1;
            continue;
        }
        const stripped = seg.Markdown
            .replace(/```[\s\S]*?```/g, ' ')
            .replace(/[#*_~`>|[\]()]/g, ' ')
            .trim();
        if (stripped.length > 0) {
            words += stripped.split(/\s+/).length;
        }
    }
    return {
        WordCount: words,
        ReadingTimeMinutes: Math.max(1, Math.ceil(words / WORDS_PER_MINUTE_READING_RATE)),
        HeadingCount: resolvedOutline.length,
        LiveBlockCount: liveBlocks,
        CharacterCount: (markdown ?? '').length,
    };
}

/** Parse a complete {@link ArtifactDocModel} from Markdown content and optional fallback title. */
export function ParseArtifactDoc(markdown: string, fallbackTitle = 'Untitled Document'): ArtifactDocModel {
    const normalized = markdown ?? '';
    const segments = ParseDocumentDirectives(normalized);
    const outline = ExtractDocumentOutline(normalized);
    const stats = ComputeDocumentStats(normalized, segments, outline);
    const firstH1 = outline.find((h) => h.Level === 1);
    return {
        Title: firstH1?.Text || fallbackTitle,
        Markdown: normalized,
        Segments: segments,
        Outline: outline,
        Stats: stats,
    };
}

/**
 * Render Markdown prose into HTML using `@memberjunction/markdown-core`.
 * Callers in DOM environments MUST pass the result through `SanitizeHtmlForSandboxedFrame`
 * (or DOMPurify) before assigning to `innerHTML`.
 */
export function RenderMarkdownProseToHtml(markdown: string): string {
    return sharedMarkdownEngine.ParseToHtml(markdown ?? '', {
        enableHeadingIds: true,
        enableAlerts: true,
        enableCollapsibleHeadings: false,
        enableHtml: true,
        enableSmartypants: false,
        enableSvgRenderer: false,
        enableMath: false,
    });
}

function tryParseJsonRecord(raw: string): Record<string, unknown> | null {
    if (!raw) {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
        }
        return null;
    } catch {
        return null;
    }
}
