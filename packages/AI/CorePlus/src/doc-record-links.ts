/**
 * @fileoverview Record-mention links in document Markdown (`@{"_mode":"mention","type":"record",...}`).
 *
 * Links are stored by record ID with a display label, created with
 * {@link ConversationUtility.CreateRecordLink} and parsed with {@link ConversationUtility.ParseSpecialContent}.
 * These helpers read the links from text and replace them with their labels for export.
 */

import { ConversationUtility, type MentionContent, type SpecialContentToken } from './conversation-utility';

/** A parsed record-mention token extracted from document markdown. */
export interface ParsedDocRecordLink {
  Token: SpecialContentToken;
  EntityName: string;
  Label: string;
  Content: MentionContent;
  Keys: Record<string, string | number>;
  KeySignature: string;
  RawToken: string;
}

/** Stable deduplication / cache key for a parsed record link's target entity and PK values. */
export function BuildDocRecordLinkKeySignature(entityName: string, keys: Record<string, string | number>): string {
  const normalizedEntity = entityName.trim().toLowerCase();
  const sortedKeys = Object.keys(keys)
    .sort()
    .map((k) => `${k}=${String(keys[k]).trim().toLowerCase()}`)
    .join('&');
  return `${normalizedEntity}|${sortedKeys}`;
}

/**
 * Finds byte/character ranges of Markdown fenced code blocks (`` ``` `` / `~~~`) and CommonMark
 * inline backtick code spans in linear O(N) time without backtracking regexes.
 */
function findMarkdownCodeRanges(text: string): Array<{ Start: number; End: number }> {
  const ranges: Array<{ Start: number; End: number }> = [];
  const len = text.length;
  let i = 0;
  let atLineStart = true;

  while (i < len) {
    if (atLineStart) {
      let indent = i;
      while (indent < len && indent - i < 3 && text[indent] === ' ') {
        indent++;
      }
      const fenceChar = text[indent];
      if (fenceChar === '`' || fenceChar === '~') {
        let fenceLen = 0;
        while (indent + fenceLen < len && text[indent + fenceLen] === fenceChar) {
          fenceLen++;
        }
        if (fenceLen >= 3) {
          const fenceStart = i;
          // Move past the opening fence line
          let lineEnd = text.indexOf('\n', indent + fenceLen);
          if (lineEnd === -1) {
            ranges.push({ Start: fenceStart, End: len });
            break;
          }
          let scan = lineEnd + 1;
          let closed = false;
          while (scan < len) {
            let closeIndent = scan;
            while (closeIndent < len && closeIndent - scan < 3 && text[closeIndent] === ' ') {
              closeIndent++;
            }
            let closeLen = 0;
            while (closeIndent + closeLen < len && text[closeIndent + closeLen] === fenceChar) {
              closeLen++;
            }
            const nextNl = text.indexOf('\n', scan);
            const currLineEnd = nextNl === -1 ? len : nextNl;
            if (closeLen >= fenceLen) {
              const tail = text.slice(closeIndent + closeLen, currLineEnd).trim();
              if (tail.length === 0) {
                const blockEnd = nextNl === -1 ? len : nextNl + 1;
                ranges.push({ Start: fenceStart, End: blockEnd });
                i = blockEnd;
                atLineStart = true;
                closed = true;
                break;
              }
            }
            if (nextNl === -1) {
              break;
            }
            scan = nextNl + 1;
          }
          if (!closed) {
            ranges.push({ Start: fenceStart, End: len });
            break;
          }
          continue;
        }
      }
    }

    const ch = text[i];
    if (ch === '\\' && i + 1 < len) {
      atLineStart = false;
      i += 2;
      continue;
    }
    if (ch === '`') {
      let tickLen = 0;
      while (i + tickLen < len && text[i + tickLen] === '`') {
        tickLen++;
      }
      const spanStart = i;
      let scan = i + tickLen;
      let foundEnd = -1;
      while (scan < len) {
        if (text[scan] === '`') {
          let closeLen = 0;
          while (scan + closeLen < len && text[scan + closeLen] === '`') {
            closeLen++;
          }
          if (closeLen === tickLen) {
            foundEnd = scan + closeLen;
            break;
          }
          scan += closeLen;
          continue;
        }
        scan++;
      }
      if (foundEnd !== -1) {
        ranges.push({ Start: spanStart, End: foundEnd });
        i = foundEnd;
        atLineStart = false;
        continue;
      }
      i += tickLen;
      atLineStart = false;
      continue;
    }

    atLineStart = ch === '\n';
    i++;
  }

  return ranges;
}

function isInsideRanges(index: number, ranges: ReadonlyArray<{ Start: number; End: number }>): boolean {
  for (const r of ranges) {
    if (index >= r.Start && index < r.End) {
      return true;
    }
    if (r.Start > index) {
      break;
    }
  }
  return false;
}

/**
 * Extracts all durable record-mention tokens (`@{"_mode":"mention","type":"record",...}`) from text
 * in order of appearance, reusing {@link ConversationUtility.ParseSpecialContent}.
 * Skips tokens inside Markdown code spans and fenced code blocks by default (`SkipCode: true`).
 */
export function ExtractDocRecordLinks(
  text: string,
  options?: { SkipCode?: boolean },
): ParsedDocRecordLink[] {
  if (!text || !text.includes('@{')) {
    return [];
  }
  const skipCode = options?.SkipCode ?? true;
  const codeRanges = skipCode && (text.includes('`') || text.includes('~')) ? findMarkdownCodeRanges(text) : [];
  const tokens = ConversationUtility.ParseSpecialContent(text);
  const out: ParsedDocRecordLink[] = [];
  for (const token of tokens) {
    if (codeRanges.length > 0 && isInsideRanges(token.startIndex, codeRanges)) {
      continue;
    }
    if (token.mode !== 'mention') {
      continue;
    }
    const content = token.content as MentionContent;
    if (content.type !== 'record' || !content.entityName) {
      continue;
    }
    const entityName = content.entityName.trim();
    if (!entityName) {
      continue;
    }
    const keys = ConversationUtility.RecordLinkKeyMap(content);
    const label = (content.name ?? '').trim() || entityName;
    out.push({
      Token: token,
      EntityName: entityName,
      Label: label,
      Content: content,
      Keys: keys,
      KeySignature: BuildDocRecordLinkKeySignature(entityName, keys),
      RawToken: token.originalText,
    });
  }
  return out;
}

/** Returns true when `text` contains at least one valid durable record-mention token. */
export function HasDocRecordLinks(text: string): boolean {
  return ExtractDocRecordLinks(text).length > 0;
}

/**
 * Replaces every durable record-mention token in `markdown` with its stored display label as plain
 * text (used for Markdown, PDF, and DOCX export; Source mode keeps the raw tokens).
 */
export function StripDocRecordLinksToPlainText(markdown: string): string {
  if (!markdown || !markdown.includes('@{')) {
    return markdown ?? '';
  }
  const links = ExtractDocRecordLinks(markdown);
  if (links.length === 0) {
    return markdown;
  }
  let result = markdown;
  for (let i = links.length - 1; i >= 0; i--) {
    const link = links[i];
    result = result.slice(0, link.Token.startIndex) + link.Label + result.slice(link.Token.endIndex);
  }
  return result;
}
