/**
 * Converts T-SQL DECLARE/DML blocks (without EXEC) to PostgreSQL DO $$ blocks.
 *
 * Handles patterns like:
 *   DECLARE @VarName TYPE;
 *   SELECT @VarName = col FROM table WHERE ...;
 *   IF @VarName IS NULL BEGIN RAISERROR(...) RETURN; END
 *   UPDATE t SET ... FROM ... WHERE col = @VarName;
 *
 * Converts to PL/pgSQL DO $$ block with proper syntax transformations:
 *   - DECLARE @var TYPE → DECLARE var TYPE (PG types)
 *   - SELECT @var = expr FROM → SELECT expr INTO var FROM
 *   - IF cond BEGIN ... END → IF cond THEN ... END IF;
 *   - RAISERROR → RAISE EXCEPTION
 *   - UPDATE ... FROM with bracket identifiers → quoted identifiers
 *   - @var references → local variable references
 */
import type { IConversionRule, ConversionContext, StatementType } from './types.js';
import { GAP_MARKER_UNPARSED } from './types.js';
import {
  ConvertIdentifiers, RemoveNPrefix, ConvertCommonFunctions, QuotePascalCaseIdentifiers,
  ConvertTopToLimit, TransformCodeOnly, NeedsHandAuthoring,
  CastBooleanInsertValues, ConvertBooleanLiteralComparisons,
} from './ExpressionHelpers.js';
import { ResolveType } from './TypeResolver.js';
import { FoldSchemaRegistrationLiterals } from './InsertRule.js';

export class DeclareDmlBlockRule implements IConversionRule {
  Name = 'DeclareDmlBlockRule';
  SourceDialect = 'tsql';
  TargetDialect = 'postgres';
  AppliesTo: StatementType[] = ['DECLARE_DML_BLOCK'];
  Priority = 53;
  BypassSqlglot = true;
  BypassJustification = 'T-SQL DECLARE @var blocks with DML or dynamic EXEC are control-flow constructs that need wrapping in PG DO $ DECLARE ... BEGIN ... END $ blocks with @var → v_var renaming, IF/BEGIN/END → IF/THEN/END IF, and EXEC(\'...\' + @var) → EXECUTE format(\'...\', v_var). sqlglot does not perform this structural transformation.';

  PostProcess(sql: string, _originalSQL: string, context: ConversionContext): string {
    let result = sql;

    // Early pattern simplification: T-SQL "drop default constraint + add default" block
    // uses sys.default_constraints which doesn't exist on PG. Replace the entire block
    // with a direct ALTER COLUMN SET DEFAULT (PG doesn't use named default constraints).
    const simplified = this.simplifyDefaultConstraintBlock(result);
    if (simplified) return simplified + '\n';

    // Rewrite the T-SQL "look up a system-named CHECK constraint by table (+ column),
    // then DROP it" catalog query. sys.check_constraints / sys.columns / OBJECT_ID /
    // COL_NAME have no PG equivalent; map the lookup onto pg_constraint + pg_attribute.
    // Runs on the raw T-SQL (before identifier quoting) so it can parse the bracketed
    // OBJECT_ID('[schema].[Table]') argument directly. The surrounding
    // `IF @x IS NOT NULL ... EXEC('... DROP CONSTRAINT ' + @x)` block is handled by the
    // generic transforms below (convertSelectInto / convertVariableRefs / convertDynamicExec).
    result = this.convertCheckConstraintLookup(result);

    // Strip SET NOCOUNT ON (may still be present if it wasn't the first line)
    result = result.replace(/^\s*SET\s+NOCOUNT\s+ON\s*;?\s*\n?/gim, '');

    // Convert bracket identifiers: [schema].[table] → schema."table"
    result = ConvertIdentifiers(result);

    // Remove N prefix from string literals
    result = RemoveNPrefix(result);

    // Convert common functions (ISNULL → COALESCE, etc.)
    result = ConvertCommonFunctions(result);

    // Table variables have no PL/pgSQL declaration form — rewrite them to temp tables
    // BEFORE convertDeclare, so they land in the block body, not the DECLARE section.
    result = this.convertTableVariables(result);

    // Extract DECLARE variables and convert types
    result = this.convertDeclare(result);

    // Convert SELECT @var = expr FROM → SELECT expr INTO var FROM
    result = this.convertSelectInto(result);

    // Convert SET @var = expr → v_var := expr (PL/pgSQL assignment)
    result = this.convertSetAssignment(result);

    // Convert @variable references to local variable names (without @)
    result = this.convertVariableRefs(result);

    // Convert RAISERROR BEFORE PascalCase quoting (prevents "RAISERROR" → "Raiserror" quoting)
    result = result.replace(
      /\bRAISERROR\s*\(\s*N?'([^']*)'\s*,\s*\d+\s*,\s*\d+\s*\)\s*;?/gi,
      "RAISE EXCEPTION '$1';"
    );

    // Convert T-SQL THROW → RAISE EXCEPTION (or gap marker for bare/unconvertible THROW)
    // BEFORE PascalCase quoting and single-statement IF conversion so `IF cond THROW ...;`
    // becomes `IF cond RAISE EXCEPTION ...;` and then `IF cond THEN RAISE EXCEPTION ...; END IF;`.
    result = this.convertThrow(result);

    // Convert PRINT → RAISE NOTICE. PL/pgSQL has no PRINT statement; left alone it
    // would be mangled into a quoted identifier ("PRINT") by the PascalCase pass below.
    result = this.convertPrint(result);

    // Convert EXEC('str' + v_var + 'str') → EXECUTE format('str %I str', v_var).
    // Must run BEFORE quotePascalCaseIdentifiers (so EXEC isn't already quoted to "EXEC").
    result = this.convertDynamicExec(result);

    // Quote PascalCase identifiers (ID, Name, etc.) outside string literals
    result = QuotePascalCaseIdentifiers(result);

    // Cast SS BIT literals (0/1) → PG FALSE/TRUE at boolean-column positions, exactly
    // as InsertRule does for standalone statements. A DECLARE/DML block reaches PG as
    // one batch, so its INSERTs never pass through InsertRule; without this they keep
    // integer literals and PG rejects them ("column is of type boolean but expression
    // is of type integer"). castBooleanInsertValues rewrites every INSERT in the block.
    result = CastBooleanInsertValues(result, context.TableColumns);
    result = FoldSchemaRegistrationLiterals(result);
    result = ConvertBooleanLiteralComparisons(result, context.TableColumns);

    // Convert IF condition BEGIN ... END → IF condition THEN ... END IF;
    result = this.convertIfBlocks(result);

    // Convert single-statement IF bodies (IF cond STMT without BEGIN/END) to IF...THEN...END IF;
    result = this.convertSingleStatementIf(result);

    // Convert UPDATE alias SET alias.col FROM table alias JOIN → PG UPDATE FROM
    result = this.convertUpdateFrom(result);

    // Convert DELETE alias FROM table alias JOIN other ON ... → PG DELETE ... USING
    result = this.convertDeleteFrom(result);

    // Convert RETURN; to RETURN; (same in PL/pgSQL)
    // (already valid syntax)

    // Convert T-SQL types in remaining positions — code only so string literals
    // like 'nvarchar', 'bit', 'uniqueidentifier' survive byte-for-byte (#5567 item 3).
    result = TransformCodeOnly(result, (code) => {
      code = code.replace(/\bUNIQUEIDENTIFIER\b/gi, 'UUID');
      code = code.replace(/\bNVARCHAR\s*\(\s*MAX\s*\)/gi, 'TEXT');
      code = code.replace(/\bNVARCHAR\s*\(\s*(\d+)\s*\)/gi, 'VARCHAR($1)');
      code = code.replace(/(?<![\w"])BIT(?![\w"])/gi, 'BOOLEAN');
      return code;
    });

    // Wrap in DO $$ block
    result = this.wrapInDoBlock(result);

    return result + '\n';
  }

  /**
   * Convert `DECLARE @var TYPE[ = <expr>][, @var2 TYPE2[ = <expr>]]` to PG DECLARE lines.
   *
   * T-SQL allows an inline initializer (`DECLARE @x UNIQUEIDENTIFIER = (SELECT ...)`),
   * and PL/pgSQL supports the same thing as a default expression (`v_x UUID := (SELECT ...)`),
   * evaluated on block entry. The initializer is split off at the first top-level `=` so
   * the type still parses; without that split the whole item fell through to the
   * "Could not parse" comment below — which dropped the declaration while
   * convertVariableRefs went on rewriting `@x` to `v_x` in the body, producing a block
   * that references an undeclared variable and fails at apply time with
   * `column "v_x" does not exist`.
   */
  private convertDeclare(sql: string): string {
    let out = '';
    let i = 0;

    while (i < sql.length) {
      // Skip -- line comments verbatim
      if (sql[i] === '-' && sql[i + 1] === '-') {
        const end = sql.indexOf('\n', i);
        const stop = end < 0 ? sql.length : end + 1;
        out += sql.slice(i, stop);
        i = stop;
        continue;
      }
      // Skip /* block comments */ verbatim
      if (sql[i] === '/' && sql[i + 1] === '*') {
        const end = sql.indexOf('*/', i + 2);
        const stop = end < 0 ? sql.length : end + 2;
        out += sql.slice(i, stop);
        i = stop;
        continue;
      }
      // Skip single-quoted strings verbatim
      if (sql[i] === "'") {
        let j = i + 1;
        while (j < sql.length) {
          if (sql[j] === "'") {
            if (sql[j + 1] === "'") { j += 2; continue; }
            j++;
            break;
          }
          j++;
        }
        out += sql.slice(i, j);
        i = j;
        continue;
      }

      // Match DECLARE at start of line (horizontal indent only — `\s*` would swallow
      // a preceding blank line and break wrapInDoBlock's DECLARE-section assembly).
      // Handles trailing `;`, omitted `;`, inline initializers, and multi-line lists (#5567 item 5).
      const atLineStart = i === 0 || sql[i - 1] === '\n';
      if (atLineStart) {
        const declHead = sql.slice(i).match(/^([ \t]*)DECLARE(?=[ \t\r\n]+@)/i);
        if (declHead) {
          const indent = declHead[1];
          const bodyStart = i + declHead[0].length;
          const { endPos, consumedSemi } = this.findDeclareStatementEnd(sql, bodyStart);
          const rawVarList = sql.slice(bodyStart, consumedSemi ? endPos - 1 : endPos);
          const cleanedVarList = this.stripCommentsOutsideStrings(rawVarList).trim();
          const vars = this.splitTopLevel(cleanedVarList, ',').map(v => v.trim()).filter(Boolean);
          const declLines: string[] = [];
          const bodyAssignments: string[] = [];
          for (const v of vars) {
            const { declLine, bodyAssignment } = this.convertDeclareItem(v, indent);
            declLines.push(declLine);
            if (bodyAssignment) bodyAssignments.push(bodyAssignment);
          }
          out += `${indent}DECLARE\n${declLines.join('\n')}`;
          if (bodyAssignments.length > 0) {
            out += `\n${bodyAssignments.join('\n')}`;
          }
          // If another statement follows on the same line after `;`, start it on a new line
          // so downstream line-anchored passes (`convertSingleStatementIf`, `wrapInDoBlock`) see it.
          if (consumedSemi && endPos < sql.length && !/^[ \t]*(?:--|\r?\n|$)/.test(sql.slice(endPos))) {
            out += '\n';
          }
          i = endPos;
          continue;
        }
      }

      out += sql[i++];
    }

    return out;
  }

  /**
   * Find the end of a T-SQL `DECLARE ...` statement starting right after `DECLARE`.
   * Terminates at a top-level `;`, or at a newline when paren depth is 0, not inside a string,
   * the line does not end with a trailing comma or `=`, and the next non-blank line does not
   * start with `@` or `=`.
   */
  private findDeclareStatementEnd(sql: string, start: number): { endPos: number; consumedSemi: boolean } {
    let depth = 0;
    let inStr = false;
    let i = start;
    let lineCode = '';

    while (i < sql.length) {
      const c = sql[i];
      if (inStr) {
        lineCode += c;
        if (c === "'") {
          if (sql[i + 1] === "'") { lineCode += sql[++i]; }
          else { inStr = false; }
        }
        i++;
        continue;
      }
      if (c === '-' && sql[i + 1] === '-') {
        const nl = sql.indexOf('\n', i);
        i = nl < 0 ? sql.length : nl;
        continue;
      }
      if (c === '/' && sql[i + 1] === '*') {
        const close = sql.indexOf('*/', i + 2);
        i = close < 0 ? sql.length : close + 2;
        continue;
      }
      if (c === "'") {
        inStr = true;
        lineCode += c;
        i++;
        continue;
      }
      if (c === '(') { depth++; lineCode += c; i++; continue; }
      if (c === ')') { depth--; lineCode += c; i++; continue; }
      if (c === ';' && depth === 0) {
        return { endPos: i + 1, consumedSemi: true };
      }
      if (c === '\n' && depth === 0) {
        const trimmedLine = lineCode.trim();
        const continues =
          trimmedLine === '' ||
          trimmedLine.endsWith(',') ||
          trimmedLine.endsWith('=') ||
          this.nextNonBlankContinuesDeclare(sql, i + 1);
        if (!continues) {
          return { endPos: i, consumedSemi: false };
        }
        lineCode = '';
        i++;
        continue;
      }
      if (c !== '\r') lineCode += c;
      i++;
    }
    return { endPos: sql.length, consumedSemi: false };
  }

  /**
   * True when the next non-blank, non-comment line after `from` begins with `@` (multi-line
   * variable list) or `=` (initializer placed on the next line).
   */
  private nextNonBlankContinuesDeclare(sql: string, from: number): boolean {
    let i = from;
    while (i < sql.length) {
      if (sql[i] === ' ' || sql[i] === '\t' || sql[i] === '\r' || sql[i] === '\n') { i++; continue; }
      if (sql[i] === '-' && sql[i + 1] === '-') {
        const nl = sql.indexOf('\n', i);
        i = nl < 0 ? sql.length : nl + 1;
        continue;
      }
      if (sql[i] === '/' && sql[i + 1] === '*') {
        const close = sql.indexOf('*/', i + 2);
        i = close < 0 ? sql.length : close + 2;
        continue;
      }
      return sql[i] === '@' || sql[i] === '=';
    }
    return false;
  }

  /** Strip `--` and `/* *\/` comments while keeping single-quoted string literals intact. */
  private stripCommentsOutsideStrings(sql: string): string {
    let out = '';
    let i = 0;
    while (i < sql.length) {
      if (sql[i] === "'") {
        let j = i + 1;
        while (j < sql.length) {
          if (sql[j] === "'") {
            if (sql[j + 1] === "'") { j += 2; continue; }
            j++;
            break;
          }
          j++;
        }
        out += sql.slice(i, j);
        i = j;
        continue;
      }
      if (sql[i] === '-' && sql[i + 1] === '-') {
        const nl = sql.indexOf('\n', i);
        i = nl < 0 ? sql.length : nl;
        continue;
      }
      if (sql[i] === '/' && sql[i + 1] === '*') {
        const close = sql.indexOf('*/', i + 2);
        i = close < 0 ? sql.length : close + 2;
        continue;
      }
      out += sql[i++];
    }
    return out;
  }

  /**
   * Convert one `@var TYPE[ = expr]` DECLARE item to its PL/pgSQL declaration line plus an
   * optional body assignment when the initializer is a parenthesized scalar subquery.
   *
   * Scalar-subquery initializers (`DECLARE @ParentID UNIQUEIDENTIFIER = (SELECT ...);`) are
   * split into `v_ParentID UUID;` in the `DECLARE` section and `v_ParentID := (SELECT ...);`
   * in the `BEGIN` body so execution order matches T-SQL (after any preceding DML or temp-table
   * setup) and the subquery passes cleanly through all downstream identifier/variable passes
   * (#5567 item 5).
   */
  private convertDeclareItem(item: string, indent: string): { declLine: string; bodyAssignment: string | null } {
    const eq = this.indexOfTopLevelEquals(item);
    const decl = eq >= 0 ? item.slice(0, eq).trim() : item;
    const init = eq >= 0 ? item.slice(eq + 1).trim() : null;

    const m = decl.match(/^@(\w+)\s+(?:AS\s+)?([\w\s(),"]+)$/i);
    // The declaration is dropped and a marker left in its place. Emitted via the shared
    // GAP_MARKER_UNPARSED (identical text) so `convertFile`'s gap scan and this emitter
    // cannot drift — a drifted marker is an uncounted gap, i.e. issue #3857 again.
    if (!m || (eq >= 0 && !init)) {
      return { declLine: `${indent}  ${GAP_MARKER_UNPARSED}: ${item}`, bodyAssignment: null };
    }

    const pgType = ResolveType(m[2].replace(/"/g, '').trim());
    if (!init) {
      return { declLine: `${indent}v_${m[1]} ${pgType};`, bodyAssignment: null };
    }

    // `SELECT TOP n` inside an initializer must become `LIMIT n`, and newlines outside strings
    // are folded onto one line so declarations and assignments stay intact in wrapInDoBlock.
    const pgInit = TransformCodeOnly(ConvertTopToLimit(init), (code) => code.replace(/\s*\n\s*/g, ' ')).trim();

    if (this.isScalarSubquery(init)) {
      return {
        declLine: `${indent}v_${m[1]} ${pgType};`,
        bodyAssignment: `${indent}v_${m[1]} := ${pgInit};`,
      };
    }

    return { declLine: `${indent}v_${m[1]} ${pgType} := ${pgInit};`, bodyAssignment: null };
  }

  /** True when `init` is a parenthesized scalar subquery such as `(SELECT ...)` or `(WITH ... SELECT ...)`. */
  private isScalarSubquery(init: string): boolean {
    const trimmed = init.trim();
    if (!trimmed.startsWith('(') || !trimmed.endsWith(')')) return false;
    const close = DeclareDmlBlockRule.findCloseParen(trimmed, 0);
    if (close !== trimmed.length - 1) return false;
    const inner = DeclareDmlBlockRule.stripBalancedOuterParens(trimmed);
    return /^(?:SELECT|WITH)\b/i.test(inner);
  }

  /**
   * Index of the first `=` at paren depth 0 and outside a string literal, or -1.
   * Used to split a DECLARE item's type from its initializer. Comparison operators
   * (`>=`, `<=`, `<>`, `!=`, `==`) are skipped so an expression that leaks into the
   * scan can't be mistaken for the assignment.
   */
  private indexOfTopLevelEquals(s: string): number {
    let depth = 0;
    let inStr = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (inStr) {
        if (c === "'") { if (s[i + 1] === "'") i++; else inStr = false; }
      } else if (c === "'") inStr = true;
      else if (c === '(') depth++;
      else if (c === ')') depth--;
      else if (c === '=' && depth === 0) {
        const prev = s[i - 1];
        const next = s[i + 1];
        if (prev === '>' || prev === '<' || prev === '!' || prev === '=' || next === '=') continue;
        return i;
      }
    }
    return -1;
  }

  /**
   * Convert `SET @var = expr;` to `v_var := expr;`.
   *
   * T-SQL's SET-assignment has no PL/pgSQL equivalent — there `SET` sets a run-time
   * configuration parameter, so `SET v_var = ...` is a syntax error. Matches only
   * `SET` immediately followed by `@`, which leaves `UPDATE ... SET col = ...` and
   * `SET NOCOUNT ON` untouched.
   */
  private convertSetAssignment(sql: string): string {
    return sql.replace(/^(\s*)SET\s+@(\w+)\s*=\s*/gim, '$1v_$2 := ');
  }

  /** Convert SELECT @var = expr FROM table → SELECT expr INTO v_var FROM table */
  private convertSelectInto(sql: string): string {
    return sql.replace(
      /\bSELECT\s+@(\w+)\s*=\s*(.+?)\s+FROM\b/gi,
      (_match, varName: string, expr: string) => {
        return `SELECT ${expr} INTO v_${varName} FROM`;
      }
    );
  }

  /**
   * Convert @variable references to v_variable, in code only — never inside a string literal or a
   * comment.
   *
   * Comment-awareness is load-bearing. This used a private segmenter that knew only string literals,
   * so an apostrophe in a header comment (`A guest's session` in V202611161547) opened a phantom string
   * that inverted every code/string segment after it: the MERGE's `@FilterID` references were treated
   * as string text, left un-renamed, and later quoted to `@"FilterID"` (`column ... does not exist`).
   */
  private convertVariableRefs(sql: string): string {
    return TransformCodeOnly(sql, (code) => code.replace(/@(\w+)/g, 'v_$1'));
  }

  /**
   * Convert T-SQL `THROW <error_number>, <message>, <state>` to PL/pgSQL
   * `RAISE EXCEPTION '%', <message>;` (code only; strings, double-quoted identifiers,
   * and comments are untouched).
   *
   * Bare rethrow (`THROW;`) and any unconvertible `THROW` shape emit
   * `NeedsHandAuthoring('THROW', ...)` so raw T-SQL `THROW` never leaks into
   * PostgreSQL output with 0 gaps (#5567 item 5).
   */
  private convertThrow(sql: string): string {
    if (!/\bTHROW\b/i.test(sql)) return sql;

    let out = '';
    let i = 0;

    while (i < sql.length) {
      // Skip -- line comments verbatim
      if (sql[i] === '-' && sql[i + 1] === '-') {
        const end = sql.indexOf('\n', i);
        const stop = end < 0 ? sql.length : end + 1;
        out += sql.slice(i, stop);
        i = stop;
        continue;
      }
      // Skip /* block comments */ verbatim
      if (sql[i] === '/' && sql[i + 1] === '*') {
        const end = sql.indexOf('*/', i + 2);
        const stop = end < 0 ? sql.length : end + 2;
        out += sql.slice(i, stop);
        i = stop;
        continue;
      }
      // Skip single-quoted strings verbatim
      if (sql[i] === "'") {
        let j = i + 1;
        while (j < sql.length) {
          if (sql[j] === "'") {
            if (sql[j + 1] === "'") { j += 2; continue; }
            j++;
            break;
          }
          j++;
        }
        out += sql.slice(i, j);
        i = j;
        continue;
      }
      // Skip double-quoted identifiers verbatim
      if (sql[i] === '"') {
        let j = i + 1;
        while (j < sql.length) {
          if (sql[j] === '"') {
            if (sql[j + 1] === '"') { j += 2; continue; }
            j++;
            break;
          }
          j++;
        }
        out += sql.slice(i, j);
        i = j;
        continue;
      }

      // Match keyword THROW at a statement position (not part of an identifier, column ref, or function call)
      if (this.isThrowStatementAt(sql, i)) {
        const argStart = i + 5;
        const { endPos, consumedSemi } = this.findThrowStatementEnd(sql, argStart);
        const rawStmt = sql.slice(i, endPos).trimEnd();
        const rawArgs = sql.slice(argStart, consumedSemi ? endPos - 1 : endPos);
        const cleanedArgs = this.stripCommentsOutsideStrings(rawArgs).trim();

        const converted = this.convertThrowStatement(cleanedArgs);
        if (converted) {
          out += converted;
        } else {
          const reason = cleanedArgs === ''
            ? 'bare THROW (rethrow) has no direct PL/pgSQL equivalent outside an EXCEPTION handler'
            : 'unconvertible T-SQL THROW shape requires manual PL/pgSQL RAISE EXCEPTION authoring';
          const needsNewline = out.length > 0 && !out.endsWith('\n') && !/^[ \t]*$/.test(out.slice(out.lastIndexOf('\n') + 1));
          out += (needsNewline ? '\n' : '') + NeedsHandAuthoring('THROW', reason, rawStmt).trimEnd();
        }
        i = endPos;
        continue;
      }

      out += sql[i++];
    }

    return out;
  }

  /** True when `sql` has a standalone `THROW` statement keyword starting at index `i`. */
  private isThrowStatementAt(sql: string, i: number): boolean {
    if (!/^THROW(?![\w"])/i.test(sql.slice(i, i + 6))) return false;
    if (i > 0 && /[\w."]/.test(sql[i - 1])) return false;

    // Look back past horizontal whitespace to ensure THROW is not an operand or qualified identifier
    let p = i - 1;
    while (p >= 0 && (sql[p] === ' ' || sql[p] === '\t')) p--;
    if (p >= 0 && /[.,(=+\-*/<>]/.test(sql[p])) return false;

    // Look ahead past horizontal whitespace to ensure THROW is not a column/function call (e.g. THROW(...) or THROW = ...)
    let n = i + 5;
    while (n < sql.length && (sql[n] === ' ' || sql[n] === '\t')) n++;
    if (n < sql.length && (sql[n] === '(' || sql[n] === '=' || sql[n] === '.')) return false;

    return true;
  }

  /**
   * Find the end of a T-SQL `THROW ...` statement starting right after `THROW`.
   * Terminates at `;` (depth 0), `\n` (depth 0, unless line ends with `,`), `END`/`ELSE` (depth 0), or EOF.
   */
  private findThrowStatementEnd(sql: string, start: number): { endPos: number; consumedSemi: boolean } {
    let depth = 0;
    let inStr = false;
    let i = start;
    let lineCode = '';

    while (i < sql.length) {
      const c = sql[i];
      if (inStr) {
        lineCode += c;
        if (c === "'") {
          if (sql[i + 1] === "'") { lineCode += sql[++i]; }
          else { inStr = false; }
        }
        i++;
        continue;
      }
      if (c === '-' && sql[i + 1] === '-') {
        const nl = sql.indexOf('\n', i);
        i = nl < 0 ? sql.length : nl;
        continue;
      }
      if (c === '/' && sql[i + 1] === '*') {
        const close = sql.indexOf('*/', i + 2);
        i = close < 0 ? sql.length : close + 2;
        continue;
      }
      if (c === "'") {
        inStr = true;
        lineCode += c;
        i++;
        continue;
      }
      if (c === '(') { depth++; lineCode += c; i++; continue; }
      if (c === ')') { depth--; lineCode += c; i++; continue; }
      if (c === ';' && depth === 0) {
        return { endPos: i + 1, consumedSemi: true };
      }
      if (c === '\n' && depth === 0) {
        const trimmedLine = lineCode.trim();
        if (trimmedLine.endsWith(',')) {
          lineCode = '';
          i++;
          continue;
        }
        return { endPos: i, consumedSemi: false };
      }
      if (depth === 0) {
        const prevIsWord = i > start && /\w/.test(sql[i - 1]);
        if (!prevIsWord && /^(?:END|ELSE)\b/i.test(sql.slice(i))) {
          // Backtrack before preceding whitespace so spacing before END/ELSE is preserved
          let endPos = i;
          while (endPos > start && (sql[endPos - 1] === ' ' || sql[endPos - 1] === '\t')) endPos--;
          return { endPos, consumedSemi: false };
        }
      }
      if (c !== '\r') lineCode += c;
      i++;
    }
    return { endPos: sql.length, consumedSemi: false };
  }

  /**
   * Convert the argument list of a 3-arg `THROW <err_num>, <msg>, <state>` to
   * `RAISE EXCEPTION '%', <msg>;`, or return `null` when bare or unconvertible.
   */
  private convertThrowStatement(cleanedArgs: string): string | null {
    if (!cleanedArgs) return null;
    const args = this.splitTopLevel(cleanedArgs, ',').map(a => a.trim());
    if (args.length !== 3) return null;

    const [errNum, msg, state] = args;
    const validIntOrVar = /^(?:\d+|v_\w+)$/i;
    if (!validIntOrVar.test(errNum) || !validIntOrVar.test(state)) return null;
    if (!msg) return null;

    // Reject T-SQL-only error/formatting functions that have no direct PG equivalent in a DO block
    const codeOnly = TransformCodeOnly(msg, (code) => code);
    if (/\b(?:FORMATMESSAGE|ERROR_MESSAGE|ERROR_NUMBER|ERROR_SEVERITY|ERROR_STATE|ERROR_LINE|ERROR_PROCEDURE)\s*\(/i.test(
      this.stripSingleQuotedStrings(codeOnly)
    )) {
      return null;
    }

    const pgMsg = TransformCodeOnly(msg, (code) => code.replace(/\+/g, '||')).trim();
    if (!pgMsg) return null;
    return `RAISE EXCEPTION '%', ${pgMsg};`;
  }

  /** Replace single-quoted string contents with empty quotes so keyword checks ignore string text. */
  private stripSingleQuotedStrings(sql: string): string {
    let out = '';
    let i = 0;
    while (i < sql.length) {
      if (sql[i] === "'") {
        i++;
        while (i < sql.length) {
          if (sql[i] === "'") {
            if (sql[i + 1] === "'") { i += 2; continue; }
            i++;
            break;
          }
          i++;
        }
        out += "''";
        continue;
      }
      out += sql[i++];
    }
    return out;
  }

  /**
   * Convert T-SQL PRINT to PL/pgSQL RAISE NOTICE.
   *
   *   PRINT 'msg';                    → RAISE NOTICE '%', 'msg';
   *   PRINT 'msg: ' + v_var;          → RAISE NOTICE '%', 'msg: ' || v_var;
   *
   * The + → || rewrite is segment-aware so a literal `+` inside a quoted string
   * is left alone. Runs after variable renaming (@x → v_x) and before the
   * PascalCase-identifier quoting pass (which would otherwise emit "PRINT").
   */
  private convertPrint(sql: string): string {
    return sql.replace(/^(\s*)PRINT\s+([^;]+);/gim, (_match, indent: string, expr: string) => {
      const concatenated = TransformCodeOnly(expr.trim(), (code) => code.replace(/\+/g, '||'));
      return `${indent}RAISE NOTICE '%', ${concatenated};`;
    });
  }

  /**
   * Convert dynamic T-SQL EXEC('str' + @var + 'str') to PG EXECUTE format('str %I str', v_var).
   *
   * T-SQL uses string concatenation with `+`. PG uses `format()` with `%I` for identifiers
   * (for names like constraint names) or `%L` for literals. We default to `%I` since that's
   * the common pattern for drop-constraint-by-name.
   */
  private convertDynamicExec(sql: string): string {
    return sql.replace(
      /\bEXEC\s*\(\s*((?:'[^']*'|v_\w+|\s|\+)+)\s*\)/gi,
      (_match, expr: string) => {
        // Split expr on + operators, preserve tokens
        const parts = expr.split(/\s*\+\s*/).map(p => p.trim()).filter(Boolean);
        const fmtParts: string[] = [];
        const args: string[] = [];
        for (const part of parts) {
          if (/^'.*'$/.test(part)) {
            // String literal — strip quotes, convert bracketed identifiers, escape %
            // for format(). Bracket conversion must happen here: string-literal content
            // is (correctly) opaque to the earlier convertIdentifiers pass, but this
            // literal is dynamic SQL that PG will EXECUTE, so [s].[T] must become s."T".
            const inner = part
              .slice(1, -1)
              .replace(/\[([^\]]+)\]\.\[([^\]]+)\]/g, '$1."$2"')
              .replace(/\[([^\]]+)\]/g, '"$1"')
              .replace(/%/g, '%%');
            fmtParts.push(inner);
          } else if (/^v_\w+$/.test(part)) {
            // Variable reference — use %I (identifier quoting).
            // %I already wraps the value in double quotes, so the surrounding
            // string literals shouldn't include their own quotes around %I.
            fmtParts.push('%I');
            args.push(part);
          } else {
            // Unknown — use %s
            fmtParts.push('%s');
            args.push(part);
          }
        }
        // Strip redundant double quotes immediately before/after %I — these came
        // from T-SQL SQL-string concatenation patterns like '"... DROP CONSTRAINT "' + @name + '"'
        // where the quotes are meant to quote the identifier. %I does that job.
        let fmt = fmtParts.join('');
        // Strip redundant quoting around %I — T-SQL sources often have `"' + @var + '"`
        // or `[' + @var + ']` meaning "quote the identifier", which %I already does.
        fmt = fmt.replace(/"%I"/g, '%I');
        fmt = fmt.replace(/\[%I\]/g, '%I');
        const argList = args.length ? ', ' + args.join(', ') : '';
        return `EXECUTE format('${fmt}'${argList})`;
      }
    );
  }

  /**
   * Convert single-statement IF bodies (without BEGIN/END) to PL/pgSQL `IF ... THEN ... END IF;` form.
   * Handles same-line, next-line (indented or unindented), multi-line conditions, multi-line statements,
   * and statements with or without trailing semicolons (issue #5567 item 5).
   *
   * Only converts IF statements that don't already have THEN (to avoid double-conversion).
   */
  private convertSingleStatementIf(sql: string): string {
    // Keywords that can start the body statement of a bare `IF <cond> <stmt>` at paren depth 0.
    // `SELECT` is safe here because any subquery inside `<cond>` sits at paren depth >= 1.
    const bodyStartRe = /^(?:INSERT|UPDATE|DELETE|EXECUTE|EXEC|SELECT|RAISE|PERFORM|RETURN|CREATE|DROP|ALTER|MERGE)\b|^v_\w+\s*:=/i;
    // Statement starters that terminate a semicolon-less body on a subsequent line.
    // `INSERT ... SELECT` keeps `SELECT` as part of the INSERT statement.
    const nextStmtForInsertRe = /^(?:IF|ELSE|END|DECLARE|INSERT|UPDATE|DELETE|EXECUTE|EXEC|RAISE|PERFORM|RETURN|CREATE|DROP|ALTER|MERGE)\b|^v_\w+\s*:=/i;
    const nextStmtGeneralRe = /^(?:IF|ELSE|END|DECLARE|INSERT|UPDATE|DELETE|EXECUTE|EXEC|SELECT|RAISE|PERFORM|RETURN|CREATE|DROP|ALTER|MERGE)\b|^v_\w+\s*:=/i;

    let out = '';
    let i = 0;

    while (i < sql.length) {
      // Skip comments and single-quoted string literals verbatim
      if (sql[i] === '-' && sql[i + 1] === '-') {
        const e = sql.indexOf('\n', i);
        const stop = e < 0 ? sql.length : e + 1;
        out += sql.slice(i, stop);
        i = stop;
        continue;
      }
      if (sql[i] === '/' && sql[i + 1] === '*') {
        const e = sql.indexOf('*/', i + 2);
        const stop = e < 0 ? sql.length : e + 2;
        out += sql.slice(i, stop);
        i = stop;
        continue;
      }
      if (sql[i] === "'") {
        let j = i + 1;
        while (j < sql.length) {
          if (sql[j] === "'") {
            if (sql[j + 1] === "'") { j += 2; continue; }
            j++;
            break;
          }
          j++;
        }
        out += sql.slice(i, j);
        i = j;
        continue;
      }

      const atLineStart = i === 0 || sql[i - 1] === '\n';
      if (atLineStart) {
        const ifHead = sql.slice(i).match(/^([ \t]*)IF\s+/i);
        if (ifHead) {
          const indent = ifHead[1];
          const condStart = i + ifHead[0].length;
          const bodyStart = this.findBareIfBodyStart(sql, condStart, bodyStartRe);
          if (bodyStart !== null) {
            const cond = sql.slice(condStart, bodyStart).trim();
            const isInsertBody = /^INSERT\b/i.test(sql.slice(bodyStart));
            const nextStmtRe = isInsertBody ? nextStmtForInsertRe : nextStmtGeneralRe;
            const stmtEnd = this.findSingleStatementEnd(sql, bodyStart, nextStmtRe);
            const rawStmt = sql.slice(bodyStart, stmtEnd).trimEnd();
            const stmtWithSemi = this.ensureStatementSemicolon(rawStmt);
            const indentedStmt = stmtWithSemi
              .split('\n')
              .map((line) => `${indent}  ${line.trimStart()}`)
              .join('\n');
            out += `${indent}IF ${cond} THEN\n${indentedStmt}\n${indent}END IF;`;
            i = stmtEnd;
            continue;
          }
        }
      }

      out += sql[i++];
    }

    return out;
  }

  /**
   * Scan forward from `condStart` at paren depth 0 to locate the start of a bare `IF` body statement.
   * Returns `null` if the `IF` already has `THEN`, hits `ELSE`/`END`/`;`, or has no body statement.
   */
  private findBareIfBodyStart(sql: string, condStart: number, bodyStartRe: RegExp): number | null {
    let depth = 0;
    let inStr = false;
    let seenCondToken = false;
    let i = condStart;

    while (i < sql.length) {
      const c = sql[i];
      if (inStr) {
        if (c === "'") {
          if (sql[i + 1] === "'") i += 2;
          else { inStr = false; i++; }
        } else {
          i++;
        }
        continue;
      }
      if (c === '-' && sql[i + 1] === '-') {
        const e = sql.indexOf('\n', i);
        i = e < 0 ? sql.length : e + 1;
        continue;
      }
      if (c === '/' && sql[i + 1] === '*') {
        const e = sql.indexOf('*/', i + 2);
        i = e < 0 ? sql.length : e + 2;
        continue;
      }
      if (c === "'") { inStr = true; seenCondToken = true; i++; continue; }
      if (c === '(') { depth++; seenCondToken = true; i++; continue; }
      if (c === ')') { depth--; seenCondToken = true; i++; continue; }

      if (depth === 0) {
        if (c === ';') return null;
        if (/\s/.test(c)) { i++; continue; }
        // At a token boundary at depth 0
        const prevIsWord = i > condStart && /\w/.test(sql[i - 1]);
        if (!prevIsWord) {
          const rest = sql.slice(i);
          if (/^THEN\b/i.test(rest)) return null;
          if (/^(?:ELSE|END)\b/i.test(rest)) return null;
          if (seenCondToken && bodyStartRe.test(rest)) {
            return i;
          }
        }
        seenCondToken = true;
      }
      i++;
    }
    return null;
  }

  /**
   * Find the end of a single SQL statement starting at `start` (respecting parens, strings, and comments).
   * Stops after a top-level `;`, or before a subsequent line starting a new statement, or at EOF.
   */
  private findSingleStatementEnd(sql: string, start: number, nextStmtRe: RegExp): number {
    let depth = 0;
    let inStr = false;
    let i = start;

    while (i < sql.length) {
      const c = sql[i];
      if (inStr) {
        if (c === "'") {
          if (sql[i + 1] === "'") i += 2;
          else { inStr = false; i++; }
        } else {
          i++;
        }
        continue;
      }
      if (c === '-' && sql[i + 1] === '-') {
        const e = sql.indexOf('\n', i);
        i = e < 0 ? sql.length : e;
        continue;
      }
      if (c === '/' && sql[i + 1] === '*') {
        const e = sql.indexOf('*/', i + 2);
        i = e < 0 ? sql.length : e + 2;
        continue;
      }
      if (c === "'") { inStr = true; i++; continue; }
      if (c === '(') { depth++; i++; continue; }
      if (c === ')') { depth--; i++; continue; }
      if (c === ';' && depth === 0) {
        return i + 1;
      }
      if (c === '\n' && depth === 0) {
        // Peek past blank lines and comments to check if the next code line starts a new statement
        let k = i + 1;
        while (k < sql.length) {
          if (sql[k] === ' ' || sql[k] === '\t' || sql[k] === '\r' || sql[k] === '\n') { k++; continue; }
          if (sql[k] === '-' && sql[k + 1] === '-') {
            const e = sql.indexOf('\n', k);
            k = e < 0 ? sql.length : e + 1;
            continue;
          }
          if (sql[k] === '/' && sql[k + 1] === '*') {
            const e = sql.indexOf('*/', k + 2);
            k = e < 0 ? sql.length : e + 2;
            continue;
          }
          break;
        }
        if (k >= sql.length || nextStmtRe.test(sql.slice(k))) {
          return i;
        }
      }
      i++;
    }
    return sql.length;
  }

  /** Ensure a PL/pgSQL statement ends with `;`, placing it before any trailing `--` comment. */
  private ensureStatementSemicolon(stmt: string): string {
    const trimmed = stmt.trimEnd();
    if (trimmed.endsWith(';')) return trimmed;
    // Check if the final line ends with an inline `--` comment outside string literals
    const lastNl = trimmed.lastIndexOf('\n');
    const lastLine = lastNl >= 0 ? trimmed.slice(lastNl + 1) : trimmed;
    let inStr = false;
    let commentIdx = -1;
    for (let i = 0; i < lastLine.length; i++) {
      if (inStr) {
        if (lastLine[i] === "'") {
          if (lastLine[i + 1] === "'") i++;
          else inStr = false;
        }
      } else if (lastLine[i] === "'") {
        inStr = true;
      } else if (lastLine[i] === '-' && lastLine[i + 1] === '-') {
        commentIdx = i;
        break;
      }
    }
    if (commentIdx >= 0) {
      const beforeComment = lastLine.slice(0, commentIdx).trimEnd();
      if (beforeComment.endsWith(';')) return trimmed;
      const prefix = lastNl >= 0 ? trimmed.slice(0, lastNl + 1) : '';
      return `${prefix}${beforeComment}; ${lastLine.slice(commentIdx)}`;
    }
    return `${trimmed};`;
  }

  /** Convert IF cond BEGIN ... END to IF cond THEN ... END IF; */
  private convertIfBlocks(sql: string): string {
    // Convert IF ... BEGIN → IF ... THEN
    let result = sql.replace(/\bIF\b\s+([\s\S]*?)\bBEGIN\b/gi, (_match, cond: string) => {
      return `IF ${cond.trim()} THEN`;
    });
    // T-SQL closes the THEN branch and opens the ELSE branch with `END ELSE BEGIN`;
    // PL/pgSQL needs a bare `ELSE`. Without this the END is not followed by any of the
    // tokens the standalone-END rule below looks for, so it survives verbatim and PG
    // reports `syntax error at or near "ELSE"`. The BEGIN-less form covers a
    // single-statement ELSE branch.
    result = result.replace(/\bEND\b\s*\bELSE\b\s*\bBEGIN\b/gi, 'ELSE');
    result = result.replace(/\bEND\b\s*\bELSE\b/gi, 'ELSE');

    // Convert standalone END (that closes IF) → END IF;
    // This is tricky — need to be careful not to break nested blocks. The trailing
    // `\s*$` alternative catches an END that closes the whole block (no newline after
    // it) — common when the IF block is the last statement of the batch.
    result = result.replace(
      /\bEND\b[ \t]*;?(?=[ \t]*\r?\n\s*(?:--|UPDATE|DELETE|INSERT|IF|SELECT|RAISE|EXECUTE|RETURN|DECLARE|CREATE|DROP|ALTER|MERGE|END|v_|$)|\s*$)/gi,
      'END IF;',
    );
    return result;
  }

  /** Wrap the converted SQL in a DO $$ block */
  private wrapInDoBlock(sql: string): string {
    const lines = sql.split('\n');
    const declareLines: string[] = [];
    const bodyLines: string[] = [];
    let inDeclare = false;
    let seenBody = false;

    for (const line of lines) {
      const trimmed = line.trim();
      if (/^DECLARE$/i.test(trimmed)) {
        inDeclare = true;
        // Don't add the DECLARE keyword, it's part of the DO $mj$ structure
        continue;
      }
      if (inDeclare) {
        // A declaration is `v_name TYPE[ := default];` — the token after the name is a
        // type. `v_name := expr;` is a body assignment (from T-SQL `SET @name = expr` or
        // a scalar-subquery DECLARE initializer) and must NOT be pulled into the DECLARE
        // section, where it has no type and would be a syntax error.
        if (trimmed.match(/^v_\w+\s+(?!:=)/i) || trimmed.startsWith(GAP_MARKER_UNPARSED)) {
          declareLines.push('  ' + trimmed);
          continue;
        }
        // Preserve comments inside the leading DECLARE section before any body statement.
        if (!seenBody && trimmed.startsWith('--')) {
          declareLines.push('  ' + trimmed);
          continue;
        }
        // A blank line inside the DECLARE section is formatting, not its end.
        if (!trimmed) continue;
        // End of this DECLARE section; fall through to emit the line into the body.
        inDeclare = false;
      }
      if (trimmed) {
        seenBody = true;
        bodyLines.push('  ' + trimmed);
      }
    }

    // Use a tagged dollar-quote ($mj$) instead of the bare $$ delimiter.
    // T-SQL Metadata_Sync output regularly stores raw JS source code (React
    // component bodies, JS template literals) in NVARCHAR(MAX) variables. That
    // source frequently contains literal `$$` (e.g. `**Total Revenue:** $${X}`
    // — JS template-literal escape for a literal `$` followed by interpolation).
    // With a bare $$ DO block, PG's parser sees the inner `$$` and prematurely
    // terminates the dollar-quote, producing `syntax error at or near "{"` (or
    // similar) at whatever follows. A tagged delimiter `$mj$` is unique enough
    // that user-data collision is implausible and matches PG's documented
    // recommendation for nested-dollar-quote scenarios. The body executes
    // identically — only the parser sees the difference.
    const out: string[] = [];
    out.push('DO $mj$');
    if (declareLines.length > 0) {
      out.push('DECLARE');
      out.push(...declareLines);
    }
    out.push('BEGIN');
    out.push(...bodyLines);
    out.push('END $mj$;');
    return out.join('\n');
  }

  /**
   * Convert a T-SQL table variable to a transaction-scoped temp table:
   *
   *     DECLARE @Consumers TABLE (EntityID uniqueidentifier PRIMARY KEY);
   *  →  CREATE TEMP TABLE v_Consumers (EntityID uniqueidentifier PRIMARY KEY) ON COMMIT DROP;
   *
   * PL/pgSQL has no table-variable type, so the old output was `v_Consumers TABLE;` — not a
   * valid declaration, and the block failed to apply. ON COMMIT DROP matches the table
   * variable's lifetime (the migration's transaction). The `v_` prefix keeps it consistent
   * with convertVariableRefs, which rewrites `@Consumers` references to `v_Consumers`.
   * Column types are normalised by the generic type pass later in PostProcess.
   */
  private convertTableVariables(sql: string): string {
    const re = /^([ \t]*)DECLARE\s+@(\w+)\s+TABLE\s*\(/gim;
    let result = sql;
    let m: RegExpExecArray | null;
    // Rebuild left-to-right: each rewrite changes lengths, so re-scan from the start.
    while ((m = re.exec(result)) !== null) {
      const openParen = result.indexOf('(', m.index + m[0].length - 1);
      const closeParen = DeclareDmlBlockRule.findCloseParen(result, openParen);
      if (closeParen < 0) break;
      const cols = result.slice(openParen + 1, closeParen);
      const after = result.slice(closeParen + 1).replace(/^\s*;/, '');
      result =
        `${result.slice(0, m.index)}${m[1]}CREATE TEMP TABLE v_${m[2]} (${cols}) ON COMMIT DROP;${after}`;
      re.lastIndex = 0;
    }
    return result;
  }

  /** Index of the `)` matching the `(` at openPos, ignoring parens inside string literals. */
  private static findCloseParen(sql: string, openPos: number): number {
    let depth = 0;
    let inStr = false;
    for (let i = openPos; i < sql.length; i++) {
      const c = sql[i];
      if (inStr) {
        if (c === "'") { if (sql[i + 1] === "'") i++; else inStr = false; }
        continue;
      }
      if (c === "'") inStr = true;
      else if (c === '(') depth++;
      else if (c === ')') { depth--; if (depth === 0) return i; }
    }
    return -1;
  }

  /**
   * Convert T-SQL's delete-with-join to PG's USING form:
   *
   *     DELETE ef FROM tbl ef JOIN other c ON <cond> WHERE <pred>
   *  →  DELETE FROM tbl ef USING other c WHERE <cond> AND <pred>
   *
   * The DELETE analogue of convertUpdateFrom. PG keeps the target alias, so unlike the
   * UPDATE form there is no need to rewrite alias-qualified column references.
   * A plain `DELETE FROM x` never matches (its first word after DELETE is FROM).
   */
  private convertDeleteFrom(sql: string): string {
    return sql.replace(
      /DELETE\s+(\w+)\s+FROM\s+([\s\S]+?)(?=\s*;|\s*$)/gi,
      (_match, alias: string, fromClause: string) => {
        const m = fromClause.match(
          /^((?:\w+\.)?(?:"[^"]+"|\w+))\s+(\w+)\s+(?:INNER\s+)?JOIN\s+([\s\S]+?)\s+ON\s+([\s\S]+?)(?:\s+WHERE\s+([\s\S]+))?$/i
        );
        if (!m) return _match;
        const [, table, tableAlias, joinTable, joinCond, whereCond] = m;
        if (tableAlias.toLowerCase() !== alias.toLowerCase()) return _match;
        let out = `DELETE FROM ${table} ${tableAlias}\nUSING ${joinTable}\nWHERE ${joinCond}`;
        if (whereCond) out += `\n  AND ${whereCond}`;
        return out;
      }
    );
  }

  /**
   * Convert T-SQL UPDATE alias SET alias.col FROM table alias JOIN ...
   * to PG UPDATE table SET "col" = ... FROM joinedTable WHERE ...
   */
  private convertUpdateFrom(sql: string): string {
    return sql.replace(
      /UPDATE\s+(\w+)\s+SET\s+([\s\S]+?)\s+FROM\s+([\s\S]+?)(?=\s*;|\s*$)/gi,
      (_match, alias: string, setCols: string, fromClause: string) => {
        // Find the table name for this alias in the FROM clause
        const tablePattern = new RegExp(
          `((?:\\w+\\.)?(?:"[^"]+"|\\.\\w+))\\s+${alias}\\b`, 'i'
        );
        const tableMatch = fromClause.match(tablePattern);
        if (!tableMatch) return _match;
        const fullTable = tableMatch[1];

        // Remove alias prefix from SET columns
        const cleanedSet = setCols.replace(
          new RegExp(`${alias}\\.("?\\w+"?)`, 'gi'),
          (_m: string, col: string) => col.startsWith('"') ? col : `"${col}"`
        );

        // Remove target table+alias from FROM
        let remaining = fromClause.replace(tablePattern, '').trim();
        remaining = remaining.replace(/^\s*,\s*/, '').replace(/^\s*INNER\s+/i, '');

        // Convert JOIN...ON to FROM...WHERE
        const joinMatch = remaining.match(
          /^JOIN\s+([\s\S]+?)\s+ON\s+([\s\S]+?)(?:\s+WHERE\s+([\s\S]+))?$/i
        );
        if (joinMatch) {
          const joinTable = joinMatch[1];
          let joinCond = joinMatch[2];
          const whereCond = joinMatch[3];
          const aliasRe = new RegExp(`\\b${alias}\\.`, 'gi');
          joinCond = joinCond.replace(aliasRe, `${fullTable}.`);
          let where = `WHERE ${joinCond}`;
          if (whereCond) {
            where += `\n  AND ${whereCond.replace(aliasRe, `${fullTable}.`)}`;
          }
          return `UPDATE ${fullTable} SET ${cleanedSet}\nFROM ${joinTable}\n${where}`;
        }
        return _match;
      }
    );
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

  /**
   * Detects the T-SQL "lookup default constraint in sys.default_constraints, drop it,
   * then ADD DEFAULT val FOR col" pattern and replaces the entire block with PG's
   * direct `ALTER TABLE ... ALTER COLUMN ... SET DEFAULT val`.
   *
   * PG doesn't use named default constraints — SET DEFAULT replaces any existing default.
   * Returns null if the pattern isn't detected (caller should continue with generic transforms).
   */
  private simplifyDefaultConstraintBlock(sql: string): string | null {
    // Must reference sys.default_constraints somewhere
    if (!/sys\.default_constraints/i.test(sql)) return null;

    // Extract all ADD [CONSTRAINT <name>] DEFAULT <expr> FOR <col> lines
    const defaultMatches = [...sql.matchAll(
      /ALTER\s+TABLE\s+(\S+)\s+ADD\s+(?:CONSTRAINT\s+(?:\[[^\]]+\]|"[^"]+"|\w+)\s+)?DEFAULT\s+(.+?)\s+FOR\s+(?:\[([^\]]+)\]|"([^"]+)"|(\w+))\s*;?/gi
    )];
    if (defaultMatches.length === 0) return null;

    // Convert bracket/schema identifiers in the table reference
    const lines: string[] = [];
    for (const m of defaultMatches) {
      let table = ConvertIdentifiers(m[1]);
      // Quote unquoted PascalCase table name after schema qualifier (e.g. __mj.Foo → __mj."Foo")
      table = table.replace(/^((?:\$\{[\w:.-]+\}|\w+)\.)([A-Z]\w*)$/, '$1"$2"');

      let value = RemoveNPrefix(m[2].trim());
      value = ConvertCommonFunctions(value);
      value = DeclareDmlBlockRule.stripBalancedOuterParens(value);

      const col = m[3] ?? m[4] ?? m[5];
      const quotedCol = col.startsWith('"') ? col : `"${col}"`;
      lines.push(`ALTER TABLE ${table} ALTER COLUMN ${quotedCol} SET DEFAULT ${value};`);
    }

    // Preserve any standalone DML (UPDATE/INSERT) that follows the default changes
    const dmlMatch = sql.match(/\b(UPDATE|INSERT)\b[\s\S]*$/im);
    if (dmlMatch) {
      let dml = ConvertIdentifiers(dmlMatch[0]);
      dml = RemoveNPrefix(dml);
      dml = ConvertCommonFunctions(dml);
      dml = QuotePascalCaseIdentifiers(dml);
      dml = FoldSchemaRegistrationLiterals(dml);
      lines.push('');
      lines.push(dml.trim());
    }

    return lines.join('\n');
  }

  /** Strip balanced outer wrapping parentheses, e.g. `((NOW()))` → `NOW()`, without breaking `(1) + (2)`. */
  private static stripBalancedOuterParens(expr: string): string {
    let s = expr.trim();
    while (s.startsWith('(') && s.endsWith(')')) {
      const close = DeclareDmlBlockRule.findCloseParen(s, 0);
      if (close !== s.length - 1) break;
      s = s.slice(1, -1).trim();
    }
    return s;
  }

  /**
   * Rewrite T-SQL dynamic CHECK-constraint lookup queries to PostgreSQL.
   *
   * SQL Server discovers a system-generated CHECK constraint's name via
   * sys.check_constraints (+ optionally sys.columns) keyed on OBJECT_ID / column / name,
   * so it can DROP it before re-adding a widened constraint. Multiple lookups in one block
   * are all converted (global match), `to_regclass(...)` is used so absent tables do not
   * error, and constraint name comparisons use `LOWER(con.conname) = LOWER(...)` so
   * baseline lowercase constraints (`ck_*`) match mixed-case lookups (issue #6252 item 4).
   */
  private convertCheckConstraintLookup(sql: string): string {
    if (!/sys\.check_constraints/i.test(sql)) return sql;

    // Match every `SELECT @var = [alias.]name ... FROM sys.check_constraints ... [;]` in the block.
    // Semicolon is optional: if omitted, stop right before the next statement-starting line or EOF.
    const stmtRe = /SELECT\s+(?:TOP\s+\d+\s+)?(@\w+)\s*=\s*[\w.]*\bname\b[\s\S]*?FROM\s+sys\.check_constraints\b[\s\S]*?(?:;|(?=\r?\n[ \t]*(?:IF|DECLARE|SET|SELECT|EXEC(?:UTE)?|ALTER|UPDATE|DELETE|INSERT|PRINT|END|BEGIN|RETURN)\b)|$)/gi;
    const reservedAliases = new Set(['WHERE', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'OUTER', 'CROSS', 'ON', 'AND', 'OR', 'ORDER', 'GROUP']);

    return sql.replace(stmtRe, (stmt: string, varName: string) => {
      // Target table from OBJECT_ID(N'<tableref>')
      const objIdM = stmt.match(/OBJECT_ID\s*\(\s*N?'([^']+)'\s*\)/i);
      const regclass = objIdM ? this.tableRefToRegclassLiteral(objIdM[1]) : null;

      // Optional aliases on sys.check_constraints and sys.columns
      const ccAliasM = stmt.match(/FROM\s+sys\.check_constraints(?:\s+(?:AS\s+)?(\w+))?/i);
      const ccAlias = ccAliasM?.[1] && !reservedAliases.has(ccAliasM[1].toUpperCase()) ? ccAliasM[1] : null;

      const joinAliasM = stmt.match(/JOIN\s+sys\.columns\s+(?:AS\s+)?(\w+)\b/i);
      const colAlias = joinAliasM?.[1] && !reservedAliases.has(joinAliasM[1].toUpperCase()) ? joinAliasM[1] : null;

      // Target column: Form A uses COL_NAME(...) = N'<col>'; Form B compares the
      // sys.columns alias's `name` to N'<col>'.
      let col: string | null = null;
      const colNameM = stmt.match(/COL_NAME\s*\([^)]*\)\s*=\s*N?'([^']+)'/i);
      if (colNameM) {
        col = colNameM[1];
      } else if (colAlias) {
        const cM =
          stmt.match(new RegExp(`\\b${colAlias}\\.name\\s*=\\s*N?'([^']+)'`, 'i')) ||
          stmt.match(new RegExp(`N?'([^']+)'\\s*=\\s*\\b${colAlias}\\.name`, 'i'));
        if (cM) col = cM[1];
      }

      // Optional constraint name filter in WHERE (either `cc.name = N'...'`, bare `name = N'...'`,
      // or `LIKE N'...'`). Case-insensitive via LOWER() to match folded baseline names (#6252 item 4).
      const whereIdx = stmt.search(/\bWHERE\b/i);
      const wherePart = whereIdx >= 0 ? stmt.slice(whereIdx) : '';
      let nameFilter: { op: '=' | 'LIKE'; value: string } | null = null;
      if (ccAlias) {
        const eqM =
          wherePart.match(new RegExp(`\\b${ccAlias}\\.name\\s*=\\s*N?'([^']+)'`, 'i')) ||
          wherePart.match(new RegExp(`N?'([^']+)'\\s*=\\s*\\b${ccAlias}\\.name`, 'i'));
        const likeM = wherePart.match(new RegExp(`\\b${ccAlias}\\.name\\s+LIKE\\s+N?'([^']+)'`, 'i'));
        if (eqM) nameFilter = { op: '=', value: eqM[1] };
        else if (likeM) nameFilter = { op: 'LIKE', value: likeM[1] };
      }
      if (!nameFilter) {
        const eqM =
          wherePart.match(/(?<![.\w])name\s*=\s*N?'([^']+)'/i) ||
          wherePart.match(/N?'([^']+)'\s*=\s*(?<![.\w])name\b/i);
        const likeM = wherePart.match(/(?<![.\w])name\s+LIKE\s+N?'([^']+)'/i);
        if (eqM) nameFilter = { op: '=', value: eqM[1] };
        else if (likeM) nameFilter = { op: 'LIKE', value: likeM[1] };
      }

      // Must have at least a table or constraint name filter to rewrite safely
      if (!regclass && !nameFilter) return stmt;

      const lines = [`SELECT ${varName} = con.conname`, `FROM pg_constraint con`];
      if (col) {
        // lowercase `any` so the later PascalCase-identifier quoting pass doesn't turn
        // `= ANY(...)` into a `"ANY"(...)` function call (which has no such function in PG).
        lines.push(`JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = any(con.conkey)`);
      }

      const conditions: string[] = [];
      if (regclass) conditions.push(`con.conrelid = to_regclass(${regclass})`);
      if (col) conditions.push(`a.attname = '${col.replace(/'/g, "''")}'`);
      if (nameFilter) {
        const escaped = nameFilter.value.replace(/'/g, "''");
        conditions.push(`LOWER(con.conname) ${nameFilter.op} LOWER('${escaped}')`);
      }
      conditions.push(`con.contype = 'c'`);

      lines.push(`WHERE ${conditions[0]}`);
      for (let idx = 1; idx < conditions.length; idx++) {
        const suffix = idx === conditions.length - 1 ? ';' : '';
        lines.push(`  AND ${conditions[idx]}${suffix}`);
      }
      if (conditions.length === 1) {
        lines[lines.length - 1] += ';';
      }
      return lines.join('\n');
    });
  }

  /**
   * Convert an OBJECT_ID table argument (`[schema].[Table]`, `schema.Table`, or bare
   * `Table`) to a PG regclass string literal: `'schema."Table"'`. The table is double-
   * quoted to preserve PascalCase; the schema is left as-is (already lowercase `__mj`).
   */
  private tableRefToRegclassLiteral(ref: string): string {
    const cleaned = ref.replace(/[[\]]/g, '').trim();
    const parts = cleaned.split('.').map(p => p.trim()).filter(Boolean);
    const schema = parts.length >= 2 ? parts[0] : '__mj';
    const table = parts.length >= 2 ? parts[1] : parts[0];
    return `'${schema}."${table}"'`;
  }
}
