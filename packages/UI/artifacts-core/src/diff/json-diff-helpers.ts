/**
 * Pure L0 JSON recursive-expansion and structural deep-diff helpers with 100% behavioral parity
 * with `@memberjunction/global`'s `ParseJSONRecursive({ extractInlineJson: true })` and `DeepDiffer`.
 *
 * Zero framework, zero DOM, and zero MemberJunction runtime dependencies.
 */

export interface DeepJsonChange {
  Path: string;
  Status: 'added' | 'removed' | 'modified';
  OldValue: unknown;
  NewValue: unknown;
  Description: string;
}

interface FencedJsonBlock {
  Whole: string;
  Body: string;
}

const JSON_FENCE_OPEN = '```json';
const FENCE_CLOSE = '\n```';

const DEFAULT_MAX_DEEP_DIFF_DEPTH = 14; // Matches legacy ArtifactVersionDiffService DeepDiffer maxDepth
const DEFAULT_MAX_DESCRIPTION_STRING_LEN = 500; // Matches legacy ArtifactVersionDiffService DeepDiffer maxStringLength
const DEFAULT_MAX_RECURSIVE_JSON_DEPTH = 25; // Matches legacy ArtifactVersionDiffService ParseJSONRecursive maxDepth

/**
 * Linear-time finder for the first ```` ```json ... ``` ```` fence in `str`, matching
 * `@memberjunction/global`'s `FindJsonFence` without quadratic backtracking.
 */
function findJsonFence(str: string): FencedJsonBlock | null {
  const lastClose = str.lastIndexOf(FENCE_CLOSE);
  let open = str.indexOf(JSON_FENCE_OPEN);
  while (open !== -1) {
    const block = matchJsonFenceAt(str, open, lastClose);
    if (block) {
      return block;
    }
    open = str.indexOf(JSON_FENCE_OPEN, open + 1);
  }
  return null;
}

function matchJsonFenceAt(str: string, open: number, lastClose: number): FencedJsonBlock | null {
  let pos = open + JSON_FENCE_OPEN.length;
  let lastNewline = -1;
  let prevNewline = -1;
  while (pos < str.length && /\s/.test(str[pos])) {
    if (str[pos] === '\n') {
      prevNewline = lastNewline;
      lastNewline = pos;
    }
    pos++;
  }
  if (lastNewline === -1) {
    return null;
  }
  if (lastClose > lastNewline) {
    const close = str.indexOf(FENCE_CLOSE, lastNewline + 1);
    return {
      Whole: str.substring(open, close + FENCE_CLOSE.length),
      Body: str.substring(lastNewline + 1, close),
    };
  }
  if (prevNewline !== -1 && lastClose === lastNewline) {
    return {
      Whole: str.substring(open, lastNewline + FENCE_CLOSE.length),
      Body: str.substring(prevNewline + 1, lastNewline),
    };
  }
  return null;
}

function tryExtractInlineJson(str: string, maxDepth: number, depth: number): unknown {
  const codeBlock = findJsonFence(str);
  if (codeBlock) {
    try {
      const parsedJson: unknown = JSON.parse(codeBlock.Body);
      return {
        text: str.replace(codeBlock.Whole, '').trim(),
        json: parseJsonRecursiveWithDepth(parsedJson, maxDepth, depth + 1),
      };
    } catch {
      // Fall through to raw brace/bracket search
    }
  }

  const jsonStartIndex = str.search(/[{[]/);
  if (jsonStartIndex !== -1) {
    const possibleJson = str.substring(jsonStartIndex);
    try {
      const parsedJson: unknown = JSON.parse(possibleJson);
      const textBefore = str.substring(0, jsonStartIndex).trim();
      return {
        text: textBefore || undefined,
        json: parseJsonRecursiveWithDepth(parsedJson, maxDepth, depth + 1),
      };
    } catch {
      // Not valid trailing JSON
    }
  }

  return str;
}

function recursiveReplaceString(str: string, maxDepth: number, depth: number): unknown {
  const trimmed = str.trim();
  if (trimmed.length > 0 && (trimmed[0] === '{' || trimmed[0] === '[' || trimmed[0] === '"')) {
    try {
      const parsed: unknown = JSON.parse(str);
      if (parsed === str) {
        return str;
      }
      if (parsed !== null && typeof parsed === 'object') {
        return parseJsonRecursiveWithDepth(parsed, maxDepth, depth + 1);
      }
      return parsed;
    } catch {
      // Fall through to inline JSON extraction
    }
  }

  return tryExtractInlineJson(str, maxDepth, depth);
}

function recursiveReplaceValue(value: unknown, maxDepth: number, depth: number): unknown {
  if (typeof value === 'string') {
    return recursiveReplaceString(value, maxDepth, depth);
  }
  if (Array.isArray(value)) {
    const out = new Array<unknown>(value.length);
    for (let i = 0; i < value.length; i++) {
      out[i] = recursiveReplaceValue(value[i], maxDepth, depth + 1);
    }
    return out;
  }
  if (value !== null && typeof value === 'object') {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(src)) {
      out[key] = recursiveReplaceValue(src[key], maxDepth, depth + 1);
    }
    return out;
  }
  return value;
}

function parseJsonRecursiveWithDepth(obj: unknown, maxDepth: number, depth: number): unknown {
  if (depth >= maxDepth || obj === null || obj === undefined || typeof obj !== 'object') {
    return obj;
  }
  return recursiveReplaceValue(obj, maxDepth, depth);
}

/**
 * Recursively expands JSON strings (including JSON-quoted strings, fenced ```` ```json ````
 * blocks, and prefix-text + trailing JSON) matching `ParseJSONRecursive(obj, { extractInlineJson: true })`.
 */
export function ParseJsonRecursiveWithInline(
  obj: unknown,
  maxDepth: number = DEFAULT_MAX_RECURSIVE_JSON_DEPTH,
): unknown {
  return parseJsonRecursiveWithDepth(obj, maxDepth, 0);
}

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return value !== null && (typeof value === 'object' || typeof value === 'function');
}

function getValueDescription(value: unknown, maxStringLength: number): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  const kind = typeof value;
  if (kind === 'string') {
    const str = value as string;
    return str.length > maxStringLength ? `"${str.substring(0, maxStringLength)}..."` : `"${str}"`;
  }
  if (kind === 'number' || kind === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value)) {
    return `Array[${value.length}]`;
  }
  if (isObjectLike(value)) {
    const keyCount = Object.keys(value).length;
    return `Object{${keyCount} ${keyCount === 1 ? 'key' : 'keys'}}`;
  }
  return String(value);
}

function describeValue(value: unknown, maxStringLength: number, prefix?: string): string {
  const desc = getValueDescription(value, maxStringLength);
  return prefix ? `${prefix} ${desc}` : desc;
}

function diffArrays(
  oldArray: unknown[],
  newArray: unknown[],
  path: string[],
  changes: DeepJsonChange[],
  depth: number,
  maxDepth: number,
  maxStringLength: number,
): void {
  if (oldArray.length !== newArray.length) {
    changes.push({
      Path: path.join('.') || 'root',
      Status: 'modified',
      OldValue: `Array[${oldArray.length}]`,
      NewValue: `Array[${newArray.length}]`,
      Description: `Array length changed from ${oldArray.length} to ${newArray.length}`,
    });
  }

  const maxLength = Math.max(oldArray.length, newArray.length);
  for (let i = 0; i < maxLength; i++) {
    path.push(`[${i}]`);
    if (i < oldArray.length && i < newArray.length) {
      generateDeepDiff(oldArray[i], newArray[i], path, changes, depth + 1, maxDepth, maxStringLength);
    } else if (i < oldArray.length) {
      changes.push({
        Path: path.join('.'),
        Status: 'removed',
        OldValue: oldArray[i],
        NewValue: undefined,
        Description: describeValue(oldArray[i], maxStringLength, 'Removed'),
      });
    } else {
      changes.push({
        Path: path.join('.'),
        Status: 'added',
        OldValue: undefined,
        NewValue: newArray[i],
        Description: describeValue(newArray[i], maxStringLength, 'Added'),
      });
    }
    path.pop();
  }
}

function diffObjects(
  oldObj: Record<string, unknown>,
  newObj: Record<string, unknown>,
  path: string[],
  changes: DeepJsonChange[],
  depth: number,
  maxDepth: number,
  maxStringLength: number,
): void {
  for (const key of Object.keys(oldObj)) {
    path.push(key);
    generateDeepDiff(oldObj[key], newObj[key], path, changes, depth + 1, maxDepth, maxStringLength);
    path.pop();
  }

  for (const key of Object.keys(newObj)) {
    if (!Object.prototype.hasOwnProperty.call(oldObj, key)) {
      path.push(key);
      generateDeepDiff(undefined, newObj[key], path, changes, depth + 1, maxDepth, maxStringLength);
      path.pop();
    }
  }
}

function generateDeepDiff(
  oldValue: unknown,
  newValue: unknown,
  path: string[],
  changes: DeepJsonChange[],
  depth: number,
  maxDepth: number,
  maxStringLength: number,
): void {
  if (depth > maxDepth) {
    return;
  }
  if (oldValue === newValue) {
    return;
  }
  if (oldValue === undefined && newValue !== undefined) {
    changes.push({
      Path: path.join('.') || 'root',
      Status: 'added',
      OldValue: undefined,
      NewValue: newValue,
      Description: describeValue(newValue, maxStringLength, 'Added'),
    });
    return;
  }
  if (oldValue !== undefined && newValue === undefined) {
    changes.push({
      Path: path.join('.') || 'root',
      Status: 'removed',
      OldValue: oldValue,
      NewValue: undefined,
      Description: describeValue(oldValue, maxStringLength, 'Removed'),
    });
    return;
  }
  if (Array.isArray(oldValue) && Array.isArray(newValue)) {
    diffArrays(oldValue, newValue, path, changes, depth, maxDepth, maxStringLength);
    return;
  }
  if (isObjectLike(oldValue) && isObjectLike(newValue)) {
    diffObjects(oldValue, newValue, path, changes, depth, maxDepth, maxStringLength);
    return;
  }
  changes.push({
    Path: path.join('.') || 'root',
    Status: 'modified',
    OldValue: oldValue,
    NewValue: newValue,
    Description: `Changed from ${describeValue(oldValue, maxStringLength)} to ${describeValue(newValue, maxStringLength)}`,
  });
}

/**
 * Pure L0 deep structural JSON diff matching `@memberjunction/global`'s `DeepDiffer`
 * (`includeUnchanged: false`, `maxDepth: 14`, `maxStringLength: 500`, `includeArrayIndices: true`).
 */
export function ComputeDeepJsonChanges(
  oldValue: unknown,
  newValue: unknown,
  maxDepth: number = DEFAULT_MAX_DEEP_DIFF_DEPTH,
  maxStringLength: number = DEFAULT_MAX_DESCRIPTION_STRING_LEN,
): DeepJsonChange[] {
  const changes: DeepJsonChange[] = [];
  generateDeepDiff(oldValue, newValue, [], changes, 0, maxDepth, maxStringLength);
  changes.sort((a, b) => a.Path.localeCompare(b.Path));
  return changes;
}
