import type { IConversionRule, ConversionContext, StatementType } from './types.js';
import { ConvertIdentifiers, RemoveCollate, ConvertCommonFunctions, TransformCodeOnly, RemoveNPrefix, ConvertBooleanLiteralComparisons, CollectBooleanColumnNames, QuoteConstraintNames, MakeDropDefaultConstraintIdempotent, AddNullsNotDistinct } from './ExpressionHelpers.js';
import { ResolveType } from './TypeResolver.js';
import { BuildDependentRebuildBlock, ParseSchemaQualifiedName } from './DependentObjectRebuild.js';
import { QuoteSchemaQualifiedPascalCaseNames } from './PostProcessor.js';

export class AlterTableRule implements IConversionRule {
  Name = 'AlterTableRule';
  SourceDialect = 'tsql';
  TargetDialect = 'postgres';
  AppliesTo: StatementType[] = ['FK_CONSTRAINT', 'PK_CONSTRAINT', 'CHECK_CONSTRAINT', 'UNIQUE_CONSTRAINT', 'ENABLE_CONSTRAINT', 'ALTER_TABLE'];
  Priority = 60;
  BypassSqlglot = true;
  BypassJustification = 'sqlglot does not handle T-SQL ALTER TABLE patterns: multi-column ADD with inline CONSTRAINT clauses, ADD CONSTRAINT name DEFAULT val FOR col syntax (T-SQL named defaults), inline FOREIGN KEY in ADD COLUMN, ALTER COLUMN type NOT NULL (must become SET NOT NULL in PG), or DEFERRABLE INITIALLY DEFERRED FK behavior we add. Custom rule produces idiomatic PG output and applies PG case-sensitive identifier quoting.';

  PostProcess(sql: string, _originalSQL: string, context: ConversionContext): string {
    let result = ConvertIdentifiers(sql);
    result = RemoveCollate(result);

    // Convert SQL Server types to PG types (code only, #5567)
    result = this.convertTypes(result);

    // Remove SQL Server storage/ordering keywords and WITH [NO]CHECK prefix (code only, #5567).
    // T-SQL's WITH CHECK / WITH NOCHECK prefix on ADD CONSTRAINT says whether to validate
    // existing rows; PG expresses that as NOT VALID on the constraint itself (added below for
    // CHECK constraints), so the prefix is dropped. Anchored on the following ADD so the
    // `WITH CHECK CHECK CONSTRAINT` enable form handled just below is left intact.
    result = TransformCodeOnly(result, (code) => {
      code = code.replace(/\bCLUSTERED\b/gi, '');
      code = code.replace(/\bNONCLUSTERED\b/gi, '');
      // Remove ASC/DESC inside constraint column lists
      code = code.replace(/(\([^)]*)\b(ASC|DESC)\b/gi, '$1');
      // Remove ON [PRIMARY] filegroup
      code = code.replace(/\bON\s+\[?PRIMARY\]?/gi, '');
      code = code.replace(/\bON\s+"PRIMARY"/g, '');
      code = code.replace(/\bWITH\s+(?:NO)?CHECK\s+(?=ADD\b)/gi, '');
      return code;
    });

    // ENABLE_CONSTRAINT: WITH CHECK CHECK CONSTRAINT → skip or just comment
    if (/WITH\s+CHECK\s+CHECK\s+CONSTRAINT/i.test(result)) {
      // PG constraints are always enforced, so this is a no-op
      return `-- Constraint enable (no-op in PostgreSQL)\n-- ${result.slice(0, 200)}\n`;
    }

    // Convert ALTER COLUMN <col> <type> [NOT NULL | NULL] →
    // ALTER COLUMN "<col>" TYPE <pgtype>, ALTER COLUMN "<col>" SET/DROP NOT NULL (#5539, #3345)
    result = this.convertAlterColumn(result);

    // Convert DEFAULT (val) FOR col → ALTER COLUMN col SET DEFAULT val
    result = this.convertDefaultFor(result);

    // Convert default functions (GETUTCDATE/NEWID/USER_NAME/...) — runs AFTER
    // convertDefaultFor so it also covers the `SET DEFAULT <fn>()` forms that
    // step produces, not just inline ADD COLUMN defaults.
    result = this.convertDefaults(result);

    // SS BIT literals → PG boolean for known boolean columns. Runs AFTER the
    // SET DEFAULT form is produced above. Handles both `"col" = 0/1` (CHECK
    // constraints) and `ALTER COLUMN "col" SET DEFAULT 0/1` — neither is caught
    // by the type-adjacent rules in convertDefaults (no BOOLEAN keyword present).
    result = ConvertBooleanLiteralComparisons(result, context.TableColumns);
    result = this.convertBooleanColumnDefaults(result, context.TableColumns);

    // Convert multi-column ADD to PG ADD COLUMN syntax (must run BEFORE removeInlineForeignKey
    // so synthesized ADD COLUMN entries on trailing columns are also subject to FK removal —
    // SQL Server allows trailing columns in a multi-column ALTER TABLE to omit the leading ADD).
    result = this.convertMultiColumnAdd(result);

    // Remove inline FOREIGN KEY keyword in column-level FK constraints (keep just REFERENCES).
    result = this.removeInlineForeignKey(result);

    // Make FK constraints DEFERRABLE INITIALLY DEFERRED
    if (/FOREIGN\s+KEY/i.test(result)) {
      // Remove WITH NOCHECK (PG doesn't support it)
      result = TransformCodeOnly(result, (code) => code.replace(/\bWITH\s+NOCHECK\b/gi, ''));
      // Attach DEFERRABLE INITIALLY DEFERRED to each FK clause's REFERENCES target.
      // It must NOT go at the end of the whole statement: a multi-clause
      // ALTER TABLE ... ADD (cols, FK, CHECK, ...) ends on a CHECK constraint, and
      // PG rejects DEFERRABLE on CHECK constraints.
      result = this.makeForeignKeysDeferrable(result);
    }

    // CHECK constraints: add NOT VALID to skip validation of existing rows.
    // SQL Server's case-insensitive collation and CHAR padding can produce data
    // that violates PG's case-sensitive CHECK constraints.
    //
    // Apply NOT VALID inline at the end of each ADD CONSTRAINT ... CHECK (...)
    // pattern, not at the end of the whole batch. Multi-statement batches that
    // happen to contain a CHECK shouldn't get NOT VALID appended to the LAST
    // statement, which may be a different ALTER TABLE entirely.
    //
    // Paren-balanced matching needed because CHECK expressions often contain
    // nested parens like `CHECK (col IN ('A', 'B'))` — a regex with `[^)]` would
    // close at the inner `)` and inject NOT VALID inside the IN list.
    if (!/FOREIGN\s+KEY/i.test(result)) {
      result = this.addNotValidToCheckConstraints(result);
    }

    // Remove N prefix from strings
    result = RemoveNPrefix(result);

    // Quote mixed-case constraint names so they survive folding. Shared with CreateTableRule
    // so the two sites cannot drift apart again — see QuoteConstraintNames.
    result = QuoteConstraintNames(result);

    // PostgreSQL defines column defaults inline rather than as named DF_* constraints, so
    // unconditional `DROP CONSTRAINT "DF_..."` must become `DROP CONSTRAINT IF EXISTS "DF_..."`.
    result = MakeDropDefaultConstraintIdempotent(result);

    // Dual-case DROP CONSTRAINT for mixed-case constraint names so baseline-era lowercase
    // PostgreSQL constraints are removed cleanly too (#6252 item 4).
    result = this.expandDualCaseDropConstraint(result);

    // Quote PascalCase column names inside FK/PK/UNIQUE column lists and REFERENCES(col)
    result = this.quoteConstraintColumns(result);

    // Convert common functions (LEN→LENGTH, etc.) before quoting PascalCase identifiers
    if (/\bCHECK\b/i.test(result)) {
      result = ConvertCommonFunctions(result);
    }

    // Quote PascalCase column names inside CHECK constraint bodies (preserve string literals)
    result = this.quoteCheckColumns(result);

    // A SQL Server UNIQUE constraint treats NULLs as equal; keep that on PostgreSQL (#5194).
    result = AddNullsNotDistinct(result);

    // Wrap ALTER COLUMN ... TYPE and DROP COLUMN statements in a DO $do$ block that captures
    // dependent views (transitively), dependent functions, and their grants before CASCADE drop
    // and restores them after the ALTER succeeds (#5539, #3345).
    result = this.wrapDependentViewRebuildBlocks(result, context.Schema);

    result = result.trimEnd();
    if (!result.endsWith(';')) result += ';';
    return result + '\n';
  }

  /** Quote PascalCase column names inside FOREIGN KEY(...), PRIMARY KEY(...),
   *  UNIQUE(...), and REFERENCES table(col) parenthesized column lists */
  private quoteConstraintColumns(sql: string): string {
    // FK/PK/UNIQUE column lists
    sql = sql.replace(
      /((?:PRIMARY\s+KEY|UNIQUE|FOREIGN\s+KEY)\s*\()([^)]+)(\))/gi,
      (_match, prefix: string, cols: string, suffix: string) => {
        const quotedCols = cols.split(',').map(c => {
          const t = c.trim();
          if (t.startsWith('"') || !t) return c;
          if (/[A-Z]/.test(t) && /^[A-Za-z_]\w*$/.test(t)) return c.replace(t, `"${t}"`);
          return c;
        }).join(',');
        return `${prefix}${quotedCols}${suffix}`;
      }
    );

    // REFERENCES table(Column)
    sql = sql.replace(
      /(REFERENCES\s+(?:\w+\.)?(?:"[^"]+"|\w+)\s*\()([A-Za-z_]\w*)(\))/gi,
      (_match, prefix: string, colName: string, suffix: string) => {
        if (/[A-Z]/.test(colName)) return `${prefix}"${colName}"${suffix}`;
        return _match;
      }
    );

    return sql;
  }

  /** Keywords that should NOT be quoted inside CHECK constraint bodies */
  private static readonly CHECK_KEYWORDS = new Set([
    'IN', 'IS', 'NULL', 'NOT', 'OR', 'AND', 'LIKE', 'BETWEEN',
    'TRUE', 'FALSE', 'CHECK', 'CONSTRAINT', 'SIMILAR', 'TO',
    'VALID', 'LENGTH', 'COALESCE', 'CAST', 'TRIM', 'UPPER', 'LOWER',
    'REPLACE', 'SUBSTRING', 'POSITION', 'ABS', 'ROUND', 'FLOOR', 'CEILING',
    'NOW', 'EXTRACT', 'DATE', 'TIME', 'TIMESTAMP', 'INTERVAL',
    // A CASE expression inside a CHECK body — the shape MJ uses for mutual-exclusion
    // constraints — emitted `"CASE" "WHEN" … "END"` and the migration failed to apply.
    // This set is a denylist (issue #3604): a keyword absent from it is silently quoted
    // as an identifier. Deriving the gap against the shipped migrations rather than by
    // inspection (2,084 CHECK bodies across 67 files) returned exactly these five.
    'CASE', 'WHEN', 'THEN', 'ELSE', 'END',
  ]);

  /** Quote PascalCase column names inside CHECK(...) bodies, preserving string literals
   *  and already-quoted identifiers.
   *  Body extraction is paren-balanced — stops at the matching `)` of CHECK so it
   *  doesn't consume subsequent statements. */
  private quoteCheckColumns(sql: string): string {
    const result: string[] = [];
    let i = 0;
    while (i < sql.length) {
      const match = sql.slice(i).match(/CHECK\s*\(/i);
      if (!match || match.index === undefined) {
        result.push(sql.slice(i));
        break;
      }
      const matchStart = i + match.index;
      const openParen = matchStart + match[0].length - 1; // position of `(`

      // Find the matching `)` at depth 0
      let depth = 1;
      let inString = false;
      let closeParen = -1;
      for (let j = openParen + 1; j < sql.length; j++) {
        const ch = sql[j];
        if (inString) {
          if (ch === "'" && sql[j + 1] === "'") { j++; continue; }
          if (ch === "'") inString = false;
          continue;
        }
        if (ch === "'") { inString = true; continue; }
        if (ch === '(') depth++;
        else if (ch === ')') { depth--; if (depth === 0) { closeParen = j; break; } }
      }
      if (closeParen === -1) { result.push(sql.slice(i)); break; }

      // Check for trailing NOT VALID
      let tail = '';
      const afterClose = sql.slice(closeParen + 1);
      const notValidMatch = afterClose.match(/^(\s*NOT\s+VALID)/i);
      if (notValidMatch) tail = notValidMatch[1];

      const prefix = sql.slice(matchStart, openParen + 1);
      const body = sql.slice(openParen + 1, closeParen);
      const quotedBody = TransformCodeOnly(body, (code) =>
        code.replace(
          /(?<!['"])\b([A-Z][a-zA-Z_]\w*)\b(?!['"])/g,
          (m: string, name: string) => {
            if (AlterTableRule.CHECK_KEYWORDS.has(name.toUpperCase())) return m;
            return `"${name}"`;
          }
        )
      );

      result.push(sql.slice(i, matchStart));
      result.push(`${prefix}${quotedBody})${tail}`);
      i = closeParen + 1 + tail.length;
    }
    return result.join('');
  }

  /** Convert SQL Server types to PostgreSQL equivalents (code only, #5567) */
  private convertTypes(sql: string): string {
    return TransformCodeOnly(sql, (code) => {
      code = code.replace(/(?<![\w.])"?NVARCHAR"?\s*\(\s*MAX\s*\)/gi, 'TEXT');
      code = code.replace(/(?<![\w.])"?NVARCHAR"?\s*\(\s*(\d+)\s*\)/gi, 'VARCHAR($1)');
      code = code.replace(/(?<![\w.])"?VARCHAR"?\s*\(\s*MAX\s*\)/gi, 'TEXT');
      code = code.replace(/(?<![\w.])"?VARBINARY"?\s*\(\s*MAX\s*\)/gi, 'BYTEA');
      code = code.replace(/(?<![\w"])UNIQUEIDENTIFIER(?![\w"])/gi, 'UUID');
      code = code.replace(/(?<![\w"])BIT(?![\w"])/gi, 'BOOLEAN');
      code = code.replace(/"BIT"/gi, 'BOOLEAN'); // Also handle bracket-quoted [BIT] → "BIT" from convertIdentifiers
      // Clamp precision > 6 to 6; keep DATETIME2 table columns as TIMESTAMPTZ per MJ_OVERRIDES (#5539)
      code = code.replace(/(?<![\w.])"?DATETIMEOFFSET"?\s*\(\s*(\d+)\s*\)/gi, (_m, n: string) =>
        `TIMESTAMPTZ(${Math.min(parseInt(n, 10), 6)})`
      );
      code = code.replace(/(?<![\w"])DATETIMEOFFSET(?![\w"])/gi, 'TIMESTAMPTZ');
      code = code.replace(/(?<![\w.])"?DATETIME2"?\s*\(\s*(\d+)\s*\)/gi, (_m, n: string) =>
        `TIMESTAMPTZ(${Math.min(parseInt(n, 10), 6)})`
      );
      code = code.replace(/(?<![\w"])DATETIME2?(?![\w"])/gi, 'TIMESTAMPTZ');
      code = code.replace(/(?<![\w"])SMALLDATETIME(?![\w"])/gi, 'TIMESTAMPTZ');
      code = code.replace(/(?<![\w"])(TIMESTAMP(?:TZ)?|TIME)\s*\(\s*(\d+)\s*\)/gi, (_m, ty: string, n: string) =>
        `${ty.toUpperCase()}(${Math.min(parseInt(n, 10), 6)})`
      );
      code = code.replace(/(?<![\w"])TINYINT(?![\w"])/gi, 'SMALLINT');
      code = code.replace(/(?<![\w"])IMAGE(?![\w"])/gi, 'BYTEA');
      code = code.replace(/(?<![\w"])MONEY(?![\w"])/gi, 'NUMERIC(19,4)');
      return code;
    });
  }

  /** Convert SQL Server default functions and boolean literals to PostgreSQL equivalents (code only, #5567) */
  private convertDefaults(sql: string): string {
    return TransformCodeOnly(sql, (code) => {
      code = code.replace(/\bGETUTCDATE\s*\(\s*\)/gi, 'NOW()');
      code = code.replace(/\bGETDATE\s*\(\s*\)/gi, 'NOW()');
      code = code.replace(/\bSYSDATETIMEOFFSET\s*\(\s*\)/gi, 'NOW()');
      code = code.replace(/\bSYSUTCDATETIME\s*\(\s*\)/gi, 'NOW()');
      code = code.replace(/\bNEWSEQUENTIALID\s*\(\s*\)/gi, 'gen_random_uuid()');
      code = code.replace(/\bNEWID\s*\(\s*\)/gi, 'gen_random_uuid()');
      // SQL Server auth/user functions used as column defaults → PG current_user.
      // (No-arg form only; PG has no user_name(id) equivalent.)
      code = code.replace(/\bSUSER_SNAME\s*\(\s*\)/gi, 'current_user');
      code = code.replace(/\bSUSER_NAME\s*\(\s*\)/gi, 'current_user');
      code = code.replace(/\bUSER_NAME\s*\(\s*\)/gi, 'current_user');
      // After BIT → BOOLEAN type conversion, DEFAULT 0/1 must become DEFAULT FALSE/TRUE.
      // PG's BOOLEAN type does not accept integer literals as defaults. The DEFAULT may
      // be separated from BOOLEAN by a NULL / NOT NULL clause and/or a named
      // `CONSTRAINT <name>` clause, possibly spanning newlines (CodeGen and hand-written
      // migrations emit inline named defaults on their own line, e.g.
      // `AllowMemoryWrite BIT NOT NULL\n  CONSTRAINT DF_... DEFAULT 1`). Bound the gap to
      // exactly those clauses (and optional wrapping parens on the value) so the match
      // can never cross a comma into a different (e.g. integer) column's DEFAULT.
      code = code.replace(
        /\bBOOLEAN\b(\s+(?:(?:NOT\s+)?NULL\s+)?(?:CONSTRAINT\s+"?\w+"?\s+)?DEFAULT\s+\(*\s*)([01])(\s*\)*)/gi,
        (_m, pre: string, val: string, post: string) => `BOOLEAN${pre}${val === '1' ? 'TRUE' : 'FALSE'}${post}`,
      );
      return code;
    });
  }

  /**
   * Convert `ALTER COLUMN "col" SET DEFAULT 0/1` to a PG boolean literal when
   * `col` is a known BOOLEAN column. This form carries no type keyword (the
   * column type lives in the CREATE TABLE, captured in context.TableColumns), so
   * the BOOLEAN-adjacent rules in convertDefaults can't catch it. PG rejects an
   * integer default on a boolean column at ALTER time.
   */
  private convertBooleanColumnDefaults(sql: string, tableColumns: Map<string, Map<string, string>>): string {
    const boolCols = CollectBooleanColumnNames(tableColumns);
    if (boolCols.size === 0) return sql;
    return sql.replace(
      /ALTER\s+COLUMN\s+"(\w+)"\s+SET\s+DEFAULT\s+\(*\s*([01])\s*\)*/gi,
      (match, col: string, val: string) =>
        boolCols.has(col.toLowerCase())
          ? `ALTER COLUMN "${col}" SET DEFAULT ${val === '1' ? 'TRUE' : 'FALSE'}`
          : match,
    );
  }

  /**
   * Convert T-SQL `ALTER COLUMN <col> <type> [NOT NULL | NULL]` into PostgreSQL's
   * two-clause form emitting BOTH type and nullability (#5539, #3345):
   *   `ALTER COLUMN "<col>" TYPE <pgtype>, ALTER COLUMN "<col>" SET NOT NULL`
   *   `ALTER COLUMN "<col>" TYPE <pgtype>, ALTER COLUMN "<col>" DROP NOT NULL`
   *
   * Supports multi-word PostgreSQL types (`DOUBLE PRECISION`, `CHARACTER VARYING(n)`,
   * `TIMESTAMP [WITH|WITHOUT] TIME ZONE`, `TIME [WITH|WITHOUT] TIME ZONE`) without
   * truncating them, and honors T-SQL's default-to-nullable rule when NULL/NOT NULL
   * is omitted. Leaves native PG `ALTER COLUMN ... SET/DROP/TYPE/...` untouched.
   */
  private convertAlterColumn(sql: string): string {
    const multiWordTypes = [
      'DOUBLE\\s+PRECISION',
      'CHARACTER\\s+VARYING(?:\\s*\\(\\s*\\d+\\s*\\))?',
      'TIMESTAMP(?:\\s*\\(\\s*\\d+\\s*\\))?\\s+WITH(?:OUT)?\\s+TIME\\s+ZONE',
      'TIME(?:\\s*\\(\\s*\\d+\\s*\\))?\\s+WITH(?:OUT)?\\s+TIME\\s+ZONE',
      'BIT\\s+VARYING(?:\\s*\\(\\s*\\d+\\s*\\))?',
    ].join('|');
    const singleWordType = '"?[A-Za-z_]\\w*"?(?:\\s*\\(\\s*(?:MAX|\\d+(?:\\s*,\\s*\\d+)?)\\s*\\))?';
    const alterColRe = new RegExp(
      `\\bALTER\\s+COLUMN\\s+("?\\w+"?)\\s+(?!(?:SET|DROP|TYPE|ADD|RESTART|RENAME)\\b)(${multiWordTypes}|${singleWordType})(?:\\s+(NOT\\s+NULL|NULL)\\b)?(?=[ \\t]*(?:[;,]|$)|\\s+(?:ALTER|CREATE|DROP|GO)\\b)`,
      'gim',
    );

    return TransformCodeOnly(sql, (code) =>
      code.replace(alterColRe, (_match, col: string, rawType: string, nullability?: string) => {
        const quotedCol = col.startsWith('"') ? col : `"${col}"`;
        const pgType = this.normalizeAlterColumnType(rawType);
        const nullClause = nullability && /^NOT\s+NULL$/i.test(nullability)
          ? 'SET NOT NULL'
          : 'DROP NOT NULL';
        return `ALTER COLUMN ${quotedCol} TYPE ${pgType}, ALTER COLUMN ${quotedCol} ${nullClause}`;
      })
    );
  }

  /**
   * Normalize a captured ALTER COLUMN type token (quoted or unquoted, single-word
   * or multi-word PG type) to its canonical PostgreSQL type string with precision clamping.
   */
  private normalizeAlterColumnType(rawType: string): string {
    const compact = rawType.trim().replace(/\s+/g, ' ');

    // Multi-word PG types: preserve full type name and clamp timestamp/time precision > 6
    if (/^DOUBLE PRECISION$/i.test(compact)) return 'DOUBLE PRECISION';
    const charVarMatch = compact.match(/^CHARACTER VARYING(?:\s*\(\s*(\d+)\s*\))?$/i);
    if (charVarMatch) {
      return charVarMatch[1] ? `CHARACTER VARYING(${charVarMatch[1]})` : 'CHARACTER VARYING';
    }
    const tzMultiMatch = compact.match(/^(TIMESTAMP|TIME)(?:\s*\(\s*(\d+)\s*\))?\s+(WITH(?:OUT)? TIME ZONE)$/i);
    if (tzMultiMatch) {
      const base = tzMultiMatch[1].toUpperCase();
      const prec = tzMultiMatch[2] ? `(${Math.min(parseInt(tzMultiMatch[2], 10), 6)})` : '';
      const tz = tzMultiMatch[3].toUpperCase();
      return `${base}${prec} ${tz}`;
    }
    const bitVarMatch = compact.match(/^BIT VARYING(?:\s*\(\s*(\d+)\s*\))?$/i);
    if (bitVarMatch) {
      return bitVarMatch[1] ? `BIT VARYING(${bitVarMatch[1]})` : 'BIT VARYING';
    }

    // Strip quotes around single-word type names produced by ConvertIdentifiers (e.g. "nvarchar"(20))
    const unquoted = compact.replace(/^"([^"]+)"/, '$1');

    // Clamp precision > 6 on timestamp/time/datetime2/datetimeoffset types
    const precMatch = unquoted.match(/^(DATETIME2|DATETIMEOFFSET|TIMESTAMPTZ|TIMESTAMP|TIME)\s*\(\s*(\d+)\s*\)$/i);
    if (precMatch) {
      const base = precMatch[1].toUpperCase();
      const clamped = Math.min(parseInt(precMatch[2], 10), 6);
      if (base === 'DATETIME2' || base === 'DATETIMEOFFSET' || base === 'TIMESTAMPTZ') {
        return `TIMESTAMPTZ(${clamped})`;
      }
      return `${base}(${clamped})`;
    }

    return ResolveType(unquoted);
  }

  /**
   * Convert ADD CONSTRAINT name DEFAULT (val) FOR col
   *      OR ADD DEFAULT val FOR col
   * → ALTER COLUMN "col" SET DEFAULT val
   * SQL Server uses DEFAULT...FOR to set a default. PostgreSQL uses ALTER COLUMN...SET DEFAULT.
   *
   * The value capture is greedy-lazy to handle function calls with parens
   * (e.g. `DEFAULT NOW() FOR col` or `DEFAULT ((0)) FOR col`).
   */
  private convertDefaultFor(sql: string): string {
    // Form 1: ALTER TABLE X ADD CONSTRAINT name DEFAULT val FOR col
    let m = sql.match(
      /(ALTER\s+TABLE\s+\S+)\s+ADD\s+CONSTRAINT\s+\S+\s+DEFAULT\s+(.+?)\s+FOR\s+("?\w+"?)\s*;?\s*$/i
    );
    if (!m) {
      // Form 2: ALTER TABLE X ADD DEFAULT val FOR col (no CONSTRAINT name)
      m = sql.match(
        /(ALTER\s+TABLE\s+\S+)\s+ADD\s+DEFAULT\s+(.+?)\s*FOR\s+("?\w+"?)\s*;?\s*$/i
      );
    }
    if (!m) return sql;
    const tableClause = m[1];
    let defaultVal = m[2].trim();
    // Strip surrounding parens like `((0))` → `0`
    while (/^\(.*\)$/.test(defaultVal)) {
      const inner = defaultVal.slice(1, -1).trim();
      // Only strip if parens are truly balanced and wrap the whole thing
      if (this.parensBalanced(inner)) defaultVal = inner;
      else break;
    }
    const col = m[3].startsWith('"') ? m[3] : `"${m[3]}"`;
    return `${tableClause}\n  ALTER COLUMN ${col} SET DEFAULT ${defaultVal};`;
  }

  /**
   * Find each `ADD CONSTRAINT name CHECK (...)` pattern and append ` NOT VALID`
   * after the matching closing paren. Uses paren-balanced extraction so nested
   * parens inside the CHECK body don't cause early termination.
   */
  private addNotValidToCheckConstraints(sql: string): string {
    const result: string[] = [];
    let i = 0;
    while (i < sql.length) {
      const remaining = sql.slice(i);
      const m = remaining.match(/ADD\s+CONSTRAINT\s+"?\w+"?\s+CHECK\s*\(/i);
      if (!m || m.index === undefined) {
        result.push(remaining);
        break;
      }
      const matchAbsStart = i + m.index;
      const openParen = matchAbsStart + m[0].length - 1;
      // Walk paren-balanced to find the matching close
      let depth = 1;
      let inStr = false;
      let closeParen = -1;
      for (let j = openParen + 1; j < sql.length; j++) {
        const ch = sql[j];
        if (inStr) {
          if (ch === "'" && sql[j + 1] === "'") { j++; continue; }
          if (ch === "'") inStr = false;
          continue;
        }
        if (ch === "'") { inStr = true; continue; }
        if (ch === '(') depth++;
        else if (ch === ')') { depth--; if (depth === 0) { closeParen = j; break; } }
      }
      if (closeParen === -1) {
        result.push(remaining);
        break;
      }
      // Check if NOT VALID already follows
      const after = sql.slice(closeParen + 1);
      const hasNotValid = /^\s*NOT\s+VALID\b/i.test(after);
      result.push(sql.slice(i, closeParen + 1));
      if (!hasNotValid) result.push(' NOT VALID');
      i = closeParen + 1;
    }
    return result.join('');
  }

  /** Check whether a string has balanced parens (not escaped in a string literal) */
  private parensBalanced(s: string): boolean {
    let depth = 0;
    let inString = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (inString) {
        if (ch === "'" && s[i + 1] === "'") { i++; continue; }
        if (ch === "'") inString = false;
        continue;
      }
      if (ch === "'") { inString = true; continue; }
      if (ch === '(') depth++;
      else if (ch === ')') { depth--; if (depth < 0) return false; }
    }
    return depth === 0;
  }

  /**
   * Remove inline FOREIGN KEY keyword in ADD COLUMN with constraint.
   * SQL Server: ADD col TYPE CONSTRAINT name FOREIGN KEY REFERENCES t(c)
   * PostgreSQL: ADD col TYPE CONSTRAINT name REFERENCES t(c)
   * The FOREIGN KEY keyword is only valid in table-level constraints, not inline.
   *
   * When FOREIGN KEY appears between CONSTRAINT <name> and REFERENCES, it's
   * always inline (table-level would be `CONSTRAINT name FOREIGN KEY (col)
   * REFERENCES`, with a column list in parens between FOREIGN KEY and REFERENCES).
   */
  private removeInlineForeignKey(sql: string): string {
    return sql.replace(
      /(CONSTRAINT\s+"?\w+"?\s+)FOREIGN\s+KEY\s+(REFERENCES\b)/gi,
      '$1$2'
    );
  }

  /**
   * Append `DEFERRABLE INITIALLY DEFERRED` to each foreign-key clause by matching
   * its `REFERENCES <table>(<cols>)` target (plus any ON DELETE / ON UPDATE
   * actions). This places the clause on the FK itself, so it works whether the FK
   * is the last clause or sits before trailing CHECK constraints in a multi-clause
   * `ALTER TABLE ... ADD (...)`. Idempotent: skips a target already followed by
   * DEFERRABLE.
   */
  private makeForeignKeysDeferrable(sql: string): string {
    const re = /(REFERENCES\s+[\w".]+\s*\([^)]*\)(?:\s+ON\s+(?:DELETE|UPDATE)\s+(?:NO\s+ACTION|CASCADE|SET\s+NULL|SET\s+DEFAULT|RESTRICT))*)(?!\s+DEFERRABLE)/gi;
    return sql.replace(re, '$1 DEFERRABLE INITIALLY DEFERRED');
  }

  /**
   * Expand mixed-case `DROP CONSTRAINT` so baseline-era lowercase PostgreSQL constraints
   * are removed cleanly too (#6252 item 4):
   * - Already-guarded `DROP CONSTRAINT IF EXISTS "CK_Foo_Bar"` (including `DF_*` defaults
   *   rewritten by {@link MakeDropDefaultConstraintIdempotent}) expands to an idempotent
   *   dual-case drop: `DROP CONSTRAINT IF EXISTS "CK_Foo_Bar", DROP CONSTRAINT IF EXISTS ck_foo_bar`.
   * - Unguarded mixed-case `DROP CONSTRAINT "CK_Foo_Bar"` (no `IF EXISTS`) emits a `DO $$`
   *   block that queries `pg_catalog.pg_constraint` on `to_regclass(...)` for either the exact
   *   or folded lowercase name, drops whichever exists, and runs `RAISE EXCEPTION` if neither
   *   exists — preserving fail-if-missing semantics.
   * - Already-lowercase constraint names are left as a single drop.
   */
  private expandDualCaseDropConstraint(sql: string): string {
    const statements = this.splitTopLevelStatements(sql);
    return statements
      .map((stmt) => this.expandDualCaseDropConstraintStatement(stmt))
      .join('');
  }

  private expandDualCaseDropConstraintStatement(stmt: string): string {
    // 1. Guarded `DROP CONSTRAINT IF EXISTS <MixedCase>` → dual-case `DROP CONSTRAINT IF EXISTS`
    const updated = TransformCodeOnly(stmt, (code) =>
      code.replace(
        /\bDROP\s+CONSTRAINT\s+IF\s+EXISTS\s+(?:"([^"]+)"|([A-Za-z_]\w*))(\s+(?:CASCADE|RESTRICT))?(?!\s*,\s*DROP\s+CONSTRAINT\s+IF\s+EXISTS\b)/gi,
        (match, quotedName: string | undefined, bareName: string | undefined, suffix: string | undefined) => {
          const name = quotedName ?? bareName ?? '';
          const lower = name.toLowerCase();
          if (!name || name === lower) return match;
          const tail = suffix ?? '';
          return `DROP CONSTRAINT IF EXISTS "${name}"${tail}, DROP CONSTRAINT IF EXISTS ${lower}${tail}`;
        }
      )
    );

    // 2. Unguarded `DROP CONSTRAINT <MixedCase>` (no `IF EXISTS`) → `DO $$` block with `RAISE EXCEPTION`
    if (!/\bDROP\s+CONSTRAINT\s+(?!IF\s+EXISTS\b)/i.test(updated)) {
      return updated;
    }

    // Skip leading whitespace and SQL comments before matching `ALTER TABLE`
    let codeStart = 0;
    while (codeStart < updated.length) {
      const ch = updated[codeStart];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        codeStart++;
      } else if (updated.startsWith('--', codeStart)) {
        const nl = updated.indexOf('\n', codeStart);
        codeStart = nl === -1 ? updated.length : nl + 1;
      } else if (updated.startsWith('/*', codeStart)) {
        const close = updated.indexOf('*/', codeStart + 2);
        codeStart = close === -1 ? updated.length : close + 2;
      } else {
        break;
      }
    }

    const leadingPrefix = updated.slice(0, codeStart);
    const body = updated.slice(codeStart);
    const trailingWs = body.match(/(\s*)$/)?.[1] ?? '';
    const trimmedBody = body.slice(0, body.length - trailingWs.length);

    const headerMatch = /^ALTER\s+TABLE\s+(ONLY\s+)?((?:(?:"[^"]+"|[\w${}:]+)\.)?(?:"[^"]+"|[A-Za-z_]\w*))\s+([\s\S]+)$/i.exec(trimmedBody);
    if (!headerMatch) return updated;

    const onlyClause = headerMatch[1] ? 'ONLY ' : '';
    const tableRef = headerMatch[2];
    const actionsStr = headerMatch[3].replace(/;\s*$/, '').trim();
    const actions = this.splitTopLevelCommas(actionsStr);
    if (actions.length === 0) return updated;

    const doBlocks: string[] = [];
    const remainingActions: string[] = [];

    for (const rawAction of actions) {
      const action = rawAction.trim();
      const dropMatch = /^DROP\s+CONSTRAINT\s+(?!IF\s+EXISTS\b)(?:"([^"]+)"|([A-Za-z_]\w*))(?:\s+(CASCADE|RESTRICT))?$/i.exec(action);
      if (dropMatch) {
        const name = dropMatch[1] ?? dropMatch[2] ?? '';
        // Default constraints (DF_*) have no pg_constraint row on PG and stay idempotent IF EXISTS.
        if (name && name !== name.toLowerCase() && !/^df_/i.test(name)) {
          doBlocks.push(this.buildDualCaseDropConstraintDoBlock(tableRef, onlyClause, name, dropMatch[3]));
          continue;
        }
      }
      remainingActions.push(action);
    }

    if (doBlocks.length === 0) return updated;

    const qualifiedTableRef = this.formatTableRefForPg(tableRef);
    const parts: string[] = [...doBlocks];
    if (remainingActions.length > 0) {
      parts.push(`ALTER TABLE ${onlyClause}${qualifiedTableRef} ${remainingActions.join(', ')};`);
    }
    return `${leadingPrefix}${parts.join('\n')}${trailingWs}`;
  }

  /**
   * Normalize a `[schema.]table` reference for PostgreSQL `to_regclass(...)` and `ALTER TABLE`
   * string literals: preserve explicitly quoted schemas (e.g. `"__mj_UDT"`), leave unquoted
   * schemas unquoted so PG folds them identically to DDL (e.g. `__mj_BizAppsOrders` → lowercase,
   * `${flyway:defaultSchema}` stays a placeholder), and always double-quote the table identifier
   * so unbracketed mixed-case tables (`__mj.Action` → `__mj."Action"`) resolve instead of folding
   * to lowercase (#6252).
   */
  private formatTableRefForPg(tableRef: string): string {
    const trimmed = tableRef.trim();
    const match = /^(?:("[^"]+"|[\w${}:-]+)\.)?("[^"]+"|[A-Za-z_]\w*)$/.exec(trimmed);
    if (!match) return trimmed;
    const schemaPart = match[1];
    const tablePart = match[2];
    const quotedTable = tablePart.startsWith('"')
      ? tablePart
      : `"${tablePart.replace(/"/g, '""')}"`;
    return schemaPart ? `${schemaPart}.${quotedTable}` : quotedTable;
  }

  /**
   * Build a `DO $$` block that drops a mixed-case constraint under either its exact or
   * lowercase-folded name on `tableRef`, raising an exception if neither exists.
   */
  private buildDualCaseDropConstraintDoBlock(
    tableRef: string,
    onlyClause: string,
    constraintName: string,
    suffix?: string,
  ): string {
    const qualifiedRef = this.formatTableRefForPg(tableRef);
    const lower = constraintName.toLowerCase();
    const esc = (s: string): string => `'${s.replace(/'/g, "''")}'`;
    const fmtTable = `${onlyClause}${qualifiedRef}`.replace(/'/g, "''").replace(/%/g, '%%');
    const suffixClause = suffix ? ` ${suffix.toUpperCase()}` : '';

    return [
      'DO $$',
      'DECLARE',
      '  v_conname TEXT;',
      '  v_found BOOLEAN := FALSE;',
      'BEGIN',
      '  FOR v_conname IN',
      '    SELECT conname',
      '    FROM pg_catalog.pg_constraint',
      `    WHERE conrelid = to_regclass(${esc(qualifiedRef)})`,
      `      AND conname IN (${esc(constraintName)}, ${esc(lower)})`,
      '  LOOP',
      `    EXECUTE format('ALTER TABLE ${fmtTable} DROP CONSTRAINT %I${suffixClause}', v_conname);`,
      '    v_found := TRUE;',
      '  END LOOP;',
      '  IF NOT v_found THEN',
      `    RAISE EXCEPTION 'constraint "%" (or "%") of relation % does not exist', ${esc(constraintName)}, ${esc(lower)}, ${esc(qualifiedRef)};`,
      '  END IF;',
      'END $$;',
    ].join('\n');
  }

  /**
   * For `ALTER TABLE s."T" ALTER COLUMN "C" TYPE ...` and `ALTER TABLE s."T" DROP COLUMN "C"`,
   * wrap the statement in a `DO $do$` rebuild block ({@link BuildDependentRebuildBlock}) that
   * tries the ALTER first and, on `feature_not_supported` (0A000) or
   * `dependent_objects_still_exist` (2BP01), captures dependent views (transitively), dependent
   * functions/procedures, and their grants, drops the first-level views with `CASCADE`, executes
   * the ALTER, and restores views (shallowest first), functions, and grants (#5539, #3345).
   */
  private wrapDependentViewRebuildBlocks(sql: string, defaultSchema: string): string {
    const statements = this.splitTopLevelStatements(sql);
    const rebuilt = statements.map((stmt) => {
      // Skip leading whitespace and SQL comments so they stay outside the DO block and we
      // only match top-level ALTER TABLE statements (never ALTER TABLE inside a prior DO $$).
      let codeStart = 0;
      while (codeStart < stmt.length) {
        const ch = stmt[codeStart];
        if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
          codeStart++;
        } else if (stmt.startsWith('--', codeStart)) {
          const nl = stmt.indexOf('\n', codeStart);
          codeStart = nl === -1 ? stmt.length : nl + 1;
        } else if (stmt.startsWith('/*', codeStart)) {
          const close = stmt.indexOf('*/', codeStart + 2);
          codeStart = close === -1 ? stmt.length : close + 2;
        } else {
          break;
        }
      }

      const leadingPrefix = stmt.slice(0, codeStart);
      const body = stmt.slice(codeStart);
      const trailingWs = body.match(/(\s*)$/)?.[1] ?? '';
      const trimmedBody = body.slice(0, body.length - trailingWs.length);

      const headerMatch = /^(ALTER\s+TABLE\s+(?:ONLY\s+)?)((?:(?:"[^"]+"|[\w${}:-]+)\.)?(?:"[^"]+"|[A-Za-z_]\w*))(\s+[\s\S]+)$/i.exec(trimmedBody);
      if (!headerMatch) return stmt;

      const alterPrefix = headerMatch[1];
      const rawTableRef = headerMatch[2];
      const restOfStmt = headerMatch[3];

      const cols = new Set<string>();
      const alterTypeRe = /\bALTER\s+COLUMN\s+(?:"([^"]+)"|([A-Za-z_]\w*))\s+TYPE\b/gi;
      let m: RegExpExecArray | null;
      while ((m = alterTypeRe.exec(restOfStmt)) !== null) {
        const col = m[1] ?? m[2]?.toLowerCase();
        if (col) cols.add(col);
      }
      const dropColRe = /\bDROP\s+COLUMN\s+(?:IF\s+EXISTS\s+)?(?:"([^"]+)"|([A-Za-z_]\w*))/gi;
      while ((m = dropColRe.exec(restOfStmt)) !== null) {
        const col = m[1] ?? m[2]?.toLowerCase();
        if (col) cols.add(col);
      }

      if (cols.size === 0) return stmt;

      // The final PostProcessor pass quotes a PascalCase name after a schema (`__mj.Foo` →
      // `__mj."Foo"`), and PostgreSQL compares v_target_name to pg_class as a string, so apply
      // the same quoting here before wrapping in `$vsql$`: the catalog lookup and the ALTER
      // statement then always agree on case.
      const tableRef = QuoteSchemaQualifiedPascalCaseNames(rawTableRef);
      const { Schema, Name } = ParseSchemaQualifiedName(tableRef, defaultSchema);
      const changeSQL = `${alterPrefix}${tableRef}${restOfStmt.replace(/;\s*$/, '').trimEnd()}`;
      const block = BuildDependentRebuildBlock(
        { Schema, Name, Kind: 'table', Columns: [...cols] },
        changeSQL,
      );
      return `${leadingPrefix}${block}${trailingWs}`;
    });

    return rebuilt.join('\n');
  }

  /**
   * Convert multi-column ADD to PostgreSQL ADD COLUMN syntax.
   * SQL Server: ALTER TABLE t ADD col1 TYPE, col2 TYPE
   * PostgreSQL: ALTER TABLE t ADD COLUMN "col1" TYPE, ADD COLUMN "col2" TYPE
   *
   * Processes each ALTER TABLE statement in the batch independently, so a
   * batch containing both `ALTER TABLE t ADD col TYPE` and
   * `ALTER TABLE t ADD CONSTRAINT ...` converts the first but leaves the
   * second alone.
   */
  private convertMultiColumnAdd(sql: string): string {
    // Split the batch into top-level statements (separated by ; or adjacent ALTER TABLE)
    const statements = this.splitTopLevelStatements(sql);
    if (statements.length <= 1) {
      return this.convertSingleAlterTableAdd(sql);
    }
    return statements
      .map((s, idx) => {
        const trailingWs = s.match(/(\s*)$/)?.[1] ?? '';
        const converted = this.convertSingleAlterTableAdd(s);
        const isLast = idx === statements.length - 1;
        if (!isLast && !/;\s*$/.test(converted)) {
          return `${converted.trimEnd()};${trailingWs || '\n'}`;
        }
        if (trailingWs.includes('\n') && !/\n\s*$/.test(converted)) {
          return `${converted}${trailingWs}`;
        }
        return converted;
      })
      .join('');
  }

  /**
   * Converts a single ALTER TABLE ADD statement (not ADD CONSTRAINT) to PG syntax
   * with quoted column names. Returns the input unchanged if it's not a simple ADD.
   */
  private convertSingleAlterTableAdd(sql: string): string {
    // Match ALTER TABLE ... ADD (non-anchored to handle leading comments)
    const addMatch = sql.match(/(ALTER\s+TABLE\s+\S+)\s+ADD\s+/i);
    if (!addMatch || addMatch.index === undefined) return sql;
    // Skip if already has ADD COLUMN
    if (/\bADD\s+COLUMN\b/i.test(sql)) return sql;
    // NOTE: ADD CONSTRAINT statements used to short-circuit here, which meant
    // a multi-constraint ALTER like `ADD CONSTRAINT c1 ..., CONSTRAINT c2 ...`
    // would not pick up `ADD` on the second clause. PG requires `ADD` before
    // every constraint in a multi-constraint ALTER; the comma-split loop below
    // correctly emits `ADD CONSTRAINT` for each clause, so we no longer skip.

    const prefix = sql.slice(0, addMatch.index);
    const tableClause = addMatch[1];
    const afterAdd = sql.slice(addMatch.index + addMatch[0].length);

    // Split by comma at top level (respecting parentheses for DEFAULT (...) etc)
    const columns = this.splitTopLevelCommas(afterAdd);
    if (columns.length === 0) return sql;

    // Check that each part looks like a column definition (starts with an identifier + type)
    let trailingSemi = '';
    const colDefs = columns.map((c, idx) => {
      let trimmed = c.trim();
      // Preserve trailing semicolon on the last column
      if (idx === columns.length - 1 && /;\s*$/.test(trimmed)) {
        trimmed = trimmed.replace(/;\s*$/, '');
        trailingSemi = ';';
      }
      if (!trimmed) return null;
      // Recognize CONSTRAINT clause — emit `ADD CONSTRAINT ...` instead of `ADD COLUMN`
      if (/^CONSTRAINT\b/i.test(trimmed)) {
        return `ADD ${trimmed}`;
      }
      // Quote the column name if it's a bare identifier
      const colMatch = trimmed.match(/^("?\w+"?)(\s+.*)$/s);
      if (!colMatch) return null;
      let colName = colMatch[1];
      const rest = colMatch[2];
      // Quote any unquoted identifier — PG case-sensitivity requires all mixed-case
      // identifiers to be quoted, and quoting a simple lowercase name is harmless.
      if (!colName.startsWith('"')) {
        colName = `"${colName}"`;
      }
      // IF NOT EXISTS — idempotency by default: if the column already exists, no-op
      // instead of erroring. This is the safe default for PG migrations because
      // (a) Skyway/Flyway does not auto-wrap multi-statement scripts in transactions,
      // so a partial-commit failure can leave the column already added on retry; and
      // (b) CI's idempotency gate (Step 5b) re-applies each migration on top of the
      // already-migrated DB and will fail without it. The original T-SQL ADD COLUMN
      // also fails on duplicate, so IF NOT EXISTS is strictly more permissive.
      return `ADD COLUMN IF NOT EXISTS ${colName}${rest}`;
    });

    if (colDefs.some(d => d === null)) return sql;

    return `${prefix}${tableClause}\n ${colDefs.join(',\n ')}${trailingSemi}`;
  }

  /**
   * Split a SQL batch into top-level statements, preserving the trailing
   * semicolon on each statement. Respects parens and string literals.
   */
  private splitTopLevelStatements(sql: string): string[] {
    const parts: string[] = [];
    let current = '';
    let depth = 0;
    let inString = false;
    let inLineComment = false;
    let inBlockComment = false;
    let dollarTag: string | null = null;
    for (let i = 0; i < sql.length; i++) {
      const ch = sql[i];
      if (inLineComment) {
        current += ch;
        if (ch === '\n') inLineComment = false;
        continue;
      }
      if (inBlockComment) {
        current += ch;
        if (ch === '*' && i + 1 < sql.length && sql[i + 1] === '/') {
          current += sql[++i];
          inBlockComment = false;
        }
        continue;
      }
      if (dollarTag !== null) {
        if (sql.startsWith(dollarTag, i)) {
          current += dollarTag;
          i += dollarTag.length - 1;
          dollarTag = null;
        } else {
          current += ch;
        }
        continue;
      }
      if (inString) {
        current += ch;
        if (ch === "'" && i + 1 < sql.length && sql[i + 1] === "'") {
          current += sql[++i];
        } else if (ch === "'") {
          inString = false;
        }
        continue;
      }
      if (ch === '-' && i + 1 < sql.length && sql[i + 1] === '-') {
        inLineComment = true;
        current += ch;
        continue;
      }
      if (ch === '/' && i + 1 < sql.length && sql[i + 1] === '*') {
        inBlockComment = true;
        current += ch;
        continue;
      }
      if (ch === '$') {
        const tagMatch = sql.slice(i).match(/^\$([A-Za-z_]\w*)?\$/);
        if (tagMatch) {
          dollarTag = tagMatch[0];
          current += dollarTag;
          i += dollarTag.length - 1;
          continue;
        }
      }
      if (ch === "'") { inString = true; current += ch; continue; }
      if (ch === '(') { depth++; current += ch; continue; }
      if (ch === ')') { depth--; current += ch; continue; }
      // Split adjacent semicolon-less ALTER TABLE statements at depth 0 (#6252 item 5)
      if (ch === '\n' && depth === 0 && /\bALTER\s+TABLE\b/i.test(current)) {
        const rest = sql.slice(i + 1);
        if (/^[ \t]*ALTER[ \t]+TABLE\b/i.test(rest)) {
          current += ch;
          parts.push(current);
          current = '';
          continue;
        }
      }
      current += ch;
      if (ch === ';' && depth === 0) {
        parts.push(current);
        current = '';
      }
    }
    if (current.trim()) parts.push(current);
    return parts;
  }

  /** Split on commas at depth 0, respecting parens and string literals */
  private splitTopLevelCommas(str: string): string[] {
    const parts: string[] = [];
    let current = '';
    let depth = 0;
    let inString = false;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (inString) {
        current += ch;
        if (ch === "'" && i + 1 < str.length && str[i + 1] === "'") {
          current += str[++i];
        } else if (ch === "'") {
          inString = false;
        }
        continue;
      }
      if (ch === "'") { inString = true; current += ch; continue; }
      if (ch === '(') { depth++; current += ch; continue; }
      if (ch === ')') { depth--; current += ch; continue; }
      if (ch === ',' && depth === 0) {
        parts.push(current);
        current = '';
        continue;
      }
      current += ch;
    }
    if (current.trim()) parts.push(current);
    return parts;
  }
}
