import type { NotificationMessageKind } from './types.js';

/** Result of classifying and normalizing a notification message for preview and expanded display. */
export interface ClassifiedNotificationMessage {
  Kind: NotificationMessageKind;
  Body: string;
  Preview: string;
  Expandable: boolean;
}

interface MarkdownSegment {
  text: string;
  isCode: boolean;
  fenced: boolean;
}

/** Sentinel filter value matching notifications with no `NotificationTypeID`. */
export const NO_NOTIFICATION_TYPE_FILTER = '__no-type__';

/** Maximum characters shown in collapsed card previews. */
const PREVIEW_MAX_CHARS = 240;

/** Millisecond constants for relative time formatting. */
const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

/**
 * Matches a notification's type ID against a type filter (`null` = all,
 * `NO_NOTIFICATION_TYPE_FILTER` = untyped, or case-insensitive UUID match).
 */
export function MatchesNotificationTypeFilter(
  notificationTypeId: string | null | undefined,
  filter: string | null,
): boolean {
  if (filter == null) {
    return true;
  }
  if (filter === NO_NOTIFICATION_TYPE_FILTER) {
    return !notificationTypeId;
  }
  if (!notificationTypeId) {
    return false;
  }
  return notificationTypeId.trim().toLowerCase() === filter.trim().toLowerCase();
}

/** Formats a timestamp as a concise human-readable relative label ("Just now", "5m ago", "2h ago", "3d ago"). */
export function FormatRelativeNotificationTime(
  timestamp: string | Date | null | undefined,
  nowMs: number = Date.now(),
): string {
  if (!timestamp) {
    return '';
  }
  const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
  const timeMs = date.getTime();
  if (!Number.isFinite(timeMs)) {
    return '';
  }
  const diffMs = Math.max(0, nowMs - timeMs);
  if (diffMs < MS_PER_MINUTE) {
    return 'Just now';
  }
  if (diffMs < MS_PER_HOUR) {
    return `${Math.floor(diffMs / MS_PER_MINUTE)}m ago`;
  }
  if (diffMs < MS_PER_DAY) {
    return `${Math.floor(diffMs / MS_PER_HOUR)}h ago`;
  }
  const days = Math.floor(diffMs / MS_PER_DAY);
  if (days < 7) {
    return `${days}d ago`;
  }
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function excerptValue(text: string): string {
  return text.length > PREVIEW_MAX_CHARS ? `${text.substring(0, PREVIEW_MAX_CHARS - 1)}…` : text;
}

/**
 * Single-pass decoder for legacy Nunjucks-escaped HTML entities in non-HTML notification text.
 */
function decodeSafeHtmlEntities(text: string): string {
  return text.replace(/&(amp|quot|#39|#x27);/gi, (match, entity: string) => {
    switch (entity.toLowerCase()) {
      case 'amp':
        return '&';
      case 'quot':
        return '"';
      case '#39':
      case '#x27':
        return "'";
      default:
        return match;
    }
  });
}

/**
 * Pure L0 converter replacing `@{"_mode":"mention","name":"Alice",...}` structured mention tokens
 * with readable `@Alice` labels (zero MJ runtime dependency).
 */
export function CleanNotificationMentions(text: string): string {
  if (!text || !text.includes('@{')) {
    return text;
  }
  let out = '';
  let i = 0;
  while (i < text.length) {
    const start = text.indexOf('@{', i);
    if (start === -1) {
      out += text.slice(i);
      break;
    }
    out += text.slice(i, start);
    const jsonEnd = findBalancedBraceEnd(text, start + 1);
    if (jsonEnd === -1) {
      out += text.slice(start);
      break;
    }
    const rawJson = text.slice(start + 1, jsonEnd + 1);
    const parsedLabel = extractMentionLabel(rawJson);
    if (parsedLabel !== null) {
      out += parsedLabel;
      i = jsonEnd + 1;
    } else {
      out += '@{';
      i = start + 2;
    }
  }
  return out;
}

function findBalancedBraceEnd(text: string, openBrace: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let k = openBrace; k < text.length; k++) {
    const ch = text[k];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inString) {
      if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return k;
      }
    }
  }
  return -1;
}

function extractMentionLabel(rawJson: string): string | null {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    if (obj['_mode'] !== 'mention' && obj['mode'] !== 'mention') {
      return null;
    }
    const name =
      (typeof obj['name'] === 'string' && obj['name'].trim()) ||
      (typeof obj['label'] === 'string' && obj['label'].trim()) ||
      (typeof obj['displayName'] === 'string' && obj['displayName'].trim()) ||
      '';
    if (!name) {
      return null;
    }
    const kind = typeof obj['type'] === 'string' ? obj['type'].toLowerCase() : '';
    return kind === 'record' || kind === 'artifact' ? name : `@${name}`;
  } catch {
    return null;
  }
}

function findFencedBlockEnd(text: string, start: number): number | null {
  const lineEndIdx = text.indexOf('\n', start);
  const firstLine = lineEndIdx === -1 ? text.slice(start) : text.slice(start, lineEndIdx);
  const openMatch = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/.exec(firstLine.replace(/\r$/, ''));
  if (!openMatch) {
    return null;
  }
  const fence = openMatch[1] ?? '';
  const fenceChar = fence[0] ?? '`';
  const infoString = openMatch[2] ?? '';
  if (fenceChar === '`' && infoString.includes('`')) {
    return null;
  }
  if (lineEndIdx === -1) {
    return text.length;
  }
  const closePattern = new RegExp(`^[ \\t]{0,3}${fenceChar}{${fence.length},}[ \\t]*$`);
  let cursor = lineEndIdx + 1;
  while (cursor < text.length) {
    const nextNewline = text.indexOf('\n', cursor);
    const rawLine = nextNewline === -1 ? text.slice(cursor) : text.slice(cursor, nextNewline);
    if (closePattern.test(rawLine.replace(/\r$/, ''))) {
      return nextNewline === -1 ? text.length : nextNewline + 1;
    }
    if (nextNewline === -1) {
      return text.length;
    }
    cursor = nextNewline + 1;
  }
  return text.length;
}

function findInlineCodeEnd(text: string, start: number, tickCount: number): number | null {
  let j = start + tickCount;
  while (j < text.length) {
    if (text[j] === '\n' && /^\n[ \t]*\r?\n/.test(text.slice(j))) {
      return null;
    }
    if (text[j] === '`') {
      let run = 0;
      while (j + run < text.length && text[j + run] === '`') {
        run++;
      }
      if (run === tickCount) {
        return j + run;
      }
      j += run;
      continue;
    }
    j++;
  }
  return null;
}

function splitMarkdownCodeSegments(text: string): MarkdownSegment[] {
  const segments: MarkdownSegment[] = [];
  let proseStart = 0;
  let i = 0;

  const flushProse = (end: number): void => {
    if (end > proseStart) {
      segments.push({ text: text.slice(proseStart, end), isCode: false, fenced: false });
    }
  };

  while (i < text.length) {
    const atLineStart = i === 0 || text[i - 1] === '\n';
    if (atLineStart) {
      const fenceEnd = findFencedBlockEnd(text, i);
      if (fenceEnd !== null) {
        flushProse(i);
        segments.push({ text: text.slice(i, fenceEnd), isCode: true, fenced: true });
        i = fenceEnd;
        proseStart = i;
        continue;
      }
    }
    if (text[i] === '`') {
      let tickCount = 0;
      while (i + tickCount < text.length && text[i + tickCount] === '`') {
        tickCount++;
      }
      const inlineEnd = findInlineCodeEnd(text, i, tickCount);
      if (inlineEnd !== null) {
        flushProse(i);
        segments.push({ text: text.slice(i, inlineEnd), isCode: true, fenced: false });
        i = inlineEnd;
        proseStart = i;
        continue;
      }
      i += tickCount;
      continue;
    }
    i++;
  }

  flushProse(text.length);
  return segments;
}

function unwrapInlineCode(segment: string): string {
  const match = /^(`+)([\s\S]*?)\1$/.exec(segment);
  if (!match) {
    return segment;
  }
  let inner = match[2] ?? '';
  if (inner.length >= 2 && inner.startsWith(' ') && inner.endsWith(' ') && inner.trim().length > 0) {
    inner = inner.slice(1, -1);
  }
  return inner;
}

function processMarkdownLinks(text: string, mode: 'detect'): boolean;
function processMarkdownLinks(text: string, mode: 'strip'): string;
function processMarkdownLinks(text: string, mode: 'detect' | 'strip'): boolean | string {
  let out = '';
  let cursor = 0;
  let lineEnd = -1;
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '[') {
      i++;
      continue;
    }
    if (i > lineEnd) {
      const nl = text.indexOf('\n', i + 1);
      lineEnd = nl === -1 ? text.length : nl;
    }
    let start = i;
    let closeBracket = -1;
    for (let k = i + 1; k < lineEnd; k++) {
      if (text[k] === '[') {
        start = k;
      } else if (text[k] === ']') {
        closeBracket = k;
        break;
      }
    }
    if (closeBracket === -1) {
      i = lineEnd;
      continue;
    }
    if (closeBracket <= start + 1 || text[closeBracket + 1] !== '(') {
      i = closeBracket + 1;
      continue;
    }
    let depth = 1;
    let closeParen = -1;
    for (let k = closeBracket + 2; k < lineEnd; k++) {
      if (text[k] === '(') depth++;
      else if (text[k] === ')') {
        depth--;
        if (depth === 0) {
          closeParen = k;
          break;
        }
      }
    }
    if (closeParen === -1) {
      i = lineEnd;
      continue;
    }
    if (mode === 'detect') {
      if (closeParen > closeBracket + 2) {
        return true;
      }
      i = closeParen + 1;
      continue;
    }
    out += text.slice(cursor, start);
    out += text.slice(start + 1, closeBracket);
    cursor = closeParen + 1;
    i = cursor;
  }
  return mode === 'detect' ? false : out + text.slice(cursor);
}

function cleanNonHtmlMessage(text: string): string {
  return splitMarkdownCodeSegments(text)
    .map((seg) => (seg.isCode ? seg.text : CleanNotificationMentions(decodeSafeHtmlEntities(seg.text))))
    .join('');
}

function stripHtmlTagsPure(html: string): string {
  const withoutDangerous = html
    .replace(/<(script|style|title|head|meta|link)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(script|style|link|meta)\b[^>]*\/?>/gi, ' ');
  return decodeSafeHtmlEntities(withoutDangerous.replace(/<[^>]+>/g, ' '));
}

function sanitizeHtmlFragmentPure(html: string): string {
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  const inner = bodyMatch ? (bodyMatch[1] ?? '') : html;
  return CleanNotificationMentions(
    inner
      .replace(/<(script|style|iframe|object|embed|link|meta|title)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
      .replace(/<(script|style|iframe|object|embed|link|meta)\b[^>]*\/?>/gi, '')
      .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/\s(href|src)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, '')
      .trim(),
  );
}

/** Strips Markdown syntax into clean single-line plain text suitable for collapsed previews. */
export function StripNotificationMarkdown(text: string): string {
  if (!text) {
    return '';
  }
  const rendered = splitMarkdownCodeSegments(text)
    .map((seg) => {
      if (seg.fenced) {
        return ' ';
      }
      if (seg.isCode) {
        return unwrapInlineCode(seg.text);
      }
      const decoded = decodeSafeHtmlEntities(seg.text);
      const stripped = processMarkdownLinks(decoded, 'strip')
        .replace(/(^|\s)#{1,6}(?=\s|$)/g, '$1')
        .replace(/(^|\s)>+(?=\s|$)/g, '$1')
        .replace(/\*+/g, '')
        .replace(/(^|[^\w])_+|_+(?=[^\w]|$)/g, '$1');
      return CleanNotificationMentions(stripped);
    })
    .join('');
  return collapseWhitespace(rendered);
}

/**
 * Pure L0 classifier turning any notification `Message` (full HTML, HTML fragment, Markdown,
 * or plain text) into a normalized body + plain-text preview with zero DOM dependency.
 */
export function ClassifyNotificationMessage(message: string | null | undefined): ClassifiedNotificationMessage {
  const trimmed = (message ?? '').trim();
  if (!trimmed) {
    return { Kind: 'text', Body: '', Preview: '', Expandable: false };
  }

  const nonCodeText = splitMarkdownCodeSegments(trimmed)
    .filter((seg) => !seg.isCode)
    .map((seg) => seg.text)
    .join(' ');
  const looksHtml = /^<!doctype\s|^<html[\s>]/i.test(trimmed) || /<\/?[a-z][^<>]*>/i.test(nonCodeText);
  if (looksHtml) {
    const body = sanitizeHtmlFragmentPure(trimmed);
    const plain = collapseWhitespace(CleanNotificationMentions(stripHtmlTagsPure(body)));
    return { Kind: 'html', Body: body, Preview: excerptValue(plain), Expandable: true };
  }

  const looksMarkdown =
    /^#{1,6}\s/m.test(trimmed) ||
    /\*\*[^*]+\*\*/.test(trimmed) ||
    /^[ \t]*[-*][ \t]+/m.test(trimmed) ||
    trimmed.includes('```') ||
    /^[ \t]*~~~/m.test(trimmed) ||
    processMarkdownLinks(trimmed, 'detect');
  if (looksMarkdown) {
    const body = cleanNonHtmlMessage(trimmed);
    const preview = excerptValue(StripNotificationMarkdown(trimmed));
    return { Kind: 'markdown', Body: body, Preview: preview, Expandable: true };
  }

  const cleanedText = collapseWhitespace(cleanNonHtmlMessage(trimmed));
  const preview = excerptValue(cleanedText);
  return {
    Kind: 'text',
    Body: cleanedText,
    Preview: preview,
    Expandable: cleanedText.length > PREVIEW_MAX_CHARS,
  };
}
