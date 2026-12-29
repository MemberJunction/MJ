/**
 * Converts DECLARE/SET/EXEC blocks (metadata sync patterns) to PostgreSQL DO $$ blocks.
 *
 * Input pattern (T-SQL):
 *   -- Comment
 *   DECLARE @Name NVARCHAR(255), @ID UNIQUEIDENTIFIER
 *   SET @Name = N'value'
 *   SET @ID = 'uuid'
 *   EXEC [schema].[spProcName] @Param1 = @Name, @Param2 = @ID;
 *
 * Output (PostgreSQL):
 *   -- Comment
 *   DO $$
 *   DECLARE
 *     p_Name TEXT;
 *     p_ID UUID;
 *   BEGIN
 *     p_Name := 'value';
 *     p_ID := 'uuid';
 *     PERFORM schema."spProcName"(p_Param1 := p_Name, p_Param2 := p_ID);
 *   END $$;
 */
import { GAP_MARKER_EXEC_SKIPPED, type IConversionRule, type ConversionContext, type StatementType } from './types.js';
import { ResolveType } from './TypeResolver.js';
import { AdvanceSqlScanState, ConvertIdentifiers, RemoveNPrefix, StripComments, TransformCodeOnly, type SqlScanState } from './ExpressionHelpers.js';
import { POSTGRESQL_PROCEDURE_PARAM_LIMIT } from './ProcedureToFunctionRule.js';
import { CrudCallPerformLines, type CrudCallArg } from './CrudCallEmitter.js';

/** The opening of a create-or-update block's guard, for {@link ExecBlockRule.findOutsideStrings}. */
const UPSERT_GUARD = /IF\s+NOT\s+EXISTS\s*\(/iy;

interface DeclaredVar {
  name: string;
  pgType: string;
}

interface SetAssignment {
  varName: string;
  rawValue: string;
}

interface ExecCall {
  procRef: string;
  params: CrudCallArg[];
}

/**
 * mj-sync's create-or-update form (6.2+): `IF NOT EXISTS (SELECT 1 FROM t WHERE [ID] = @v)
 * BEGIN EXEC spCreate… END ELSE BEGIN EXEC spUpdate… END`, trailing the last SET.
 */
interface UpsertCall {
  /** Already-converted PostgreSQL predicate, e.g. `SELECT 1 FROM __mj."AIVendor" WHERE "ID" = p_ID_x`. */
  guardSelect: string;
  /** Variables the guard reads, for the declared-variable check. */
  guardVars: string[];
  create: ExecCall;
  update: ExecCall;
}

export class ExecBlockRule implements IConversionRule {
  Name = 'ExecBlockRule';
  SourceDialect = 'tsql';
  TargetDialect = 'postgres';
  AppliesTo: StatementType[] = ['EXEC_BLOCK'];
  Priority = 52;
  BypassSqlglot = true;
  BypassJustification = 'DECLARE @var; SET @var = ...; EXEC schema.proc(...) blocks (the metadata-sync EXEC pattern) need conversion to PG PERFORM calls inside DO $ blocks with variable renaming and parameter passing. sqlglot does not understand the T-SQL @var → PG variable mapping or how to wrap as PERFORM.';

  PostProcess(sql: string, _originalSQL: string, context: ConversionContext): string {
    // Split into individual DECLARE/SET/EXEC blocks (a file may contain many)
    const blocks = this.splitIntoBlocks(sql);
    return blocks.map(block => this.convertOneBlock(block, context)).join('\n');
  }

  // ─── Block splitting ───────────────────────────────────────────────

  /**
   * Split a batch that may contain multiple DECLARE/SET/EXEC blocks.
   * Splits on `DECLARE @` at the start of a line — and on a line-starting `EXEC`
   * once the current block already holds a complete EXEC, which is how a
   * standalone sp call (an mj-sync delete) trailing a save in the SAME batch gets
   * its own block instead of being swallowed by the preceding one. Older mj-sync
   * emitters wrote an entire session as one GO-less batch, so that shape drops the
   * delete silently without this split (issue #3253). String literal boundaries are
   * respected throughout; leading comments attach to the following block.
   */
  private splitIntoBlocks(sql: string): string[] {
    const lines = sql.split('\n');
    const blocks: string[] = [];
    let current: string[] = [];
    let state: SqlScanState = { InString: false, InBlockComment: false };

    for (const line of lines) {
      const trimmed = line.trim();
      const inCode = !state.InString && !state.InBlockComment;

      // A second EXEC at line start begins a new statement. `findExecPosition`
      // scans the accumulated block (not just this line) so its own string-literal
      // and comment tracking decides whether the earlier EXEC was real code.
      // An EXEC that opens an IF branch (`… END ELSE BEGIN` / `EXEC`) is the second half of a
      // create-or-update block, not a new statement — only a standalone call starts a block.
      const previousLine = [...current].reverse().find(l => l.trim() !== '')?.trim() ?? '';
      const startsNewExec =
        inCode &&
        /^EXEC\s/i.test(trimmed) &&
        current.length > 0 &&
        !/^BEGIN$/i.test(previousLine) &&
        this.findExecPosition(current.join('\n')) >= 0;

      if (inCode && (/^DECLARE\s+@/i.test(trimmed) || startsNewExec) && current.length > 0) {
        // Move trailing blank/comment lines from current block to new block
        const trailingComments = this.takeTrailingComments(current);
        const block = current.join('\n').trim();
        if (block) blocks.push(block);
        current = [...trailingComments, line];
      } else {
        current.push(line);
      }

      // Track single-quote string and block-comment state (ignoring -- line comments)
      state = AdvanceSqlScanState(line, state);
    }

    // With no next block to move them to, trailing comments (a session's closing footer) stand
    // alone, so a block always ends at its own last statement.
    const footer = state.InString || state.InBlockComment ? [] : this.takeTrailingComments(current);
    for (const lines of [current, footer]) {
      const block = lines.join('\n').trim();
      if (block) blocks.push(block);
    }

    return blocks.length > 0 ? blocks : [sql];
  }

  /** Removes trailing blank lines, `--` comments, and standalone closed block comments from `lines`. */
  private takeTrailingComments(lines: string[]): string[] {
    const trailing: string[] = [];
    while (lines.length > 0) {
      const last = lines[lines.length - 1].trim();
      if (last === '' || last.startsWith('--')) {
        trailing.unshift(lines.pop()!);
        continue;
      }
      if (!last.endsWith('*/')) break;
      const startIdx = this.findBlockCommentStart(lines, lines.length - 1);
      if (startIdx < 0) break;
      trailing.unshift(...lines.splice(startIdx));
    }
    return trailing;
  }

  /** Find the line index containing the `/*` that opens a standalone block comment ending on `endIdx`. */
  private findBlockCommentStart(lines: string[], endIdx: number): number {
    for (let i = endIdx; i >= 0; i--) {
      if (i < endIdx && lines[i].includes('*/')) return -1;
      if (lines[i].trimStart().startsWith('/*')) return i;
      if (lines[i].includes('/*')) return -1;
    }
    return -1;
  }

  // ─── Single block conversion ──────────────────────────────────────

  /** Convert one DECLARE/SET/EXEC block to a DO $$ block */
  private convertOneBlock(block: string, context: ConversionContext): string {
    if (this.isCommentOnly(block)) return block;
    const { comments, body } = this.extractLeadingComments(block);
    const declareVars = this.parseDeclare(body);

    // A create-or-update block carries TWO EXECs behind an IF NOT EXISTS guard. Detect it
    // first: the single-EXEC path below would cut at the first EXEC and fold the guard into
    // the last SET value, emitting raw T-SQL. A guarded block that does not convert as a whole
    // must never reach that path, so it is skipped here, where a reader and the gap scan see it.
    const upsert = this.parseUpsert(body);
    if (upsert) {
      const declared = new Set(declareVars.map(v => v.name));
      const usesUndeclared =
        upsert.assignments.some(a => !declared.has(a.varName)) ||
        upsert.call.guardVars.some(v => !declared.has(v)) ||
        [upsert.call.create, upsert.call.update].some(e =>
          e.params.some(p => /^p_\w+$/.test(p.ValueExpr.trim()) && !declared.has(p.ValueExpr.trim())));
      if (!usesUndeclared) {
        return this.generateDoBlock(comments, declareVars, upsert.assignments, { kind: 'upsert', call: upsert.call }, context);
      }
    }
    if (this.findOutsideStrings(body.slice(this.findDeclareEnd(body)), UPSERT_GUARD) >= 0) {
      return this.skippedBlock(block, 'unparseable upsert');
    }

    const { setSection, execSection } = this.findSetsAndExec(body);
    const assignments = this.parseSets(setSection);
    const exec = this.parseExec(execSection);

    // Every p_ variable the block USES must be one the block DECLARED. Emitting a
    // reference to an undeclared variable produces PL/pgSQL that fails at apply time
    // with `"p_x" is not a known variable` — strictly worse than a skip a reader can
    // see, which is what this returns instead.
    //
    // The check is per-variable rather than a count, because the dangerous case is a
    // PARTIAL parse: in `DECLARE @A INT, @B dbo.MyType` the first var parses and the
    // second does not, so the block still has a DECLARE section and any "were there
    // zero declared vars?" test waves it through while p_B goes undeclared. Counting
    // also mis-handles the shape this rule exists to support — mj-sync emits deletes
    // as a bare `EXEC schema.spDeleteX @ID = '<uuid>'` with no DECLARE and no
    // variables at all (issue #3253), which is convertible precisely because it
    // references none.
    const declaredNames = new Set(declareVars.map(v => v.name));
    // An EXEC argument is a variable reference only when the whole expression is one
    // (`parseExecParams` rewrites `@Var` to `p_Var` and leaves anything else alone),
    // so match the full string. A substring match would also fire on `p_` text living
    // inside a string literal and skip a perfectly good block.
    const usesUndeclaredVar =
      assignments.some(a => !declaredNames.has(a.varName)) ||
      (exec?.params.some(p => {
        const v = p.ValueExpr.trim();
        return /^p_\w+$/.test(v) && !declaredNames.has(v);
      }) ?? false);
    if (!exec || usesUndeclaredVar) {
      return this.skippedBlock(block, 'auto-conversion not supported');
    }

    return this.generateDoBlock(comments, declareVars, assignments, { kind: 'call', exec }, context);
  }

  /** True when `sql` holds only `--` and closed block comments, so there is nothing to convert. */
  private isCommentOnly(sql: string): boolean {
    let rest = sql.trimStart();
    while (rest) {
      const end = rest.startsWith('--') ? rest.indexOf('\n') : rest.startsWith('/*') ? rest.indexOf('*/') : -1;
      if (end < 0) return rest.startsWith('--');
      rest = rest.slice(end + (rest.startsWith('--') ? 1 : 2)).trimStart();
    }
    return true;
  }

  /** The gap marker and `block` as comments: what a block the rule cannot convert becomes. */
  private skippedBlock(block: string, reason: string): string {
    return `${GAP_MARKER_EXEC_SKIPPED} (${reason})\n${block.split('\n').map(l => `-- ${l}`).join('\n')}\n`;
  }

  // ─── Create-or-update (IF NOT EXISTS … ELSE …) ─────────────────────

  /**
   * Parses the create-or-update tail mj-sync appends after the last SET. Returns null unless the
   * WHOLE tail matches `IF NOT EXISTS (SELECT 1 FROM t WHERE [c] = @v [AND …]) BEGIN EXEC … END
   * ELSE BEGIN EXEC … END[;]` — a partial match must not be half-converted.
   */
  private parseUpsert(body: string): { assignments: SetAssignment[]; call: UpsertCall } | null {
    const afterDeclare = body.slice(this.findDeclareEnd(body));
    const ifPos = this.findOutsideStrings(afterDeclare, UPSERT_GUARD);
    if (ifPos < 0) return null;

    const openParen = afterDeclare.indexOf('(', ifPos);
    const closeParen = this.findMatchingParen(afterDeclare, openParen);
    if (closeParen < 0) return null;
    const guard = this.convertUpsertGuard(afterDeclare.slice(openParen + 1, closeParen));
    if (!guard) return null;

    const tail = afterDeclare.slice(closeParen + 1);
    const begin = tail.match(/^\s*BEGIN\s+/i);
    if (!begin) return null;
    const branches = tail.slice(begin[0].length);
    const elsePos = this.findOutsideStrings(branches, /END\s+ELSE\s+BEGIN\b/iy);
    if (elsePos < 0) return null;
    const elseMatch = branches.slice(elsePos).match(/^END\s+ELSE\s+BEGIN\s*/i)!;
    const updateAndEnd = branches.slice(elsePos + elseMatch[0].length);
    // At most one comment: splitIntoBlocks already moved whole-line trailing comments out of the
    // block, and repeating this group backtracks exponentially on a long run of dashes.
    const endMatch = updateAndEnd.match(/\bEND\s*;?\s*(?:--[^\n]*\s*)?$/i);
    if (!endMatch || endMatch.index === undefined) return null;

    const create = this.parseExec(branches.slice(0, elsePos));
    const update = this.parseExec(updateAndEnd.slice(0, endMatch.index));
    if (!create || !update) return null;

    return {
      assignments: this.parseSets(afterDeclare.slice(0, ifPos)),
      call: { guardSelect: guard.select, guardVars: guard.vars, create, update },
    };
  }

  /** `SELECT 1 FROM [s].[t] WHERE [c] = @v [AND …]` → PostgreSQL, or null for any other shape. */
  private convertUpsertGuard(inner: string): { select: string; vars: string[] } | null {
    const m = inner.trim().replace(/\s+/g, ' ').match(/^SELECT 1 FROM (\[?\w+\]?\s*\.\s*\[?\w+\]?) WHERE (.+)$/i);
    if (!m) return null;
    const conditions = m[2].split(/\s+AND\s+/i).map(c => c.trim().match(/^\[?(\w+)\]?\s*=\s*@(\w+)$/));
    if (conditions.some(c => !c)) return null;
    const pairs = conditions as RegExpMatchArray[];
    return {
      select: `SELECT 1 FROM ${this.convertProcRef(m[1])} WHERE ${pairs.map(c => `"${c[1]}" = p_${c[2]}`).join(' AND ')}`,
      vars: pairs.map(c => `p_${c[2]}`),
    };
  }

  /** Index just past a `--` line comment or `/* ... *\/` block comment starting at `i`, or `i` if none. */
  private skipComment(text: string, i: number): number {
    if (text[i] === '-' && text[i + 1] === '-') {
      const nl = text.indexOf('\n', i + 2);
      return nl < 0 ? text.length : nl;
    }
    if (text[i] === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      return close < 0 ? text.length : close + 2;
    }
    return i;
  }

  /** Offset of the first match of sticky `re` outside string literals and comments, or -1. */
  private findOutsideStrings(text: string, re: RegExp): number {
    let inString = false;
    for (let i = 0; i < text.length; i++) {
      if (inString) {
        if (text[i] === "'") {
          if (text[i + 1] === "'") { i++; continue; }
          inString = false;
        }
        continue;
      }
      const afterComment = this.skipComment(text, i);
      if (afterComment !== i) { i = afterComment - 1; continue; }
      if (text[i] === "'") { inString = true; continue; }
      if (i > 0 && /\w/.test(text[i - 1])) continue;
      re.lastIndex = i;
      if (re.test(text)) return i;
    }
    return -1;
  }

  /** Index of the `)` closing the `(` at `open`, respecting string literals and comments; -1 if unbalanced. */
  private findMatchingParen(text: string, open: number): number {
    let depth = 0;
    let inString = false;
    for (let i = open; i < text.length; i++) {
      if (inString) {
        if (text[i] === "'") {
          if (text[i + 1] === "'") { i++; continue; }
          inString = false;
        }
        continue;
      }
      const afterComment = this.skipComment(text, i);
      if (afterComment !== i) { i = afterComment - 1; continue; }
      const ch = text[i];
      if (ch === "'") inString = true;
      else if (ch === '(') depth++;
      else if (ch === ')' && --depth === 0) return i;
    }
    return -1;
  }

  // ─── Comment extraction ───────────────────────────────────────────

  private extractLeadingComments(sql: string): { comments: string; body: string } {
    const lines = sql.split('\n');
    const commentLines: string[] = [];
    let i = 0;
    let inBlockComment = false;
    while (i < lines.length) {
      const trimmed = lines[i].trim();
      if (inBlockComment) {
        commentLines.push(lines[i]);
        const closePos = lines[i].indexOf('*/');
        if (closePos >= 0) {
          if (lines[i].slice(closePos + 2).trim() !== '') {
            commentLines.pop();
            return { comments: commentLines.join('\n'), body: [lines[i].slice(closePos + 2), ...lines.slice(i + 1)].join('\n') };
          }
          inBlockComment = false;
        }
      } else if (trimmed.startsWith('--') || trimmed === '') {
        commentLines.push(lines[i]);
      } else if (trimmed.startsWith('/*')) {
        const closePos = lines[i].indexOf('*/');
        if (closePos >= 0 && lines[i].slice(closePos + 2).trim() !== '') break;
        commentLines.push(lines[i]);
        if (closePos < 0) inBlockComment = true;
      } else {
        break;
      }
      i++;
    }
    if (inBlockComment) return { comments: '', body: sql };
    return {
      comments: commentLines.join('\n'),
      body: lines.slice(i).join('\n'),
    };
  }

  // ─── DECLARE parsing ──────────────────────────────────────────────

  /** Parse DECLARE section and extract variable names with PG types */
  private parseDeclare(body: string): DeclaredVar[] {
    // Find the DECLARE block — ends at first SET at start of line
    const declareEnd = this.findDeclareEnd(body);
    const declareText = body.slice(0, declareEnd);

    // Remove DECLARE keyword
    const varList = declareText.replace(/^DECLARE\s+/i, '').trim();
    if (!varList) return [];

    // Split on commas at top level (not inside parentheses)
    const vars: DeclaredVar[] = [];
    let current = '';
    let parenDepth = 0;

    for (const ch of varList) {
      if (ch === '(') parenDepth++;
      else if (ch === ')') parenDepth--;
      else if (ch === ',' && parenDepth === 0) {
        const v = this.parseOneVar(current.trim());
        if (v) vars.push(v);
        current = '';
        continue;
      }
      current += ch;
    }
    if (current.trim()) {
      const v = this.parseOneVar(current.trim());
      if (v) vars.push(v);
    }

    return vars;
  }

  /** Parse a single @VarName TYPE declaration into {name, pgType} */
  private parseOneVar(decl: string): DeclaredVar | null {
    const m = decl.match(/^@(\w+)\s+([\w\s(),]+)$/i);
    if (!m) return null;
    const tsqlType = m[2].trim();
    return {
      name: `p_${m[1]}`,
      pgType: ResolveType(tsqlType),
    };
  }

  /** Find where the DECLARE section ends (first SET at start of line) */
  private findDeclareEnd(body: string): number {
    // No DECLARE at all (bare EXEC block, e.g. an mj-sync delete): the declare
    // section is empty — everything belongs to the SET/EXEC scan that follows.
    if (!/^DECLARE\b/i.test(body.trimStart())) return 0;
    const lines = body.split('\n');
    let pos = 0;
    for (const line of lines) {
      const nextPos = pos + line.length + 1;
      if (/^SET\b/i.test(line.trim()) && pos > 0) {
        return pos;
      }
      pos = nextPos;
    }
    return body.length;
  }

  // ─── SET + EXEC splitting ─────────────────────────────────────────

  /**
   * Split the body (after DECLARE) into SET section and EXEC section.
   * Uses string-literal-aware scanning to find EXEC anywhere in the text
   * (not just at line start), handling the common MetadataSync pattern
   * where the last SET value and EXEC call are on the same line.
   */
  private findSetsAndExec(body: string): { setSection: string; execSection: string } {
    const declareEnd = this.findDeclareEnd(body);
    const afterDeclare = body.slice(declareEnd);

    // Find EXEC keyword position outside string literals
    const execPos = this.findExecPosition(afterDeclare);
    if (execPos < 0) {
      return { setSection: afterDeclare, execSection: '' };
    }

    return {
      setSection: afterDeclare.slice(0, execPos),
      execSection: afterDeclare.slice(execPos),
    };
  }

  /**
   * Find the character position of the EXEC keyword outside string literals and comments.
   * Returns the offset into `text`, or -1 if not found.
   * Handles EXEC mid-line (e.g., after a SET value on the same line).
   */
  private findExecPosition(text: string): number {
    return this.findOutsideStrings(text, /EXEC\b/iy);
  }

  // ─── SET parsing ──────────────────────────────────────────────────

  /**
   * Parse SET blocks from the SET section text.
   * Each SET may span multiple lines (for long string values).
   * Uses string-literal-aware splitting.
   */
  private parseSets(setSection: string): SetAssignment[] {
    if (!setSection.trim()) return [];

    const lines = setSection.split('\n');
    const setBlocks: string[] = [];
    let current: string[] = [];
    let state: SqlScanState = { InString: false, InBlockComment: false };

    for (const line of lines) {
      const trimmed = line.trim();

      if (!state.InString && !state.InBlockComment && /^SET\b/i.test(trimmed)) {
        if (current.length > 0) {
          setBlocks.push(current.join('\n'));
        }
        current = [line];
      } else if (trimmed !== '' || current.length > 0) {
        current.push(line);
      }

      state = AdvanceSqlScanState(line, state);
    }
    if (current.length > 0) {
      setBlocks.push(current.join('\n'));
    }

    return setBlocks
      .map(block => this.parseOneSet(block))
      .filter((s): s is SetAssignment => s !== null);
  }

  /** Parse a single SET block: SET @VarName = value */
  private parseOneSet(setBlock: string): SetAssignment | null {
    // Pattern: SET\s+@VarName\s*=\s*value  or  SET\n  @VarName = value
    const m = setBlock.match(/SET\s+@(\w+)\s*=\s*([\s\S]*)/i);
    if (!m) return null;

    let value = m[2].trim();
    // Remove trailing semicolon if present
    if (value.endsWith(';')) value = value.slice(0, -1).trimEnd();

    return { varName: `p_${m[1]}`, rawValue: value };
  }

  // ─── EXEC parsing ────────────────────────────────────────────────

  /** Parse EXEC [schema].[proc] @p1 = @v1, @p2 = @v2; */
  private parseExec(execSection: string): ExecCall | null {
    if (!execSection.trim()) return null;

    // Strip line and block comments (preserving string literals) so trailing notes
    // after `;` or between parameters never leak into the parsed argument list.
    const execLines = StripComments(execSection).split('\n');
    const cleanLines: string[] = [];
    for (const line of execLines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      cleanLines.push(line);
      if (this.lineEndsSemicolon(trimmed)) break;
    }

    // Normalize the exec section: join into one line and remove trailing ;
    const normalized = cleanLines.join(' ').replace(/;\s*$/, '').trim();

    // Match: EXEC [schema].[proc] paramList
    const m = normalized.match(
      /^EXEC\s+((?:\[\w+\]|"\w+"|\w+)\s*\.\s*\[?\w+\]?)\s+([\s\S]*)$/i
    );
    if (!m) return null;

    const rawProcRef = m[1];
    const paramsStr = m[2].trim();

    // Convert proc reference: [schema].[name] → schema."name"
    const procRef = this.convertProcRef(rawProcRef);

    // Parse parameters: @Param1 = @Var1, @Param2 = @Var2
    const params = this.parseExecParams(paramsStr);

    return { procRef, params };
  }

  /**
   * Convert [schema].[name] to schema."name". A schema written in double quotes keeps them,
   * because PostgreSQL treats a quoted identifier as case-sensitive and an unquoted one as
   * lower-case; dropping the quotes would silently change which schema is meant.
   */
  private convertProcRef(ref: string): string {
    const m = ref.match(/(?:\[(\w+)\]|"(\w+)"|(\w+))\s*\.\s*\[?(\w+)\]?/);
    if (!m) return ref;
    const schema = m[2] !== undefined ? `"${m[2]}"` : (m[1] ?? m[3]);
    return `${schema}."${m[4]}"`;
  }

  /** Parse @Param = @Var, @Param2 = @Var2 parameter list */
  private parseExecParams(paramsStr: string): CrudCallArg[] {
    const params: CrudCallArg[] = [];
    // Split on comma, but respect parentheses and strings
    const parts = this.splitTopLevel(paramsStr, ',');

    for (const part of parts) {
      const trimmed = part.trim();
      // @ParamName = @VarName  or  @ParamName = expression
      const m = trimmed.match(/^@(\w+)\s*=\s*(.+)$/i);
      if (m) {
        const valueExpr = m[2].trim();
        // If value is a @variable reference, convert to p_ prefix
        const varMatch = valueExpr.match(/^@(\w+)$/);
        params.push({
          ParamName: `p_${m[1]}`,
          ValueExpr: varMatch ? `p_${varMatch[1]}` : this.convertValue(valueExpr),
        });
      }
    }

    return params;
  }

  // ─── Value conversion ─────────────────────────────────────────────

  /**
   * Convert a SET value expression from T-SQL to PostgreSQL.
   * Handles: bracket identifiers (a subquery value such as `(SELECT [ID] FROM [__mj].[Entity] …)`,
   * which the PostProcessor's bracket pass never reaches inside the `DO $mj$` block, #6074),
   * N-prefix removal, CAST type conversion, string concatenation.
   * IMPORTANT: Only converts SQL syntax outside string literals — string content
   * (like stored SQL queries) is preserved as-is.
   */
  private convertValue(value: string): string {
    // Convert bracket identifiers: [schema].[table] → schema."table" (string literals untouched)
    let result = ConvertIdentifiers(value);

    // Remove N prefix from string literals
    result = RemoveNPrefix(result);

    // Convert CAST types outside string literals: CAST(x AS NVARCHAR(MAX)) → CAST(x AS TEXT)
    // Code-only so stored SQL / metadata literals mentioning SQL Server types stay untouched (#5567 item 3).
    result = TransformCodeOnly(result, (code) => {
      code = code.replace(/\bAS\s+NVARCHAR\s*\(\s*MAX\s*\)/gi, 'AS TEXT');
      code = code.replace(/\bAS\s+NVARCHAR\s*\(\s*(\d+)\s*\)/gi, 'AS VARCHAR($1)');
      code = code.replace(/\bAS\s+UNIQUEIDENTIFIER\b/gi, 'AS UUID');
      return code;
    });

    // Convert string concatenation: + → || (between string segments)
    result = this.convertStringConcatInValue(result);

    return result;
  }

  /**
   * Convert T-SQL string concatenation + to PG || in SET values.
   * Operates on the full value expression, handling CAST() + 'string' patterns.
   */
  private convertStringConcatInValue(sql: string): string {
    // Segment into code/string parts
    const segments = this.segmentValue(sql);
    let hasString = false;
    for (const seg of segments) {
      if (seg.type === 'string') { hasString = true; break; }
    }
    if (!hasString) return sql;

    // If strings are present, replace + with || in code segments adjacent to strings
    for (let i = 0; i < segments.length; i++) {
      if (segments[i].type !== 'code') continue;
      const prev = i > 0 && segments[i - 1].type === 'string';
      const next = i + 1 < segments.length && segments[i + 1].type === 'string';
      if (prev || next) {
        segments[i].text = segments[i].text.replace(/\+/g, '||');
      }
    }
    return segments.map(s => s.text).join('');
  }

  /** Segment SQL into code and string literal parts */
  private segmentValue(sql: string): Array<{ text: string; type: 'code' | 'string' }> {
    const segments: Array<{ text: string; type: 'code' | 'string' }> = [];
    let current = '';
    let inStr = false;

    for (let i = 0; i < sql.length; i++) {
      if (inStr) {
        current += sql[i];
        if (sql[i] === "'" && i + 1 < sql.length && sql[i + 1] === "'") {
          current += "'";
          i++;
        } else if (sql[i] === "'") {
          segments.push({ text: current, type: 'string' });
          current = '';
          inStr = false;
        }
      } else {
        if (sql[i] === "'") {
          if (current) segments.push({ text: current, type: 'code' });
          current = "'";
          inStr = true;
        } else {
          current += sql[i];
        }
      }
    }
    if (current) segments.push({ text: current, type: inStr ? 'string' : 'code' });
    return segments;
  }

  // ─── DO $$ block generation ───────────────────────────────────────

  private generateDoBlock(
    comments: string,
    vars: DeclaredVar[],
    assignments: SetAssignment[],
    action: { kind: 'call'; exec: ExecCall } | { kind: 'upsert'; call: UpsertCall },
    context: ConversionContext,
  ): string {
    const out: string[] = [];

    if (comments.trim()) out.push(comments);
    // Use a tagged dollar-quote ($mj$) instead of the bare $$ delimiter.
    // Metadata_Sync output stores raw JS / React component source code in
    // NVARCHAR(MAX) variables, and that source frequently contains literal
    // `$$` (e.g. `**Total Revenue:** $${X}`). With a bare $$ DO block, PG's
    // parser sees the inner `$$` and prematurely terminates the dollar-quote,
    // producing `syntax error at or near "{"` (or similar). Tagged delimiter
    // matches PG's documented recommendation and executes identically.
    out.push('DO $mj$');
    if (vars.length > 0) {
      out.push('DECLARE');
      for (const v of vars) {
        out.push(`  ${v.name} ${v.pgType};`);
      }
    }
    out.push('BEGIN');

    // Variables declared BOOLEAN (from a T-SQL BIT) must not be assigned an integer
    // 0/1 literal — PL/pgSQL rejects `boolvar := 0`. Map name → isBoolean for coercion.
    const boolVarNames = new Set(
      vars.filter(v => v.pgType.toUpperCase() === 'BOOLEAN').map(v => v.name),
    );

    for (const a of assignments) {
      let convertedValue = this.convertValue(a.rawValue);
      if (boolVarNames.has(a.varName) && (convertedValue.trim() === '0' || convertedValue.trim() === '1')) {
        convertedValue = convertedValue.trim() === '1' ? 'TRUE' : 'FALSE';
      }
      // Indent multi-line values
      const valueLines = convertedValue.split('\n');
      if (valueLines.length === 1) {
        out.push(`  ${a.varName} := ${valueLines[0]};`);
      } else {
        out.push(`  ${a.varName} := ${valueLines[0]}`);
        for (let i = 1; i < valueLines.length; i++) {
          out.push(valueLines[i]);
        }
        // Ensure trailing semicolon
        const lastIdx = out.length - 1;
        if (!out[lastIdx].trimEnd().endsWith(';')) {
          out[lastIdx] = out[lastIdx].trimEnd() + ';';
        }
      }
    }

    if (action.kind === 'call') {
      out.push(...this.performLines(action.exec, context, '  '));
    } else {
      out.push(`  IF NOT EXISTS (${action.call.guardSelect}) THEN`);
      out.push(...this.performLines(action.call.create, context, '    '));
      out.push('  ELSE');
      out.push(...this.performLines(action.call.update, context, '    '));
      out.push('  END IF;');
    }

    out.push('END $mj$;');
    return out.join('\n') + '\n';
  }

  /** The PERFORM for one EXEC, at `indent`. */
  private performLines(exec: ExecCall, context: ConversionContext, indent: string): string[] {
    return CrudCallPerformLines(exec.procRef, exec.params, context, indent, {
      ParamLimit: POSTGRESQL_PROCEDURE_PARAM_LIMIT,
      NamedArgOperator: ':=',
    });
  }

  // ─── Utility methods ──────────────────────────────────────────────

  /** Check if a line ends with a semicolon outside of string literals and comments */
  private lineEndsSemicolon(line: string): boolean {
    let inStr = false;
    let inBlock = false;
    let lastNonSpace = '';
    for (let i = 0; i < line.length; i++) {
      if (inBlock) {
        if (line[i] === '*' && line[i + 1] === '/') { inBlock = false; i++; }
        continue;
      }
      if (inStr) {
        if (line[i] === "'") {
          if (line[i + 1] === "'") { i++; continue; }
          inStr = false;
        }
        continue;
      }
      if (line[i] === '-' && line[i + 1] === '-') break;
      if (line[i] === '/' && line[i + 1] === '*') { inBlock = true; i++; continue; }
      if (line[i] === "'") inStr = true;
      else if (line[i] !== ' ' && line[i] !== '\t' && line[i] !== '\r') lastNonSpace = line[i];
    }
    return lastNonSpace === ';';
  }

  /** Split string on delimiter at top level (respecting parens and strings) */
  private splitTopLevel(str: string, delimiter: string): string[] {
    const parts: string[] = [];
    let current = '';
    let depth = 0;
    let inStr = false;

    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (inStr) {
        current += ch;
        if (ch === "'" && i + 1 < str.length && str[i + 1] === "'") {
          current += str[++i];
        } else if (ch === "'") {
          inStr = false;
        }
      } else if (ch === "'") {
        inStr = true;
        current += ch;
      } else if (ch === '(') {
        depth++;
        current += ch;
      } else if (ch === ')') {
        depth--;
        current += ch;
      } else if (ch === delimiter && depth === 0) {
        parts.push(current);
        current = '';
      } else {
        current += ch;
      }
    }
    parts.push(current);
    return parts;
  }
}
