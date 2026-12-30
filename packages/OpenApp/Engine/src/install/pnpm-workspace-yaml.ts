/**
 * Safe, comment-preserving editor for the top-level `overrides` mapping in `pnpm-workspace.yaml`.
 *
 * Preserves existing indentation (2-space, 4-space, etc.), comments, quoting styles, and line
 * endings; expands empty (`overrides: {}`) and simple single-line flow mappings (`overrides: {a: 1}`);
 * recognizes quoted keys (`'overrides':`, `"overrides":`) and header anchors (`overrides: &ov`);
 * and refuses with a clear warning without modifying the file when it encounters shapes it cannot
 * safely edit (aliases, multi-line flow maps, nested mappings, merge keys, tab indentation, or
 * duplicate `overrides` keys).
 */

/** Matches a top-level `overrides` key (`overrides:`, `'overrides':`, `"overrides":`). */
const TOP_LEVEL_OVERRIDES_KEY_RE = /^(overrides|'overrides'|"overrides")[ \t]*:(.*)$/;

/** Matches an explicit YAML top-level `? overrides` key. */
const TOP_LEVEL_EXPLICIT_OVERRIDES_KEY_RE = /^\?[ \t]+(?:overrides|'overrides'|"overrides")(?:[ \t]*(?:#.*)?)?$/;

/** Matches an empty or anchor-only header suffix followed by optional inline comment. */
const BLOCK_HEADER_REST_RE = /^[ \t]*(?:&[^\s#{}[\],]+[ \t]*)?(?:#.*)?$/;

/** Result of merging host `@memberjunction/*` override pins into `pnpm-workspace.yaml`. */
export interface MergePnpmWorkspaceYamlResult {
  Content: string;
  Changed: boolean;
  Pinned: string[];
  Warnings: string[];
}

interface ParsedYamlScalarEntry {
  LineIndex: number;
  Indent: string;
  RawKey: string;
  Key: string;
  RawValue: string;
  Value: string;
  QuoteStyle: "'" | '"' | '';
  TrailingComment: string;
}

interface ParsedFlowEntry {
  RawKey: string;
  Key: string;
  RawValue: string;
  Value: string;
  QuoteStyle: "'" | '"' | '';
}

/** Returns true when `content` declares a top-level `overrides` key in any supported or recognized YAML form. */
export function HasTopLevelYamlOverridesKey(content: string): boolean {
  const lines = content.split(/\r?\n/);
  return lines.some((line) => TOP_LEVEL_OVERRIDES_KEY_RE.test(line) || TOP_LEVEL_EXPLICIT_OVERRIDES_KEY_RE.test(line));
}

/** Infers the indentation width used by block entries in `lines`, defaulting to two spaces. */
function InferYamlIndent(lines: readonly string[]): string {
  for (const line of lines) {
    if (line.trim() === '' || /^\s*#/.test(line)) continue;
    const match = /^( +)\S/.exec(line);
    if (match) {
      return match[1];
    }
  }
  return '  ';
}

/** Parses a YAML scalar key (single-quoted, double-quoted, or unquoted) starting at `start` in `text`. */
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

  // Unquoted key: ends at `:` followed by whitespace or end-of-string.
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

/** Parses a YAML scalar value (single-quoted, double-quoted, or unquoted) and optional trailing comment. */
function ParseYamlScalarValue(
  rawAfterColon: string,
  allowTrailingComment: boolean,
): { RawValue: string; Value: string; QuoteStyle: "'" | '"' | ''; TrailingComment: string } | null {
  const trimmedStart = rawAfterColon.replace(/^[ \t]+/, '');
  if (trimmedStart.length === 0 || trimmedStart.startsWith('#')) {
    return null;
  }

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

  // Unquoted scalar: strip optional trailing `# comment` preceded by whitespace.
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

/** Parses one indented block-mapping entry line (`  key: value`), returning null for non-scalar or unsupported shapes. */
function ParseYamlBlockEntryLine(line: string, lineIndex: number): ParsedYamlScalarEntry | null {
  if (/^\t/.test(line)) return null;
  const indentMatch = /^( +)/.exec(line);
  if (!indentMatch) return null;
  const indent = indentMatch[1];
  const rest = line.slice(indent.length);
  if (rest.startsWith('- ') || rest === '-' || rest.startsWith('? ') || rest.startsWith('<<')) {
    return null;
  }

  const parsedKey = ParseYamlKey(rest, 0);
  if (!parsedKey || parsedKey.Key === '<<') return null;

  const parsedValue = ParseYamlScalarValue(rest.slice(parsedKey.ColonIndex + 1), true);
  if (!parsedValue) return null;

  return {
    LineIndex: lineIndex,
    Indent: indent,
    RawKey: parsedKey.RawKey,
    Key: parsedKey.Key,
    RawValue: parsedValue.RawValue,
    Value: parsedValue.Value,
    QuoteStyle: parsedValue.QuoteStyle,
    TrailingComment: parsedValue.TrailingComment,
  };
}

/** Parses the interior of a single-line flow mapping `{ a: 1, 'b': '2' }`, returning null for nested or complex syntax. */
function ParseSimpleYamlFlowEntries(inner: string): ParsedFlowEntry[] | null {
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
  if (current.trim() !== '') {
    parts.push(current.trim());
  }

  const entries: ParsedFlowEntry[] = [];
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

/** Splits a single-line flow header suffix (`{...} # comment`) into interior text and optional trailing comment. */
function ParseSingleLineFlowHeaderRest(rest: string): { Inner: string; TrailingComment: string } | null {
  const trimmed = rest.trimStart();
  if (!trimmed.startsWith('{')) return null;

  let quote: "'" | '"' | null = null;
  let closeIndex = -1;
  for (let i = 1; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (quote === "'") {
      if (ch === "'") {
        if (trimmed[i + 1] === "'") {
          i++;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && i + 1 < trimmed.length) {
        i++;
      } else if (ch === '"') {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === '{') {
      return null;
    } else if (ch === '}') {
      closeIndex = i;
      break;
    }
  }

  if (closeIndex === -1) return null;
  const afterClose = trimmed.slice(closeIndex + 1);
  if (afterClose.trim() === '') {
    return { Inner: trimmed.slice(1, closeIndex), TrailingComment: '' };
  }
  if (/^[ \t]+#/.test(afterClose)) {
    return { Inner: trimmed.slice(1, closeIndex), TrailingComment: afterClose.trimStart() };
  }
  return null;
}

/** Formats an updated entry line preserving indentation, key token, quote style, and trailing comment. */
function FormatUpdatedYamlEntryLine(
  indent: string,
  rawKey: string,
  newValue: string,
  quoteStyle: "'" | '"' | '',
  trailingComment: string,
): string {
  const formattedValue = quoteStyle === '"' ? `"${newValue}"` : `'${newValue}'`;
  const commentSuffix = trailingComment ? ` ${trailingComment}` : '';
  return `${indent}${rawKey}: ${formattedValue}${commentSuffix}`;
}

/** Formats a newly inserted override line under `overrides:`. */
function FormatNewYamlOverrideLine(indent: string, pkgName: string, version: string): string {
  return `${indent}'${pkgName}': '${version}'`;
}

/**
 * Merges host `@memberjunction/*` override pins into `pnpm-workspace.yaml` while preserving
 * existing indentation, comments, quoting, unrelated overrides, and host-authored non-exact
 * overrides on `@memberjunction/*` packages.
 */
export function MergePnpmWorkspaceYamlOverrides(
  content: string,
  packagesToPin: readonly string[],
  hostVersion: string,
  differentVersion: ReadonlySet<string>,
  shouldUpdateExisting: (key: string, value: unknown, differentVersion: ReadonlySet<string>) => boolean,
  isExactMjReleaseVersion: (value: unknown) => boolean,
): MergePnpmWorkspaceYamlResult {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const hadTrailingNewline = content.endsWith('\n');
  const lines = content.length === 0 ? [] : content.replace(/\r?\n$/, '').split(/\r?\n/);

  const headerIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (TOP_LEVEL_OVERRIDES_KEY_RE.test(lines[i]) || TOP_LEVEL_EXPLICIT_OVERRIDES_KEY_RE.test(lines[i])) {
      headerIndices.push(i);
    }
  }

  if (headerIndices.length > 1) {
    return {
      Content: content,
      Changed: false,
      Pinned: [],
      Warnings: [
        'Skipped updating pnpm-workspace.yaml because it contains multiple top-level overrides keys. Update @memberjunction/* overrides manually.',
      ],
    };
  }

  if (headerIndices.length === 0) {
    if (packagesToPin.length === 0) {
      return { Content: content, Changed: false, Pinned: [], Warnings: [] };
    }
    const indent = InferYamlIndent(lines);
    const appendedLines = [
      ...lines,
      ...(lines.length > 0 && lines[lines.length - 1].trim() !== '' ? [''] : []),
      'overrides:',
      ...packagesToPin.map((pkg) => FormatNewYamlOverrideLine(indent, pkg, hostVersion)),
    ];
    return {
      Content: appendedLines.join(eol) + eol,
      Changed: true,
      Pinned: [...packagesToPin],
      Warnings: [],
    };
  }

  const overridesHeaderIdx = headerIndices[0];
  const headerLine = lines[overridesHeaderIdx];
  const headerMatch = TOP_LEVEL_OVERRIDES_KEY_RE.exec(headerLine);
  if (!headerMatch) {
    return {
      Content: content,
      Changed: false,
      Pinned: [],
      Warnings: [
        'Skipped updating pnpm-workspace.yaml because its overrides key uses explicit YAML syntax that cannot be safely auto-edited. Update @memberjunction/* overrides manually.',
      ],
    };
  }

  const keyToken = headerMatch[1];
  const headerRest = headerMatch[2];

  // Locate the end of the `overrides:` block (next top-level non-comment, non-blank line).
  let blockEnd = lines.length;
  for (let i = overridesHeaderIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '' || /^\s*#/.test(line)) continue;
    if (!/^\s/.test(line)) {
      blockEnd = i;
      break;
    }
  }

  // Case 1: Single-line flow mapping (`overrides: {}` or `overrides: { a: 1 }`).
  const flowHeader = ParseSingleLineFlowHeaderRest(headerRest);
  if (flowHeader) {
    const hasIndentedBodyLines = lines
      .slice(overridesHeaderIdx + 1, blockEnd)
      .some((line) => line.trim() !== '' && !/^\s*#/.test(line));
    const flowEntries = hasIndentedBodyLines ? null : ParseSimpleYamlFlowEntries(flowHeader.Inner);
    if (!flowEntries) {
      return {
        Content: content,
        Changed: false,
        Pinned: [],
        Warnings: [
          'Skipped updating pnpm-workspace.yaml because its inline overrides mapping could not be safely parsed. Update @memberjunction/* overrides manually.',
        ],
      };
    }

    const indent = InferYamlIndent(lines);
    const warnings: string[] = [];
    const pinned = new Set<string>();
    const existingMap = new Map<string, { Index: number; Entry: ParsedFlowEntry }>();
    const resultEntries: Array<{ Line: string }> = flowEntries.map((entry, index) => {
      existingMap.set(entry.Key, { Index: index, Entry: entry });
      return { Line: `${indent}${entry.RawKey}: ${entry.RawValue}` };
    });

    let changed = false;
    for (const [key, info] of existingMap) {
      if (shouldUpdateExisting(key, info.Entry.Value, differentVersion)) {
        pinned.add(key);
        if (info.Entry.Value !== hostVersion) {
          resultEntries[info.Index].Line = FormatUpdatedYamlEntryLine(indent, info.Entry.RawKey, hostVersion, info.Entry.QuoteStyle, '');
          changed = true;
        }
      }
    }

    for (const pkgName of packagesToPin) {
      const existing = existingMap.get(pkgName);
      if (existing) {
        if (existing.Entry.Value === hostVersion) {
          pinned.add(pkgName);
        } else if (isExactMjReleaseVersion(existing.Entry.Value)) {
          pinned.add(pkgName);
          resultEntries[existing.Index].Line = FormatUpdatedYamlEntryLine(indent, existing.Entry.RawKey, hostVersion, existing.Entry.QuoteStyle, '');
          changed = true;
        } else {
          warnings.push(
            `Preserved existing non-exact override for '${pkgName}' ('${existing.Entry.Value}') instead of pinning to ${hostVersion}.`,
          );
        }
      } else {
        pinned.add(pkgName);
        resultEntries.push({ Line: FormatNewYamlOverrideLine(indent, pkgName, hostVersion) });
        changed = true;
      }
    }

    if (!changed) {
      return { Content: content, Changed: false, Pinned: [...pinned].sort(), Warnings: warnings };
    }

    const updatedLines = [...lines];
    const replacementHeader = `${keyToken}:${flowHeader.TrailingComment ? ` ${flowHeader.TrailingComment}` : ''}`;
    updatedLines.splice(overridesHeaderIdx, 1, replacementHeader, ...resultEntries.map((e) => e.Line));
    return {
      Content: updatedLines.join(eol) + (hadTrailingNewline || changed ? eol : ''),
      Changed: true,
      Pinned: [...pinned].sort(),
      Warnings: warnings,
    };
  }

  // Case 2: Standard block mapping (empty, comment-only, or header anchor like `overrides: &ov`).
  if (!BLOCK_HEADER_REST_RE.test(headerRest)) {
    return {
      Content: content,
      Changed: false,
      Pinned: [],
      Warnings: [
        `Skipped updating pnpm-workspace.yaml because its overrides declaration ('${headerLine.trim()}') cannot be safely auto-edited. Update @memberjunction/* overrides manually.`,
      ],
    };
  }

  let blockIndent: string | null = null;
  let lastEntryIndex = overridesHeaderIdx;
  const existingKeys = new Map<string, ParsedYamlScalarEntry>();

  for (let i = overridesHeaderIdx + 1; i < blockEnd; i++) {
    const line = lines[i];
    if (line.trim() === '' || /^\s*#/.test(line)) continue;
    const entry = ParseYamlBlockEntryLine(line, i);
    if (!entry) {
      return {
        Content: content,
        Changed: false,
        Pinned: [],
        Warnings: [
          `Skipped updating pnpm-workspace.yaml because its overrides block contains syntax that cannot be safely auto-edited (line ${i + 1}). Update @memberjunction/* overrides manually.`,
        ],
      };
    }
    if (blockIndent === null) {
      blockIndent = entry.Indent;
    } else if (entry.Indent !== blockIndent) {
      return {
        Content: content,
        Changed: false,
        Pinned: [],
        Warnings: [
          `Skipped updating pnpm-workspace.yaml because its overrides block has inconsistent or nested indentation (line ${i + 1}). Update @memberjunction/* overrides manually.`,
        ],
      };
    }
    existingKeys.set(entry.Key, entry);
    lastEntryIndex = i;
  }

  const entryIndent = blockIndent ?? InferYamlIndent(lines);
  const updatedLines = [...lines];
  const pinned = new Set<string>();
  const warnings: string[] = [];
  let changed = false;

  for (const [key, entry] of existingKeys) {
    if (shouldUpdateExisting(key, entry.Value, differentVersion)) {
      pinned.add(key);
      if (entry.Value !== hostVersion) {
        updatedLines[entry.LineIndex] = FormatUpdatedYamlEntryLine(
          entry.Indent,
          entry.RawKey,
          hostVersion,
          entry.QuoteStyle,
          entry.TrailingComment,
        );
        changed = true;
      }
    }
  }

  const linesToInsert: string[] = [];
  for (const pkgName of packagesToPin) {
    const existing = existingKeys.get(pkgName);
    if (existing) {
      if (existing.Value === hostVersion) {
        pinned.add(pkgName);
      } else if (isExactMjReleaseVersion(existing.Value)) {
        pinned.add(pkgName);
        updatedLines[existing.LineIndex] = FormatUpdatedYamlEntryLine(
          existing.Indent,
          existing.RawKey,
          hostVersion,
          existing.QuoteStyle,
          existing.TrailingComment,
        );
        changed = true;
      } else {
        warnings.push(
          `Preserved existing non-exact override for '${pkgName}' ('${existing.Value}') instead of pinning to ${hostVersion}.`,
        );
      }
    } else {
      pinned.add(pkgName);
      linesToInsert.push(FormatNewYamlOverrideLine(entryIndent, pkgName, hostVersion));
      changed = true;
    }
  }

  if (linesToInsert.length > 0) {
    updatedLines.splice(lastEntryIndex + 1, 0, ...linesToInsert);
  }

  return {
    Content: updatedLines.join(eol) + (hadTrailingNewline || changed ? eol : ''),
    Changed: changed,
    Pinned: [...pinned].sort(),
    Warnings: warnings,
  };
}
