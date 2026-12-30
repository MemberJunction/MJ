/**
 * Lightweight, comment-preserving updater for exact `@memberjunction/*` override pins
 * inside `pnpm-workspace.yaml` files, used by `mj bump` (a light CLI command).
 */

const TOP_LEVEL_OVERRIDES_KEY_RE = /^(overrides|'overrides'|"overrides")[ \t]*:(.*)$/;
const TOP_LEVEL_EXPLICIT_OVERRIDES_KEY_RE = /^\?[ \t]+(?:overrides|'overrides'|"overrides")(?:[ \t]*(?:#.*)?)?$/;
const BLOCK_HEADER_REST_RE = /^[ \t]*(?:&[^\s#{}[\],]+[ \t]*)?(?:#.*)?$/;
const MJ_SCOPED_PACKAGE_NAME_RE = /^@memberjunction\/[a-z0-9._-]+$/;
const EXACT_MJ_RELEASE_SEMVER_RE = /^([2-9]|[1-9]\d+)\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** Result of bumping `@memberjunction/*` overrides in a `pnpm-workspace.yaml` file. */
export interface BumpPnpmWorkspaceOverridesResult {
  Content: string;
  Changed: boolean;
  UpdatedCount: number;
  Warnings: string[];
}

interface ParsedScalarEntry {
  Indent: string;
  RawKey: string;
  Key: string;
  RawValue: string;
  Value: string;
  QuoteStyle: "'" | '"' | '';
  TrailingComment: string;
}

/** Parses a YAML scalar key (single-quoted, double-quoted, or unquoted) starting at `start`. */
function ParseYamlKey(text: string, start: number): { RawKey: string; Key: string; ColonIndex: number } | null {
  const first = text[start];
  if (first === "'") {
    let i = start + 1;
    let unescaped = '';
    while (i < text.length) {
      if (text[i] === "'") {
        if (text[i + 1] === "'") {
          unescaped += "'";
          i += 2;
          continue;
        }
        const rawKey = text.slice(start, i + 1);
        let j = i + 1;
        while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++;
        if (text[j] !== ':') return null;
        return { RawKey: rawKey, Key: unescaped, ColonIndex: j };
      }
      unescaped += text[i];
      i++;
    }
    return null;
  }

  if (first === '"') {
    let i = start + 1;
    let unescaped = '';
    while (i < text.length) {
      if (text[i] === '\\' && i + 1 < text.length) {
        unescaped += text[i + 1];
        i += 2;
        continue;
      }
      if (text[i] === '"') {
        const rawKey = text.slice(start, i + 1);
        let j = i + 1;
        while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++;
        if (text[j] !== ':') return null;
        return { RawKey: rawKey, Key: unescaped, ColonIndex: j };
      }
      unescaped += text[i];
      i++;
    }
    return null;
  }

  let i = start;
  while (i < text.length) {
    if (text[i] === ':' && (i + 1 === text.length || text[i + 1] === ' ' || text[i + 1] === '\t')) {
      const rawKey = text.slice(start, i).trim();
      if (rawKey.length === 0) return null;
      return { RawKey: rawKey, Key: rawKey, ColonIndex: i };
    }
    i++;
  }
  return null;
}

/** Parses a YAML scalar value and optional trailing comment. */
function ParseYamlScalarValue(
  rawAfterColon: string,
  allowTrailingComment: boolean,
): { RawValue: string; Value: string; QuoteStyle: "'" | '"' | ''; TrailingComment: string } | null {
  const trimmedStart = rawAfterColon.replace(/^[ \t]+/, '');
  if (trimmedStart.length === 0 || trimmedStart.startsWith('#')) return null;

  const first = trimmedStart[0];
  if (first === '{' || first === '[' || first === '|' || first === '>' || first === '*' || first === '&') {
    return null;
  }

  if (first === "'") {
    let i = 1;
    let unescaped = '';
    while (i < trimmedStart.length) {
      if (trimmedStart[i] === "'") {
        if (trimmedStart[i + 1] === "'") {
          unescaped += "'";
          i += 2;
          continue;
        }
        const rawValue = trimmedStart.slice(0, i + 1);
        const rest = trimmedStart.slice(i + 1);
        if (rest.trim() === '') {
          return { RawValue: rawValue, Value: unescaped, QuoteStyle: "'", TrailingComment: '' };
        }
        if (allowTrailingComment && /^[ \t]+#/.test(rest)) {
          return { RawValue: rawValue, Value: unescaped, QuoteStyle: "'", TrailingComment: rest.trimStart() };
        }
        return null;
      }
      unescaped += trimmedStart[i];
      i++;
    }
    return null;
  }

  if (first === '"') {
    let i = 1;
    let unescaped = '';
    while (i < trimmedStart.length) {
      if (trimmedStart[i] === '\\' && i + 1 < trimmedStart.length) {
        unescaped += trimmedStart[i + 1];
        i += 2;
        continue;
      }
      if (trimmedStart[i] === '"') {
        const rawValue = trimmedStart.slice(0, i + 1);
        const rest = trimmedStart.slice(i + 1);
        if (rest.trim() === '') {
          return { RawValue: rawValue, Value: unescaped, QuoteStyle: '"', TrailingComment: '' };
        }
        if (allowTrailingComment && /^[ \t]+#/.test(rest)) {
          return { RawValue: rawValue, Value: unescaped, QuoteStyle: '"', TrailingComment: rest.trimStart() };
        }
        return null;
      }
      unescaped += trimmedStart[i];
      i++;
    }
    return null;
  }

  let valuePart = trimmedStart;
  let trailingComment = '';
  if (allowTrailingComment) {
    const commentMatch = /[ \t]+(#.*)$/.exec(trimmedStart);
    if (commentMatch && commentMatch.index !== undefined) {
      valuePart = trimmedStart.slice(0, commentMatch.index);
      trailingComment = commentMatch[1];
    }
  }
  const value = valuePart.trim();
  if (value.length === 0) return null;
  return { RawValue: value, Value: value, QuoteStyle: '', TrailingComment: trailingComment };
}

function ParseYamlBlockEntryLine(line: string): ParsedScalarEntry | null {
  if (/^\t/.test(line)) return null;
  const indentMatch = /^( +)/.exec(line);
  if (!indentMatch) return null;
  const indent = indentMatch[1];
  const rest = line.slice(indent.length);
  if (rest.startsWith('- ') || rest === '-' || rest.startsWith('? ') || rest.startsWith('<<')) return null;

  const parsedKey = ParseYamlKey(rest, 0);
  if (!parsedKey || parsedKey.Key === '<<') return null;

  const parsedValue = ParseYamlScalarValue(rest.slice(parsedKey.ColonIndex + 1), true);
  if (!parsedValue) return null;

  return {
    Indent: indent,
    RawKey: parsedKey.RawKey,
    Key: parsedKey.Key,
    RawValue: parsedValue.RawValue,
    Value: parsedValue.Value,
    QuoteStyle: parsedValue.QuoteStyle,
    TrailingComment: parsedValue.TrailingComment,
  };
}

function ParseSingleLineFlowHeaderRest(rest: string): { Inner: string; TrailingComment: string } | null {
  const trimmed = rest.trimStart();
  if (!trimmed.startsWith('{')) return null;

  let quote: "'" | '"' | null = null;
  let closeIndex = -1;
  for (let i = 1; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (quote === "'") {
      if (ch === "'") {
        if (trimmed[i + 1] === "'") i++;
        else quote = null;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && i + 1 < trimmed.length) i++;
      else if (ch === '"') quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === '{') return null;
    else if (ch === '}') {
      closeIndex = i;
      break;
    }
  }
  if (closeIndex === -1) return null;
  const afterClose = trimmed.slice(closeIndex + 1);
  if (afterClose.trim() === '') return { Inner: trimmed.slice(1, closeIndex), TrailingComment: '' };
  if (/^[ \t]+#/.test(afterClose)) return { Inner: trimmed.slice(1, closeIndex), TrailingComment: afterClose.trimStart() };
  return null;
}

function ParseSimpleFlowEntries(
  inner: string,
): Array<{ RawKey: string; Key: string; RawValue: string; Value: string; QuoteStyle: "'" | '"' | '' }> | null {
  const trimmed = inner.trim();
  if (trimmed === '') return [];

  const parts: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (quote === "'") {
      current += ch;
      if (ch === "'") {
        if (trimmed[i + 1] === "'") {
          current += trimmed[i + 1];
          i++;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (quote === '"') {
      current += ch;
      if (ch === '\\' && i + 1 < trimmed.length) {
        current += trimmed[i + 1];
        i++;
      } else if (ch === '"') {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
    } else if (ch === '{' || ch === '}' || ch === '[' || ch === ']' || ch === '&' || ch === '*' || ch === '#') {
      return null;
    } else if (ch === ',') {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (quote !== null) return null;
  if (current.trim() !== '') parts.push(current.trim());

  const entries: Array<{ RawKey: string; Key: string; RawValue: string; Value: string; QuoteStyle: "'" | '"' | '' }> = [];
  for (const part of parts) {
    if (part === '') continue;
    const parsedKey = ParseYamlKey(part, 0);
    if (!parsedKey || parsedKey.Key === '<<') return null;
    const parsedValue = ParseYamlScalarValue(part.slice(parsedKey.ColonIndex + 1), false);
    if (!parsedValue) return null;
    entries.push({
      RawKey: parsedKey.RawKey,
      Key: parsedKey.Key,
      RawValue: parsedValue.RawValue,
      Value: parsedValue.Value,
      QuoteStyle: parsedValue.QuoteStyle,
    });
  }
  return entries;
}

function ShouldBumpOverrideEntry(key: string, value: string): boolean {
  return MJ_SCOPED_PACKAGE_NAME_RE.test(key) && EXACT_MJ_RELEASE_SEMVER_RE.test(value.trim());
}

function FormatBumpedValue(newVersion: string, quoteStyle: "'" | '"' | ''): string {
  if (quoteStyle === '"') return `"${newVersion}"`;
  if (quoteStyle === "'") return `'${newVersion}'`;
  return `'${newVersion}'`;
}

/**
 * Updates exact `@memberjunction/*` release-line pins inside the top-level `overrides` section of
 * a `pnpm-workspace.yaml` file to `targetVersion`, preserving indentation, comments, unrelated
 * entries, `0.x` packages, selector keys, and non-exact host overrides (`link:`, `npm:`, ranges).
 */
export function BumpPnpmWorkspaceOverrides(
  content: string,
  targetVersion: string,
  fileLabel = 'pnpm-workspace.yaml',
): BumpPnpmWorkspaceOverridesResult {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const hadTrailingNewline = content.endsWith('\n');
  const lines = content.length === 0 ? [] : content.replace(/\r?\n$/, '').split(/\r?\n/);

  const headerIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (TOP_LEVEL_OVERRIDES_KEY_RE.test(lines[i]) || TOP_LEVEL_EXPLICIT_OVERRIDES_KEY_RE.test(lines[i])) {
      headerIndices.push(i);
    }
  }

  if (headerIndices.length === 0) {
    return { Content: content, Changed: false, UpdatedCount: 0, Warnings: [] };
  }
  if (headerIndices.length > 1) {
    return {
      Content: content,
      Changed: false,
      UpdatedCount: 0,
      Warnings: [
        `Skipped ${fileLabel} because it contains multiple top-level overrides keys. Update @memberjunction/* overrides manually.`,
      ],
    };
  }

  const headerIdx = headerIndices[0];
  const headerLine = lines[headerIdx];
  const headerMatch = TOP_LEVEL_OVERRIDES_KEY_RE.exec(headerLine);
  if (!headerMatch) {
    return {
      Content: content,
      Changed: false,
      UpdatedCount: 0,
      Warnings: [
        `Skipped ${fileLabel} because its overrides key uses explicit YAML syntax that cannot be safely auto-edited. Update @memberjunction/* overrides manually.`,
      ],
    };
  }

  const keyToken = headerMatch[1];
  const headerRest = headerMatch[2];

  let blockEnd = lines.length;
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '' || /^\s*#/.test(line)) continue;
    if (!/^\s/.test(line)) {
      blockEnd = i;
      break;
    }
  }

  // Case 1: Single-line flow mapping (`overrides: {}` or `overrides: { ... }`).
  const flowHeader = ParseSingleLineFlowHeaderRest(headerRest);
  if (flowHeader) {
    const hasBodyLines = lines.slice(headerIdx + 1, blockEnd).some((line) => line.trim() !== '' && !/^\s*#/.test(line));
    const flowEntries = hasBodyLines ? null : ParseSimpleFlowEntries(flowHeader.Inner);
    if (!flowEntries) {
      return {
        Content: content,
        Changed: false,
        UpdatedCount: 0,
        Warnings: [
          `Skipped ${fileLabel} because its inline overrides mapping could not be safely parsed. Update @memberjunction/* overrides manually.`,
        ],
      };
    }

    let updatedCount = 0;
    const formattedEntries = flowEntries.map((entry) => {
      if (ShouldBumpOverrideEntry(entry.Key, entry.Value) && entry.Value.trim() !== targetVersion) {
        updatedCount++;
        return `${entry.RawKey}: ${FormatBumpedValue(targetVersion, entry.QuoteStyle)}`;
      }
      return `${entry.RawKey}: ${entry.RawValue}`;
    });

    if (updatedCount === 0) {
      return { Content: content, Changed: false, UpdatedCount: 0, Warnings: [] };
    }

    const updatedLines = [...lines];
    const commentSuffix = flowHeader.TrailingComment ? ` ${flowHeader.TrailingComment}` : '';
    updatedLines[headerIdx] = `${keyToken}: { ${formattedEntries.join(', ')} }${commentSuffix}`;
    return {
      Content: updatedLines.join(eol) + (hadTrailingNewline ? eol : ''),
      Changed: true,
      UpdatedCount: updatedCount,
      Warnings: [],
    };
  }

  // Case 2: Standard block mapping (including `overrides: &anchor`).
  if (!BLOCK_HEADER_REST_RE.test(headerRest)) {
    return {
      Content: content,
      Changed: false,
      UpdatedCount: 0,
      Warnings: [
        `Skipped ${fileLabel} because its overrides declaration ('${headerLine.trim()}') cannot be safely auto-edited. Update @memberjunction/* overrides manually.`,
      ],
    };
  }

  const updatedLines = [...lines];
  let blockIndent: string | null = null;
  let updatedCount = 0;

  for (let i = headerIdx + 1; i < blockEnd; i++) {
    const line = lines[i];
    if (line.trim() === '' || /^\s*#/.test(line)) continue;
    const entry = ParseYamlBlockEntryLine(line);
    if (!entry) {
      return {
        Content: content,
        Changed: false,
        UpdatedCount: 0,
        Warnings: [
          `Skipped ${fileLabel} because its overrides block contains syntax that cannot be safely auto-edited (line ${i + 1}). Update @memberjunction/* overrides manually.`,
        ],
      };
    }
    if (blockIndent === null) {
      blockIndent = entry.Indent;
    } else if (entry.Indent !== blockIndent) {
      return {
        Content: content,
        Changed: false,
        UpdatedCount: 0,
        Warnings: [
          `Skipped ${fileLabel} because its overrides block has inconsistent or nested indentation (line ${i + 1}). Update @memberjunction/* overrides manually.`,
        ],
      };
    }
    if (ShouldBumpOverrideEntry(entry.Key, entry.Value) && entry.Value.trim() !== targetVersion) {
      const commentSuffix = entry.TrailingComment ? ` ${entry.TrailingComment}` : '';
      updatedLines[i] = `${entry.Indent}${entry.RawKey}: ${FormatBumpedValue(targetVersion, entry.QuoteStyle)}${commentSuffix}`;
      updatedCount++;
    }
  }

  if (updatedCount === 0) {
    return { Content: content, Changed: false, UpdatedCount: 0, Warnings: [] };
  }

  return {
    Content: updatedLines.join(eol) + (hadTrailingNewline ? eol : ''),
    Changed: true,
    UpdatedCount: updatedCount,
    Warnings: [],
  };
}
