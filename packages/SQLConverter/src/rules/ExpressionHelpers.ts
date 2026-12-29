/**
 * Expression-level conversion helpers shared across multiple rules.
 * Started as a port of the Python converter (convert_identifiers, convert_date_functions,
 * convert_charindex, convert_stuff, convert_string_concat, convert_iif, convert_top_to_limit,
 * etc.); later helpers were written here directly and have no Python counterpart.
 */
import { ResolveInlineType } from './TypeResolver.js';
import { GAP_MARKER_NEEDS_HAND_AUTHORING } from './types.js';

/** Cross-line SQL lexical state for line-by-line scanners. */
export interface SqlScanState {
  InString: boolean;
  InBlockComment: boolean;
}

/**
 * Advance SQL lexical state (single-quoted string literal and block comment) across one line.
 * Respects `''` escaped quotes inside strings, skips `--` line comments outside strings and
 * block comments, and ignores quote delimiters inside comments.
 */
export function AdvanceSqlScanState(line: string, state: SqlScanState): SqlScanState {
  let inString = state.InString;
  let inBlockComment = state.InBlockComment;
  let i = 0;

  while (i < line.length) {
    if (inBlockComment) {
      if (line[i] === '*' && line[i + 1] === '/') {
        inBlockComment = false;
        i += 2;
      } else {
        i++;
      }
      continue;
    }

    if (inString) {
      if (line[i] === "'") {
        if (line[i + 1] === "'") {
          i += 2;
          continue;
        }
        inString = false;
      }
      i++;
      continue;
    }

    if (line[i] === '-' && line[i + 1] === '-') {
      return { InString: inString, InBlockComment: inBlockComment };
    }
    if (line[i] === '/' && line[i + 1] === '*') {
      inBlockComment = true;
      i += 2;
      continue;
    }
    if (line[i] === "'") {
      inString = true;
    }
    i++;
  }

  return { InString: inString, InBlockComment: inBlockComment };
}

/**
 * Split SQL into segments of code, string literals, and comments.
 * String literals (single-quoted, with '' escaping) and comments (-- and block)
 * are returned as separate segments so transformations can skip them.
 */
function segmentSQL(sql: string): Array<{ text: string; type: 'code' | 'string' | 'comment' }> {
  const segments: Array<{ text: string; type: 'code' | 'string' | 'comment' }> = [];
  let current = '';
  let inString = false;
  let inBlockComment = false;

  for (let i = 0; i < sql.length; i++) {
    if (inBlockComment) {
      current += sql[i];
      if (sql[i] === '*' && i + 1 < sql.length && sql[i + 1] === '/') {
        current += '/';
        i++;
        segments.push({ text: current, type: 'comment' });
        current = '';
        inBlockComment = false;
      }
      continue;
    }

    if (inString) {
      current += sql[i];
      if (sql[i] === "'" && i + 1 < sql.length && sql[i + 1] === "'") {
        current += "'";
        i++;
      } else if (sql[i] === "'") {
        segments.push({ text: current, type: 'string' });
        current = '';
        inString = false;
      }
      continue;
    }

    if (sql[i] === '-' && i + 1 < sql.length && sql[i + 1] === '-') {
      segments.push({ text: current, type: 'code' });
      const lineEnd = sql.indexOf('\n', i);
      if (lineEnd === -1) {
        segments.push({ text: sql.slice(i), type: 'comment' });
        current = '';
        i = sql.length - 1;
      } else {
        segments.push({ text: sql.slice(i, lineEnd), type: 'comment' });
        current = '\n';
        i = lineEnd;
      }
      continue;
    }

    if (sql[i] === '/' && i + 1 < sql.length && sql[i + 1] === '*') {
      segments.push({ text: current, type: 'code' });
      current = '/*';
      i++;
      inBlockComment = true;
      continue;
    }

    if (sql[i] === "'") {
      segments.push({ text: current, type: 'code' });
      current = "'";
      inString = true;
      continue;
    }

    current += sql[i];
  }
  if (current) segments.push({ text: current, type: inString ? 'string' : inBlockComment ? 'comment' : 'code' });
  return segments;
}

/**
 * Apply a transformation function only to SQL code segments,
 * preserving string literals and comments unchanged.
 */
export function TransformCodeOnly(sql: string, transform: (code: string) => string): string {
  return segmentSQL(sql).map(seg => {
    if (seg.type !== 'code') return seg.text;
    return transform(seg.text);
  }).join('');
}

/** @deprecated Use {@link TransformCodeOnly}. */
export function transformCodeOnly(sql: string, transform: (code: string) => string): string {
  return TransformCodeOnly(sql, transform);
}

/**
 * Escape every regex metacharacter in `literal` so it can be interpolated into a
 * `RegExp` and match itself.
 *
 * The configured schema name is data, not pattern: SQL Server and PostgreSQL both
 * permit `$` in an identifier, and interpolating one raw silently changes what the
 * pattern means — a `$` becomes an end-anchor, so the pattern matches nothing and
 * the conversion quietly emits nothing. See issue #3171.
 */
export function EscapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** @deprecated Use {@link EscapeRegExp}. */
export function escapeRegExp(literal: string): string {
  return EscapeRegExp(literal);
}

/**
 * Remove comments, keeping code and string literals intact.
 *
 * Use this before matching a pattern that decides what a batch IS or what it names. Matching the
 * raw batch means a comment can win — a migration that documents itself above a statement gets the
 * prose matched instead of the code, and the rule acts on a word from the comment.
 */
export function StripComments(sql: string): string {
  return segmentSQL(sql)
    .map((seg) => (seg.type === 'comment' ? '' : seg.text))
    .join('');
}

/**
 * Return only SQL code segments, replacing single-quoted string literals and comments
 * (`--` and block) with spaces so adjacent tokens never fuse.
 */
export function ExtractCodeOnly(sql: string): string {
  return segmentSQL(sql)
    .map((seg) => (seg.type === 'code' ? seg.text : ' '))
    .join('');
}

/**
 * Quote constraint names that contain uppercase, so they survive PostgreSQL's folding.
 *
 * T-SQL is case-insensitive and CodeGen emits constraint names unquoted, so PostgreSQL folds them
 * to lowercase at both definition and lookup. That is self-consistent only while EVERY site agrees.
 * It is shared between CREATE TABLE (inline constraints) and ALTER TABLE (ADD / DROP CONSTRAINT)
 * because those two disagreeing is what breaks: an unquoted CREATE registers `ck_payment_status`
 * while a quoted `DROP CONSTRAINT "CK_Payment_Status"` misses it, and the ADD that follows then
 * succeeds under the case-preserved name — leaving BOTH constraints on the table, so the original
 * narrower one keeps rejecting exactly the rows the migration was written to allow. Nothing fails
 * loudly; the only trace is one non-fatal error in the install log.
 *
 * The `IF EXISTS` exclusion is load-bearing, not defensive. `DROP CONSTRAINT IF EXISTS Foo` puts
 * the keyword `IF` exactly where a constraint name otherwise sits, so the bare pattern captures
 * `IF` as the name, sees an uppercase letter, and emits:
 *
 *     ALTER TABLE __mj."Foo" DROP CONSTRAINT "IF" EXISTS "CK_Foo_Bar";
 *
 * — which is a syntax error, on the one statement form whose whole purpose is to be safe to run.
 * Four of the five T-SQL migrations in the repo using that syntax converted broken. It predates
 * this rule's refactor, but this is the file that widened the pattern's reach to CREATE TABLE and
 * separately added a path that EMITS `DROP CONSTRAINT IF EXISTS`, so the collision now round-trips
 * through one module.
 */
export function QuoteConstraintNames(sql: string): string {
  return TransformCodeOnly(sql, (code) =>
    code.replace(/\bCONSTRAINT\s+(?!IF\s+EXISTS\b)([A-Za-z_]\w*)\b/gi, (match, name: string) =>
      (/[A-Z]/.test(name) ? `CONSTRAINT "${name}"` : match)));
}

/**
 * Make SQL Server default-constraint drops idempotent on PostgreSQL.
 *
 * PostgreSQL migrations define column defaults inline (`"Col" VARCHAR(20) NOT NULL DEFAULT 'X'`)
 * or via `ALTER COLUMN ... SET DEFAULT ...` without creating named `DF_*` constraint objects.
 * Rewriting `DROP CONSTRAINT "DF_..."` to `DROP CONSTRAINT IF EXISTS "DF_..."` prevents
 * `constraint "DF_..." of relation "..." does not exist` failures while still dropping any
 * explicitly named constraint if one exists.
 */
export function MakeDropDefaultConstraintIdempotent(sql: string): string {
  return TransformCodeOnly(sql, (code) =>
    code.replace(
      /\bDROP\s+CONSTRAINT\s+(?!IF\s+EXISTS\b)("?DF_[\w$]+"?)/gi,
      (_match, name: string) => {
        const quoted = name.startsWith('"') ? name : `"${name}"`;
        return `DROP CONSTRAINT IF EXISTS ${quoted}`;
      }
    )
  );
}

/**
 * Emit a DO-block that drops every overload of a function in a given schema.
 *
 * PG dispatches functions by `(name, ordered-arg-type-list)`. `CREATE OR
 * REPLACE FUNCTION` only replaces the body when the new signature exactly
 * matches the prior signature; adding (or renaming, or retyping) any
 * parameter creates a NEW overload alongside the old one. The result —
 * silent duplicate overloads that pile up across migrations until a caller
 * hits "function ... is not unique" at runtime.
 *
 * Emit this block immediately before any `CREATE OR REPLACE FUNCTION` in
 * generated migrations so the next CREATE always either replaces (matching
 * sig) or creates fresh (no prior overload). The block is idempotent — when
 * no overload exists the FOR loop iterates zero times.
 *
 * Used by ProcedureToFunctionRule and FunctionRule. Keeps the wording
 * identical across both so reviewers reading converter output recognize
 * the pattern at a glance.
 */
export function EmitDropOverloadsBlock(funcName: string, schema: string = '__mj'): string {
  return (
    `DO $$ DECLARE r record;\n` +
    `BEGIN\n` +
    `  FOR r IN SELECT oid::regprocedure AS sig FROM pg_proc\n` +
    `           WHERE proname = '${funcName}'\n` +
    `             AND pronamespace = '${schema}'::regnamespace\n` +
    `  LOOP EXECUTE 'DROP FUNCTION IF EXISTS ' || r.sig || ' CASCADE';\n` +
    `  END LOOP;\n` +
    `END $$;\n`
  );
}

/** @deprecated Use {@link EmitDropOverloadsBlock}. */
export function emitDropOverloadsBlock(funcName: string, schema: string = '__mj'): string {
  return EmitDropOverloadsBlock(funcName, schema);
}

/**
 * A T-SQL bracket identifier (`[ID]`, `[__mj]`, `[${mjSchema}]`) in code. The lookbehind skips
 * PostgreSQL subscripts and array literals (`proargtypes[0]`, `ARRAY[...]`, `(x)[1]`), whose `[`
 * follows a word character or a closing bracket, and the class needs a leading letter, so `[0]`
 * and `[]` never match.
 */
const TSQL_BRACKET_IDENTIFIER = /(?<![\w\])"'.$])\[[A-Za-z_$][\w ${}:]*\]/g;

/** Marks a match while scanning; never present in SQL text. */
const BRACKET_MATCH_SENTINEL = '\u0000';

/**
 * The lines of each dollar-quoted block (`$$ … $$`, `$tag$ … $tag$`) that still hold a T-SQL
 * bracket identifier in code, outside string literals and comments. Such a line cannot run on
 * PostgreSQL, and the PostProcessor's bracket pass skips dollar-quoted blocks on purpose, so a
 * rule that leaves one there produces a file that reports clean and fails on apply (#6074).
 */
export function FindBracketIdentifiersInDollarBlocks(sql: string): string[] {
  const found: string[] = [];
  for (const body of dollarQuotedBodies(sql)) {
    found.push(...bracketIdentifierLines(body));
  }
  return found;
}

/**
 * The bodies of the top-level dollar-quoted blocks in `sql`. A `$` inside a string literal or a
 * comment outside a block does not open one, so `'$5'` or `'${x}'` in data is never paired with
 * a later `$`.
 */
function dollarQuotedBodies(sql: string): string[] {
  const bodies: string[] = [];
  let i = 0;
  while (i < sql.length) {
    const next = skipNonCode(sql, i);
    if (next !== i) {
      i = next;
      continue;
    }
    const tag = sql[i] === '$' ? /^\$(?:[A-Za-z_]\w*)?\$/.exec(sql.slice(i))?.[0] : undefined;
    const end = tag ? sql.indexOf(tag, i + tag.length) : -1;
    if (tag && end >= 0) {
      bodies.push(sql.slice(i + tag.length, end));
      i = end + tag.length;
    } else {
      i++;
    }
  }
  return bodies;
}

/** The index just past the string literal or comment starting at `i`, or `i` when none starts there. */
function skipNonCode(sql: string, i: number): number {
  if (sql.startsWith('--', i)) {
    const lineEnd = sql.indexOf('\n', i);
    return lineEnd < 0 ? sql.length : lineEnd;
  }
  if (sql.startsWith('/*', i)) {
    const close = sql.indexOf('*/', i + 2);
    return close < 0 ? sql.length : close + 2;
  }
  if (sql[i] === "'") {
    let j = i + 1;
    while (j < sql.length) {
      if (sql[j] === "'" && sql[j + 1] === "'") {
        j += 2;
      } else if (sql[j] === "'") {
        return j + 1;
      } else {
        j++;
      }
    }
    return sql.length;
  }
  return i;
}

function bracketIdentifierLines(body: string): string[] {
  const marked = TransformCodeOnly(body, (code) => code.replace(TSQL_BRACKET_IDENTIFIER, (match) => BRACKET_MATCH_SENTINEL + match));
  return marked
    .split('\n')
    .filter((line) => line.includes(BRACKET_MATCH_SENTINEL))
    .map((line) => line.split(BRACKET_MATCH_SENTINEL).join('').trim());
}

/** Convert [schema].[name] bracket identifiers to schema."name" double-quote format.
 *  Also converts T-SQL temp table #name references to PostgreSQL equivalents.
 *  Skips content inside SQL string literals and comments. */
export function ConvertIdentifiers(sql: string): string {
  return TransformCodeOnly(sql, (code) => {
    // Temp table: CREATE TABLE #name → CREATE TEMP TABLE "name"
    code = code.replace(/\bCREATE\s+TABLE\s+#(\w+)/gi, 'CREATE TEMP TABLE "$1"');
    // Strip # from remaining temp object references: #name → "name"
    code = code.replace(/(?<!["\w])#(\w+)/g, '"$1"');
    // Replace [Schema].[Name] with Schema."Name" (any schema, not just __mj).
    // The schema stays UNQUOTED so PostgreSQL folds it to lowercase, matching the lowercase
    // schema `CREATE SCHEMA` produces (it is emitted unquoted too). The name is quoted because
    // object names are case-sensitive and MJ's are PascalCase.
    //
    // The schema part may be built from a migration placeholder — `[${mjSchema}_BizAppsCommon]`
    // is how an open app references a sibling app's schema. Those characters are not \w, so
    // without them here the whole bracket falls through to the blanket rule below and comes out
    // QUOTED: `"${mjSchema}_BizAppsCommon"`. At apply time the placeholder is substituted as
    // plain text, giving `"__mj_BizAppsCommon"` — a schema that does not exist, because the real
    // one folded to `__mj_bizappscommon` when it was created. Every cross-schema reference in
    // that file then fails, while the unbracketed references beside them resolve fine.
    code = code.replace(/\[([\w${}:]+)\]\.\[([^\]]+)\]/g, '$1."$2"');
    // Replace remaining [Name] with "Name"
    code = code.replace(/\[([^\]]+)\]/g, '"$1"');
    return code;
  });
}

/** @deprecated Use {@link ConvertIdentifiers}. */
export function convertIdentifiers(sql: string): string {
  return ConvertIdentifiers(sql);
}

interface ParenContextIndex {
  readonly masked: string;
  readonly openToClose: Map<number, number>;
  readonly parentOfOpen: Map<number, number>;
  readonly hitParent: Map<number, number>;
}

/**
 * Build an O(n) parenthesis nesting index over `masked` in a single forward pass so
 * `isSwitchOffsetInWallClockContext` can resolve enclosing `(` / `)` bounds in O(1) per nesting
 * level without re-masking or scanning backwards to index 0 for every call (#6479, #7675).
 */
function buildParenContextIndex(masked: string, hitStarts: readonly number[]): ParenContextIndex {
  const openToClose = new Map<number, number>();
  const parentOfOpen = new Map<number, number>();
  const hitParent = new Map<number, number>();
  const stack: number[] = [];
  let hitIdx = 0;

  for (let i = 0; i < masked.length; i++) {
    while (hitIdx < hitStarts.length && hitStarts[hitIdx] === i) {
      hitParent.set(hitStarts[hitIdx], stack.length > 0 ? stack[stack.length - 1] : -1);
      hitIdx++;
    }
    const ch = masked[i];
    if (ch === '(') {
      parentOfOpen.set(i, stack.length > 0 ? stack[stack.length - 1] : -1);
      stack.push(i);
    } else if (ch === ')' && stack.length > 0) {
      const open = stack.pop()!;
      openToClose.set(open, i);
    }
  }

  return { masked, openToClose, parentOfOpen, hitParent };
}

/**
 * True when a `SWITCHOFFSET(expr, offset)` call at `[callStart, callEnd)` in original `origSql`
 * is directly enclosed in a wall-clock cast or date arithmetic/truncation context:
 *   - `CAST(<switchoffset> AS DATETIME2|DATETIME|DATE|TIMESTAMP[(n)][WITHOUT TIME ZONE])`
 *   - `CONVERT(<non-tz-type>, <switchoffset>[, style])`
 *   - `DATEADD(...)` / `DATEDIFF(...)`
 *
 * Outside those contexts, rewriting `SWITCHOFFSET` to `(expr AT TIME ZONE 'UTC')` would
 * silently change a `TIMESTAMPTZ` expression into a naive `TIMESTAMP` (#7675).
 *
 * Uses the precomputed `ParenContextIndex` over `origSql` so checking every call in a file is
 * strictly O(n) total rather than quadratic.
 */
function isSwitchOffsetInWallClockContext(
  origSql: string,
  index: ParenContextIndex,
  callStart: number,
  callEnd: number,
): boolean {
  const { masked, openToClose, parentOfOpen, hitParent } = index;
  let curStart = callStart;
  let curEnd = callEnd;
  let openParen = hitParent.get(callStart) ?? -1;

  while (openParen !== -1) {
    const closeParen = openToClose.get(openParen);
    if (closeParen === undefined || closeParen < curEnd) return false;

    // Look for an identifier immediately preceding `openParen` (skipping whitespace)
    let nameEnd = openParen;
    while (nameEnd > 0 && isAsciiWhitespace(masked.charCodeAt(nameEnd - 1))) nameEnd--;
    let nameStart = nameEnd;
    while (nameStart > 0 && /[A-Za-z0-9_]/.test(masked[nameStart - 1])) nameStart--;
    const fnName = masked.slice(nameStart, nameEnd).toUpperCase();

    if (!fnName) {
      // Bare grouping parentheses: only unwrap when nothing else sits inside `( ... )`
      const beforeInner = masked.slice(openParen + 1, curStart).trim();
      const afterInner = masked.slice(curEnd, closeParen).trim();
      if (beforeInner.length === 0 && afterInner.length === 0) {
        curStart = openParen;
        curEnd = closeParen + 1;
        openParen = parentOfOpen.get(openParen) ?? -1;
        continue;
      }
      return false;
    }

    if (fnName === 'CAST') {
      const beforeInner = masked.slice(openParen + 1, curStart).trim();
      if (beforeInner.length !== 0) return false;
      const afterInner = origSql.slice(curEnd, closeParen).trim();
      return /^AS\s+"?(?:DATETIME2|DATETIME|DATE|TIMESTAMP)"?(?:\s*\(\s*\d+\s*\))?(?:\s+WITHOUT\s+TIME\s+ZONE)?$/i.test(afterInner);
    }

    if (fnName === 'CONVERT') {
      const parsed = parseBalancedArgs(origSql, openParen);
      if (!parsed || parsed.args.length < 2 || parsed.args.length > 3) return false;
      const targetType = parsed.args[0].trim();
      if (/^"?(?:DATETIMEOFFSET|TIMESTAMPTZ)"?\b/i.test(targetType)) return false;
      const callText = origSql.slice(curStart, curEnd).trim();
      return parsed.args[1].trim() === callText;
    }

    if (fnName === 'DATEADD' || fnName === 'DATEDIFF') {
      return true;
    }

    return false;
  }

  return false;
}

/**
 * Convert T-SQL SWITCHOFFSET(datetimeoffset_expr, offset) to PostgreSQL (#7675):
 *   - Inside wall-clock contexts (`CAST(... AS DATETIME2|DATETIME|DATE|TIMESTAMP)`,
 *     `CONVERT(...)`, `DATEADD`, `DATEDIFF`):
 *     - UTC literal offsets ('+00:00', '-00:00', '00:00', '+0:00', '-0:00', 'UTC', 0)
 *       → (expr AT TIME ZONE 'UTC')
 *     - Non-zero literal '±HH:MM' or integer minutes
 *       → ((expr AT TIME ZONE 'UTC') + INTERVAL '5 hours 30 minutes')
 *       / ((expr AT TIME ZONE 'UTC') - INTERVAL '7 hours')
 *       (avoids PostgreSQL's inverted POSIX sign convention for numeric AT TIME ZONE offsets)
 *   - Dynamic / non-literal offsets
 *     → NeedsHandAuthoring('SWITCHOFFSET-DYNAMIC', ...) marker comment
 *   - Standalone / outside a cast or truncation context
 *     → NeedsHandAuthoring('SWITCHOFFSET-OUTSIDE-CAST', ...) marker comment
 *
 * Runs on code only (skips string literals and comments) with O(n) single-pass parenthesis
 * indexing and balanced-paren argument parsing.
 */
export function ConvertSwitchOffset(sql: string): string {
  if (!/\bSWITCHOFFSET\s*\(/i.test(sql)) return sql;
  const masked = maskNonCode(sql);
  const re = /(?<!\.)\bSWITCHOFFSET\s*\(/gi;
  const hits: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked)) !== null) hits.push(m.index);
  if (hits.length === 0) return sql;

  const parenIndex = buildParenContextIndex(masked, hits);
  const chunks: string[] = [];
  let cursor = 0;
  for (let idx = 0; idx < hits.length; idx++) {
    const start = hits[idx];
    // Skip any nested hit inside an already-consumed outer SWITCHOFFSET span
    if (start < cursor) continue;
    const origOpen = sql.indexOf('(', start);
    if (origOpen < 0) continue;
    const origClose = parenIndex.openToClose.get(origOpen);
    if (origClose === undefined) continue;

    // Split top-level arguments inside `( ... )` using the single-pass slice (O(arg length))
    const args = splitTopLevelCommas(sql.slice(origOpen + 1, origClose));
    if (args.length !== 2) continue;

    const expr = args[0].trim();
    const rawOffset = args[1].trim();
    if (!expr || !rawOffset) continue;

    const offsetParsed = parseSwitchOffsetLiteral(rawOffset);
    let replacement: string;
    if (offsetParsed === 'dynamic') {
      replacement = NeedsHandAuthoring(
        'SWITCHOFFSET-DYNAMIC',
        `dynamic offset ${rawOffset} requires manual conversion`,
        `SWITCHOFFSET(${expr}, ${rawOffset})`
      ).trimEnd();
    } else if (!isSwitchOffsetInWallClockContext(sql, parenIndex, start, origClose + 1)) {
      replacement = NeedsHandAuthoring(
        'SWITCHOFFSET-OUTSIDE-CAST',
        `SWITCHOFFSET outside CAST/CONVERT/DATEADD/DATEDIFF changes TIMESTAMPTZ to naive TIMESTAMP and requires manual conversion`,
        `SWITCHOFFSET(${expr}, ${rawOffset})`
      ).trimEnd();
    } else if (offsetParsed.totalMinutes === 0) {
      replacement = `(${expr} AT TIME ZONE 'UTC')`;
    } else {
      const interval = formatOffsetInterval(offsetParsed.hours, offsetParsed.minutes);
      replacement = `((${expr} AT TIME ZONE 'UTC') ${offsetParsed.sign} INTERVAL '${interval}')`;
    }
    chunks.push(sql.slice(cursor, start), replacement);
    cursor = origClose + 1;
  }
  if (cursor === 0) return sql;
  chunks.push(sql.slice(cursor));
  return chunks.join('');
}

function parseSwitchOffsetLiteral(
  rawOffset: string
): { sign: '+' | '-'; hours: number; minutes: number; totalMinutes: number } | 'dynamic' {
  const trimmed = rawOffset.trim();

  // Integer minutes form: 0, +60, -420, 330
  const intMatch = trimmed.match(/^([+-]?)(\d+)$/);
  if (intMatch) {
    const sign: '+' | '-' = intMatch[1] === '-' ? '-' : '+';
    const totalMinutes = parseInt(intMatch[2], 10);
    if (totalMinutes > 14 * 60) return 'dynamic';
    return {
      sign,
      hours: Math.floor(totalMinutes / 60),
      minutes: totalMinutes % 60,
      totalMinutes,
    };
  }

  // String literal form: '+00:00', N'-07:00', 'UTC', 'Z'
  const strMatch = trimmed.match(/^N?'([^']*)'$/i);
  if (!strMatch) return 'dynamic';
  const inner = strMatch[1].trim();
  const upper = inner.toUpperCase();
  if (upper === 'UTC' || upper === 'Z') {
    return { sign: '+', hours: 0, minutes: 0, totalMinutes: 0 };
  }

  const hmMatch = inner.match(/^([+-]?)(\d{1,2}):(\d{2})$/);
  if (!hmMatch) return 'dynamic';
  const sign: '+' | '-' = hmMatch[1] === '-' ? '-' : '+';
  const hours = parseInt(hmMatch[2], 10);
  const minutes = parseInt(hmMatch[3], 10);
  if (hours > 14 || minutes >= 60 || (hours === 14 && minutes > 0)) {
    return 'dynamic';
  }
  return { sign, hours, minutes, totalMinutes: hours * 60 + minutes };
}

function formatOffsetInterval(hours: number, minutes: number): string {
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours} ${hours === 1 ? 'hour' : 'hours'}`);
  if (minutes > 0) parts.push(`${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`);
  return parts.join(' ');
}

function isAsciiWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11;
}

const DATE_ONLY_TYPES: ReadonlySet<string> = new Set(['DATE']);
const TIMESTAMP_ONLY_TYPES: ReadonlySet<string> = new Set(['TIMESTAMP']);
const FIXED_DATE_CAST_TYPES: ReadonlySet<string> = new Set([
  'DATETIME2', 'DATETIME', 'DATE', 'TIMESTAMPTZ', 'TIMESTAMP',
]);

/**
 * Linear-time O(n) suffix matcher for `<expr> AS <type>[(precision)]`.
 * Avoids polynomial regex backtracking on `/^([\s\S]+?)\s+AS\s+...$/i`.
 */
function stripAsTypeSuffix(
  body: string,
  allowedTypes: ReadonlySet<string>,
  allowPrecision: boolean,
): string | null {
  let end = body.length;
  while (end > 0 && isAsciiWhitespace(body.charCodeAt(end - 1))) end--;

  if (allowPrecision && end > 0 && body.charCodeAt(end - 1) === 41 /* ')' */) {
    let p = end - 2;
    while (p >= 0 && isAsciiWhitespace(body.charCodeAt(p))) p--;
    const digitsEnd = p;
    while (p >= 0 && body.charCodeAt(p) >= 48 && body.charCodeAt(p) <= 57) p--;
    if (p === digitsEnd) return null;
    while (p >= 0 && isAsciiWhitespace(body.charCodeAt(p))) p--;
    if (p < 0 || body.charCodeAt(p) !== 40 /* '(' */) return null;
    end = p;
    while (end > 0 && isAsciiWhitespace(body.charCodeAt(end - 1))) end--;
  }

  const typeEnd = end;
  while (end > 0) {
    const c = body.charCodeAt(end - 1);
    const isWord = (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95;
    if (!isWord) break;
    end--;
  }
  const typeWord = body.slice(end, typeEnd).toUpperCase();
  if (!allowedTypes.has(typeWord)) return null;

  const beforeTypeWs = end;
  while (end > 0 && isAsciiWhitespace(body.charCodeAt(end - 1))) end--;
  if (end === beforeTypeWs) return null;

  if (end < 2 || body.slice(end - 2, end).toUpperCase() !== 'AS') return null;
  end -= 2;

  const beforeAsWs = end;
  while (end > 0 && isAsciiWhitespace(body.charCodeAt(end - 1))) end--;
  if (end === beforeAsWs) return null;

  const expr = body.slice(0, end).trim();
  return expr.length > 0 ? expr : null;
}

/**
 * Linear-time O(n) check that `expr` ends with `AT TIME ZONE 'UTC')`.
 */
function endsWithAtTimeZoneUtcParen(expr: string): boolean {
  let end = expr.length;
  while (end > 0 && isAsciiWhitespace(expr.charCodeAt(end - 1))) end--;
  if (end === 0 || expr.charCodeAt(end - 1) !== 41 /* ')' */) return false;
  end--;
  while (end > 0 && isAsciiWhitespace(expr.charCodeAt(end - 1))) end--;

  if (end < 5 || expr.slice(end - 5, end).toUpperCase() !== "'UTC'") return false;
  end -= 5;

  const expectKeyword = (kw: string): boolean => {
    const beforeWs = end;
    while (end > 0 && isAsciiWhitespace(expr.charCodeAt(end - 1))) end--;
    if (end === beforeWs) return false;
    if (end < kw.length || expr.slice(end - kw.length, end).toUpperCase() !== kw) return false;
    end -= kw.length;
    return true;
  };

  if (!expectKeyword('ZONE') || !expectKeyword('TIME') || !expectKeyword('AT')) return false;
  if (end > 0) {
    const prev = expr.charCodeAt(end - 1);
    const isWord = (prev >= 65 && prev <= 90) || (prev >= 97 && prev <= 122) || (prev >= 48 && prev <= 57) || prev === 95;
    if (isWord) return false;
  }
  return true;
}

/**
 * Simplify redundant `CAST(CAST((<expr> AT TIME ZONE 'UTC') AS TIMESTAMP[(n)]) AS DATE)`
 * to `CAST((<expr> AT TIME ZONE 'UTC') AS DATE)`. Both evaluate to the exact UTC calendar
 * date in PostgreSQL, and dropping the intermediate TIMESTAMP cast yields cleaner SQL (#7675).
 */
function simplifyCastUtcTimestampToDate(sql: string): string {
  if (!/AT\s+TIME\s+ZONE/i.test(sql)) return sql;
  return rewriteCalls(sql, 'CAST', (args) => {
    if (args.length !== 1) return null;
    const innerExpr = stripAsTypeSuffix(args[0], DATE_ONLY_TYPES, false);
    if (!innerExpr) return null;

    const innerCastHead = /^CAST\s*\(/i.exec(innerExpr);
    if (!innerCastHead) return null;
    const openIdx = innerExpr.indexOf('(', innerCastHead.index);
    const closeIdx = FindMatchingParen(innerExpr, openIdx);
    if (closeIdx !== innerExpr.length - 1) return null;

    const innerBody = innerExpr.slice(openIdx + 1, closeIdx);
    const utcExpr = stripAsTypeSuffix(innerBody, TIMESTAMP_ONLY_TYPES, true);
    if (!utcExpr || !endsWithAtTimeZoneUtcParen(utcExpr)) return null;
    return `CAST(${utcExpr} AS DATE)`;
  });
}

/** Canonical date_trunc units supported for DATEADD(u, DATEDIFF(u, base, expr), base) (#7675). */
const DATE_TRUNC_UNIT_MAP: Record<string, string> = {
  'year': 'year', 'yy': 'year', 'yyyy': 'year',
  'month': 'month', 'mm': 'month', 'm': 'month',
  'day': 'day', 'dd': 'day', 'd': 'day',
  'hour': 'hour', 'hh': 'hour',
  'minute': 'minute', 'mi': 'minute', 'n': 'minute',
};

/**
 * Normalize a fixed date reference point (e.g. `0`, `'1900-01-01'`, `'2000-01-01'`,
 * `CAST('2000-01-01' AS DATETIME2(7))`) to a canonical `YYYY-MM-DD` string when valid
 * as a truncation anchor for `truncUnit`, or return null for non-constant / misaligned bases.
 */
function canonicalizeFixedDateBase(rawExpr: string, truncUnit: string): string | null {
  let expr = rawExpr.trim();

  // Strip balanced outer parentheses
  while (expr.startsWith('(') && FindMatchingParen(expr, 0) === expr.length - 1) {
    expr = expr.slice(1, -1).trim();
  }

  // Unwrap CAST(<inner> AS DATETIME2[(n)] | DATETIME | DATE | TIMESTAMP[(n)] | TIMESTAMPTZ[(n)])
  const castHead = /^CAST\s*\(/i.exec(expr);
  if (castHead) {
    const openIdx = expr.indexOf('(');
    const closeIdx = FindMatchingParen(expr, openIdx);
    if (closeIdx === expr.length - 1) {
      const inner = expr.slice(openIdx + 1, closeIdx);
      const unwrapped = stripAsTypeSuffix(inner, FIXED_DATE_CAST_TYPES, true);
      if (unwrapped) {
        return canonicalizeFixedDateBase(unwrapped, truncUnit);
      }
    }
  }

  // Unwrap PostgreSQL <inner>::DATE / ::TIMESTAMP[(n)] / ::TIMESTAMPTZ[(n)]
  const dblColon = expr.lastIndexOf('::');
  if (dblColon > 0) {
    const pgType = expr.slice(dblColon + 2).trim();
    if (/^(?:DATE|TIMESTAMPTZ|TIMESTAMP)(?:\s*\(\s*\d+\s*\))?$/i.test(pgType)) {
      return canonicalizeFixedDateBase(expr.slice(0, dblColon), truncUnit);
    }
  }

  // Integer 0 in T-SQL is the epoch 1900-01-01 00:00:00
  if (expr === '0') {
    return '1900-01-01';
  }

  // String literal ISO date at midnight: '1900-01-01', '2000-01-01', '19000101', '2000-01-01 00:00:00', etc.
  const strMatch = expr.match(/^N?'([^']*)'$/i);
  if (!strMatch) return null;
  const val = strMatch[1].trim();
  const dateMatch = val.match(
    /^(\d{4})-?(\d{2})-?(\d{2})(?:[T ]00:00(?::00(?:\.0+)?)?)?$/i
  );
  if (!dateMatch) return null;

  const year = parseInt(dateMatch[1], 10);
  const month = parseInt(dateMatch[2], 10);
  const day = parseInt(dateMatch[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  // For year/month truncation, the base must sit on the boundary (Jan 1 / 1st of month)
  // so `DATEADD(month, DATEDIFF(month, base, x), base)` equals `date_trunc('month', x)`.
  if (truncUnit === 'year' && (month !== 1 || day !== 1)) return null;
  if (truncUnit === 'month' && day !== 1) return null;

  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Rewrite T-SQL date-truncation idiom `DATEADD(unit, DATEDIFF(unit, base1, expr), base2)`
 * → `date_trunc('<canonical_unit>', expr)` when units match and `base1`/`base2` represent
 * the same fixed reference point (#7675). Runs before standalone DATEADD/DATEDIFF rewrites.
 */
function convertDateTruncPattern(sql: string): string {
  return rewriteCalls(sql, 'DATEADD', (args) => {
    if (args.length !== 3) return null;
    const outerUnit = DATE_TRUNC_UNIT_MAP[args[0].trim().toLowerCase()];
    if (!outerUnit) return null;

    const middle = args[1].trim();
    const ddHead = /^DATEDIFF\s*\(/i.exec(middle);
    if (!ddHead) return null;
    const openIdx = middle.indexOf('(');
    const parsedInner = parseBalancedArgs(middle, openIdx);
    if (!parsedInner || parsedInner.endIdx !== middle.length || parsedInner.args.length !== 3) {
      return null;
    }

    const innerUnit = DATE_TRUNC_UNIT_MAP[parsedInner.args[0].trim().toLowerCase()];
    if (!innerUnit || innerUnit !== outerUnit) return null;

    const base1 = canonicalizeFixedDateBase(parsedInner.args[1], outerUnit);
    const base2 = canonicalizeFixedDateBase(args[2], outerUnit);
    if (!base1 || !base2 || base1 !== base2) return null;

    return `date_trunc('${outerUnit}', ${parsedInner.args[2].trim()})`;
  });
}

/**
 * Convert SWITCHOFFSET, DATEADD/DATEDIFF date_trunc idioms,
 * DATEADD(unit, num, date) → (date + num * INTERVAL '1 unit'),
 * DATEDIFF(unit, start, end) → EXTRACT/age patterns,
 * DATEPART(unit, date) → EXTRACT(field FROM date),
 * and YEAR/MONTH/DAY(date) → EXTRACT(... FROM date).
 * Code-only (skips string literals and comments) and balanced-paren safe.
 */
export function ConvertDateFunctions(sql: string): string {
  sql = ConvertSwitchOffset(sql);
  sql = simplifyCastUtcTimestampToDate(sql);
  sql = convertDateTruncPattern(sql);
  sql = convertDateAdd(sql);
  sql = convertDateDiff(sql);
  sql = convertDatePart(sql);
  sql = convertSimpleDateFunctions(sql);
  return sql;
}

/** @deprecated Use {@link ConvertDateFunctions}. */
export function convertDateFunctions(sql: string): string {
  return ConvertDateFunctions(sql);
}

/**
 * Convert T-SQL shorthand date functions to PostgreSQL EXTRACT.
 * YEAR(expr) → EXTRACT(YEAR FROM expr)
 * MONTH(expr) → EXTRACT(MONTH FROM expr)
 * DAY(expr) → EXTRACT(DAY FROM expr)
 */
function convertSimpleDateFunctions(sql: string): string {
  for (const fn of ['YEAR', 'MONTH', 'DAY'] as const) {
    sql = rewriteCalls(sql, fn, (args) => {
      if (args.length !== 1 || !args[0]) return null;
      return `EXTRACT(${fn} FROM ${args[0]})`;
    });
  }
  return sql;
}

/** DATEADD unit → PG interval unit mapping */
const DATEADD_UNIT_MAP: Record<string, string> = {
  'year': 'year', 'yy': 'year', 'yyyy': 'year',
  'quarter': 'month', 'qq': 'month', 'q': 'month', // multiply by 3
  'month': 'month', 'mm': 'month', 'm': 'month',
  'day': 'day', 'dd': 'day', 'd': 'day',
  'week': 'week', 'wk': 'week', 'ww': 'week',
  'hour': 'hour', 'hh': 'hour',
  'minute': 'minute', 'mi': 'minute', 'n': 'minute',
  'second': 'second', 'ss': 'second', 's': 'second',
  'millisecond': 'milliseconds', 'ms': 'milliseconds',
};

const QUARTER_UNITS = new Set(['quarter', 'qq', 'q']);

function convertDateAdd(sql: string): string {
  return rewriteCalls(sql, 'DATEADD', (args) => {
    if (args.length !== 3) return null;
    const unitLower = args[0].trim().toLowerCase();
    if (!/^\w+$/.test(unitLower)) return null;
    const pgUnit = DATEADD_UNIT_MAP[unitLower] ?? 'day';
    const numTrimmed = args[1].trim();
    const dateTrimmed = args[2].trim();

    if (QUARTER_UNITS.has(unitLower)) {
      return `(${dateTrimmed} + (${numTrimmed} * 3) * INTERVAL '1 month')`;
    }
    return `(${dateTrimmed} + ${numTrimmed} * INTERVAL '1 ${pgUnit}')`;
  });
}

/** DATEPART unit → EXTRACT field mapping */
const DATEPART_UNIT_MAP: Record<string, string> = {
  'year': 'YEAR', 'yy': 'YEAR', 'yyyy': 'YEAR',
  'quarter': 'QUARTER', 'qq': 'QUARTER', 'q': 'QUARTER',
  'month': 'MONTH', 'mm': 'MONTH', 'm': 'MONTH',
  'day': 'DAY', 'dd': 'DAY', 'd': 'DAY',
  'dayofyear': 'DOY', 'dy': 'DOY', 'y': 'DOY',
  'week': 'WEEK', 'wk': 'WEEK', 'ww': 'WEEK',
  'weekday': 'DOW', 'dw': 'DOW',
  'hour': 'HOUR', 'hh': 'HOUR',
  'minute': 'MINUTE', 'mi': 'MINUTE', 'n': 'MINUTE',
  'second': 'SECOND', 'ss': 'SECOND', 's': 'SECOND',
};

/**
 * Parse a balanced-paren argument list starting at the open-paren position.
 * Returns an array of trimmed argument strings, handling nested parentheses and string literals.
 */
function parseBalancedArgs(sql: string, openIdx: number): { args: string[]; endIdx: number } | null {
  if (sql[openIdx] !== '(') return null;
  const args: string[] = [];
  let depth = 1;
  let inString = false;
  let current = '';
  let i = openIdx + 1;
  while (i < sql.length && depth > 0) {
    const ch = sql[i];
    if (inString) {
      current += ch;
      if (ch === "'" && i + 1 < sql.length && sql[i + 1] === "'") {
        current += "'";
        i += 2;
        continue;
      }
      if (ch === "'") inString = false;
      i++;
      continue;
    }
    if (ch === "'") { inString = true; current += ch; }
    else if (ch === '(') { depth++; current += ch; }
    else if (ch === ')') { depth--; if (depth > 0) current += ch; }
    else if (ch === ',' && depth === 1) { args.push(current.trim()); current = ''; }
    else { current += ch; }
    i++;
  }
  if (depth !== 0) return null;
  args.push(current.trim());
  return { args, endIdx: i };
}

function isTimeExpression(expr: string): boolean {
  const upper = expr.toUpperCase().trim();
  return /\bAS\s+TIME\s*\)/i.test(upper) || /::TIME\b/i.test(upper);
}

function buildDateDiffExpr(e: string, s: string, extractExpr: string, useTimestamp: boolean): string {
  if (useTimestamp) {
    return extractExpr
      .replace(/\$E/g, `${e}::TIMESTAMPTZ`)
      .replace(/\$S/g, `${s}::TIMESTAMPTZ`);
  }
  // TIME expressions: subtract directly without TIMESTAMPTZ cast
  return extractExpr
    .replace(/\$E/g, e)
    .replace(/\$S/g, s);
}

/**
 * DATEDIFF(day, s, e): T-SQL counts the midnight boundaries crossed, which is what PostgreSQL's
 * `date - date` gives, as an integer. DATE and TIMESTAMP operands involve no time zone. A
 * TIMESTAMPTZ operand (most MJ date columns) is cast to a date in the session's time zone, so the
 * count depends on it: `2026-11-01 23:00Z` to `2026-11-02 01:00Z` gives 1 in a UTC session and 0
 * in Asia/Tokyo; it matches T-SQL on UTC values only when the session is in UTC. The old
 * `EXTRACT(DAY FROM (e::TIMESTAMPTZ - s::TIMESTAMPTZ))` lost a day across a daylight-saving change
 * in the session's zone and truncated part days (23:00 → 01:00 gave 0, T-SQL gives 1), issue #5920.
 * TIME expressions have no date part and keep the interval form.
 */
function dateDiffDays(e: string, s: string, useTimestamp: boolean): string {
  if (!useTimestamp) return buildDateDiffExpr(e, s, `EXTRACT(DAY FROM ($E - $S))`, false);
  return `((${e})::date - (${s})::date)`;
}

function convertDateDiff(sql: string): string {
  return rewriteCalls(sql, 'DATEDIFF', (args) => {
    if (args.length !== 3) return null;
    const [unit, startExpr, endExpr] = args;
    const unitLower = unit.toLowerCase();
    const s = startExpr;
    const e = endExpr;
    // Detect TIME-typed expressions to avoid invalid ::TIMESTAMPTZ casts
    const useTimestamp = !isTimeExpression(s) && !isTimeExpression(e);
    switch (unitLower) {
      case 'day': case 'dd': case 'd':
        return dateDiffDays(e, s, useTimestamp);
      case 'hour': case 'hh':
        return buildDateDiffExpr(e, s, `EXTRACT(EPOCH FROM ($E - $S)) / 3600`, useTimestamp);
      case 'minute': case 'mi': case 'n':
        return buildDateDiffExpr(e, s, `EXTRACT(EPOCH FROM ($E - $S)) / 60`, useTimestamp);
      case 'second': case 'ss': case 's':
        return buildDateDiffExpr(e, s, `EXTRACT(EPOCH FROM ($E - $S))`, useTimestamp);
      case 'year': case 'yy': case 'yyyy':
        return buildDateDiffExpr(e, s, `EXTRACT(YEAR FROM AGE($E, $S))`, useTimestamp);
      case 'month': case 'mm': case 'm':
        return buildDateDiffExpr(e, s, `(EXTRACT(YEAR FROM AGE($E, $S)) * 12 + EXTRACT(MONTH FROM AGE($E, $S)))`, useTimestamp);
      default:
        return dateDiffDays(e, s, useTimestamp);
    }
  });
}

function convertDatePart(sql: string): string {
  return rewriteCalls(sql, 'DATEPART', (args) => {
    if (args.length !== 2) return null;
    const unit = args[0].trim();
    if (!/^\w+$/.test(unit)) return null;
    const field = DATEPART_UNIT_MAP[unit.toLowerCase()] ?? 'DAY';
    return `EXTRACT(${field} FROM ${args[1].trim()})`;
  });
}

/**
 * Convert CHARINDEX(substr, str[, start]) → POSITION(substr IN str)
 * 3-arg form: → (POSITION(substr IN SUBSTRING(str FROM start)) + start - 1)
 */
export function ConvertCharIndex(sql: string): string {
  return sql.replace(
    /\bCHARINDEX\s*\(\s*([^,]+)\s*,\s*([^,)]+)(?:\s*,\s*([^)]+))?\s*\)/gi,
    (_match, substr: string, str: string, start?: string) => {
      const subTrimmed = substr.trim();
      const strTrimmed = str.trim();
      if (start) {
        const startTrimmed = start.trim();
        return `(POSITION(${subTrimmed} IN SUBSTRING(${strTrimmed} FROM ${startTrimmed})) + ${startTrimmed} - 1)`;
      }
      return `POSITION(${subTrimmed} IN ${strTrimmed})`;
    }
  );
}

/** @deprecated Use {@link ConvertCharIndex}. */
export function convertCharIndex(sql: string): string {
  return ConvertCharIndex(sql);
}

/**
 * Convert STUFF(string, start, length, replacement) →
 * OVERLAY(string PLACING replacement FROM start FOR length)
 */
export function ConvertStuff(sql: string): string {
  return sql.replace(
    /\bSTUFF\s*\(\s*([^,]+)\s*,\s*([^,]+)\s*,\s*([^,]+)\s*,\s*([^)]+)\s*\)/gi,
    (_match, str: string, start: string, length: string, replacement: string) => {
      return `OVERLAY(${str.trim()} PLACING ${replacement.trim()} FROM ${start.trim()} FOR ${length.trim()})`;
    }
  );
}

/** @deprecated Use {@link ConvertStuff}. */
export function convertStuff(sql: string): string {
  return ConvertStuff(sql);
}

/** PG type strings that represent textual/string data */
const PG_STRING_TYPES = new Set(['TEXT', 'VARCHAR', 'CHAR', 'UUID', 'XML']);

/**
 * Check if a PG type string (e.g., "VARCHAR(500)", "TEXT", "INTEGER") is a string type.
 */
function isStringType(pgType: string): boolean {
  const baseType = pgType.replace(/\(.*\)/, '').trim().toUpperCase();
  return PG_STRING_TYPES.has(baseType);
}

/**
 * Look up a quoted identifier like "ColName" or alias."ColName" in TableColumns
 * and return true if it resolves to a string type.
 */
function isStringColumn(
  ident: string,
  tableColumns: Map<string, Map<string, string>> | undefined
): boolean {
  if (!tableColumns || tableColumns.size === 0) return false;

  // Extract column name from patterns like: "Col", alias."Col", schema."Table"."Col"
  const colMatch = ident.match(/"(\w+)"(?:\s*$)/);
  if (!colMatch) return false;
  const colName = colMatch[1].toLowerCase();

  // Search all tables for this column name
  for (const [, cols] of tableColumns) {
    const colType = cols.get(colName);
    if (colType && isStringType(colType)) return true;
  }
  return false;
}

/**
 * Convert T-SQL string concatenation with + to PostgreSQL || operator.
 * Must not affect numeric + operations.
 * Uses SQL segmentation to avoid corrupting string literal content
 * (e.g. TypeScript code stored in database text columns).
 *
 * When tableColumns is provided (from ConversionContext.TableColumns),
 * uses column type information to disambiguate "ColA" + "ColB" —
 * converting to || only when at least one side is a known string type.
 */
export function ConvertStringConcat(
  sql: string,
  tableColumns?: Map<string, Map<string, string>>
): string {
  const segments = segmentSQL(sql);

  for (let i = 0; i < segments.length; i++) {
    if (segments[i].type !== 'code') continue;

    const code = segments[i].text;
    const prevIsString = i > 0 && segments[i - 1].type === 'string';
    const nextIsString = i + 1 < segments.length && segments[i + 1].type === 'string';

    let newCode = code;

    if (prevIsString && nextIsString) {
      // Between two string literals: 'a' + 'b' → replace all + with ||
      // But only when the code actually connects the strings with +.
      // Skip when strings are separated by commas (VALUES list), subqueries, etc.
      const startsWithPlus = /^\s*\+/.test(newCode);
      const endsWithPlus = /\+\s*$/.test(newCode);
      if (startsWithPlus || endsWithPlus) {
        // A `+` whose right operand is a numeric literal is arithmetic even between two string
        // literals: the code between them can span a whole recursive-CTE member, where
        // `p."RelativeDepth" + 1` became `|| 1` (issue #5364 item 6).
        newCode = newCode.replace(/\+(?!\s*\d)/g, '||');
      }
    } else if (prevIsString) {
      // After a string literal: 'text' + expr
      // Replace leading + (but not when followed by pure numeric arithmetic)
      newCode = newCode.replace(/^(\s*)\+(\s*)(?![\d\s]*[+\-*/])/, '$1||$2');
      // 'text' + CAST → 'text' || CAST
      newCode = newCode.replace(/^(\s*)\+(\s*CAST\b)/i, '$1||$2');
    } else if (nextIsString) {
      // Before a string literal: expr + 'text'
      // Replace trailing + when preceded by ) or a quoted identifier
      newCode = newCode.replace(/(\))\s*\+(\s*)$/, '$1 ||$2');
      newCode = newCode.replace(/("(?:\w+)")\s*\+(\s*)$/, '$1 ||$2');
    }

    // Structural string-concat patterns: apply to ALL code segments (regardless of
    // adjacent strings). These are unambiguously string concat, not numeric addition.
    // ) + CAST(  — CAST typically produces string results for concatenation
    newCode = newCode.replace(/\)\s*\+\s*(CAST\s*\()/gi, ') || $1');

    // ) + function_call(  — when preceded by closing paren, likely string concat
    // Covers patterns like: COALESCE(...) + LTRIM(...), TRIM(...) + REPLACE(...)
    newCode = newCode.replace(/\)\s*\+\s*((?:COALESCE|LTRIM|RTRIM|TRIM|UPPER|LOWER|SUBSTRING|REPLACE|LEFT|RIGHT|REVERSE|CONCAT)\s*\()/gi, ') || $1');

    // ) + "QuotedCol" — when closing paren is followed by + and a quoted identifier
    newCode = newCode.replace(/\)\s*\+\s*(\w+\.")/g, ') || $1');

    // "QuotedCol" + func() or "QuotedCol" + COALESCE(
    newCode = newCode.replace(/("[\w]+")\s*\+\s*((?:COALESCE|LTRIM|RTRIM|TRIM|UPPER|LOWER|SUBSTRING|REPLACE|LEFT|RIGHT|REVERSE|CONCAT|CAST)\s*\()/gi, '$1 || $2');

    // Within code segments (no adjacent strings) — type-aware column checks
    if (!prevIsString && !nextIsString) {
      // ) + colname.qualified
      newCode = newCode.replace(/\)\s*\+\s*(\w+\.)/g, ') || $1');

      // Type-aware: "ColA" + "ColB" → "ColA" || "ColB" when either is a string column
      // Handles: "Col", "Table"."Col", alias."Col" (unquoted alias prefix)
      if (tableColumns && tableColumns.size > 0) {
        newCode = newCode.replace(
          /((?:\w+\.)?(?:"[\w]+"\.)?"[\w]+")\s*\+\s*((?:\w+\.)?(?:"[\w]+"\.)?"[\w]+")/g,
          (match, left: string, right: string) => {
            if (isStringColumn(left, tableColumns) || isStringColumn(right, tableColumns)) {
              return `${left} || ${right}`;
            }
            return match;
          }
        );
      }
    }

    segments[i].text = newCode;
  }

  return segments.map(s => s.text).join('');
}

/** @deprecated Use {@link ConvertStringConcat}. */
export function convertStringConcat(
  sql: string,
  tableColumns?: Map<string, Map<string, string>>
): string {
  return ConvertStringConcat(sql, tableColumns);
}

/**
 * Convert IIF(condition, true_val, false_val) → CASE WHEN condition THEN true_val ELSE false_val END
 * Uses paren-aware argument splitting to handle nested function calls.
 */
export function ConvertIIF(sql: string): string {
  let iterations = 0;
  const maxIterations = 50;

  while (/\bIIF\s*\(/i.test(sql) && iterations < maxIterations) {
    const iifMatch = sql.match(/\bIIF\s*\(/i);
    if (!iifMatch || iifMatch.index === undefined) break;

    const startPos = iifMatch.index;
    const parenStart = sql.indexOf('(', startPos);
    if (parenStart < 0) break;

    const parenEnd = FindMatchingParen(sql, parenStart);
    if (parenEnd < 0) break;

    const argsStr = sql.slice(parenStart + 1, parenEnd);
    const args = splitTopLevelCommas(argsStr);

    if (args.length >= 3) {
      const cond = args[0].trim();
      const trueVal = args[1].trim();
      const falseVal = args.slice(2).join(',').trim();

      const before = sql.slice(0, startPos);
      const after = sql.slice(parenEnd + 1);
      sql = `${before}CASE WHEN ${cond} THEN ${trueVal} ELSE ${falseVal} END${after}`;
    } else {
      break;
    }
    iterations++;
  }
  return sql;
}

/** @deprecated Use {@link ConvertIIF}. */
export function convertIIF(sql: string): string {
  return ConvertIIF(sql);
}

/** Find the position of the matching closing parenthesis, respecting nesting and string literals */
export function FindMatchingParen(sql: string, openPos: number): number {
  let depth = 0;
  let inSingleQuote = false;

  for (let i = openPos; i < sql.length; i++) {
    const ch = sql[i];

    if (inSingleQuote) {
      if (ch === "'" && i + 1 < sql.length && sql[i + 1] === "'") {
        i++; // Skip escaped quote
      } else if (ch === "'") {
        inSingleQuote = false;
      }
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Split a string on commas at parenthesis depth 0, respecting string literals */
function splitTopLevelCommas(str: string): string[] {
  const args: string[] = [];
  let current = '';
  let depth = 0;
  let inSingleQuote = false;

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];

    if (inSingleQuote) {
      current += ch;
      if (ch === "'" && i + 1 < str.length && str[i + 1] === "'") {
        current += str[i + 1];
        i++;
      } else if (ch === "'") {
        inSingleQuote = false;
      }
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
      current += ch;
    } else if (ch === '(') {
      depth++;
      current += ch;
    } else if (ch === ')') {
      depth--;
      current += ch;
    } else if (ch === ',' && depth === 0) {
      args.push(current);
      current = '';
    } else {
      current += ch;
    }
  }

  args.push(current);
  return args;
}

/**
 * Convert SELECT TOP N ... to SELECT ... LIMIT N.
 * Moves TOP N from after SELECT to LIMIT N at end of statement.
 * Skips matches inside string literals and comments.
 */
export function ConvertTopToLimit(sql: string): string {
  // Build protected ranges from string literals and comments
  const segments = segmentSQL(sql);
  const protectedRanges: Array<{ start: number; end: number }> = [];
  let pos = 0;
  for (const seg of segments) {
    if (seg.type !== 'code') {
      protectedRanges.push({ start: pos, end: pos + seg.text.length });
    }
    pos += seg.text.length;
  }

  // Find all SELECT TOP N patterns
  const topPattern = /\bSELECT\s+(DISTINCT\s+)?TOP\s+(\d+)\s/gi;
  let match: RegExpExecArray | null;
  const replacements: Array<{ start: number; end: number; selectPrefix: string; distinct: string; n: string }> = [];

  while ((match = topPattern.exec(sql)) !== null) {
    // Skip matches inside string literals or comments
    if (protectedRanges.some(r => match!.index >= r.start && match!.index < r.end)) continue;

    replacements.push({
      start: match.index,
      end: match.index + match[0].length,
      selectPrefix: 'SELECT ',
      distinct: match[1] ?? '',
      n: match[2],
    });
  }

  // Process in reverse to preserve positions
  for (let i = replacements.length - 1; i >= 0; i--) {
    const r = replacements[i];
    // Remove TOP N from SELECT clause
    const before = sql.slice(0, r.start);
    const after = sql.slice(r.end);

    // Find end of this SELECT statement (semicolon, closing paren at depth 0,
    // statement/control-flow boundary on a new line at depth 0, or end)
    let depth = 0;
    let endPos = after.length;
    const isProtected = (absPos: number): boolean =>
      protectedRanges.some(pr => absPos >= pr.start && absPos < pr.end);
    for (let j = 0; j < after.length; j++) {
      if (isProtected(r.end + j)) continue;
      if (after[j] === '(') depth++;
      else if (after[j] === ')') {
        if (depth === 0) { endPos = j; break; }
        depth--;
      } else if (after[j] === ';' && depth === 0) {
        endPos = j;
        break;
      } else if (after[j] === '\n' && depth === 0) {
        const nextLine = after.slice(j + 1).replace(/^[ \t]+/, '');
        if (/^(?:ELSE|ELSIF|END|IF|RETURN|UPDATE|INSERT|DELETE|SET|DECLARE|BEGIN|COMMIT|ROLLBACK|EXEC|PERFORM|RAISE)\b/i.test(nextLine)) {
          endPos = j;
          break;
        }
      }
    }

    const selectBody = after.slice(0, endPos);
    const rest = after.slice(endPos);
    sql = `${before}${r.selectPrefix}${r.distinct}${selectBody}\nLIMIT ${r.n}${rest}`;
  }
  return sql;
}

/** @deprecated Use {@link ConvertTopToLimit}. */
export function convertTopToLimit(sql: string): string {
  return ConvertTopToLimit(sql);
}

/**
 * Convert common T-SQL CAST patterns to PostgreSQL types.
 * Used in views, procedures, and expressions.
 *
 * Note on quoted type names: when input T-SQL uses bracket-wrapped types
 * like `CAST(x AS [INT])`, the upstream `convertIdentifiers` pass turns
 * `[INT]` into `"INT"`. PG then parses `"INT"` as a quoted identifier
 * (column reference), not a type, and rejects with `type "INT" does not
 * exist`. We strip quotes from known T-SQL type names first so the
 * existing patterns below match.
 */
export function ConvertCastTypes(sql: string): string {
  const converted = TransformCodeOnly(sql, (code) => {
    // Strip quotes from quoted T-SQL type tokens produced by convertIdentifiers
    // when the source SQL had bracket-wrapped types (e.g. CAST(x AS [INT])).
    const quotedTypes = [
      'UNIQUEIDENTIFIER', 'NVARCHAR', 'VARCHAR', 'BIT',
      'DATETIMEOFFSET', 'DATETIME2', 'DATETIME', 'FLOAT',
      'TINYINT', 'IMAGE', 'MONEY', 'INT', 'INTEGER',
    ];
    for (const t of quotedTypes) {
      code = code.replace(new RegExp(`\\bAS\\s+"${t}"`, 'gi'), (_m) => `AS ${t}`);
    }

    code = code.replace(/\bAS\s+UNIQUEIDENTIFIER\b/gi, 'AS UUID');
    code = code.replace(/\bAS\s+NVARCHAR\s*\(\s*MAX\s*\)/gi, 'AS TEXT');
    code = code.replace(/\bAS\s+NVARCHAR\s*\(\s*(\d+)\s*\)/gi, 'AS VARCHAR($1)');
    code = code.replace(/\bAS\s+NVARCHAR\b/gi, 'AS TEXT');
    code = code.replace(/\bAS\s+VARCHAR\s*\(\s*MAX\s*\)/gi, 'AS TEXT');
    code = code.replace(/\bAS\s+BIT\b/gi, 'AS BOOLEAN');
    // DATETIMEOFFSET(n) → TIMESTAMPTZ(min(n, 6)) (#7675)
    code = code.replace(/\bAS\s+DATETIMEOFFSET\s*\(\s*(\d+)\s*\)/gi, (_m, n: string) =>
      `AS TIMESTAMPTZ(${Math.min(parseInt(n, 10), 6)})`
    );
    code = code.replace(/\bAS\s+DATETIMEOFFSET\b/gi, 'AS TIMESTAMPTZ');
    // DATETIME2(n) / DATETIME2 inside CAST(...) → naive TIMESTAMP(n) (for n < 6) or bare
    // TIMESTAMP (for n >= 6 / omitted, PG's native 6-digit microsecond precision without a
    // distinct typmod so CREATE OR REPLACE VIEW stays compatible with existing timestamp views) (#7675)
    code = code.replace(/\bAS\s+DATETIME2\s*\(\s*(\d+)\s*\)/gi, (_m, n: string) => {
      const prec = parseInt(n, 10);
      return prec >= 6 ? 'AS TIMESTAMP' : `AS TIMESTAMP(${prec})`;
    });
    code = code.replace(/\bAS\s+DATETIME2\b/gi, 'AS TIMESTAMP');
    code = code.replace(/\bAS\s+DATETIME\b/gi, 'AS TIMESTAMPTZ');
    // Clamp explicit TIMESTAMP(n) / TIMESTAMPTZ(n) precision > 6 to 6
    code = code.replace(/\bAS\s+(TIMESTAMP(?:TZ)?)\s*\(\s*(\d+)\s*\)/gi, (_m, ty: string, n: string) =>
      `AS ${ty.toUpperCase()}(${Math.min(parseInt(n, 10), 6)})`
    );
    code = code.replace(/\bAS\s+FLOAT(?:\s*\(\s*\d+\s*\))?\b/gi, 'AS DOUBLE PRECISION');
    code = code.replace(/\bAS\s+TINYINT\b/gi, 'AS SMALLINT');
    code = code.replace(/\bAS\s+IMAGE\b/gi, 'AS BYTEA');
    code = code.replace(/\bAS\s+MONEY\b/gi, 'AS NUMERIC(19,4)');
    code = code.replace(/\bAS\s+INT\b/gi, 'AS INTEGER');
    return code;
  });

  return simplifyCastUtcTimestampToDate(converted);
}

/** @deprecated Use {@link ConvertCastTypes}. */
export function convertCastTypes(sql: string): string {
  return ConvertCastTypes(sql);
}

/** Text of `sql` with string-literal contents and comments blanked to spaces, so offsets match `sql`. */
function maskNonCode(sql: string): string {
  return segmentSQL(sql).map((seg) => {
    if (seg.type === 'code') return seg.text;
    if (seg.type === 'comment') return seg.text.replace(/[^\n]/g, ' ');
    return seg.text.length >= 2 ? `'${' '.repeat(seg.text.length - 2)}'` : seg.text;
  }).join('');
}

/** UUID text, as T-SQL's TRY_CONVERT(UNIQUEIDENTIFIER, …) accepts it. */
const UUID_TEXT_PATTERN = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

/** Integer TRY_CONVERT targets and the PostgreSQL type each casts to. */
const TRY_CONVERT_INTEGER_TYPES: Record<string, string> = {
  INT: 'INTEGER', INTEGER: 'INTEGER', BIGINT: 'BIGINT', SMALLINT: 'SMALLINT', TINYINT: 'SMALLINT',
};

/**
 * Convert T-SQL `TRY_CONVERT(type, x[, style])`, which returns NULL where a cast would fail.
 * PostgreSQL has no such function, so each supported target becomes a guarded cast:
 * - uniqueidentifier → `CASE WHEN (x)::text ~* '<uuid pattern>' THEN (x)::uuid END`
 * - int / integer / bigint / smallint / tinyint → `CASE WHEN btrim((x)::text) ~ '^[+-]?[0-9]+$' THEN (x)::<type> END`
 * Any other target is left as written; {@link HasTryConvert} finds it so the caller can report a
 * gap. Before, the call reached PostgreSQL as `"TRY_CONVERT"(UUID, x)` (issue #5799).
 */
export function ConvertTryConvert(sql: string): string {
  const masked = maskNonCode(sql);
  const pattern = /\bTRY_CONVERT\s*\(/gi;
  let result = '';
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(masked)) !== null) {
    const openIdx = match.index + match[0].length - 1;
    const close = FindMatchingParen(masked, openIdx);
    if (close < 0) break;
    const args = splitTopLevelCommas(sql.slice(openIdx + 1, close)).map((a) => a.trim());
    const target = (args[0] ?? '').toUpperCase().replace(/\s+/g, '');
    const x = args[1];
    let replacement: string | null = null;
    if (x && (target === 'UNIQUEIDENTIFIER' || target === 'UUID')) {
      replacement = `CASE WHEN (${x})::text ~* '${UUID_TEXT_PATTERN}' THEN (${x})::uuid END`;
    } else if (x && TRY_CONVERT_INTEGER_TYPES[target]) {
      replacement = `CASE WHEN btrim((${x})::text) ~ '^[+-]?[0-9]+$' THEN (${x})::${TRY_CONVERT_INTEGER_TYPES[target]} END`;
    }
    if (replacement === null) continue;
    result += sql.slice(lastIdx, match.index) + replacement;
    lastIdx = close + 1;
    pattern.lastIndex = lastIdx;
  }
  return result + sql.slice(lastIdx);
}

/** Whether code (not a literal or comment) in `sql` still calls TRY_CONVERT, quoted or not. */
export function HasTryConvert(sql: string): boolean {
  return /(?<![\w.])"?TRY_CONVERT"?\s*\(/i.test(maskNonCode(sql));
}

/**
 * Add `RECURSIVE` to a `WITH` whose CTE list holds a CTE that reads itself (`FROM name` or
 * `JOIN name` inside its own body). PostgreSQL rejects a self-reference without it, where T-SQL
 * needs no keyword (issue #5799). A `WITH` that is not a CTE list (`WITH (NOLOCK)`, `WITH CHECK`)
 * and one that already says RECURSIVE are left alone.
 */
export function AddRecursiveToSelfReferencingCtes(sql: string): string {
  const masked = maskNonCode(sql);
  const inserts: number[] = [];
  const withPattern = /\bWITH\s+(?!RECURSIVE\b)/gi;
  let match: RegExpExecArray | null;
  while ((match = withPattern.exec(masked)) !== null) {
    if (cteListReadsItself(masked, match.index + match[0].length)) inserts.push(match.index + 4);
  }
  let result = sql;
  for (const at of inserts.reverse()) result = `${result.slice(0, at)} RECURSIVE${result.slice(at)}`;
  return result;
}

/** Parse the CTE list starting at `from` in masked SQL; true when one CTE's body names itself. */
function cteListReadsItself(masked: string, from: number): boolean {
  let pos = from;
  for (;;) {
    const head = masked.slice(pos).match(/^\s*"?(\w+)"?\s*/);
    if (!head) return false;
    const name = head[1];
    pos += head[0].length;
    if (masked[pos] === '(') {
      const colsEnd = FindMatchingParen(masked, pos);
      if (colsEnd < 0) return false;
      pos = colsEnd + 1;
    }
    const as = masked.slice(pos).match(/^\s*AS\s*\(/i);
    if (!as) return false;
    const open = pos + as[0].length - 1;
    const close = FindMatchingParen(masked, open);
    if (close < 0) return false;
    const body = masked.slice(open + 1, close);
    if (new RegExp(`\\b(?:FROM|JOIN)\\s+"?${EscapeRegExp(name)}"?(?![\\w"])`, 'i').test(body)) return true;
    const comma = masked.slice(close + 1).match(/^\s*,/);
    if (!comma) return false;
    pos = close + 1 + comma[0].length;
  }
}

/**
 * Keep SQL Server NULL semantics on converted unique constraints and indexes (#5194): SQL Server
 * treats NULLs as equal in a unique index, PostgreSQL does not unless `NULLS NOT DISTINCT` (PG 15+).
 * - `UNIQUE (cols)` constraints (table-level or `ALTER TABLE … ADD`) → `UNIQUE NULLS NOT DISTINCT (cols)`
 * - Inline column-level `UNIQUE` (`"Email" VARCHAR(255) UNIQUE`) → `"Email" VARCHAR(255) UNIQUE NULLS NOT DISTINCT`
 * - `CREATE UNIQUE INDEX … ON t (expr_or_cols) [INCLUDE (cols)]` → `… NULLS NOT DISTINCT` (balanced-paren safe for expression indexes)
 * Code only; text inside literals and comments is untouched, and any individual constraint/index
 * that already specifies `NULLS [NOT] DISTINCT` is left alone without skipping sibling constraints.
 */
export function AddNullsNotDistinct(sql: string): string {
  const masked = maskNonCode(sql);
  const edits: Array<{ start: number; end: number; text: string }> = [];

  // 1. CREATE UNIQUE INDEX ... ON <table> [USING <method>] (<balanced>) [INCLUDE (<balanced>)]
  const idxRe = /\bCREATE\s+UNIQUE\s+INDEX\b/gi;
  let m: RegExpExecArray | null;
  while ((m = idxRe.exec(masked)) !== null) {
    const stmtEnd = endOfStatement(masked, m.index + m[0].length);
    const slice = masked.slice(m.index + m[0].length, stmtEnd);
    const onMatch = /\bON\s+(?:ONLY\s+)?/i.exec(slice);
    if (!onMatch) continue;

    let pos = m.index + m[0].length + onMatch.index + onMatch[0].length;
    // Skip table identifier (may be schema-qualified and/or double-quoted, e.g. s."T" or "s"."T")
    while (pos < stmtEnd && !/[\s(]/.test(masked[pos])) {
      if (masked[pos] === '"') {
        const closeQuote = masked.indexOf('"', pos + 1);
        pos = closeQuote === -1 ? stmtEnd : closeQuote + 1;
      } else {
        pos++;
      }
    }
    while (pos < stmtEnd && /\s/.test(masked[pos])) pos++;

    // Optional USING <method>
    const usingMatch = /^USING\s+\w+\s*/i.exec(masked.slice(pos, stmtEnd));
    if (usingMatch) {
      pos += usingMatch[0].length;
    }

    if (masked[pos] !== '(') continue;
    const colsClose = FindMatchingParen(masked, pos);
    if (colsClose < 0) continue;

    let insertPos = colsClose + 1;
    const includeMatch = /^\s*INCLUDE\s*\(/i.exec(masked.slice(insertPos, stmtEnd));
    if (includeMatch) {
      const incOpen = insertPos + includeMatch[0].length - 1;
      const incClose = FindMatchingParen(masked, incOpen);
      if (incClose >= 0) insertPos = incClose + 1;
    }

    if (!/^\s*NULLS\s+(?:NOT\s+)?DISTINCT\b/i.test(masked.slice(insertPos, stmtEnd))) {
      edits.push({ start: insertPos, end: insertPos, text: ' NULLS NOT DISTINCT' });
    }
  }

  // 2. Table-level `UNIQUE (...)` and inline column-level `UNIQUE` constraints
  const uniqRe = /(?<!")(?<![\w.])\bUNIQUE\b(?!")/gi;
  while ((m = uniqRe.exec(masked)) !== null) {
    const before = masked.slice(Math.max(0, m.index - 20), m.index);
    if (/\bCREATE\s+$/i.test(before)) continue;

    const afterStart = m.index + m[0].length;
    const after = masked.slice(afterStart);
    if (/^\s+(?:INDEX|USING\s+INDEX|NULLS\s+(?:NOT\s+)?DISTINCT)\b/i.test(after)) continue;

    const parenMatch = /^\s*\(/.exec(after);
    if (parenMatch) {
      edits.push({
        start: m.index,
        end: afterStart + parenMatch[0].length,
        text: 'UNIQUE NULLS NOT DISTINCT (',
      });
    } else {
      edits.push({
        start: afterStart,
        end: afterStart,
        text: ' NULLS NOT DISTINCT',
      });
    }
  }

  if (edits.length === 0) return sql;
  edits.sort((a, b) => b.start - a.start);
  let out = sql;
  for (const e of edits) {
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
  }
  return out;
}

/** HASHBYTES algorithms with a PostgreSQL builtin; others are left for a person (pgcrypto). */
const HASHBYTES_FUNCTIONS: Record<string, (arg: string) => string> = {
  SHA2_256: (arg) => `sha256(convert_to(${arg}, 'UTF8'))`,
  SHA2_512: (arg) => `sha512(convert_to(${arg}, 'UTF8'))`,
  MD5: (arg) => `decode(md5(${arg}), 'hex')`,
};

/**
 * Rewrite every call `NAME(…)` in the code of `sql` (outside literals and comments) through
 * `rewrite`, innermost-last. `rewrite` returns null to leave a call unchanged.
 */
function rewriteCalls(
  sql: string,
  name: string,
  rewrite: (args: string[], context?: { sql: string; start: number; end: number }) => string | null,
): string {
  if (!new RegExp(`\\b${name}\\s*\\(`, 'i').test(sql)) return sql;
  const masked = maskNonCode(sql);
  const re = new RegExp(`(?<!\\.)\\b${name}\\s*\\(`, 'gi');
  const hits: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked)) !== null) hits.push(m.index);
  let out = sql;
  for (const start of hits.reverse()) {
    const open = out.indexOf('(', start);
    const parsed = parseBalancedArgs(out, open);
    if (!parsed) continue;
    const replacement = rewrite(parsed.args, { sql: out, start, end: parsed.endIdx });
    if (replacement !== null) out = out.slice(0, start) + replacement + out.slice(parsed.endIdx);
  }
  return out;
}

/**
 * T-SQL `HASHBYTES('SHA2_256' | 'SHA2_512' | 'MD5', x)` → PostgreSQL `sha256 | sha512(convert_to(x,
 * 'UTF8'))` / `decode(md5(x), 'hex')` (#6538 item 3). Other algorithms are left unchanged.
 */
export function ConvertHashBytes(sql: string): string {
  return rewriteCalls(sql, 'HASHBYTES', (args) => {
    if (args.length !== 2) return null;
    const alg = args[0].replace(/^N?'|'$/g, '').toUpperCase();
    const fn = HASHBYTES_FUNCTIONS[alg];
    return fn ? fn(args[1]) : null;
  });
}

/** True when a CONVERT argument is a binary value: a HASHBYTES call or a VARBINARY/BINARY cast. */
function isBinaryArgument(arg: string): boolean {
  return /^HASHBYTES\s*\(/i.test(arg) || /^CAST\s*\([\s\S]*\bAS\s+"?(?:VAR)?BINARY"?\b/i.test(arg);
}

/**
 * T-SQL `CONVERT(VARCHAR(n), <binary>, 1|2)` → `CAST(upper(encode(<binary>, 'hex')) AS VARCHAR(n))`,
 * `0x`-prefixed for style 1 (#6538 item 3). The generic CONVERT rewrite drops the style, which turns
 * a hex rendering into PostgreSQL's raw bytea text. Other styles on a binary value are left as they
 * are for the gap scan to report.
 */
export function ConvertBinaryStyleConvert(sql: string): string {
  return rewriteCalls(sql, 'CONVERT', (args) => {
    if (args.length !== 3 || !isBinaryArgument(args[1])) return null;
    const style = args[2].trim();
    if (style !== '1' && style !== '2') return null;
    const hex = `upper(encode(${ConvertHashBytes(args[1])}, 'hex'))`;
    const value = style === '1' ? `'0x' || ${hex}` : hex;
    return `CAST(${value} AS ${mapInlineType(args[0].trim())})`;
  });
}

/**
 * Convert T-SQL CONVERT(type, expr[, style]) → CAST(expr AS mapped_type).
 * Drops the optional style parameter, except for a binary value with style 1 or 2
 * ({@link ConvertBinaryStyleConvert}). TRY_CONVERT is converted first ({@link ConvertTryConvert}).
 * Code-only (skips string literals and comments) with balanced-paren argument parsing (#5567).
 */
export function ConvertConvertFunction(sql: string): string {
  sql = ConvertTryConvert(sql);
  sql = ConvertBinaryStyleConvert(sql);
  sql = ConvertHashBytes(sql);
  sql = rewriteCalls(sql, 'CONVERT', (args) => {
    if (args.length !== 2 && args.length !== 3) return null;
    const type = args[0].trim();
    const expr = args[1].trim();
    if (!/^\w+(?:\s*\([^)]*\))?$/.test(type) || !expr) return null;
    // Leave binary values with unsupported styles untouched for gap reporting
    if (args.length === 3 && isBinaryArgument(expr)) return null;
    return `CAST(${expr} AS ${mapInlineType(type)})`;
  });
  return sql;
}

/** @deprecated Use {@link ConvertConvertFunction}. */
export function convertConvertFunction(sql: string): string {
  return ConvertConvertFunction(sql);
}

/**
 * Map a T-SQL type name to PostgreSQL for inline CAST/CONVERT usage.
 * Delegates to the centralized TypeResolver for consistent mapping.
 */
function mapInlineType(tsqlType: string): string {
  return ResolveInlineType(tsqlType);
}

/**
 * Remove T-SQL's N' unicode-string prefix.
 *
 * Tricky case: the original pattern `(?<![a-zA-Z])N'` strips any N'
 * where N isn't preceded by a letter. That's correct for a leading
 * unicode prefix (`... = N'text' ...`) but WRONG for trailing N inside
 * a string ending with a digit, like `N'BD-3N'`:
 *   1st match: prefix  N' → '       →  `'BD-3N'`
 *   2nd match: string  N' → '       →  `'BD-3'`  (bug: stripped the trailing N!)
 * That bug silently corrupted ISO codes in v5.25 Metadata_Sync and
 * caused spCreateStateProvince to hit UQ_StateProvince_ISO3166_2.
 *
 * Fix: only strip an N that sits in code directly before a string literal opens,
 * after a boundary character (whitespace, punctuation, paren, operator, comma,
 * equals, start of input). The scan walks code / string / comment segments, so
 * text inside a literal is never touched — including an escaped `N''x''` inside
 * a stored query, which a plain regex read as a prefix (issue #5838).
 */
export function RemoveNPrefix(sql: string): string {
  let result = '';
  for (const seg of segmentSQL(sql)) {
    // A literal right after another literal leaves `result` ending in a quote, which the
    // pattern cannot match, so no separate check for the previous segment is needed.
    if (seg.type === 'string' && N_PREFIX_BEFORE_LITERAL.test(result)) {
      result = result.slice(0, -1);
    }
    result += seg.text;
  }
  return result;
}

/** A code tail ending in the `N` of a unicode-literal prefix: boundary (or start), then `N`. */
const N_PREFIX_BEFORE_LITERAL = /(?:^|[\s(,=<>!+\-*\/[;])N$/;

/** @deprecated Use {@link RemoveNPrefix}. */
export function removeNPrefix(sql: string): string {
  return RemoveNPrefix(sql);
}

/** Remove COLLATE clauses (code only; preserves string literals and comments, #5567, #6479) */
export function RemoveCollate(sql: string): string {
  if (!/\bCOLLATE\b/i.test(sql)) return sql;
  return TransformCodeOnly(sql, (code) => {
    if (!/\bCOLLATE\b/i.test(code)) return code;
    return code
      .replace(/(?<!\s)\s+COLLATE\s+SQL_Latin1_General_CP1_CI_AS/gi, '')
      .replace(/(?<!\s)\s+COLLATE\s+\S+/gi, '');
  });
}

/** @deprecated Use {@link RemoveCollate}. */
export function removeCollate(sql: string): string {
  return RemoveCollate(sql);
}

/** SQL keywords that should NOT be quoted by quotePascalCaseIdentifiers */
const PASCAL_QUOTE_KEYWORDS = new Set([
  'SELECT', 'FROM', 'WHERE', 'AND', 'OR', 'NOT', 'NULL', 'IN', 'IS',
  'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'ALTER', 'TABLE',
  'ADD', 'COLUMN', 'DEFAULT', 'CONSTRAINT', 'CHECK', 'PRIMARY', 'KEY',
  'FOREIGN', 'REFERENCES', 'UNIQUE', 'INDEX', 'ON', 'AS', 'BEGIN', 'END',
  'IF', 'THEN', 'ELSE', 'EXISTS', 'CREATE', 'DROP', 'TRUE', 'FALSE',
  'VARCHAR', 'TEXT', 'UUID', 'BOOLEAN', 'INTEGER', 'BIGINT', 'SMALLINT',
  'TIMESTAMPTZ', 'BYTEA', 'REAL', 'NUMERIC', 'DECIMAL', 'DOUBLE', 'PRECISION', 'XML',
  'JSON', 'JSONB',
  'CHAR', 'LIKE', 'SIMILAR', 'TO', 'WITH', 'NOCHECK', 'DEFERRABLE',
  'INITIALLY', 'DEFERRED', 'CASCADE', 'RESTRICT', 'VALID', 'GRANT',
  'EXECUTE', 'FUNCTION', 'PROCEDURE', 'VIEW', 'TRIGGER', 'SCHEMA',
  'DO', 'DECLARE', 'RETURN', 'RETURNS', 'LANGUAGE', 'PLPGSQL',
  'COMMENT', 'RAISE', 'NOTICE', 'EXCEPTION', 'PERFORM', 'NEW', 'OLD',
  'FOR', 'EACH', 'ROW', 'AFTER', 'BEFORE', 'INSTEAD', 'OF',
  'GENERATED', 'BY', 'IDENTITY', 'SERIAL', 'REPLACE', 'ACTION',
  'ASC', 'DESC', 'ORDER', 'GROUP', 'HAVING', 'LIMIT', 'OFFSET', 'TOP',
  // MERGE (PostgreSQL 15+) and its MATCHED sub-keyword. Every other word in a MERGE statement was
  // already here — USING, ON, WHEN, THEN, NOT, INSERT, UPDATE, SET, VALUES, AS — so a converted
  // MERGE emerged as `"MERGE" __mj."X" AS tgt … WHEN "MATCHED" THEN UPDATE` and PostgreSQL rejected
  // it with `syntax error at or near ""MERGE""`. The rest of the statement transpiles to valid PG
  // MERGE already; these two were the only tokens being mistaken for identifiers.
  'MERGE', 'MATCHED',
  'INNER', 'LEFT', 'RIGHT', 'OUTER', 'JOIN', 'CROSS', 'FULL',
  'UNION', 'ALL', 'DISTINCT', 'BETWEEN', 'CASE', 'WHEN', 'COALESCE',
  'CAST', 'MAX', 'MIN', 'COUNT', 'SUM', 'AVG', 'NOW', 'CURRENT_USER',
  'INFORMATION_SCHEMA', 'NONCLUSTERED', 'CLUSTERED', 'NO',
  // Emitted by the table-variable → temp-table rewrite (CREATE TEMP TABLE … ON COMMIT DROP)
  // and the delete-join rewrite (DELETE … USING …). Quoted as identifiers these produce
  // `CREATE "TEMP" TABLE` / `ON "COMMIT" DROP`, which PostgreSQL cannot parse.
  'TEMP', 'COMMIT', 'USING',
  // SQL functions that should not be quoted
  'LENGTH', 'SUBSTRING', 'REPLACE', 'LTRIM', 'RTRIM', 'TRIM', 'UPPER', 'LOWER',
  'POSITION', 'OVERLAY', 'EXTRACT', 'FLOOR', 'CEIL', 'ROUND', 'ABS',
  'CONVERT', 'CHARINDEX', 'STUFF', 'PATINDEX', 'REVERSE',
  'ROW_NUMBER', 'RANK', 'OVER', 'PARTITION',
]);

/**
 * Quote bare PascalCase identifiers in SQL while preserving string literals
 * and block comments. Splits SQL into segments: code / string / comment,
 * and only quotes identifiers in code segments.
 * Used by InsertRule to quote column names in INSERT/UPDATE/DELETE statements.
 */
export function QuotePascalCaseIdentifiers(sql: string): string {
  return TransformCodeOnly(sql, (code) => {
    return code.replace(/(?<!")(?<!\w)([A-Z]\w*)(?!")(?!\w)/g, (match, word: string, offset: number, whole: string) => {
      if (PASCAL_QUOTE_KEYWORDS.has(word.toUpperCase()) && !IsKeywordNamedColumn(word, whole, offset)) return match;
      return `"${word}"`;
    });
  });
}

/**
 * True when a word that is also a SQL keyword or built-in (`Length`, `Precision`, `Action`) is
 * being used as a column: written in mixed case, as MJ column names are, and followed by `=` the way
 * an `UPDATE ... SET Length=100` assignment or a `WHERE Precision = 0` comparison uses it.
 *
 * Keywords in T-SQL source are upper-case by convention, so a mixed-case spelling directly followed
 * by `=` is a column. Without this check CodeGen's `UPDATE EntityField SET ... Length=100,
 * Precision=0` kept those two names bare while quoting every other column, and PostgreSQL folded
 * them to `length` / `precision` (`column "length" does not exist`) — issue #5364 item 5.
 */
export function IsKeywordNamedColumn(word: string, text: string, offset: number): boolean {
  if (word === word.toUpperCase()) return false;
  return /^\s*=(?![=>])/.test(text.slice(offset + word.length));
}

/** @deprecated Use {@link QuotePascalCaseIdentifiers}. */
export function quotePascalCaseIdentifiers(sql: string): string {
  return QuotePascalCaseIdentifiers(sql);
}

/** Common function replacements (code only; preserves string literals and comments, #5567) */
export function ConvertCommonFunctions(sql: string): string {
  const transformed = TransformCodeOnly(sql, (code) => {
    code = code.replace(/\bISNULL\s*\(/gi, 'COALESCE(');
    code = code.replace(/\bGETUTCDATE\s*\(\s*\)/gi, 'NOW()');
    code = code.replace(/\bGETDATE\s*\(\s*\)/gi, 'NOW()');
    code = code.replace(/\bSYSDATETIMEOFFSET\s*\(\s*\)/gi, 'NOW()');
    code = code.replace(/\bSYSUTCDATETIME\s*\(\s*\)/gi, 'NOW()');
    code = code.replace(/\bNEWID\s*\(\s*\)/gi, 'gen_random_uuid()');
    code = code.replace(/\bNEWSEQUENTIALID\s*\(\s*\)/gi, 'gen_random_uuid()');
    code = code.replace(/\bLEN\s*\(/gi, 'LENGTH(');
    code = code.replace(/\bSCOPE_IDENTITY\s*\(\s*\)/gi, 'lastval()');
    code = code.replace(/\bSUSER_SNAME\s*\(\s*\)/gi, 'current_user');
    code = code.replace(/\bSUSER_NAME\s*\(\s*\)/gi, 'current_user');
    code = code.replace(/\bUSER_NAME\s*\(\s*\)/gi, 'current_user');
    return code;
  });

  // `INTO` is OPTIONAL in T-SQL's MERGE and REQUIRED in PostgreSQL's, so `MERGE [dbo].[T] AS tgt`
  // transpiles token-for-token into something PostgreSQL rejects at the target name rather than at
  // MERGE — `syntax error at or near "__mj"`, which points one token past the actual problem.
  // Only the bare form is rewritten; `MERGE INTO` is already correct and left alone. Anchored to
  // statement position (start of line) on masked SQL so the word MERGE in prose, comments, or
  // string literals is never rewritten.
  const masked = maskNonCode(transformed);
  const mergeRe = /^([ \t]*)MERGE[ \t]+(?!INTO\b)/gim;
  const edits: Array<{ start: number; end: number; indent: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = mergeRe.exec(masked)) !== null) {
    edits.push({ start: m.index, end: m.index + m[0].length, indent: m[1] });
  }
  if (edits.length === 0) return transformed;
  let out = transformed;
  for (let i = edits.length - 1; i >= 0; i--) {
    const e = edits[i];
    out = out.slice(0, e.start) + `${e.indent}MERGE INTO ` + out.slice(e.end);
  }
  return out;
}

/** @deprecated Use {@link ConvertCommonFunctions}. */
export function convertCommonFunctions(sql: string): string {
  return ConvertCommonFunctions(sql);
}

/**
 * Convert SQL Server BIT comparisons (`"Col" = 1` / `= 0`) to PostgreSQL boolean
 * literals (`"Col" = TRUE` / `= FALSE`) for columns known to be BOOLEAN.
 *
 * PG has no implicit boolean↔integer cast, so `bool_col = 1` raises
 * "operator does not exist: boolean = integer" — and for VIEWs that error fires
 * at CREATE time, blocking the migration.
 *
 * Boolean columns are identified by name from the accumulated CREATE TABLE type
 * map. A name is treated as boolean only if it is BOOLEAN in at least one table
 * AND never a non-boolean type in any other table, so an integer column that
 * merely shares a name with a boolean column elsewhere is left untouched.
 */
export function CollectBooleanColumnNames(
  tableColumns: Map<string, Map<string, string>>,
): Set<string> {
  const boolNames = new Set<string>();
  const nonBoolNames = new Set<string>();
  for (const cols of tableColumns.values()) {
    for (const [name, type] of cols) {
      const lower = name.toLowerCase();
      if (type.toUpperCase() === 'BOOLEAN') boolNames.add(lower);
      else nonBoolNames.add(lower);
    }
  }
  for (const n of nonBoolNames) boolNames.delete(n);
  return boolNames;
}

/** @deprecated Use {@link CollectBooleanColumnNames}. */
export function collectBooleanColumnNames(
  tableColumns: Map<string, Map<string, string>>,
): Set<string> {
  return CollectBooleanColumnNames(tableColumns);
}

/**
 * Applies `transformCode` exclusively to SQL code segments, skipping single-quoted string
 * literals (including `E'...'` backslash escapes), dollar-quoted string bodies (when
 * `skipDollarStrings` is true), `--` line comments, and nested `/* ... *\/` block comments.
 */
function transformSqlCodeSegments(
  sql: string,
  transformCode: (codeSegment: string) => string,
  skipDollarStrings: boolean = false,
): string {
  let out = '';
  let i = 0;
  let codeStart = 0;

  const flushCode = (end: number): void => {
    if (end > codeStart) {
      out += transformCode(sql.slice(codeStart, end));
    }
  };

  while (i < sql.length) {
    const ch = sql[i];
    const next = i + 1 < sql.length ? sql[i + 1] : '';

    // Line comment
    if (ch === '-' && next === '-') {
      flushCode(i);
      const start = i;
      i += 2;
      while (i < sql.length && sql[i] !== '\n') i++;
      out += sql.slice(start, i);
      codeStart = i;
      continue;
    }

    // Block comment (nested)
    if (ch === '/' && next === '*') {
      flushCode(i);
      const start = i;
      i += 2;
      let depth = 1;
      while (i < sql.length && depth > 0) {
        if (sql[i] === '/' && i + 1 < sql.length && sql[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (sql[i] === '*' && i + 1 < sql.length && sql[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      out += sql.slice(start, i);
      codeStart = i;
      continue;
    }

    // Single-quoted string (with optional E/e escape prefix)
    const prev = i > 0 ? sql[i - 1] : '';
    const isEscapePrefix = (ch === 'E' || ch === 'e') && next === "'" && !/[A-Za-z0-9_$]/.test(prev);
    if (ch === "'" || isEscapePrefix) {
      flushCode(i);
      const start = i;
      if (isEscapePrefix) i++;
      i++;
      while (i < sql.length) {
        if (isEscapePrefix && sql[i] === '\\' && i + 1 < sql.length) {
          i += 2;
        } else if (sql[i] === "'") {
          if (i + 1 < sql.length && sql[i + 1] === "'") {
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          i++;
        }
      }
      out += sql.slice(start, i);
      codeStart = i;
      continue;
    }

    // Optional dollar-quoted string
    if (skipDollarStrings && ch === '$') {
      const m = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        const tag = m[0];
        const closeIdx = sql.indexOf(tag, i + tag.length);
        if (closeIdx !== -1) {
          flushCode(i);
          out += sql.slice(i, closeIdx + tag.length);
          i = closeIdx + tag.length;
          codeStart = i;
          continue;
        }
      }
    }

    i++;
  }

  flushCode(sql.length);
  return out;
}

export function ConvertBooleanLiteralComparisons(
  sql: string,
  tableColumns: Map<string, Map<string, string>>,
  allowedAliases?: ReadonlySet<string>,
): string {
  const boolNames = CollectBooleanColumnNames(tableColumns);
  if (boolNames.size === 0) return sql;

  const asBool = (v: string): string => (v === '1' ? 'TRUE' : 'FALSE');
  const aliasMatches = (qual: string | undefined): boolean => {
    if (!allowedAliases) return true;
    if (!qual) return allowedAliases.has('');
    return allowedAliases.has(qual.toLowerCase());
  };

  return transformSqlCodeSegments(sql, (segment) => {
    // `(?![\w.])` guards against matching inside a larger number/identifier
    // (e.g. `= 10`, `= 1.5`). Optional alias qualifier lets callers restrict
    // rewrites to specific core-metadata aliases when mixed with user tables.
    const bare = segment.replace(
      /(?:(?:"(\w+)"|([A-Za-z_]\w*))\.)?"(\w+)"\s*(=|<>|!=)\s*([01])(?![\w.])/g,
      (match, qAlias: string | undefined, bareAlias: string | undefined, col: string, op: string, val: string) => {
        const qual = qAlias ?? bareAlias;
        if (!boolNames.has(col.toLowerCase()) || !aliasMatches(qual)) return match;
        const prefix = qAlias ? `"${qAlias}".` : bareAlias ? `${bareAlias}.` : '';
        return `${prefix}"${col}" ${op} ${asBool(val)}`;
      },
    );

    // SQL Server `ISNULL(f.IsPrimaryKey, 0) = 0` transpiles to `COALESCE("f"."IsPrimaryKey", 0) = 0`,
    // which PostgreSQL rejects with `COALESCE types boolean and integer cannot be matched`.
    return bare.replace(
      /COALESCE\(\s*((?:(?:"(\w+)"|([A-Za-z_]\w*))\.)?"(\w+)")\s*,\s*([01])\s*\)\s*(=|<>|!=)\s*([01])(?![\w.])/gi,
      (
        match,
        ref: string,
        qAlias: string | undefined,
        bareAlias: string | undefined,
        col: string,
        dflt: string,
        op: string,
        val: string,
      ) => {
        const qual = qAlias ?? bareAlias;
        if (!boolNames.has(col.toLowerCase()) || !aliasMatches(qual)) return match;
        return `COALESCE(${ref}, ${asBool(dflt)}) ${op} ${asBool(val)}`;
      },
    );
  });
}

/** @deprecated Use {@link ConvertBooleanLiteralComparisons}. */
export function convertBooleanLiteralComparisons(
  sql: string,
  tableColumns: Map<string, Map<string, string>>,
): string {
  return ConvertBooleanLiteralComparisons(sql, tableColumns);
}

/**
 * Find the index just past the matching close paren for the `(` at `openPos`.
 * String-literal aware (single quotes, with '' escapes). Returns -1 if unbalanced.
 */
function matchParen(text: string, openPos: number): number {
  let depth = 0, inStr = false;
  for (let i = openPos; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === "'") { if (text[i + 1] === "'") i++; else inStr = false; }
    } else if (c === "'") inStr = true;
    else if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) return i + 1; }
  }
  return -1;
}

/** Split a paren-body string on top-level commas, respecting quotes and nested parens. */
function splitArgs(body: string): string[] {
  const out: string[] = [];
  let cur = '', depth = 0, inStr = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (inStr) { cur += c; if (c === "'") { if (body[i + 1] === "'") cur += body[++i]; else inStr = false; } }
    else if (c === "'") { inStr = true; cur += c; }
    else if (c === '(') { depth++; cur += c; }
    else if (c === ')') { depth--; cur += c; }
    else if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; }
    else cur += c;
  }
  if (cur.trim().length) out.push(cur.trim());
  return out;
}

/**
 * Parse a T-SQL JSON path literal such as `'$.a.b'`, `N'$.a.b'`, `'strict $.a.b'`,
 * `'lax $.items[0].name'`, or `'$'` into its mode and PostgreSQL path segments.
 * Returns `null` when the argument is not a supported string literal path.
 */
function parseJsonPathLiteral(pathLit: string): { strict: boolean; segments: string[] } | null {
  const pm = pathLit.trim().match(/^N?'(.*)'$/s);
  if (!pm) return null;
  let body = pm[1].trim();
  let strict = false;
  if (/^strict\s+/i.test(body)) {
    strict = true;
    body = body.replace(/^strict\s+/i, '');
  } else if (/^lax\s+/i.test(body)) {
    body = body.replace(/^lax\s+/i, '');
  }
  if (!body.startsWith('$')) return null;
  const rest = body.slice(1);
  if (rest.length === 0) {
    return { strict, segments: [] };
  }
  // Support dotted keys (`$.a.b`) and bracketed array indices (`$.items[0].name`).
  const segments: string[] = [];
  const tokenRe = /\.([^.[\]]+)|\[(\d+)\]/g;
  let consumed = 0;
  let tm: RegExpExecArray | null;
  while ((tm = tokenRe.exec(rest)) !== null) {
    if (tm.index !== consumed) return null;
    segments.push(tm[1] ?? tm[2]);
    consumed = tm.index + tm[0].length;
  }
  if (consumed !== rest.length) return null;
  return { strict, segments };
}

/** Format a PostgreSQL `text[]` path literal like `'{scope,searchScopeAccess}'`. */
function formatPgJsonPathArray(segments: string[]): string {
  const escaped = segments.map(s => s.replace(/'/g, "''"));
  return `'{${escaped.join(',')}}'`;
}

/**
 * Convert the 3rd (`newValue`) argument of T-SQL `JSON_MODIFY(target, path, newValue)`
 * into a PostgreSQL `jsonb` expression suitable for `jsonb_set(...)`.
 */
function formatJsonModifyValue(rawValue: string): string {
  const trimmed = rawValue.trim();
  // Already a jsonb expression (e.g. produced by nested JSON_QUERY('...') -> ('...')::jsonb)
  if (/::jsonb\s*$/i.test(trimmed)) {
    return trimmed;
  }
  // String literal (with optional T-SQL N prefix if called standalone before RemoveNPrefix)
  const strMatch = trimmed.match(/^N?('(?:''|[^'])*')$/s);
  if (strMatch) {
    return `to_jsonb(${strMatch[1]}::text)`;
  }
  // Numeric or boolean literal, or typed SQL expression
  return `to_jsonb(${trimmed})`;
}

/** Returns true when character index `pos` falls inside a single-quoted SQL string literal. */
function isInsideSqlString(sql: string, pos: number): boolean {
  let inStr = false;
  for (let i = 0; i < pos; i++) {
    if (sql[i] === "'") {
      if (inStr && sql[i + 1] === "'") {
        i++;
      } else {
        inStr = !inStr;
      }
    }
  }
  return inStr;
}

/**
 * Convert SQL Server JSON functions to PostgreSQL equivalents:
 *   JSON_MODIFY(expr, '$.a.b', val)  →  jsonb_set((expr)::jsonb, '{a,b}', to_jsonb(val), true)::text
 *   JSON_MODIFY(expr, '$.a.b', NULL) →  ((expr)::jsonb #- '{a,b}')::text   (lax mode deletes key)
 *   JSON_QUERY(expr)                 →  (expr)::jsonb
 *   JSON_QUERY(expr, '$.a.b')        →  (expr)::jsonb #> '{a,b}'   (-> for a single segment)
 *   JSON_VALUE(expr, '$.a.b')        →  (expr)::jsonb #>> '{a,b}'  (->> for a single segment)
 *   ISJSON(expr) = 1                 →  (expr) IS JSON
 *   ISJSON(expr) = 0                 →  (expr) IS NOT JSON
 *   ISJSON(expr)                     →  (expr) IS JSON
 * Accepts both bare (`JSON_VALUE(...)`) and already-quoted (`"JSON_VALUE"(...)`) forms,
 * so it is order-independent relative to identifier quoting, and handles arbitrarily nested
 * calls (e.g., `JSON_MODIFY(CASE WHEN JSON_QUERY(...) IS NULL THEN JSON_MODIFY(..., JSON_QUERY('{}')) ...)`).
 * PG 16+ provides the IS JSON predicate; `jsonb_set` results are cast to `::text` so they stay
 * type-compatible with `TEXT` columns and `CASE ... ELSE col END` expressions.
 */
export function ConvertJsonFunctions(sql: string): string {
  sql = convertNamedJsonCall(sql, 'JSON_MODIFY', (args, after) => {
    if (args.length !== 3) return null;
    const targetExpr = ConvertJsonFunctions(args[0]);
    const parsedPath = parseJsonPathLiteral(args[1]);
    if (!parsedPath) return null;
    const convertedValue = ConvertJsonFunctions(args[2]).trim();
    if (parsedPath.segments.length === 0) {
      if (convertedValue.toUpperCase() === 'NULL') {
        return { replacement: parsedPath.strict ? `'null'::jsonb::text` : 'NULL', consume: 0, after };
      }
      return { replacement: `(${formatJsonModifyValue(convertedValue)})::text`, consume: 0, after };
    }
    const pgPath = formatPgJsonPathArray(parsedPath.segments);
    if (convertedValue.toUpperCase() === 'NULL') {
      if (parsedPath.strict) {
        return {
          replacement: `jsonb_set((${targetExpr})::jsonb, ${pgPath}, 'null'::jsonb, true)::text`,
          consume: 0,
          after,
        };
      }
      return {
        replacement: `((${targetExpr})::jsonb #- ${pgPath})::text`,
        consume: 0,
        after,
      };
    }
    const valJsonb = formatJsonModifyValue(convertedValue);
    return {
      replacement: `jsonb_set((${targetExpr})::jsonb, ${pgPath}, ${valJsonb}, true)::text`,
      consume: 0,
      after,
    };
  });

  sql = convertNamedJsonCall(sql, 'JSON_QUERY', (args, after) => {
    if (args.length < 1 || args.length > 2) return null;
    const expr = ConvertJsonFunctions(args[0]).trim().replace(/^N('(?:''|[^'])*')$/s, '$1');
    if (args.length === 1) {
      return { replacement: `(${expr})::jsonb`, consume: 0, after };
    }
    const parsedPath = parseJsonPathLiteral(args[1]);
    if (!parsedPath) return null;
    if (parsedPath.segments.length === 0) {
      return { replacement: `(${expr})::jsonb`, consume: 0, after };
    }
    const replacement = parsedPath.segments.length === 1
      ? `(${expr})::jsonb -> '${parsedPath.segments[0].replace(/'/g, "''")}'`
      : `(${expr})::jsonb #> ${formatPgJsonPathArray(parsedPath.segments)}`;
    return { replacement, consume: 0, after };
  });

  sql = convertNamedJsonCall(sql, 'JSON_VALUE', (args, after) => {
    if (args.length < 2) return null;
    const expr = ConvertJsonFunctions(args[0]);
    const parsedPath = parseJsonPathLiteral(args[1]);
    if (!parsedPath || parsedPath.segments.length === 0) return null;
    const replacement = parsedPath.segments.length === 1
      ? `(${expr})::jsonb ->> '${parsedPath.segments[0].replace(/'/g, "''")}'`
      : `(${expr})::jsonb #>> ${formatPgJsonPathArray(parsedPath.segments)}`;
    return { replacement, consume: 0, after };
  });

  sql = convertNamedJsonCall(sql, 'ISJSON', (args, after) => {
    if (args.length < 1) return null;
    const expr = ConvertJsonFunctions(args[0]);
    // Look for a trailing `= 1` / `= 0` comparison to fold into IS [NOT] JSON.
    const cmp = after.match(/^\s*=\s*([01])(?![\w.])/);
    if (cmp) {
      const isNot = cmp[1] === '0' ? ' NOT' : '';
      return { replacement: `(${expr}) IS${isNot} JSON`, consume: cmp[0].length, after };
    }
    return { replacement: `(${expr}) IS JSON`, consume: 0, after };
  });

  return sql;
}

/** @deprecated Use {@link ConvertJsonFunctions}. */
export function convertJsonFunctions(sql: string): string {
  return ConvertJsonFunctions(sql);
}

/**
 * Locate every call to `name(` (bare or double-quoted), extract its balanced
 * argument list, and let `build` produce the replacement text plus how many
 * characters of the trailing context to also consume (for folding `= 1` etc.).
 */
function convertNamedJsonCall(
  sql: string,
  name: string,
  build: (args: string[], after: string) => { replacement: string; consume: number; after: string } | null,
): string {
  const callRe = new RegExp(`(?<!\\w)"?${name}"?\\s*\\(`, 'gi');
  let result = sql;
  let searchFrom = 0;
  while (true) {
    callRe.lastIndex = searchFrom;
    const m = callRe.exec(result);
    if (!m) break;
    if (isInsideSqlString(result, m.index)) {
      searchFrom = m.index + m[0].length;
      continue;
    }
    const openParen = result.indexOf('(', m.index);
    const close = matchParen(result, openParen);
    if (close < 0) { searchFrom = m.index + m[0].length; continue; }
    const args = splitArgs(result.slice(openParen + 1, close - 1));
    const built = build(args, result.slice(close));
    if (!built) { searchFrom = close; continue; }
    result = result.slice(0, m.index) + built.replacement + result.slice(close + built.consume);
    searchFrom = m.index + built.replacement.length;
  }
  return result;
}

/**
 * Cast SQL Server BIT literals (0/1) to PG boolean (FALSE/TRUE) in `INSERT INTO
 * table (...) VALUES (...)` for columns known to be BOOLEAN. PG has no implicit
 * integer→boolean cast, so a literal `0`/`1` for a boolean column fails at apply
 * time. Column types come from the accumulated CREATE TABLE map (plus the seeded
 * core-metadata catalog); tuple values are tokenized string-aware so commas inside
 * quoted JSON/text never split a value. Handles multi-row VALUES and INSERTs that
 * appear inside a wrapping DO/IF block.
 *
 * EVERY `INSERT ... VALUES` in the input is rewritten, each against its own table's
 * column types. A single-statement rule (InsertRule) only ever passes one, but a
 * DECLARE/DML block is one batch containing many INSERTs against different tables —
 * rewriting only the first would silently leave the rest as integer literals.
 * Each statement's VALUES region is bounded by its own top-level `;`, so an
 * intervening statement can never be rewritten with the wrong table's positions.
 *
 * The `INSERT INTO table (...) SELECT <list> [FROM/WHERE ...]` form is rewritten too, in the
 * select list only. CodeGen writes its EntityPermission grants that way
 * (`SELECT <EntityID>, <RoleID>, 'Allow', 1, 0, 0, 0, ... WHERE NOT EXISTS (...)`), and before
 * this every migration registering a new entity failed on apply with
 * `column "CanRead" is of type boolean but expression is of type integer`.
 */
/**
 * Computes `[start, end)` half-open character spans for SQL code segments, skipping single-quoted
 * string literals (including `E'...'` backslash escapes), `--` line comments, and nested
 * `/* ... *\/` block comments.
 */
function collectSqlCodeSpans(sql: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  let i = 0;
  let codeStart = 0;

  const pushSpan = (end: number): void => {
    if (end > codeStart) {
      spans.push([codeStart, end]);
    }
  };

  while (i < sql.length) {
    const ch = sql[i];
    const next = i + 1 < sql.length ? sql[i + 1] : '';

    if (ch === '-' && next === '-') {
      pushSpan(i);
      i += 2;
      while (i < sql.length && sql[i] !== '\n') i++;
      codeStart = i;
      continue;
    }

    if (ch === '/' && next === '*') {
      pushSpan(i);
      i += 2;
      let depth = 1;
      while (i < sql.length && depth > 0) {
        if (sql[i] === '/' && i + 1 < sql.length && sql[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (sql[i] === '*' && i + 1 < sql.length && sql[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      codeStart = i;
      continue;
    }

    const prev = i > 0 ? sql[i - 1] : '';
    const isEscapePrefix = (ch === 'E' || ch === 'e') && next === "'" && !/[A-Za-z0-9_$]/.test(prev);
    if (ch === "'" || isEscapePrefix) {
      pushSpan(i);
      if (isEscapePrefix) i++;
      i++;
      while (i < sql.length) {
        if (isEscapePrefix && sql[i] === '\\' && i + 1 < sql.length) {
          i += 2;
        } else if (sql[i] === "'") {
          if (i + 1 < sql.length && sql[i + 1] === "'") {
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          i++;
        }
      }
      codeStart = i;
      continue;
    }

    i++;
  }

  pushSpan(sql.length);
  return spans;
}

/** Returns true when `pos` falls inside one of the sorted `[start, end)` SQL code spans. */
function isOffsetInSpans(spans: ReadonlyArray<[number, number]>, pos: number): boolean {
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const [start, end] = spans[mid];
    if (pos < start) hi = mid - 1;
    else if (pos >= end) lo = mid + 1;
    else return true;
  }
  return false;
}

export function CastBooleanInsertValues(
  sql: string,
  tableColumns: Map<string, Map<string, string>>,
  allowedSchemas?: ReadonlySet<string>,
): string {
  const re = /INSERT\s+INTO\s+(?:(?:"([^"]+)"|([\w${}:-]+))\s*\.\s*)?"?(\w+)"?\s*\(([^)]*)\)\s*(?:\(\s*)?(VALUES|SELECT)\b/gi;
  const codeSpans = collectSqlCodeSpans(sql);
  let out = '';
  let cursor = 0;
  let m: RegExpExecArray | null;

  while ((m = re.exec(sql)) !== null) {
    // Skip matches that sit inside a string literal or comment
    if (!isOffsetInSpans(codeSpans, m.index)) continue;

    const rawSchema = (m[1] ?? m[2] ?? '').trim().toLowerCase();
    const tableName = m[3];
    const colList = m[4];
    const sourceKind = m[5];

    const headEnd = m.index + m[0].length;
    const valuesEnd = endOfStatement(sql, headEnd);
    out += sql.slice(cursor, headEnd);

    const schemaPermitted =
      !allowedSchemas ||
      (rawSchema ? allowedSchemas.has(rawSchema) : allowedSchemas.has(''));
    const body = sql.slice(headEnd, valuesEnd);
    const boolPos = schemaPermitted ? booleanColumnPositions(tableName, colList, tableColumns) : new Set<number>();
    const isSelect = sourceKind.toUpperCase() === 'SELECT';
    if (boolPos.size === 0) out += body;
    else out += isSelect ? rewriteSelectList(body, boolPos) : rewriteValuesTuples(body, boolPos);

    cursor = valuesEnd;
    re.lastIndex = valuesEnd;
  }

  return cursor === 0 ? sql : out + sql.slice(cursor);
}

/** @deprecated Use {@link CastBooleanInsertValues}. */
export function castBooleanInsertValues(
  sql: string,
  tableColumns: Map<string, Map<string, string>>,
): string {
  return CastBooleanInsertValues(sql, tableColumns);
}

/** Ordinal positions in an INSERT column list whose column is BOOLEAN on PG. */
function booleanColumnPositions(
  table: string,
  columnList: string,
  tableColumns: Map<string, Map<string, string>>,
): Set<number> {
  const positions = new Set<number>();
  const cols = tableColumns.get(table.toLowerCase());
  if (!cols) return positions;

  columnList.split(',').forEach((raw, i) => {
    const name = raw.trim().replace(/^"|"$/g, '').toLowerCase();
    if ((cols.get(name) ?? '').toUpperCase() === 'BOOLEAN') positions.add(i);
  });
  return positions;
}

/** Index just past the statement-terminating `;` at or after `from`, string-, comment- and paren-aware. */
function endOfStatement(sql: string, from: number): number {
  let depth = 0;
  let inStr = false;
  for (let i = from; i < sql.length; i++) {
    const c = sql[i];
    if (inStr) {
      if (c === "'") { if (sql[i + 1] === "'") i++; else inStr = false; }
      continue;
    }
    if (c === '/' && sql[i + 1] === '*') { const e = sql.indexOf('*/', i + 2); i = e === -1 ? sql.length : e + 1; continue; }
    if (c === '-' && sql[i + 1] === '-') { const e = sql.indexOf('\n', i); i = e === -1 ? sql.length : e; continue; }
    if (c === "'") inStr = true;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ';' && depth <= 0) return i + 1;
  }
  return sql.length;
}

/** Walk the post-VALUES text, rewriting boolean-position literals in each top-level tuple. */
function rewriteValuesTuples(text: string, boolPos: Set<number>): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === '/' && text[i + 1] === '*') {
      const e = text.indexOf('*/', i + 2);
      const stop = e === -1 ? text.length : e + 2;
      out += text.slice(i, stop);
      i = stop;
      continue;
    }
    if (text[i] === '-' && text[i + 1] === '-') {
      const e = text.indexOf('\n', i);
      const stop = e === -1 ? text.length : e + 1;
      out += text.slice(i, stop);
      i = stop;
      continue;
    }
    if (text[i] !== '(') { out += text[i++]; continue; }
    // Capture a balanced, string- and comment-aware tuple starting at i.
    let depth = 0, inStr = false, j = i;
    for (; j < text.length; j++) {
      const c = text[j];
      if (inStr) {
        if (c === "'") { if (text[j + 1] === "'") j++; else inStr = false; }
        continue;
      }
      if (c === '/' && text[j + 1] === '*') { const e = text.indexOf('*/', j + 2); j = e === -1 ? text.length : e + 1; continue; }
      if (c === '-' && text[j + 1] === '-') { const e = text.indexOf('\n', j); j = e === -1 ? text.length : e; continue; }
      if (c === "'") inStr = true;
      else if (c === '(') depth++;
      else if (c === ')') { depth--; if (depth === 0) { j++; break; } }
    }
    out += depth === 0 ? rewriteTuple(text.slice(i, j), boolPos) : text.slice(i, j);
    i = j;
  }
  return out;
}

/** Rewrite `0`/`1` → `FALSE`/`TRUE` at boolean positions within one `(...)` tuple. */
function rewriteTuple(tuple: string, boolPos: Set<number>): string {
  return '(' + rewriteListItems(tuple.slice(1, -1), boolPos) + ')';
}

const SQL_TRIVIA = String.raw`(?:\s+|/\*[\s\S]*?\*/|--[^\n]*)*`;
const BOOLEAN_ZERO_ITEM = new RegExp(`^(${SQL_TRIVIA})0(${SQL_TRIVIA})$`);
const BOOLEAN_ONE_ITEM = new RegExp(`^(${SQL_TRIVIA})1(${SQL_TRIVIA})$`);

/** Rewrite `0`/`1` → `FALSE`/`TRUE` at boolean positions in a comma-separated value list. */
function rewriteListItems(list: string, boolPos: Set<number>): string {
  const vals = splitTopLevelValues(list);
  for (let k = 0; k < vals.length; k++) {
    if (!boolPos.has(k)) continue;
    vals[k] = vals[k].replace(BOOLEAN_ZERO_ITEM, '$1FALSE$2').replace(BOOLEAN_ONE_ITEM, '$1TRUE$2');
  }
  return vals.join(',');
}

/**
 * Split any leading `SELECT` quantifier (`DISTINCT`, `DISTINCT ON (...)`, `ALL`) plus surrounding
 * trivia off a select-list slice so `rewriteListItems` sees the first projection expression cleanly (M30).
 */
function splitLeadingSelectModifier(selectList: string): { prefix: string; rest: string } {
  const triviaMatch = selectList.match(new RegExp(`^(${SQL_TRIVIA})`));
  const leadEnd = triviaMatch ? triviaMatch[0].length : 0;
  const afterLead = selectList.slice(leadEnd);

  const distinctOn = /^DISTINCT\s+ON\s*\(/i.exec(afterLead);
  if (distinctOn) {
    const openIdx = leadEnd + distinctOn[0].length - 1;
    let depth = 0;
    let inStr = false;
    let i = openIdx;
    for (; i < selectList.length; i++) {
      const c = selectList[i];
      if (inStr) {
        if (c === "'") {
          if (selectList[i + 1] === "'") i++;
          else inStr = false;
        }
        continue;
      }
      if (c === '/' && selectList[i + 1] === '*') {
        const e = selectList.indexOf('*/', i + 2);
        i = e === -1 ? selectList.length : e + 1;
        continue;
      }
      if (c === '-' && selectList[i + 1] === '-') {
        const e = selectList.indexOf('\n', i);
        i = e === -1 ? selectList.length : e;
        continue;
      }
      if (c === "'") inStr = true;
      else if (c === '(') depth++;
      else if (c === ')') {
        depth--;
        if (depth === 0) {
          i++;
          break;
        }
      }
    }
    if (depth === 0) {
      const trail = selectList.slice(i).match(new RegExp(`^(${SQL_TRIVIA})`));
      const end = i + (trail ? trail[0].length : 0);
      return { prefix: selectList.slice(0, end), rest: selectList.slice(end) };
    }
  }

  const simpleMod = /^(?:DISTINCT|ALL)\b/i.exec(afterLead);
  if (simpleMod) {
    const afterMod = leadEnd + simpleMod[0].length;
    const trail = selectList.slice(afterMod).match(new RegExp(`^(${SQL_TRIVIA})`));
    const end = afterMod + (trail ? trail[0].length : 0);
    return { prefix: selectList.slice(0, end), rest: selectList.slice(end) };
  }

  return { prefix: '', rest: selectList };
}

/** Rewrite one `SELECT` projection list, preserving any leading `DISTINCT` / `DISTINCT ON (...)` / `ALL`. */
function rewriteSingleSelectList(selectList: string, boolPos: Set<number>): string {
  const { prefix, rest } = splitLeadingSelectModifier(selectList);
  return prefix + rewriteListItems(rest, boolPos);
}

/**
 * Rewrite EVERY top-level `SELECT` branch of an `INSERT ... SELECT ... [UNION/EXCEPT/INTERSECT ...]`
 * statement (handling `DISTINCT`, `UNION ALL`, `EXCEPT`, `INTERSECT`, and parenthesized branches)
 * while leaving nested subqueries untouched (M30).
 */
function rewriteSelectList(body: string, boolPos: Set<number>): string {
  let out = '';
  let pos = 0;

  // Rewrite the leading SELECT branch immediately following `SELECT`.
  const firstEnd = selectListEnd(body, pos);
  out += rewriteSingleSelectList(body.slice(pos, firstEnd), boolPos);
  pos = firstEnd;

  // Scan the remainder at paren depth 0 for top-level `UNION|EXCEPT|INTERSECT [ALL|DISTINCT] [(] SELECT`.
  const setOpBranchRe =
    /^(?:UNION|EXCEPT|INTERSECT)(?:\s+(?:ALL|DISTINCT))?\s*(?:\(\s*)*SELECT\b/i;
  let depth = 0;
  let inStr = false;
  let i = pos;
  while (i < body.length) {
    const c = body[i];
    if (inStr) {
      if (c === "'") {
        if (body[i + 1] === "'") i += 2;
        else {
          inStr = false;
          i++;
        }
      } else {
        i++;
      }
      continue;
    }
    if (c === '/' && body[i + 1] === '*') {
      const e = body.indexOf('*/', i + 2);
      i = e === -1 ? body.length : e + 2;
      continue;
    }
    if (c === '-' && body[i + 1] === '-') {
      const e = body.indexOf('\n', i);
      i = e === -1 ? body.length : e + 1;
      continue;
    }
    if (c === "'") {
      inStr = true;
      i++;
      continue;
    }
    if (c === '"') {
      i++;
      while (i < body.length) {
        if (body[i] === '"') {
          if (body[i + 1] === '"') i += 2;
          else {
            i++;
            break;
          }
        } else {
          i++;
        }
      }
      continue;
    }
    if (c === '(') {
      depth++;
      i++;
      continue;
    }
    if (c === ')') {
      if (depth > 0) depth--;
      i++;
      continue;
    }
    if (c === ';' && depth === 0) {
      break;
    }
    if (depth === 0 && (i === 0 || !/[A-Za-z0-9_$]/.test(body[i - 1]))) {
      const m = setOpBranchRe.exec(body.slice(i));
      if (m) {
        const branchStart = i + m[0].length;
        out += body.slice(pos, branchStart);
        const branchEnd = selectListEnd(body, branchStart);
        out += rewriteSingleSelectList(body.slice(branchStart, branchEnd), boolPos);
        pos = branchEnd;
        i = branchEnd;
        continue;
      }
    }
    i++;
  }

  return out + body.slice(pos);
}

/**
 * Index where a select list starting at `from` ends: the first top-level FROM / WHERE / GROUP /
 * HAVING / WINDOW / ORDER / UNION / EXCEPT / INTERSECT / LIMIT / OFFSET / FETCH / FOR keyword,
 * a closing `)` at depth 0 (for parenthesized set-op branches), or the statement's `;`.
 * String-, comment- and paren-aware, so a keyword inside a subquery, quoted value, or comment
 * never ends the list early.
 */
function selectListEnd(body: string, from = 0): number {
  const keyword = /^(FROM|WHERE|GROUP|HAVING|WINDOW|ORDER|UNION|EXCEPT|INTERSECT|LIMIT|OFFSET|FETCH|FOR)\b/i;
  let depth = 0, inStr = false;
  for (let i = from; i < body.length; i++) {
    const c = body[i];
    if (inStr) {
      if (c === "'") { if (body[i + 1] === "'") i++; else inStr = false; }
      continue;
    }
    if (c === '/' && body[i + 1] === '*') { const e = body.indexOf('*/', i + 2); i = e === -1 ? body.length : e + 1; continue; }
    if (c === '-' && body[i + 1] === '-') { const e = body.indexOf('\n', i); i = e === -1 ? body.length : e; continue; }
    if (c === '"') {
      i++;
      while (i < body.length) {
        if (body[i] === '"') { if (body[i + 1] === '"') i += 2; else break; }
        else i++;
      }
      continue;
    }
    if (c === "'") inStr = true;
    else if (c === '(') depth++;
    else if (c === ')') {
      if (depth === 0) return i;
      depth--;
    }
    else if (c === ';' && depth <= 0) return i;
    else if (depth === 0 && (i === from || !/[A-Za-z0-9_$]/.test(body[i - 1])) && keyword.test(body.slice(i))) return i;
  }
  return body.length;
}

/**
 * Split a tuple body on top-level commas, respecting single-quoted strings, nested parens AND SQL
 * comments.
 *
 * Comments matter because positional rewriting is only correct if the split yields exactly one
 * entry per column. CodeGen interleaves explanatory comments between values, and one of them
 * contains a comma:
 *
 *   (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM …)
 *   /* Apply-time sequence, not the literal CodeGen emitted (MJ#4202): … *\/, 'ExposeToModel', …
 *
 * Counting that comma as a separator inserts a phantom value and shifts every later column by one,
 * so the rewriter lands on the wrong ordinals — observed as PostgreSQL rejecting
 * `column "Scale" is of type integer but expression is of type boolean`, because the flag intended
 * for `AllowsNull` was written one position early. Comment bodies are copied through untouched;
 * they are simply not scanned for separators.
 */
function splitTopLevelValues(s: string): string[] {
  const out: string[] = [];
  let cur = '', depth = 0, inStr = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      cur += c;
      if (c === "'") { if (s[i + 1] === "'") cur += s[++i]; else inStr = false; }
      continue;
    }
    if (c === '/' && s[i + 1] === '*') {              // block comment — copy verbatim, do not scan
      const end = s.indexOf('*/', i + 2);
      const stop = end === -1 ? s.length : end + 2;
      cur += s.slice(i, stop);
      i = stop - 1;
      continue;
    }
    if (c === '-' && s[i + 1] === '-') {              // line comment — runs to end of line
      const nl = s.indexOf('\n', i);
      const stop = nl === -1 ? s.length : nl;
      cur += s.slice(i, stop);
      i = stop - 1;
      continue;
    }
    if (c === "'") { inStr = true; cur += c; }
    else if (c === '(') { depth++; cur += c; }
    else if (c === ')') { depth--; cur += c; }
    else if (c === ',' && depth === 0) { out.push(cur); cur = ''; }
    else cur += c;
  }
  if (cur.length) out.push(cur);
  return out;
}

/**
 * T-SQL built-in functions that PostgreSQL also has, keyed by upper-cased T-SQL name and mapped to
 * the PostgreSQL spelling. Renamed ones carry the PG name (`LEN` → `LENGTH`).
 */
const BUILTIN_FUNCTION_NAMES: ReadonlyMap<string, string> = new Map([
  ['UPPER', 'UPPER'], ['LOWER', 'LOWER'], ['LTRIM', 'LTRIM'], ['RTRIM', 'RTRIM'], ['TRIM', 'TRIM'],
  ['LEN', 'LENGTH'], ['LENGTH', 'LENGTH'], ['DATALENGTH', 'OCTET_LENGTH'], ['SUBSTRING', 'SUBSTRING'],
  ['REPLACE', 'REPLACE'], ['LEFT', 'LEFT'], ['RIGHT', 'RIGHT'], ['REVERSE', 'REVERSE'], ['CONCAT', 'CONCAT'],
  ['COALESCE', 'COALESCE'], ['ISNULL', 'COALESCE'], ['NULLIF', 'NULLIF'],
  ['ABS', 'ABS'], ['ROUND', 'ROUND'], ['FLOOR', 'FLOOR'], ['CEILING', 'CEILING'], ['POWER', 'POWER'],
  ['SQRT', 'SQRT'], ['SIGN', 'SIGN'],
  ['MAX', 'MAX'], ['MIN', 'MIN'], ['COUNT', 'COUNT'], ['SUM', 'SUM'], ['AVG', 'AVG'],
]);

/**
 * Unquote T-SQL built-in function calls that identifier quoting turned into quoted identifiers:
 * `"UPPER"("Code")` → `UPPER("Code")`, `"LEN"(x)` → `LENGTH(x)`.
 *
 * The PascalCase quoting passes each keep their own keyword list, and a built-in missing from one of
 * them came out quoted. PostgreSQL resolves a quoted name case-sensitively, so `"UPPER"` names no
 * function (`function UPPER(character) does not exist`) — issue #5364 item 1.
 *
 * Only an unqualified call matches: SQL Server requires a user-defined scalar function to be called
 * schema-qualified (`dbo.fn(...)`), so a bare quoted name followed by `(` can only be a built-in.
 * String literals and comments are left untouched.
 */
export function UnquoteBuiltinFunctionCalls(sql: string): string {
  return TransformCodeOnly(sql, (code) =>
    code.replace(/(?<![.\w"])"([A-Za-z_]+)"(\s*\()/g, (match, name: string, paren: string) => {
      const pgName = BUILTIN_FUNCTION_NAMES.get(name.toUpperCase());
      return pgName ? `${pgName}${paren}` : match;
    })
  );
}

/**
 * Convert the argument of a T-SQL `OBJECT_ID('schema.Object')` to the text `to_regclass` parses:
 * brackets removed, the object name double-quoted (MJ object names are case-sensitive PascalCase),
 * the schema left unquoted so it folds to lowercase like the schema `CREATE SCHEMA` produced.
 */
function objectIdArgToRegclass(arg: string): string {
  const parts = arg
    .split('.')
    .map((p) => p.trim().replace(/^\[(.*)\]$/, '$1').replace(/^"(.*)"$/, '$1'))
    .filter((p) => p.length > 0);
  const name = parts.pop() ?? '';
  const quotedName = `"${name.replace(/"/g, '""')}"`;
  return parts.length > 0 ? `${parts[parts.length - 1]}.${quotedName}` : quotedName;
}

/**
 * Convert T-SQL `OBJECT_ID('[schema].[Table]'[, 'U'])` (bare or already quoted as `"OBJECT_ID"`) to
 * PostgreSQL `to_regclass('schema."Table"')`. Both return NULL for a missing object, and the
 * regclass result compares directly with `pg_constraint.conrelid` — issue #5364 item 1.
 * The optional object-type argument has no `to_regclass` counterpart and is dropped.
 */
export function ConvertObjectIdCalls(sql: string): string {
  return sql.replace(
    /(?<![.\w"])"?OBJECT_ID"?\s*\(\s*N?'([^']+)'\s*(?:,\s*N?'[^']*'\s*)?\)/gi,
    (_m, arg: string) => `to_regclass('${objectIdArgToRegclass(arg).replace(/'/g, "''")}')`
  );
}

/** Regex metacharacters that must be escaped when a LIKE pattern becomes a POSIX regex. */
const REGEX_META = /[.*+?^${}()|\\]/;

/**
 * Translate a T-SQL LIKE pattern that uses a character class (`[...]` / `[^...]`) into an
 * equivalent POSIX regular expression, or return null when the pattern has no class.
 * `%` → `.*`, `_` → `.`, a class is kept as-is (T-SQL and POSIX share `[a-z]`/`[^a-z]` syntax),
 * everything else is matched literally. The regex is anchored, and a leading/trailing `.*` is
 * dropped because an unanchored regex already means "anywhere".
 */
function likePatternToRegex(pattern: string): string | null {
  if (!/\[[^\]]+\]/.test(pattern)) return null;
  let body = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '[') {
      const close = pattern.indexOf(']', i + 1);
      if (close < 0) return null;
      // A backslash inside a POSIX bracket expression is literal, so the class copies verbatim.
      body += pattern.slice(i, close + 1);
      i = close;
    } else if (ch === '%') {
      // `%%` matches what `%` does; one `.*` keeps the anchor trimming below working.
      if (!body.endsWith('.*')) body += '.*';
    } else if (ch === '_') {
      body += '.';
    } else {
      body += REGEX_META.test(ch) ? `\\${ch}` : ch;
    }
  }
  let anchored = `^${body}$`;
  if (anchored.startsWith('^.*')) anchored = anchored.slice(3);
  if (anchored.endsWith('.*$')) anchored = anchored.slice(0, -3);
  return anchored;
}

/**
 * Convert `[NOT] LIKE '<pattern with [...] class>'` to the POSIX regex operators `~` / `!~`.
 *
 * PostgreSQL LIKE has no character classes, so `"Code" NOT LIKE '%[^A-Z0-9_-]%'` searches for the
 * literal text `[^A-Z0-9_-]` and a CHECK built on it accepts every value — the constraint is lost
 * without an error (issue #5364 item 2). The regex form keeps it: `"Code" !~ '[^A-Z0-9_-]'`.
 *
 * The match is case-sensitive, like the converted LIKE and `=` comparisons around it; a SQL Server
 * database under a case-insensitive collation matched classes case-insensitively. A LIKE with an
 * ESCAPE clause is left alone, since its escape character changes how the pattern reads.
 */
export function ConvertLikeCharacterClasses(sql: string): string {
  const segments = segmentSQL(sql);
  for (let i = 0; i + 1 < segments.length; i++) {
    const code = segments[i];
    const literal = segments[i + 1];
    if (code.type !== 'code' || literal.type !== 'string') continue;
    const op = code.text.match(/\b(NOT\s+)?LIKE\s*$/i);
    if (!op || op.index === undefined) continue;
    const after = segments[i + 2];
    if (after && after.type === 'code' && /^\s*ESCAPE\b/i.test(after.text)) continue;
    const pattern = literal.text.slice(1, -1).replace(/''/g, "'");
    const regex = likePatternToRegex(pattern);
    if (regex === null) continue;
    code.text = code.text.slice(0, op.index) + (op[1] ? '!~ ' : '~ ');
    literal.text = `'${regex.replace(/'/g, "''")}'`;
  }
  return segments.map((s) => s.text).join('');
}

/** MJ core's schema — the only schema the routine rules' patterns are written against. */
const CORE_SCHEMA = '__mj';

/** The schema a `CREATE [OR ALTER] PROCEDURE|FUNCTION|TRIGGER <schema>.<name>` routine is created in. */
export function RoutineSchema(sql: string): string | null {
  const m = StripComments(sql).match(
    /\bCREATE\s+(?:OR\s+ALTER\s+)?(?:PROC(?:EDURE)?|FUNCTION|TRIGGER)\s+(?:\[([^\]]+)\]|"([^"]+)"|([\w$]+))\s*\./i
  );
  return m ? (m[1] ?? m[2] ?? m[3]) : null;
}

/**
 * Convert a routine with a converter whose patterns are written against MJ core's `__mj` schema,
 * when the routine lives in another schema (an Open App's `__mj_BizAppsAccounting`).
 *
 * The procedure and trigger rules match `[__mj].[spX]` and emit `__mj."X"` throughout. Rather than
 * re-deriving each of those patterns, the routine's own schema is renamed to `__mj` on the way in
 * and back on the way out, so an Open App routine takes exactly the path a core routine does.
 * Before this, every Open App CRUD procedure and trigger fell through to "SKIPPED" and the
 * converted migration installed tables and views but no routines (issue #5364 item 8).
 *
 * Returns null when the routine also names the literal core schema (`__mj.X`) anywhere outside
 * comments, string literals included (a RAISERROR message that mentions `__mj.` counts): the
 * rename back could not tell its own references from core's, so the caller must not convert it
 * this way. Placeholder references (`${mjSchema}.X`) are unaffected and stay distinct.
 */
export function ConvertInRoutineSchema(sql: string, convert: (coreSchemaSql: string) => string): string | null {
  const schema = RoutineSchema(sql);
  if (!schema || schema.toLowerCase() === CORE_SCHEMA) return convert(sql);
  const code = StripComments(sql);
  if (/(?:\[__mj\]|"__mj"|(?<![\w$])__mj)\s*\./i.test(code)) return null;

  const own = new RegExp(`(?:\\[${EscapeRegExp(schema)}\\]|"${EscapeRegExp(schema)}"|(?<![\\w$])${EscapeRegExp(schema)})(\\s*\\.)`, 'gi');
  const aliased = TransformCodeOnly(sql, (c) => c.replace(own, (_m, dot: string) => `${CORE_SCHEMA}${dot}`));
  const converted = convert(aliased);
  return TransformCodeOnly(converted, (c) => c.replace(/(?<![\w$"])__mj(\s*\.)/g, (_m, dot: string) => `${schema}${dot}`))
    .replace(/'__mj'::regnamespace/g, () => `'${schema}'::regnamespace`);
}

/**
 * Comment out a routine the converter cannot produce, under the needs-hand-authoring gap marker,
 * keeping every line of the source so a person can author the PostgreSQL version from it.
 * Every line is prefixed — a multi-line routine with only its first line commented leaves the
 * rest as live T-SQL in a PostgreSQL file (issue #5364 item 7).
 */
export function NeedsHandAuthoring(kind: string, reason: string, sql: string): string {
  const commented = sql.trim().split('\n').map((l) => `-- ${l}`).join('\n');
  return `${GAP_MARKER_NEEDS_HAND_AUTHORING}: ${kind} — ${reason}\n${commented}\n`;
}

/**
 * Add `ON TRUE` after a `LEFT JOIN LATERAL (...)` that has no join condition — PostgreSQL requires
 * one, T-SQL's `OUTER APPLY` has none. Line-based: tracks paren depth from the LATERAL keyword to the
 * line that closes it, then inserts `ON TRUE` unless the next line already starts with `ON`.
 *
 * Only a LEFT join gets one. This logic used to live in ViewRule and fired on any LATERAL, which put
 * `ON TRUE` after `CROSS JOIN LATERAL` too — a PostgreSQL syntax error (`syntax error at or near "on"`).
 *
 * @param sql - SQL whose `APPLY` clauses have already been rewritten to `LATERAL`.
 * @returns The SQL with each unconditioned LATERAL join given `ON TRUE`.
 */
export function AddLateralOnTrue(sql: string): string {
  const lines = sql.split('\n');
  const result: string[] = [];
  let lateralDepth = 0;
  let inLateral = false;
  const needsOnAfter = (i: number): boolean => !(i + 1 < lines.length ? lines[i + 1].trim().toUpperCase() : '').startsWith('ON ');

  for (let i = 0; i < lines.length; i++) {
    result.push(lines[i]);

    // Detect LEFT JOIN LATERAL block start
    if (/\bLEFT\s+(?:OUTER\s+)?JOIN\s+LATERAL\b/i.test(lines[i]) && !inLateral) {
      const rest = lines[i].slice(lines[i].search(/\bLATERAL\b/i));
      const openCount = [...rest].filter((ch) => ch === '(').length;
      const closeCount = [...rest].filter((ch) => ch === ')').length;
      if (openCount > closeCount) {
        // Multi-line LATERAL: opening paren not closed on this line
        inLateral = true;
        lateralDepth = openCount - closeCount;
      } else if (openCount > 0 && openCount === closeCount && needsOnAfter(i)) {
        // Single-line LATERAL: fully closed on this line
        result.push('    ON TRUE');
      }
      continue;
    }

    // Track multi-line LATERAL depth
    if (inLateral) {
      for (const ch of lines[i]) {
        if (ch === '(') lateralDepth++;
        else if (ch === ')') lateralDepth--;
      }
      if (lateralDepth <= 0) {
        inLateral = false;
        if (needsOnAfter(i)) result.push('    ON TRUE');
      }
    }
  }
  return result.join('\n');
}

/**
 * Rewrite T-SQL `OUTER APPLY` / `CROSS APPLY` to PostgreSQL LATERAL joins: `OUTER APPLY (...) x`
 * becomes `LEFT JOIN LATERAL (...) x ON TRUE`, and `CROSS APPLY` becomes `CROSS JOIN LATERAL`.
 *
 * @param sql - T-SQL text (views, inline table-valued function bodies).
 * @returns The rewritten SQL.
 */
export function ConvertApplyToLateral(sql: string): string {
  if (!/\b(?:OUTER|CROSS)\s+APPLY\b/i.test(sql)) return sql;
  const rewritten = sql
    .replace(/\bCROSS\s+APPLY\b/gi, 'CROSS JOIN LATERAL')
    .replace(/\bOUTER\s+APPLY\b/gi, 'LEFT JOIN LATERAL');
  return AddLateralOnTrue(rewritten);
}
