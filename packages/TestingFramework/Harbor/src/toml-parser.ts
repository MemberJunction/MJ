import type { HarborSecurityLimits } from './limits.js';

/** Scalar value supported by the inert Harbor TOML subset parser. */
export type TomlScalar = string | number | boolean;

/** Any value supported by the inert Harbor TOML subset parser. */
export type TomlValue = TomlScalar | TomlScalar[];

/** Recursive object map representing a parsed TOML document. */
export type TomlTable = {
    [key: string]: TomlValue | TomlTable | TomlTable[];
};

const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);
const BARE_KEY_REGEX = /^[A-Za-z0-9_-]+$/;
const INTEGER_REGEX = /^[+-]?(?:0|[1-9][0-9_]*)$/;
const FLOAT_REGEX = /^[+-]?(?:0|[1-9][0-9_]*)(?:\.[0-9_]+)?(?:[eE][+-]?[0-9_]+)?$/;

/** Result of parsing a TOML manifest string. */
export interface TomlParseResult {
    Ok: boolean;
    Data?: TomlTable;
    Error?: string;
    Line?: number;
}

/**
 * Inert, zero-dependency TOML subset parser for Harbor `task.toml` manifests.
 * Supports tables (`[task]`, `[sandbox.limits]`), comments, quoted basic/literal strings,
 * multiline basic strings, integers, floats, booleans, and flat arrays of scalars.
 * Blocks prototype-pollution keys, duplicate keys, line bombs, and deep table nesting.
 */
export function ParseTomlSafe(input: string, limits: HarborSecurityLimits): TomlParseResult {
    const byteLength = Buffer.byteLength(input, 'utf8');
    if (byteLength > limits.MaxManifestBytes) {
        return {
            Ok: false,
            Error: `task.toml size (${byteLength} bytes) exceeds maximum of ${limits.MaxManifestBytes} bytes.`,
        };
    }

    const lines = input.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    if (lines.length > limits.MaxTomlLines) {
        return {
            Ok: false,
            Error: `task.toml has ${lines.length} lines, exceeding maximum of ${limits.MaxTomlLines}.`,
        };
    }

    const root: TomlTable = Object.create(null) as TomlTable;
    let activeTable: TomlTable = root;
    const declaredTables = new Set<string>();

    for (let index = 0; index < lines.length; index++) {
        const lineNumber = index + 1;
        const trimmed = stripTomlComment(lines[index]).trim();
        if (trimmed.length === 0) {
            continue;
        }
        if (trimmed.startsWith('[')) {
            const tableRes = parseTableHeader(trimmed, lineNumber, root, declaredTables, limits);
            if (!tableRes.Ok || !tableRes.Table) {
                return { Ok: false, Error: tableRes.Error, Line: lineNumber };
            }
            activeTable = tableRes.Table;
            continue;
        }
        const assignRes = parseKeyValueLine(trimmed, lineNumber, activeTable, lines, index, limits);
        if (!assignRes.Ok) {
            return { Ok: false, Error: assignRes.Error, Line: lineNumber };
        }
        index = assignRes.NextIndex;
    }

    return { Ok: true, Data: root };
}

function parseTableHeader(
    trimmed: string,
    lineNumber: number,
    root: TomlTable,
    declaredTables: Set<string>,
    limits: HarborSecurityLimits,
): { Ok: boolean; Table?: TomlTable; Error?: string } {
    if (trimmed.startsWith('[[')) {
        if (!trimmed.endsWith(']]')) {
            return { Ok: false, Error: `Malformed array-of-tables header on line ${lineNumber}.` };
        }
        return parseArrayOfTablesHeader(trimmed.slice(2, -2).trim(), lineNumber, root, declaredTables, limits);
    }
    if (!trimmed.endsWith(']')) {
        return { Ok: false, Error: `Unsupported or malformed table header on line ${lineNumber}.` };
    }
    const inner = trimmed.slice(1, -1).trim();
    const parts = inner.split('.').map(part => part.trim());
    if (parts.length === 0 || parts.length > limits.MaxTomlDepth) {
        return { Ok: false, Error: `Table path depth out of bounds on line ${lineNumber}.` };
    }
    const canonical = parts.join('.');
    if (declaredTables.has(canonical)) {
        return { Ok: false, Error: `Duplicate table "[${canonical}]" on line ${lineNumber}.` };
    }
    declaredTables.add(canonical);

    let cursor: TomlTable = root;
    for (const part of parts) {
        if (!isSafeKey(part)) {
            return { Ok: false, Error: `Invalid or forbidden table key "${part}" on line ${lineNumber}.` };
        }
        const existing = cursor[part];
        if (existing === undefined) {
            const next = Object.create(null) as TomlTable;
            cursor[part] = next;
            cursor = next;
        } else if (isPlainTable(existing)) {
            cursor = existing;
        } else {
            return { Ok: false, Error: `Table key "${part}" conflicts with existing value on line ${lineNumber}.` };
        }
    }
    return { Ok: true, Table: cursor };
}

function parseArrayOfTablesHeader(
    inner: string,
    lineNumber: number,
    root: TomlTable,
    declaredTables: Set<string>,
    limits: HarborSecurityLimits,
): { Ok: boolean; Table?: TomlTable; Error?: string } {
    const parts = inner.split('.').map(part => part.trim());
    if (parts.length === 0 || parts.length > limits.MaxTomlDepth) {
        return { Ok: false, Error: `Table path depth out of bounds on line ${lineNumber}.` };
    }
    const canonical = parts.join('.');
    if (declaredTables.has(canonical)) {
        return { Ok: false, Error: `Array-of-tables "[[${canonical}]]" conflicts with table header on line ${lineNumber}.` };
    }

    let cursor: TomlTable = root;
    for (let i = 0; i < parts.length - 1; i++) {
        const part = parts[i];
        if (!isSafeKey(part)) {
            return { Ok: false, Error: `Invalid or forbidden table key "${part}" on line ${lineNumber}.` };
        }
        const existing = cursor[part];
        if (existing === undefined) {
            const next = Object.create(null) as TomlTable;
            cursor[part] = next;
            cursor = next;
        } else if (isPlainTable(existing)) {
            cursor = existing;
        } else if (isTableArray(existing) && existing.length > 0) {
            cursor = existing[existing.length - 1];
        } else {
            return { Ok: false, Error: `Table key "${part}" conflicts with existing value on line ${lineNumber}.` };
        }
    }

    const leaf = parts[parts.length - 1];
    if (!isSafeKey(leaf)) {
        return { Ok: false, Error: `Invalid or forbidden table key "${leaf}" on line ${lineNumber}.` };
    }
    const existingLeaf = cursor[leaf];
    const nextItem = Object.create(null) as TomlTable;
    if (existingLeaf === undefined) {
        cursor[leaf] = [nextItem];
        return { Ok: true, Table: nextItem };
    }
    if (isTableArray(existingLeaf)) {
        existingLeaf.push(nextItem);
        return { Ok: true, Table: nextItem };
    }
    return { Ok: false, Error: `Array-of-tables key "${leaf}" conflicts with existing value on line ${lineNumber}.` };
}

function parseKeyValueLine(
    trimmed: string,
    lineNumber: number,
    table: TomlTable,
    lines: string[],
    currentIndex: number,
    limits: HarborSecurityLimits,
): { Ok: boolean; NextIndex: number; Error?: string } {
    const eqIndex = findEqualsOutsideQuotes(trimmed);
    if (eqIndex <= 0) {
        return { Ok: false, NextIndex: currentIndex, Error: `Expected "key = value" on line ${lineNumber}.` };
    }
    const rawKey = trimmed.slice(0, eqIndex).trim();
    if (!isSafeKey(rawKey)) {
        return { Ok: false, NextIndex: currentIndex, Error: `Invalid or forbidden key "${rawKey}" on line ${lineNumber}.` };
    }
    if (Object.prototype.hasOwnProperty.call(table, rawKey)) {
        return { Ok: false, NextIndex: currentIndex, Error: `Duplicate key "${rawKey}" on line ${lineNumber}.` };
    }
    const rawValue = trimmed.slice(eqIndex + 1).trim();
    if (rawValue.startsWith('"""')) {
        return parseMultilineBasicString(rawKey, rawValue, table, lines, currentIndex, lineNumber);
    }
    if (rawValue.startsWith('[')) {
        const collected = collectMultilineArray(rawValue, lines, currentIndex, lineNumber, limits);
        if (!collected.Ok || collected.Value === undefined) {
            return { Ok: false, NextIndex: currentIndex, Error: collected.Error };
        }
        const parsedArray = parseArrayValue(collected.Value.slice(1, -1), lineNumber, limits, 1);
        if (!parsedArray.Ok || parsedArray.Value === undefined) {
            return { Ok: false, NextIndex: currentIndex, Error: parsedArray.Error };
        }
        table[rawKey] = parsedArray.Value;
        return { Ok: true, NextIndex: collected.NextIndex };
    }
    if (rawValue.startsWith('{') && rawValue.endsWith('}')) {
        const parsedTable = parseInlineTable(rawValue.slice(1, -1), lineNumber, limits, 1);
        if (!parsedTable.Ok || !parsedTable.Value) {
            return { Ok: false, NextIndex: currentIndex, Error: parsedTable.Error };
        }
        table[rawKey] = parsedTable.Value;
        return { Ok: true, NextIndex: currentIndex };
    }
    const parsed = parseTomlValue(rawValue, lineNumber, limits, 0);
    if (!parsed.Ok || parsed.Value === undefined) {
        return { Ok: false, NextIndex: currentIndex, Error: parsed.Error };
    }
    table[rawKey] = parsed.Value;
    return { Ok: true, NextIndex: currentIndex };
}

function collectMultilineArray(
    initialValue: string,
    lines: string[],
    startIndex: number,
    lineNumber: number,
    limits: HarborSecurityLimits,
): { Ok: boolean; Value?: string; NextIndex: number; Error?: string } {
    const check = scanBracketDepth(initialValue, 0, limits.MaxTomlDepth);
    if (check.Error) {
        return { Ok: false, NextIndex: startIndex, Error: `Malformed array on line ${lineNumber}: ${check.Error}` };
    }
    if (check.Depth === 0 && check.EndedAt === initialValue.length - 1) {
        return { Ok: true, Value: initialValue, NextIndex: startIndex };
    }
    if (check.Depth === 0) {
        return { Ok: false, NextIndex: startIndex, Error: `Unexpected trailing content after array on line ${lineNumber}.` };
    }
    const parts: string[] = [initialValue];
    let depth = check.Depth;
    for (let next = startIndex + 1; next < lines.length; next++) {
        const piece = stripTomlComment(lines[next]).trim();
        if (piece.length === 0) {
            continue;
        }
        parts.push(piece);
        const step = scanBracketDepth(piece, depth, limits.MaxTomlDepth);
        if (step.Error) {
            return { Ok: false, NextIndex: startIndex, Error: `Malformed array on line ${next + 1}: ${step.Error}` };
        }
        depth = step.Depth;
        if (depth === 0) {
            if (step.EndedAt !== piece.length - 1) {
                return { Ok: false, NextIndex: startIndex, Error: `Unexpected trailing content after array on line ${next + 1}.` };
            }
            return { Ok: true, Value: parts.join(' '), NextIndex: next };
        }
    }
    return { Ok: false, NextIndex: startIndex, Error: `Unterminated array starting on line ${lineNumber}.` };
}

function scanBracketDepth(
    fragment: string,
    initialDepth = 0,
    maxDepth = Infinity,
): { Depth: number; EndedAt: number; Error?: string } {
    let depth = initialDepth;
    let quote: '"' | "'" | null = null;
    let escaped = false;
    let endedAt = -1;
    for (let i = 0; i < fragment.length; i++) {
        const ch = fragment[i];
        if (escaped) {
            escaped = false;
            continue;
        }
        if (ch === '\\' && quote === '"') {
            escaped = true;
            continue;
        }
        if ((ch === '"' || ch === "'") && quote === null) {
            quote = ch;
            continue;
        }
        if (ch === quote) {
            quote = null;
            continue;
        }
        if (quote !== null) {
            continue;
        }
        if (ch === '[') {
            depth += 1;
            if (depth > maxDepth) {
                return { Depth: depth, EndedAt: i, Error: `array nesting depth exceeds limit of ${maxDepth}` };
            }
        } else if (ch === ']') {
            depth -= 1;
            if (depth < 0) {
                return { Depth: depth, EndedAt: i, Error: 'unexpected closing bracket' };
            }
            if (depth === 0) {
                endedAt = i;
            }
        }
    }
    return { Depth: depth, EndedAt: endedAt };
}

function parseMultilineBasicString(
    key: string,
    rawStart: string,
    table: TomlTable,
    lines: string[],
    startIndex: number,
    lineNumber: number,
): { Ok: boolean; NextIndex: number; Error?: string } {
    const afterOpen = rawStart.slice(3);
    const sameLineClose = afterOpen.indexOf('"""');
    if (sameLineClose >= 0) {
        const unescaped = unescapeBasicString(afterOpen.slice(0, sameLineClose), lineNumber);
        if (!unescaped.Ok || unescaped.Value === undefined) {
            return { Ok: false, NextIndex: startIndex, Error: unescaped.Error };
        }
        table[key] = unescaped.Value;
        return { Ok: true, NextIndex: startIndex };
    }
    const chunks: string[] = afterOpen.length > 0 ? [afterOpen] : [];
    for (let next = startIndex + 1; next < lines.length; next++) {
        const line = lines[next];
        const closePos = line.indexOf('"""');
        if (closePos >= 0) {
            chunks.push(line.slice(0, closePos));
            const unescaped = unescapeBasicString(chunks.join('\n'), lineNumber);
            if (!unescaped.Ok || unescaped.Value === undefined) {
                return { Ok: false, NextIndex: startIndex, Error: unescaped.Error };
            }
            table[key] = unescaped.Value;
            return { Ok: true, NextIndex: next };
        }
        chunks.push(line);
    }
    return { Ok: false, NextIndex: startIndex, Error: `Unterminated multiline string starting on line ${lineNumber}.` };
}

function parseTomlValue(
    raw: string,
    lineNumber: number,
    limits: HarborSecurityLimits,
    depth: number,
): { Ok: boolean; Value?: TomlValue; Error?: string } {
    if (raw === 'true') return { Ok: true, Value: true };
    if (raw === 'false') return { Ok: true, Value: false };
    if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
        return parseBasicStringLiteral(raw.slice(1, -1), lineNumber);
    }
    if (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) {
        const inner = raw.slice(1, -1);
        if (inner.includes("'")) {
            return { Ok: false, Error: `Unexpected single quote in literal string on line ${lineNumber}.` };
        }
        return { Ok: true, Value: inner };
    }
    if (raw.startsWith('[') && raw.endsWith(']')) {
        return parseScalarArray(raw.slice(1, -1), lineNumber, limits, depth + 1);
    }
    if (INTEGER_REGEX.test(raw)) {
        const num = Number(raw.replace(/_/g, ''));
        if (!Number.isSafeInteger(num)) {
            return { Ok: false, Error: `Integer out of safe range on line ${lineNumber}.` };
        }
        return { Ok: true, Value: num };
    }
    if (FLOAT_REGEX.test(raw)) {
        const num = Number(raw.replace(/_/g, ''));
        if (!Number.isFinite(num)) {
            return { Ok: false, Error: `Non-finite float on line ${lineNumber}.` };
        }
        return { Ok: true, Value: num };
    }
    return { Ok: false, Error: `Invalid TOML value "${raw}" on line ${lineNumber}.` };
}

function parseBasicStringLiteral(
    inner: string,
    lineNumber: number,
): { Ok: boolean; Value?: string; Error?: string } {
    if (hasUnescapedQuote(inner)) {
        return { Ok: false, Error: `Unexpected unescaped quote in basic string on line ${lineNumber}.` };
    }
    return unescapeBasicString(inner, lineNumber);
}

function hasUnescapedQuote(inner: string): boolean {
    let escaped = false;
    for (let i = 0; i < inner.length; i++) {
        const ch = inner[i];
        if (escaped) {
            escaped = false;
            continue;
        }
        if (ch === '\\') {
            escaped = true;
            continue;
        }
        if (ch === '"') {
            return true;
        }
    }
    return false;
}

function parseArrayValue(
    inner: string,
    lineNumber: number,
    limits: HarborSecurityLimits,
    depth: number,
): { Ok: boolean; Value?: TomlScalar[] | TomlTable[]; Error?: string } {
    if (depth > limits.MaxTomlDepth) {
        return { Ok: false, Error: `Array/table nesting depth exceeds limit on line ${lineNumber}.` };
    }
    const trimmed = inner.trim();
    if (trimmed.length === 0) {
        return { Ok: true, Value: [] };
    }
    const items = splitTopLevelItems(trimmed, ',');
    const scalars: TomlScalar[] = [];
    const tables: TomlTable[] = [];
    for (const item of items) {
        const clean = item.trim();
        if (clean.length === 0) continue;
        if (clean.startsWith('{') && clean.endsWith('}')) {
            if (scalars.length > 0) {
                return { Ok: false, Error: `Mixed inline tables and scalars in array on line ${lineNumber}.` };
            }
            const parsedTable = parseInlineTable(clean.slice(1, -1), lineNumber, limits, depth + 1);
            if (!parsedTable.Ok || !parsedTable.Value) {
                return { Ok: false, Error: parsedTable.Error };
            }
            tables.push(parsedTable.Value);
            continue;
        }
        if (tables.length > 0) {
            return { Ok: false, Error: `Mixed inline tables and scalars in array on line ${lineNumber}.` };
        }
        const parsed = parseTomlValue(clean, lineNumber, limits, depth);
        if (!parsed.Ok || parsed.Value === undefined || Array.isArray(parsed.Value)) {
            return {
                Ok: false,
                Error: parsed.Ok ? `Invalid array element "${clean}" on line ${lineNumber}.` : parsed.Error,
            };
        }
        scalars.push(parsed.Value);
    }
    return { Ok: true, Value: tables.length > 0 ? tables : scalars };
}

function parseInlineTable(
    inner: string,
    lineNumber: number,
    limits: HarborSecurityLimits,
    depth: number,
): { Ok: boolean; Value?: TomlTable; Error?: string } {
    if (depth > limits.MaxTomlDepth) {
        return { Ok: false, Error: `Inline table nesting depth exceeds limit on line ${lineNumber}.` };
    }
    const table: TomlTable = Object.create(null) as TomlTable;
    const trimmed = inner.trim();
    if (trimmed.length === 0) {
        return { Ok: true, Value: table };
    }
    const pairs = splitTopLevelItems(trimmed, ',');
    for (const pair of pairs) {
        const clean = pair.trim();
        if (clean.length === 0) continue;
        const eqIndex = findEqualsOutsideQuotes(clean);
        if (eqIndex <= 0) {
            return { Ok: false, Error: `Expected "key = value" inside inline table on line ${lineNumber}.` };
        }
        const rawKey = clean.slice(0, eqIndex).trim();
        if (!isSafeKey(rawKey)) {
            return { Ok: false, Error: `Invalid or forbidden key "${rawKey}" inside inline table on line ${lineNumber}.` };
        }
        if (Object.prototype.hasOwnProperty.call(table, rawKey)) {
            return { Ok: false, Error: `Duplicate key "${rawKey}" inside inline table on line ${lineNumber}.` };
        }
        const rawValue = clean.slice(eqIndex + 1).trim();
        if (rawValue.startsWith('{') && rawValue.endsWith('}')) {
            const nested = parseInlineTable(rawValue.slice(1, -1), lineNumber, limits, depth + 1);
            if (!nested.Ok || !nested.Value) {
                return { Ok: false, Error: nested.Error };
            }
            table[rawKey] = nested.Value;
        } else if (rawValue.startsWith('[') && rawValue.endsWith(']')) {
            const arr = parseArrayValue(rawValue.slice(1, -1), lineNumber, limits, depth + 1);
            if (!arr.Ok || arr.Value === undefined) {
                return { Ok: false, Error: arr.Error };
            }
            table[rawKey] = arr.Value;
        } else {
            const parsed = parseTomlValue(rawValue, lineNumber, limits, depth);
            if (!parsed.Ok || parsed.Value === undefined) {
                return { Ok: false, Error: parsed.Error };
            }
            table[rawKey] = parsed.Value;
        }
    }
    return { Ok: true, Value: table };
}

function parseScalarArray(
    inner: string,
    lineNumber: number,
    limits: HarborSecurityLimits,
    depth: number,
): { Ok: boolean; Value?: TomlScalar[]; Error?: string } {
    if (depth > limits.MaxTomlDepth) {
        return { Ok: false, Error: `Array nesting depth exceeds limit on line ${lineNumber}.` };
    }
    const trimmed = inner.trim();
    if (trimmed.length === 0) {
        return { Ok: true, Value: [] };
    }
    const items = splitTopLevelItems(trimmed, ',');
    const result: TomlScalar[] = [];
    for (const item of items) {
        const clean = item.trim();
        if (clean.length === 0) continue;
        const parsed = parseTomlValue(clean, lineNumber, limits, depth);
        if (!parsed.Ok || parsed.Value === undefined || Array.isArray(parsed.Value)) {
            return {
                Ok: false,
                Error: parsed.Ok ? `Invalid array element "${clean}" on line ${lineNumber}.` : parsed.Error,
            };
        }
        result.push(parsed.Value);
    }
    return { Ok: true, Value: result };
}

function splitTopLevelItems(input: string, delimiter: string): string[] {
    const items: string[] = [];
    let current = '';
    let quote: '"' | "'" | null = null;
    let escaped = false;
    let bracketDepth = 0;
    let braceDepth = 0;
    for (const ch of input) {
        if (escaped) {
            current += ch;
            escaped = false;
            continue;
        }
        if (ch === '\\' && quote === '"') {
            current += ch;
            escaped = true;
            continue;
        }
        if ((ch === '"' || ch === "'") && quote === null) {
            quote = ch;
            current += ch;
            continue;
        }
        if (ch === quote) {
            quote = null;
            current += ch;
            continue;
        }
        if (quote === null) {
            if (ch === '[') bracketDepth += 1;
            else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1;
            else if (ch === '{') braceDepth += 1;
            else if (ch === '}' && braceDepth > 0) braceDepth -= 1;
            else if (ch === delimiter && bracketDepth === 0 && braceDepth === 0) {
                items.push(current);
                current = '';
                continue;
            }
        }
        current += ch;
    }
    items.push(current);
    return items;
}

function stripTomlComment(line: string): string {
    let quote: '"' | "'" | null = null;
    let escaped = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (escaped) {
            escaped = false;
            continue;
        }
        if (ch === '\\' && quote === '"') {
            escaped = true;
            continue;
        }
        if ((ch === '"' || ch === "'") && quote === null) {
            quote = ch;
            continue;
        }
        if (ch === quote) {
            quote = null;
            continue;
        }
        if (ch === '#' && quote === null) {
            return line.slice(0, i);
        }
    }
    return line;
}

function findEqualsOutsideQuotes(line: string): number {
    let quote: '"' | "'" | null = null;
    let escaped = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (escaped) {
            escaped = false;
            continue;
        }
        if (ch === '\\' && quote === '"') {
            escaped = true;
            continue;
        }
        if ((ch === '"' || ch === "'") && quote === null) {
            quote = ch;
        } else if (ch === quote) {
            quote = null;
        } else if (ch === '=' && quote === null) {
            return i;
        }
    }
    return -1;
}

function unescapeBasicString(
    value: string,
    lineNumber: number,
): { Ok: boolean; Value?: string; Error?: string } {
    let output = '';
    for (let i = 0; i < value.length; i++) {
        const ch = value[i];
        if (ch !== '\\') {
            output += ch;
            continue;
        }
        if (i + 1 >= value.length) {
            return { Ok: false, Error: `Unterminated escape sequence in TOML string on line ${lineNumber}.` };
        }
        const next = value[i + 1];
        i += 1;
        if (next === 'n') output += '\n';
        else if (next === 'r') output += '\r';
        else if (next === 't') output += '\t';
        else if (next === 'b') output += '\b';
        else if (next === 'f') output += '\f';
        else if (next === '"') output += '"';
        else if (next === '\\') output += '\\';
        else if (next === 'u' || next === 'U') {
            const hexLen = next === 'u' ? 4 : 8;
            const hex = value.slice(i + 1, i + 1 + hexLen);
            if (!new RegExp(`^[0-9A-Fa-f]{${hexLen}}$`).test(hex)) {
                return { Ok: false, Error: `Invalid unicode escape "\\${next}${hex}" on line ${lineNumber}.` };
            }
            const codePoint = parseInt(hex, 16);
            if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
                return { Ok: false, Error: `Invalid unicode scalar "\\${next}${hex}" on line ${lineNumber}.` };
            }
            output += String.fromCodePoint(codePoint);
            i += hexLen;
        } else {
            return { Ok: false, Error: `Invalid escape sequence "\\${next}" on line ${lineNumber}.` };
        }
    }
    return { Ok: true, Value: output };
}

function escapeBasicString(value: string): string {
    return value
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\x08/g, '\\b')
        .replace(/\f/g, '\\f')
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '\\r')
        .replace(/\t/g, '\\t');
}

function isSafeKey(key: string): boolean {
    return key.length > 0 && BARE_KEY_REGEX.test(key) && !FORBIDDEN_KEYS.has(key);
}

function isPlainTable(value: TomlValue | TomlTable | TomlTable[]): value is TomlTable {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTableArray(value: TomlValue | TomlTable | TomlTable[]): value is TomlTable[] {
    return Array.isArray(value) && value.every(item => typeof item === 'object' && item !== null && !Array.isArray(item));
}

/**
 * Serializes a shallow section-based TOML table into deterministic canonical TOML text.
 */
export function SerializeTomlSafe(doc: TomlTable): string {
    const sections: string[] = [];
    for (const [sectionName, sectionValue] of Object.entries(doc)) {
        if (!isPlainTable(sectionValue) || !isSafeKey(sectionName)) {
            continue;
        }
        const entries = Object.entries(sectionValue).filter(
            ([key, val]) => isSafeKey(key) && val !== undefined && !isPlainTable(val) && !isTableArray(val),
        );
        if (entries.length === 0) {
            continue;
        }
        const lines: string[] = [`[${sectionName}]`];
        for (const [key, val] of entries) {
            lines.push(`${key} = ${formatTomlValue(val as TomlValue)}`);
        }
        sections.push(lines.join('\n'));
    }
    return `${sections.join('\n\n')}\n`;
}

function formatTomlValue(value: TomlValue): string {
    if (Array.isArray(value)) {
        return `[${value.map(item => formatScalar(item)).join(', ')}]`;
    }
    return formatScalar(value);
}

function formatScalar(value: TomlScalar): string {
    if (typeof value === 'string') {
        return `"${escapeBasicString(value)}"`;
    }
    if (typeof value === 'boolean') {
        return value ? 'true' : 'false';
    }
    return String(value);
}
