/**
 * CREATE PROCEDURE → CREATE OR REPLACE FUNCTION conversion rule.
 * Ported from Python convert_procedure(), convert_proc_params(),
 * convert_proc_body(), determine_return_type(), convert_cursor_loops(),
 * convert_exec_calls(), convert_begin_try_catch(), convert_if_blocks(),
 * fix_crud_if_else_pattern(), and convert_rowcount_if_block().
 */
import type { IConversionRule, ConversionContext, StatementType } from './types.js';
import {
  ConvertIdentifiers, ConvertDateFunctions, ConvertCharIndex,
  ConvertStringConcat, ConvertTopToLimit, ConvertCastTypes,
  ConvertIIF, ConvertConvertFunction, RemoveNPrefix, RemoveCollate,
  ConvertCommonFunctions, ConvertStuff, EmitDropOverloadsBlock,
  ConvertInRoutineSchema, NeedsHandAuthoring, RoutineSchema, StripComments,
  ConvertBooleanLiteralComparisons, CollectBooleanColumnNames, TransformCodeOnly,
} from './ExpressionHelpers.js';
import { ResolveType } from './TypeResolver.js';
import { CrudCallPerformLines, type CrudCallArg } from './CrudCallEmitter.js';

/**
 * Views referenced via `RETURNS SETOF` by CRUD sprocs for deprecated entities
 * whose backing view is no longer created by any migration. PostgreSQL resolves
 * the SETOF return type at function-CREATE time, so emitting these sprocs against
 * a nonexistent view fails the apply. Because the entity is deprecated (the view
 * exists in no baseline or migration), the sproc is intentionally skipped rather
 * than emitted. Mirrors the targeted-skip precedent in CatalogViewRule
 * (vwFlywayVersionHistoryParsed). Add a view here only when its sproc is a true
 * orphan — the default for every other view is to emit the sproc regardless (see
 * determineReturnType), so live sprocs are never silently dropped.
 */
const ORPHANED_RETURN_VIEWS = new Set<string>([
  'vwEntityBehaviors',
  'vwEntityBehaviorTypes',
]);

/**
 * PostgreSQL caps functions at 100 arguments (FUNC_MAX_ARGS). MJ's CRUD sprocs
 * pair every nullable column with a `_Clear` companion, so wide entities (e.g.
 * AIPromptRun) project well past that. This mirrors POSTGRESQL_PROCEDURE_PARAM_LIMIT
 * in @memberjunction/postgresql-data-provider — the exact threshold the shared
 * `useJsonArgShape` predicate uses, so CodeGen emit and runtime invocation agree.
 *
 * A typed-arg sproc over this limit simply cannot be created on PostgreSQL, so we
 * skip it here; CodeGen emits the single-JSONB-arg form for those entities, shipped
 * for PostgreSQL via the `*_JSON_Arg_Shape.pg-only.sql` overrides. (This restores
 * the documented behavior — the converted v5.37 baseline already skipped these.)
 */
export const POSTGRESQL_PROCEDURE_PARAM_LIMIT = 90;

export class ProcedureToFunctionRule implements IConversionRule {
  Name = 'ProcedureToFunctionRule';
  SourceDialect = 'tsql';
  TargetDialect = 'postgres';
  AppliesTo: StatementType[] = ['CREATE_PROCEDURE'];
  Priority = 30;
  BypassSqlglot = true;
  BypassJustification = 'T-SQL CREATE PROCEDURE → PG CREATE FUNCTION conversion: parameter renaming (@param → p_param), DECLARE handling, RAISERROR → RAISE EXCEPTION, INSERT...OUTPUT handling, RETURN value semantics, and SETOF return types. This is structural transformation sqlglot does not perform.';

  PostProcess(sql: string, originalSQL: string, context: ConversionContext): string {
    const normalized = sql.replace(/\bCREATE\s+OR\s+ALTER\s+PROC(EDURE)?\b/i, 'CREATE PROC$1');
    const schema = RoutineSchema(normalized);
    // An Open App procedure is converted through the core-schema path only when it is CodeGen
    // CRUD output (spCreate/spUpdate/spDelete), whose shape that path is built for. A hand-written
    // app procedure is left for a person to author rather than run through generic conversion
    // (issue #5364 item 8).
    if (schema && schema.toLowerCase() !== '__mj') {
      const name = StripComments(normalized).match(/\bCREATE\s+PROC(?:EDURE)?\s+[^\s.]+\.\s*\[?"?(\w+)/i)?.[1] ?? '';
      if (!/^sp(?:Create|Update|Delete)\w+$/i.test(name)) {
        return NeedsHandAuthoring('procedure', `${name} is a hand-written procedure in schema ${schema}`, originalSQL);
      }
      const converted = ConvertInRoutineSchema(normalized, (aliased) => this.convertCoreSchemaProcedure(aliased, context));
      return converted ?? NeedsHandAuthoring('procedure', `${name} references the core schema by its literal name`, originalSQL);
    }
    return this.convertCoreSchemaProcedure(normalized, context);
  }

  /** Convert a procedure created in MJ core's `__mj` schema (the shape every pattern below assumes). */
  private convertCoreSchemaProcedure(sql: string, context: ConversionContext): string {
    // Linear-time header extraction: avoids polynomial backtracking on `(.*?)(?:\bAS\b)` (issue #6479).
    const headMatch = /CREATE\s+PROC(?:EDURE)?\s+\[?__mj\]?\.\[?(\w+)\]?/i.exec(sql);
    if (!headMatch) {
      return `-- SKIPPED: procedure (auto-conversion not supported)\n-- ${sql.slice(0, 200).replace(/\n/g, '\n-- ')}...\n`;
    }

    const afterHeader = sql.slice(headMatch.index + headMatch[0].length);
    const asMatch = /\bAS\b/i.exec(afterHeader);
    if (!asMatch) {
      return `-- SKIPPED: procedure (auto-conversion not supported)\n-- ${sql.slice(0, 200).replace(/\n/g, '\n-- ')}...\n`;
    }

    const procName = headMatch[1];
    const paramsBlock = afterHeader.slice(0, asMatch.index).trim();
    const body = afterHeader.slice(asMatch.index + asMatch[0].length).trim();

    // PostgreSQL can't create a function whose arg count exceeds FUNC_MAX_ARGS.
    // MJ switches wide entities to a single-JSONB-arg sproc above
    // POSTGRESQL_PROCEDURE_PARAM_LIMIT (the shared useJsonArgShape threshold used
    // by both CodeGen and the runtime). The SS sproc is itself CodeGen output, so
    // its parameter list already IS the writable-field set the runtime sends in
    // p_data — we transform it into the same (p_data JSONB) shape so the converted
    // baseline is self-contained and needs no separate CodeGen pass.
    const paramCount = splitParams(paramsBlock).length;
    if (paramCount > POSTGRESQL_PROCEDURE_PARAM_LIMIT) {
      const jsonArg = this.generateJsonArgCrud(procName, paramsBlock, body, context);
      if (jsonArg) return jsonArg;
      // Couldn't confidently transform (e.g. non-single-UUID PK) — skip rather
      // than emit a function PG can't create. Flag for manual review.
      return `-- SKIPPED (INTENTIONAL): ${procName} — ${paramCount} parameters exceeds PostgreSQL's ${POSTGRESQL_PROCEDURE_PARAM_LIMIT}-argument limit and could not be auto-converted to JSON-arg shape; needs manual handling`;
    }

    const rowReturnsClause = this.determineReturnType(body, procName, context, paramsBlock);

    // If the return type references a view that doesn't exist, skip this procedure
    if (rowReturnsClause.startsWith('-- SKIPPED')) {
      return rowReturnsClause;
    }

    // OUTPUT params become INOUT, and PG derives the return type from them. PG rejects INOUT
    // params next to a row-returning type, so a procedure that also returns rows keeps them IN.
    const outputAsInOut = rowReturnsClause === 'RETURNS VOID AS' && hasOutputParams(paramsBlock);
    const returnsClause = outputAsInOut ? 'AS' : rowReturnsClause;
    const pgParams = this.convertProcParams(paramsBlock, outputAsInOut);
    const booleanParams = this.extractBooleanParams(paramsBlock);
    let pgBody = this.convertProcBody(body, procName, context, booleanParams);
    // A RETURNS TABLE whose columns are real table columns ("ID", "__mj_UpdatedAt") declares OUT
    // variables of the same names, so the UPDATE's `WHERE "ID" = p_ID` becomes ambiguous at run time.
    // Native PG CodeGen resolves it the same way: column references win.
    if (this.baseTableProjectionColumns(body, paramsBlock)) {
      pgBody = `#variable_conflict use_column\n${pgBody}`;
    }

    // Drop any existing overloads of this function before recreating. PG
    // dispatches functions by (name, ordered-arg-type-list) — `CREATE OR
    // REPLACE FUNCTION` only replaces the body when the new signature
    // matches the prior signature exactly. Adding a parameter (even with
    // DEFAULT) creates a NEW overload alongside the old one, leading to
    // "function ... is not unique" errors at call time. Shared helper
    // emits the canonical pg_proc-iteration DROP block; FunctionRule uses
    // the same helper so reviewers see one pattern across the converter.
    let result = EmitDropOverloadsBlock(procName);
    result += `CREATE OR REPLACE FUNCTION __mj."${procName}"(${pgParams})\n`;
    result += `${returnsClause}\n$$\n`;
    result += pgBody;
    result += '\n$$ LANGUAGE plpgsql;\n';

    return result;
  }

  // ---------------------------------------------------------------------------
  // JSON-arg shape for wide CRUD sprocs (over PG's FUNC_MAX_ARGS limit)
  // ---------------------------------------------------------------------------

  /**
   * Transform a wide `spCreate*`/`spUpdate*` sproc into the single-JSONB-arg
   * shape MJ's runtime + CodeGen use for entities past the PG arg limit
   * (`useJsonArgShape`). The SS sproc is CodeGen output, so its parameter list is
   * exactly the writable-field set the runtime serializes into `p_data` — we emit
   * a `(p_data JSONB)` function that reads those keys, keeping the converted
   * baseline self-contained (no CodeGen pass needed) and in lockstep with the
   * runtime contract.
   *
   * Returns null when the sproc doesn't match the supported single-`ID`-UUID-PK
   * CRUD shape (caller then skips). DELETE is never wide (PK-only), so unsupported.
   */
  private generateJsonArgCrud(procName: string, paramsBlock: string, body: string, context: ConversionContext): string | null {
    const verbMatch = procName.match(/^sp(Create|Update|Delete)(.+)$/i);
    if (!verbMatch) return null;
    const verb = verbMatch[1].toLowerCase();
    if (verb === 'delete') return null;

    const tableMatch = body.match(/\b(?:INSERT\s+INTO|UPDATE)\s+\[?__mj\]?\.\[?(\w+)\]?/i);
    const viewMatch = body.match(/\bFROM\s+\[?__mj\]?\.\[?(vw\w+)\]?/i);
    if (!tableMatch || !viewMatch) return null;
    const table = tableMatch[1];
    const view = viewMatch[1];
    const schema = context.Schema;
    const q = (id: string) => `${schema}."${id}"`;

    // Parse params → writable fields (drop the PK and `_Clear` companions).
    const writable: Array<{ name: string; pgType: string }> = [];
    let pkName: string | null = null;
    for (const raw of splitParams(paramsBlock)) {
      const pm = raw.trim().match(/^@(\w+)\s+([A-Za-z]\w*(?:\s*\([^)]*\))?)/);
      if (!pm) continue;
      const name = pm[1];
      if (/_Clear$/i.test(name)) continue;
      const pgType = ResolveType(pm[2]).toUpperCase();
      if (/^ID$/i.test(name) && pgType === 'UUID') { pkName = name; continue; }
      writable.push({ name, pgType });
    }
    if (!pkName || writable.length === 0) return null;

    const drop = EmitDropOverloadsBlock(procName);

    if (verb === 'create') {
      const fieldArray = writable.map((f) => `'${f.name}'`).join(', ');
      const caseEntries = writable.map((f) => {
        const cast = this.jsonArgCast(f.name, f.pgType, '$1').replace(/'/g, "''");
        return `                WHEN '${f.name}' THEN '${cast}'`;
      }).join('\n');
      return `${drop}CREATE OR REPLACE FUNCTION ${q(procName)}(p_data JSONB)
RETURNS SETOF ${q(view)}
AS $$
DECLARE
    v_id UUID;
    v_field_name TEXT;
    v_cast_expr  TEXT;
    v_col_list   TEXT;
    v_val_list   TEXT;
    v_sql        TEXT;
BEGIN
    IF p_data ? '${pkName}' THEN
        v_id := (p_data->>'${pkName}')::UUID;
    ELSE
        v_id := gen_random_uuid();
    END IF;

    v_col_list := quote_ident('${pkName}');
    v_val_list := quote_literal(v_id) || '::UUID';

    -- Build column/value lists from the keys present in p_data. A key that is
    -- absent OR explicitly JSON null is omitted so the column DEFAULT applies,
    -- matching the typed-arg sproc per-column coalescing (a defaulted NOT NULL
    -- column such as OwnerUserID falls back to its DEFAULT instead of inserting NULL).
    FOREACH v_field_name IN ARRAY ARRAY[${fieldArray}]
    LOOP
        IF p_data ? v_field_name AND jsonb_typeof(p_data->v_field_name) <> 'null' THEN
            v_cast_expr := CASE v_field_name
${caseEntries}
            END;
            v_col_list := v_col_list || ', ' || quote_ident(v_field_name);
            v_val_list := v_val_list || ', ' || v_cast_expr;
        END IF;
    END LOOP;

    v_sql := format('INSERT INTO ${q(table)} (%s) VALUES (%s)', v_col_list, v_val_list);
    EXECUTE v_sql USING p_data;

    RETURN QUERY SELECT * FROM ${q(view)} WHERE "${pkName}" = v_id;
END;
$$ LANGUAGE plpgsql;
`;
    }

    // UPDATE: per-column key-presence CASE; key-absent leaves the column intact.
    const setClauses = writable.map((f) => {
      const cast = this.jsonArgCast(f.name, f.pgType, 'p_data');
      return `        "${f.name}" = CASE WHEN p_data ? '${f.name}' THEN ${cast} ELSE "${f.name}" END`;
    });
    setClauses.push('        "__mj_UpdatedAt" = NOW()');
    return `${drop}CREATE OR REPLACE FUNCTION ${q(procName)}(p_data JSONB)
RETURNS SETOF ${q(view)}
AS $$
DECLARE
    v_id UUID := (p_data->>'${pkName}')::UUID;
    v_updated_count INTEGER;
BEGIN
    IF p_data IS NULL OR NOT (p_data ? '${pkName}') THEN
        RAISE EXCEPTION '${procName}: p_data must include "${pkName}"';
    END IF;

    UPDATE ${q(table)} SET
${setClauses.join(',\n')}
    WHERE "${pkName}" = v_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;
    IF v_updated_count = 0 THEN
        RETURN;
    END IF;

    RETURN QUERY SELECT * FROM ${q(view)} WHERE "${pkName}" = v_id;
END;
$$ LANGUAGE plpgsql;
`;
  }

  /** Per-column JSON extraction+cast for the JSON-arg sproc body (ref = `p_data` or `$1`). */
  private jsonArgCast(fieldName: string, pgType: string, ref: string): string {
    const t = pgType.toUpperCase();
    const key = `'${fieldName}'`;
    if (t === 'JSONB' || t === 'JSON') return `(${ref}->${key})::${t}`;
    if (t === 'BYTEA') return `decode(${ref}->>${key}, 'base64')`;
    if (t === 'TEXT' || t.startsWith('VARCHAR') || t.startsWith('CHAR')) return `(${ref}->>${key})`;
    return `(${ref}->>${key})::${t}`;
  }

  // ---------------------------------------------------------------------------
  // Parameter conversion
  // ---------------------------------------------------------------------------

  /** Converts the parameter list. `outputAsInOut` emits OUTPUT params as INOUT; otherwise they are IN. */
  private convertProcParams(paramsBlock: string, outputAsInOut = false): string {
    if (!paramsBlock.trim()) {
      return '';
    }

    const paramList = splitParams(paramsBlock);
    let hasDefaultStarted = false;

    interface ParsedParam {
      Name: string;
      Type: string;
      Default: string | null;
      IsOutput: boolean;
    }

    const parsedParams: ParsedParam[] = [];

    // First pass: parse all params
    for (const rawParam of paramList) {
      const param = rawParam.trim();
      if (!param) continue;

      const parsed = parseProcParam(param);
      if (parsed) {
        parsedParams.push({ ...parsed, IsOutput: isOutputParam(param) });
      }
    }

    // Second pass: ensure all input params after a default have defaults too (INOUT is an input)
    for (const pp of parsedParams) {
      if (pp.Default !== null) {
        hasDefaultStarted = true;
      } else if (hasDefaultStarted && (!pp.IsOutput || outputAsInOut)) {
        pp.Default = 'NULL';
      }
    }

    // Third pass: build param strings
    const params: string[] = [];
    for (const pp of parsedParams) {
      const pgType = this.mapType(pp.Type);
      const direction = pp.IsOutput && outputAsInOut ? 'INOUT' : 'IN';
      let paramStr = `    ${direction} p_${pp.Name} ${pgType}`;
      if (pp.Default !== null) {
        let pgDefault = convertDefault(pp.Default);
        if (pgType === 'BOOLEAN' && (pgDefault === '0' || pgDefault === '1')) {
          pgDefault = pgDefault === '0' ? 'FALSE' : 'TRUE';
        }
        paramStr += ` DEFAULT ${pgDefault}`;
      }
      params.push(paramStr);
    }

    return params.length > 0
      ? '\n' + params.join(',\n') + '\n'
      : '';
  }

  // ---------------------------------------------------------------------------
  // Type mapping
  // ---------------------------------------------------------------------------

  /**
   * Map a T-SQL type to its PostgreSQL equivalent.
   * Delegates to the centralized TypeResolver, with local COLLATE stripping.
   */
  private mapType(typeStr: string): string {
    // Strip COLLATE clause before resolving (linear time, avoids leading `\s+` backtracking)
    const trimmed = typeStr.trim();
    const cleaned = /\bCOLLATE\b/i.test(trimmed)
      ? trimmed.replace(/(?<!\s)\s+COLLATE\s+\S+/gi, '')
      : trimmed;
    return ResolveType(cleaned);
  }

  // ---------------------------------------------------------------------------
  // Boolean parameter extraction
  // ---------------------------------------------------------------------------

  /**
   * Extract parameter names that map to BOOLEAN (from BIT in T-SQL).
   * Used to fix COALESCE(p_BoolParam, 0) → COALESCE(p_BoolParam, FALSE).
   */
  private extractBooleanParams(paramsBlock: string): Set<string> {
    const boolParams = new Set<string>();
    if (!paramsBlock.trim()) return boolParams;

    const paramList = splitParams(paramsBlock);
    for (const rawParam of paramList) {
      const param = rawParam.trim();
      if (!param) continue;
      // Linear-time parse via parseProcParam (avoids polynomial `\s+[\w(),\s]+`, issue #6479).
      const parsed = parseProcParam(param);
      if (parsed && parsed.Type.trim().toUpperCase() === 'BIT') {
        boolParams.add(`p_${parsed.Name}`);
      }
    }
    return boolParams;
  }

  // ---------------------------------------------------------------------------
  // Body conversion
  // ---------------------------------------------------------------------------

  private convertProcBody(body: string, _procName: string, context: ConversionContext, booleanParams?: Set<string>): string {
    let sql = body;

    // Remove SET NOCOUNT ON
    sql = sql.replace(/\bSET\s+NOCOUNT\s+ON\s*;?/gi, '');

    // Remove outer BEGIN/END if present (linear time, avoids `\s*END\s*;?\s*$`)
    sql = sql.trim();
    const upperTrimmed = sql.toUpperCase().trimEnd();
    const upperNoSemi = upperTrimmed.endsWith(';') ? upperTrimmed.slice(0, -1).trimEnd() : upperTrimmed;
    if (upperTrimmed.startsWith('BEGIN') && upperNoSemi.endsWith('END')) {
      sql = sql.replace(/^BEGIN\s*/i, '');
      let endCut = sql.trimEnd();
      if (endCut.endsWith(';')) endCut = endCut.slice(0, -1).trimEnd();
      if (endCut.toUpperCase().endsWith('END')) {
        sql = endCut.slice(0, -3).trimEnd();
      }
    }

    // Convert identifiers
    sql = ConvertIdentifiers(sql);

    // NEWID()/NEWSEQUENTIALID() → gen_random_uuid()
    sql = sql.replace(/\bNEWID\s*\(\s*\)/gi, 'gen_random_uuid()');
    sql = sql.replace(/\bNEWSEQUENTIALID\s*\(\s*\)/gi, 'gen_random_uuid()');

    // Convert @@ROWCOUNT and @@ERROR BEFORE @variable conversion
    const hasRowcount = /@@ROWCOUNT/i.test(body);
    sql = sql.replace(/@@ROWCOUNT/gi, '_v_row_count');
    sql = sql.replace(/@@ERROR/gi, '0');

    // SELECT @a = x, @b = y FROM ... → SELECT x, y INTO @a, @b FROM ...
    sql = convertSelectAssignments(sql);

    // Convert @variable → p_variable
    sql = sql.replace(/@(\w+)/g, 'p_$1');

    // DECLARE @var type → plpgsql DECLARE block (linear-time extraction, issue #6479)
    const declares: string[] = [];
    sql = extractScalarDeclares(sql, declares, (t) => this.mapType(t));

    // Remove TABLE variable declarations
    sql = sql.replace(
      /DECLARE\s+p_\w+\s+TABLE\s*\([^)]*\)\s*;?/gis,
      ''
    );

    // SET p_var = value → p_var := value; (linear time: `[^\n;]+` has no trailing `\s*$` overlap)
    sql = sql.replace(
      /\bSET\s+(p_\w+)\s*=\s*([^\n;]+)(;?)/gi,
      (match: string, varRef: string, value: string) => {
        const trimmedValue = value.trim();
        if (!trimmedValue) return match;
        return `${varRef} := ${trimmedValue};`;
      }
    );

    // Convert identifiers again (for vars that slipped through)
    sql = ConvertIdentifiers(sql);

    // ISNULL → COALESCE
    sql = sql.replace(/\bISNULL\s*\(/gi, 'COALESCE(');

    // Fix COALESCE for BOOLEAN params: COALESCE(p_BoolParam, 0) → COALESCE(p_BoolParam, FALSE)
    // Also track declared BOOLEAN variables from the DECLARE block
    const allBoolVars = new Set<string>(booleanParams ?? []);
    for (const decl of declares) {
      const declMatch = decl.trim().match(/^(p_\w+)\s+BOOLEAN\b/i);
      if (declMatch) {
        allBoolVars.add(declMatch[1]);
      }
    }
    if (allBoolVars.size > 0) {
      for (const boolVar of allBoolVars) {
        const escaped = boolVar.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        // COALESCE(<bool>, 0|1) → COALESCE(<bool>, FALSE|TRUE)
        sql = sql.replace(
          new RegExp(`COALESCE\\(${escaped},\\s*0\\)`, 'gi'),
          `COALESCE(${boolVar}, FALSE)`
        );
        sql = sql.replace(
          new RegExp(`COALESCE\\(${escaped},\\s*1\\)`, 'gi'),
          `COALESCE(${boolVar}, TRUE)`
        );
        // T-SQL bodies routinely test boolean params/vars with `= 1` / `= 0`
        // / `<> 1` / `!= 0` etc. After converting the param type bit→boolean,
        // those comparisons become `boolean = integer` and PG rejects them at
        // call time. Coerce the integer literal to TRUE/FALSE here so the
        // function body type-checks against the now-boolean parameter.
        // Order matters: handle multi-char operators (<>, !=) before the
        // single-char `=` so `\\b<bool>\\s*=` doesn't fire on the trailing
        // `=` of `!=`.
        sql = sql.replace(new RegExp(`\\b${escaped}\\s*<>\\s*1\\b`, 'gi'), `${boolVar} <> TRUE`);
        sql = sql.replace(new RegExp(`\\b${escaped}\\s*<>\\s*0\\b`, 'gi'), `${boolVar} <> FALSE`);
        sql = sql.replace(new RegExp(`\\b${escaped}\\s*!=\\s*1\\b`, 'gi'), `${boolVar} != TRUE`);
        sql = sql.replace(new RegExp(`\\b${escaped}\\s*!=\\s*0\\b`, 'gi'), `${boolVar} != FALSE`);
        sql = sql.replace(new RegExp(`\\b${escaped}\\s*=\\s*1\\b`, 'gi'),  `${boolVar} = TRUE`);
        sql = sql.replace(new RegExp(`\\b${escaped}\\s*=\\s*0\\b`, 'gi'),  `${boolVar} = FALSE`);
      }
    }

    // "BoolCol" = 1 and alias.BoolCol = 1 → = TRUE, for columns the context knows are BOOLEAN
    sql = ConvertBooleanLiteralComparisons(sql, context.TableColumns);
    sql = convertQualifiedBooleanComparisons(sql, context.TableColumns);

    // N'string' → 'string'
    sql = sql.replace(/N'/g, "'");

    // String concat + → ||
    sql = ConvertStringConcat(sql, context?.TableColumns);

    // Common function replacements
    sql = ConvertCommonFunctions(sql);

    // DATEADD/DATEDIFF/DATEPART
    sql = ConvertDateFunctions(sql);

    // LEN → LENGTH
    sql = sql.replace(/\bLEN\s*\(/gi, 'LENGTH(');

    // SCOPE_IDENTITY()
    sql = sql.replace(/\bSCOPE_IDENTITY\s*\(\s*\)/gi, 'lastval()');

    // CHARINDEX
    sql = ConvertCharIndex(sql);

    // Type conversions in CAST
    sql = ConvertCastTypes(sql);

    // Remove COLLATE
    sql = RemoveCollate(sql);

    // PRINT → RAISE NOTICE
    sql = sql.replace(/\bPRINT\s+'([^']*)'/gi, "RAISE NOTICE '$1'");
    sql = sql.replace(/\bPRINT\s+N'([^']*)'/gi, "RAISE NOTICE '$1'");
    sql = sql.replace(/\bPRINT\s+(\w+)/gi, "RAISE NOTICE '%', $1");

    // RAISERROR → RAISE EXCEPTION
    sql = sql.replace(
      /\bRAISERROR\s*\(\s*'([^']*)'[^)]*\)\s*;?/gi,
      "RAISE EXCEPTION '$1';"
    );

    // ERROR_MESSAGE, ERROR_STATE, etc.
    sql = sql.replace(/\bERROR_MESSAGE\s*\(\s*\)/gi, 'SQLERRM');
    sql = sql.replace(/\bERROR_STATE\s*\(\s*\)/gi, '0');
    sql = sql.replace(/\bERROR_PROCEDURE\s*\(\s*\)/gi, "''");
    sql = sql.replace(/\bERROR_NUMBER\s*\(\s*\)/gi, '0');
    sql = sql.replace(/\bERROR_LINE\s*\(\s*\)/gi, '0');

    // Remove OUTPUT INSERTED patterns (linear time: guard + `(?<!\s)` avoids leading `\s*` ReDoS)
    if (/\bOUTPUT\b/i.test(sql)) {
      sql = sql.replace(/(?<!\s)\s*OUTPUT\s+INSERTED\.\*\s+INTO\s+p_\w+/gi, '');
      sql = sql.replace(/(?<!\s)\s*OUTPUT\s+INSERTED\."?\w+"?\s+INTO\s+p_\w+/gi, '');
      sql = sql.replace(/(?<!\s)\s*OUTPUT\s+INSERTED\.\*/gi, '');
    }

    // Remove table variable INSERT INTO (linear time)
    if (/\bINSERT\s+INTO\s+p_/i.test(sql)) {
      sql = sql.replace(/(?<!\s)\s*INSERT\s+INTO\s+p_\w+\s*\([^)]*\)\s*/gi, '');
    }

    // Replace SELECT FROM p_InsertedRow with p_ID
    sql = sql.replace(/SELECT\s+\*\s+FROM\s+p_\w+Row\b/gi, '');
    sql = sql.replace(/\(\s*SELECT\s+"?\w+"?\s+FROM\s+p_\w+Row\b\s*\)/gi, 'p_ID');
    sql = sql.replace(/SELECT\s+"?\w+"?\s+FROM\s+p_\w+Row\b/gi, 'p_ID');

    // Add semicolons after WHERE "ID" = p_ID (non-overlapping `[ \t]*\n` avoids polynomial `\s*\n\s*\n`)
    sql = sql.replace(
      /(WHERE\s+"ID"\s*=\s*p_\w+)[ \t]*\n([ \t]*\n[ \t]*(?:--|GET|IF))/gi,
      '$1;\n$2'
    );
    sql = sql.replace(
      /(DELETE\s+FROM\s+__mj\."\w+"\s+WHERE\s+"ID"\s*=\s*p_\w+)[ \t]*\n([ \t]*\n[ \t]*(?:--|GET|IF))/gi,
      '$1;\n$2'
    );

    // Convert rowcount IF block pattern
    if (hasRowcount) {
      sql = convertRowcountIfBlock(sql);
    }

    // Declare _v_row_count only if still referenced after rowcount block conversion
    // (IF @@ROWCOUNT = 0 CRUD checks convert directly to PL/pgSQL IF NOT FOUND).
    if (/\b_v_row_count\b/.test(sql)) {
      declares.unshift('    _v_row_count INTEGER;');
    }

    // Convert standalone SELECT * FROM → RETURN QUERY SELECT * FROM
    sql = sql.replace(
      /^([ \t]+)(SELECT\s+(?:DISTINCT\s+)?\*\s+FROM\s+)/gim,
      '$1RETURN QUERY $2'
    );

    // Convert SELECT NULL/p_var AS "ID" → RETURN QUERY SELECT
    sql = sql.replace(
      /^([ \t]+)(SELECT\s+(?:NULL|p_\w+)\s+AS\s+"?\w+"?)/gim,
      '$1RETURN QUERY $2'
    );

    // TOP N → LIMIT N
    sql = ConvertTopToLimit(sql);

    // Convert T-SQL cursor loops → PG FOR...LOOP
    sql = convertCursorLoops(sql);

    // Convert EXEC proc → PERFORM proc()
    sql = convertExecCalls(sql, context);

    // Convert BEGIN TRY/CATCH → EXCEPTION blocks
    sql = convertBeginTryCatch(sql);

    // IIF → CASE WHEN
    sql = ConvertIIF(sql);

    // suser_name() / user_name() → current_user
    sql = sql.replace(/\bsuser_s?name\s*\(\s*\)/gi, 'current_user');
    sql = sql.replace(/\buser_name\s*\(\s*\)/gi, 'current_user');

    // TRY_CONVERT(type, expr) and CONVERT(type, expr) → CAST(expr AS type) (linear balanced-paren scan, #6479)
    sql = replaceTwoArgCastCalls(sql, 'TRY_CONVERT', (t) => this.mapType(t));
    sql = replaceTwoArgCastCalls(sql, 'CONVERT', (t) => this.mapType(t));

    // IF ... BEGIN ... END → IF ... THEN ... END IF
    sql = convertIfBlocks(sql);

    // Fix multi-line RETURN QUERY SELECT
    sql = fixCrudIfElsePattern(sql);

    // Add missing trailing semicolons in linear time (avoids polynomial `[^\n;]+?\s*$`, #6479)
    sql = addMissingSemicolons(sql);

    // If cursor loops generated FOR _rec IN, add _rec RECORD to declares
    if (sql.includes('FOR _rec IN')) {
      declares.unshift('    _rec RECORD;');
    }

    // Build DECLARE block
    let declareBlock = '';
    if (declares.length > 0) {
      // Truncate long variable names to 63 chars (PostgreSQL identifier limit)
      const truncatedDeclares: string[] = [];
      for (let d of declares) {
        const parts = d.trim().split(/\s+/);
        if (parts.length >= 1 && parts[0].length > 63) {
          const oldName = parts[0];
          const h = simpleHash(oldName);
          const newName = oldName.slice(0, 57) + '_' + h;
          sql = sql.split(oldName).join(newName);
          d = d.split(oldName).join(newName);
        }
        truncatedDeclares.push(d);
      }

      // Remove duplicate declarations
      const seen = new Set<string>();
      const uniqueDeclares: string[] = [];
      for (const d of truncatedDeclares) {
        const key = d.trim().split(/\s+/)[0]; // first word (variable name)
        if (!seen.has(key)) {
          seen.add(key);
          uniqueDeclares.push(d);
        }
      }
      declareBlock = 'DECLARE\n' + uniqueDeclares.join('\n') + '\n';
    }

    return declareBlock + 'BEGIN\n' + sql.trim() + '\nEND';
  }

  // ---------------------------------------------------------------------------
  // Return type detection
  // ---------------------------------------------------------------------------

  private determineReturnType(body: string, procName: string, context: ConversionContext, paramsBlock = ''): string {
    // Check for SELECT * FROM __mj.vwViewName → RETURNS SETOF (linear scan, #6479)
    const viewName = findReturnedViewName(body);
    if (viewName) {
      // A handful of CRUD sprocs reference views for deprecated entities that no
      // migration creates. PG resolves the SETOF return type at CREATE time, so
      // emitting them fails the apply. Skip these specific orphans (gate-approved
      // INTENTIONAL marker) rather than emit broken DDL.
      if (ORPHANED_RETURN_VIEWS.has(viewName)) {
        return `-- SKIPPED (INTENTIONAL): ${procName} — return view __mj."${viewName}" is a deprecated/orphaned entity view not created by any migration (PG requires the RETURNS SETOF view to exist at function-CREATE time)`;
      }
      // Emit the sproc regardless of whether the view is in this file — it
      // typically lives in the baseline or an earlier migration, and by the
      // time this migration runs sequentially the view already exists in the
      // database. Skipping here silently drops sproc regens needed after
      // column additions (e.g. v5.15 SupportsPrefill broke spCreateAIModel),
      // which then causes later Metadata_Sync migrations to fail when they
      // try to PERFORM the sproc with the new signature.
      return `RETURNS SETOF __mj."${viewName}" AS`;
    }

    // Delete procs return SELECT @ID AS [ID] or SELECT NULL AS [ID] (linear scan, #6479)
    if (hasSelectAsId(body)) {
      return 'RETURNS TABLE("_result_id" UUID) AS';
    }

    // Scalar result set: `SELECT @var AS Alias` (or a literal / @@ROWCOUNT) — a
    // single projected column aliased to something other than ID. T-SQL procs use
    // this to hand a status / row-count back to the caller. The body converter turns
    // it into `RETURN QUERY SELECT ...`, which PG rejects unless the function is
    // SETOF/TABLE — so we MUST declare RETURNS TABLE(...) here (declaring VOID would
    // produce "cannot use RETURN QUERY in a non-SETOF function" at apply time).
    const scalarMatch = body.match(/SELECT\s+(@@?\w+|NULL|\d+)\s+AS\s+\[?"?(\w+)"?\]?\s*;/i);
    if (scalarMatch) {
      const colType = this.inferScalarColumnType(scalarMatch[1], body);
      return `RETURNS TABLE("${scalarMatch[2]}" ${colType}) AS`;
    }

    // Single-write CodeGen spUpdate (MJ 6.3): returns named columns from the BASE TABLE rather than
    // `SELECT * FROM vwX`. A typed RETURNS TABLE is required — SETOF RECORD needs a column definition
    // list at every call site, which the data provider never supplies.
    const projection = this.baseTableProjectionColumns(body, paramsBlock);
    if (projection) {
      const cols = projection.map((c) => `"${c.Name}" ${c.Type}`).join(', ');
      return `RETURNS TABLE(${cols}) AS`;
    }

    // If there's any SELECT that returns rows
    const upperBody = body.toUpperCase();
    if (/\bSELECT\b/.test(upperBody) && !/SELECT\s+@/.test(upperBody)) {
      return 'RETURNS SETOF RECORD AS';
    }

    return 'RETURNS VOID AS';
  }

  /**
   * The typed result columns of a CRUD procedure that returns named columns from its base table — the
   * single-write `spUpdate` shape CodeGen emits from MJ 6.3:
   *
   * ```sql
   * IF @@ROWCOUNT = 0
   *     SELECT TOP 0 [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM [__mj].[T] WHERE 1=0
   * ELSE
   *     SELECT [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM [__mj].[T] WHERE [ID] = @ID
   * ```
   *
   * Types come from what the shape guarantees: the `__mj_*` timestamps are TIMESTAMPTZ, and every
   * other projected column is a primary-key column, which the procedure takes as a parameter of the
   * same name. Returns null when the body is not this shape or any column's type can't be resolved,
   * so the caller falls back to its older handling rather than emitting a guessed type.
   */
  private baseTableProjectionColumns(body: string, paramsBlock: string): { Name: string; Type: string }[] | null {
    if (!/@@ROWCOUNT/i.test(body)) return null;
    const select = body.match(
      /\bSELECT\s+((?:\[\w+\]\s*,\s*)*\[\w+\])\s+FROM\s+\[?__mj\]?\.\[?(?!vw)\w+\]?\s+WHERE\s+(?!1\s*=\s*0)/i,
    );
    if (!select) return null;
    const names = [...select[1].matchAll(/\[(\w+)\]/g)].map((m) => m[1]);
    // The CodeGen signature: it always returns the row's new __mj_UpdatedAt. Requiring it keeps a
    // hand-written procedure that happens to select from a table out of this path.
    if (!names.some((n) => /^__mj_UpdatedAt$/i.test(n))) return null;
    const params = splitParams(paramsBlock);
    const columns: { Name: string; Type: string }[] = [];
    for (const name of names) {
      const type = this.projectedColumnType(name, params);
      if (!type) return null;
      columns.push({ Name: name, Type: type });
    }
    return columns;
  }

  /** The PG type of one projected column, or null when neither rule in {@link baseTableProjectionColumns} applies. */
  private projectedColumnType(name: string, params: string[]): string | null {
    if (/^__mj_(?:CreatedAt|UpdatedAt)$/i.test(name)) return 'TIMESTAMPTZ';
    const param = params
      .map((p) => p.trim().match(/^@(\w+)\s+([\w]+(?:\s*\(\s*(?:\d+|MAX)\s*(?:,\s*\d+\s*)?\))?)/i))
      .find((m) => m !== null && m[1].toLowerCase() === name.toLowerCase());
    return param ? this.mapType(param[2]) : null;
  }

  /**
   * Infer the PG column type for a scalar `SELECT <expr> AS Alias` result set.
   * `@@ROWCOUNT`, integer literals, and NULL default to INTEGER (the row-count case);
   * a `@var` is resolved from its `DECLARE @var <type>` in the source body. Falls back
   * to INTEGER when the declaration can't be found — these scalar returns are almost
   * always counts/flags, and INTEGER is the safe, common case.
   */
  private inferScalarColumnType(expr: string, body: string): string {
    if (/^@@/.test(expr) || /^\d+$/.test(expr) || /^NULL$/i.test(expr)) {
      return 'INTEGER';
    }
    const varName = expr.replace(/^@/, '');
    const declMatch = body.match(
      new RegExp(`DECLARE\\s+@${varName}\\s+([A-Za-z0-9_]+(?:\\s*\\(\\s*\\d+\\s*(?:,\\s*\\d+\\s*)?\\))?)`, 'i'),
    );
    return declMatch ? ResolveType(declMatch[1].trim()) : 'INTEGER';
  }
}

// =============================================================================
// Standalone helper functions
// =============================================================================

/** Split parameter list on commas respecting parentheses depth */
function splitParams(str: string): string[] {
  const params: string[] = [];
  let depth = 0;
  const current: string[] = [];

  for (const char of str) {
    if (char === '(') {
      depth++;
      current.push(char);
    } else if (char === ')') {
      depth--;
      current.push(char);
    } else if (char === ',' && depth === 0) {
      params.push(current.join(''));
      current.length = 0;
    } else {
      current.push(char);
    }
  }

  if (current.length > 0) {
    params.push(current.join(''));
  }

  return params;
}

/**
 * `alias.BoolCol = 1` → `alias."BoolCol" = TRUE` for columns the context knows are BOOLEAN.
 * Covers the column refs without brackets that a hand-written body uses, which
 * ConvertBooleanLiteralComparisons (quoted names only) does not match.
 */
function convertQualifiedBooleanComparisons(sql: string, tableColumns: Map<string, Map<string, string>>): string {
  const boolNames = CollectBooleanColumnNames(tableColumns);
  if (boolNames.size === 0) return sql;
  return TransformCodeOnly(sql, (code) =>
    code.replace(
      /\b(\w+)\.([A-Za-z_]\w*)\s*(=|<>|!=)\s*([01])(?![\w.])/g,
      (match: string, alias: string, col: string, op: string, val: string) =>
        boolNames.has(col.toLowerCase()) ? `${alias}."${col}" ${op} ${val === '1' ? 'TRUE' : 'FALSE'}` : match,
    ),
  );
}

/** True when any parameter in a T-SQL parameter list is declared OUTPUT. */
function hasOutputParams(paramsBlock: string): boolean {
  return splitParams(paramsBlock).some(isOutputParam);
}

/**
 * Splits one T-SQL parameter declaration (`@Name type [= default] [OUTPUT|OUT]`) into its name,
 * type and default. Returns null when it is not one: no `@name`, a type with characters other than
 * word characters, parentheses, commas and whitespace, or an `=` with nothing after it. Parsed by
 * hand rather than with one regex, whose overlapping whitespace quantifiers backtrack polynomially.
 */
function parseProcParam(param: string): { Name: string; Type: string; Default: string | null } | null {
  const head = /^@(\w+)\s/.exec(param);
  if (!head) return null;
  let rest = param.slice(head[0].length).trim();
  const output = /\s(?:OUTPUT|OUT)$/i.exec(rest);
  if (output) rest = rest.slice(0, output.index).trimEnd();

  const eq = rest.indexOf('=');
  const type = (eq === -1 ? rest : rest.slice(0, eq)).trim();
  const defaultValue = eq === -1 ? null : rest.slice(eq + 1).trim();
  if (!type || !/^[\w(),\s]+$/.test(type) || defaultValue === '') return null;
  return { Name: head[1], Type: type, Default: defaultValue };
}

/** True when a T-SQL parameter declaration ends with the OUTPUT or OUT keyword. */
function isOutputParam(param: string): boolean {
  const words = param.trim().split(/\s+/);
  return words.length > 1 && /^(?:OUTPUT|OUT)$/i.test(words[words.length - 1]);
}

// -----------------------------------------------------------------------------
// SELECT @var = expr → SELECT expr INTO @var
// -----------------------------------------------------------------------------

/** `SELECT` (with an optional `TOP n`) whose select list starts with a variable assignment. */
const SELECT_ASSIGNMENT_HEAD = /\bSELECT(\s+(?:TOP\s*(?:\(\s*\d+\s*\)|\d+)\s+)?)(?=@\w+\s*=)/gi;
/** One `@var =` item at the start of the text, with the whitespace before it. */
const ASSIGNMENT_ITEM = /^(\s*)@(\w+)\s*=/;
/** Clauses that end a select list. */
const SELECT_LIST_END = /^(?:FROM|WHERE|GROUP\s+BY|ORDER\s+BY|HAVING|UNION|EXCEPT|INTERSECT|OPTION)\b/i;
/** Keywords that start a new statement when they begin a line. */
const STATEMENT_START =
  /^(?:SELECT|SET|IF|ELSE|BEGIN|END|DECLARE|EXEC|EXECUTE|INSERT|UPDATE|DELETE|MERGE|RETURN|WHILE|PRINT|RAISERROR|THROW|FETCH|OPEN|CLOSE|DEALLOCATE|WITH|COMMIT|ROLLBACK|BREAK|CONTINUE|TRUNCATE)\b/i;

/** Where one select-list expression ends, and what ends it. */
interface SelectItemEnd {
  End: number;
  /** A comma follows, so another item comes next. */
  More: boolean;
  /** The SELECT statement ends here, with no semicolon. */
  NewStatement: boolean;
}

/**
 * Rewrites T-SQL variable-assignment SELECTs as PL/pgSQL `SELECT ... INTO`:
 * `SELECT @a = x, @b = y FROM t` → `SELECT x, y INTO @a, @b FROM t`. In PostgreSQL the
 * T-SQL form is a list of comparisons with no destination. Strings and comments are not changed.
 */
function convertSelectAssignments(sql: string): string {
  let out = '';
  let last = 0;
  for (const m of sql.matchAll(SELECT_ASSIGNMENT_HEAD)) {
    const start = m.index ?? 0;
    if (start < last || isInsideNonCode(sql, start)) continue;
    const rewritten = rewriteAssignmentList(sql, start + m[0].length);
    if (!rewritten) continue;
    out += sql.slice(last, start) + 'SELECT' + m[1] + rewritten.Text;
    last = rewritten.End;
  }
  return out + sql.slice(last);
}

/**
 * Rewrites the `@var = expr, ...` select list that starts at `start` as `expr, ... INTO @var, ...`.
 * Returns the new text and the index where the list ends, or null when an item is not an assignment.
 */
function rewriteAssignmentList(sql: string, start: number): { Text: string; End: number } | null {
  const vars: string[] = [];
  const exprs: string[] = [];
  let pos = start;
  for (;;) {
    const item = ASSIGNMENT_ITEM.exec(sql.slice(pos));
    if (!item) return null;
    const exprStart = pos + item[0].length;
    const scan = scanSelectItem(sql, exprStart);
    const raw = sql.slice(exprStart, scan.End);
    vars.push(`@${item[2]}`);
    exprs.push(item[1] + raw.trim());
    if (scan.More) {
      pos = scan.End + 1;
      continue;
    }
    const trailing = raw.match(/\s*$/)?.[0] ?? '';
    const into = intoClause(vars, trailing) + (scan.NewStatement ? ';' : '');
    return { Text: exprs.join(',') + into + trailing, End: scan.End };
  }
}

/** The INTO clause, on its own line when the select list ends with a line break. */
function intoClause(vars: string[], trailing: string): string {
  const list = `INTO ${vars.join(', ')}`;
  if (!trailing.includes('\n')) return ` ${list}`;
  return `\n${trailing.slice(trailing.lastIndexOf('\n') + 1)}${list}`;
}

/**
 * Scans one select-list expression from `start` to the comma, clause, semicolon or new
 * statement that ends it. Parentheses, CASE ... END, strings and comments do not end it.
 */
function scanSelectItem(sql: string, start: number): SelectItemEnd {
  let depth = 0;
  let caseDepth = 0;
  for (let i = start; i < sql.length; i++) {
    const skipped = skipNonCode(sql, i);
    if (skipped > i) {
      i = skipped - 1;
      continue;
    }
    const ch = sql[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      if (depth === 0) return { End: i, More: false, NewStatement: false };
      depth--;
    } else if (depth === 0 && (ch === ',' || ch === ';')) {
      return { End: i, More: ch === ',', NewStatement: false };
    } else if (depth === 0 && isWordStart(sql, i)) {
      const word = sql.slice(i, i + 40);
      if (/^CASE\b/i.test(word)) caseDepth++;
      else if (caseDepth > 0) caseDepth -= /^END\b/i.test(word) ? 1 : 0;
      else if (SELECT_LIST_END.test(word)) return { End: i, More: false, NewStatement: false };
      else if (isLineStart(sql, i) && STATEMENT_START.test(word)) return { End: i, More: false, NewStatement: true };
    }
  }
  return { End: sql.length, More: false, NewStatement: true };
}

/** Index after the string literal, quoted identifier or comment that starts at `i`; `i` when none does. */
function skipNonCode(sql: string, i: number): number {
  if (sql[i] === "'" || sql[i] === '"') return skipQuoted(sql, i, sql[i]);
  if (sql.startsWith('--', i)) {
    const nl = sql.indexOf('\n', i);
    return nl === -1 ? sql.length : nl;
  }
  if (sql.startsWith('/*', i)) {
    const close = sql.indexOf('*/', i + 2);
    return close === -1 ? sql.length : close + 2;
  }
  return i;
}

/** Index after the quoted run that starts at `i`. A doubled quote is an escaped quote. */
function skipQuoted(sql: string, i: number, quote: string): number {
  for (let j = i + 1; j < sql.length; j++) {
    if (sql[j] !== quote) continue;
    if (sql[j + 1] === quote) {
      j++;
      continue;
    }
    return j + 1;
  }
  return sql.length;
}

/** True when `index` is inside a string literal, quoted identifier or comment. */
function isInsideNonCode(sql: string, index: number): boolean {
  let i = 0;
  while (i < index) {
    const skipped = skipNonCode(sql, i);
    if (skipped > index) return true;
    i = skipped > i ? skipped : i + 1;
  }
  return false;
}

/** True when a word starts at `i` (not inside an identifier, variable or qualified name). */
function isWordStart(sql: string, i: number): boolean {
  return /[A-Za-z_]/.test(sql[i]) && (i === 0 || !/[\w@#$.]/.test(sql[i - 1]));
}

/** True when only spaces or tabs come before `i` on its line. */
function isLineStart(sql: string, i: number): boolean {
  return /^[ \t]*$/.test(sql.slice(sql.lastIndexOf('\n', i - 1) + 1, i));
}

/** Convert default value expressions from T-SQL to PostgreSQL */
function convertDefault(defaultStr: string): string {
  let d = defaultStr.trim();

  // Remove outer parens: DEFAULT ((0)) → DEFAULT 0
  while (d.startsWith('(') && d.endsWith(')')) {
    const inner = d.slice(1, -1);
    let depth = 0;
    let balanced = true;
    for (const c of inner) {
      if (c === '(') depth++;
      else if (c === ')') depth--;
      if (depth < 0) {
        balanced = false;
        break;
      }
    }
    if (balanced && depth === 0) {
      d = inner;
    } else {
      break;
    }
  }

  const upper = d.toUpperCase().trim();

  if (upper === 'NEWSEQUENTIALID()' || upper === 'NEWID()') return 'gen_random_uuid()';
  if (['GETDATE()', 'GETUTCDATE()', 'SYSDATETIMEOFFSET()', 'SYSUTCDATETIME()'].includes(upper)) return 'NOW()';
  if (['SUSER_SNAME()', 'SUSER_NAME()', 'SYSTEM_USER', 'CURRENT_USER'].includes(upper)) return 'current_user';
  if (upper === '0') return 'FALSE';
  if (upper === '1') return 'TRUE';

  // N'string' → 'string'
  d = d.replace(/N'/g, "'");

  return d;
}

/**
 * Simple hash producing the first 6 hex characters.
 * Used for truncating long PostgreSQL identifiers (>63 chars).
 */
function simpleHash(str: string): string {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash; // Convert to 32-bit integer
  }
  // Convert to unsigned hex and take first 6 chars
  const hex = (hash >>> 0).toString(16).padStart(8, '0');
  return hex.slice(0, 6);
}

// =============================================================================
// Linear-time helpers (issue #6479 — guaranteed O(n), no polynomial backtracking)
// =============================================================================

/** Single SQL type specification (linear, non-overlapping). */
const SCALAR_TYPE_RE = /^[A-Za-z_]\w*(?:\s*\(\s*(?:\d+|MAX)(?:\s*,\s*\d+)?\s*\))?(?:\s+COLLATE\s+\S+)?$/i;

/**
 * Extract T-SQL scalar `DECLARE p_var <type> [= <default>][;]` statements into `declares`
 * in linear time, leaving `DECLARE p_var TABLE (...)` untouched for table-variable stripping.
 */
function extractScalarDeclares(
  sql: string,
  declares: string[],
  mapType: (t: string) => string,
): string {
  // Pass 1: semicolon-terminated DECLAREs (may appear inline or on their own line)
  const headRe = /\bDECLARE\s+p_(\w+)\s+/gi;
  let out = '';
  let lastIdx = 0;
  let m: RegExpExecArray | null;
  while ((m = headRe.exec(sql)) !== null) {
    if (m.index < lastIdx) continue;
    const afterHead = m.index + m[0].length;
    const semiIdx = sql.indexOf(';', afterHead);
    if (semiIdx === -1) continue;
    const rest = sql.slice(afterHead, semiIdx);
    const eqIdx = rest.indexOf('=');
    const typePart = (eqIdx === -1 ? rest : rest.slice(0, eqIdx)).trim();
    const defaultPart = eqIdx === -1 ? undefined : rest.slice(eqIdx + 1).trim();

    if (
      !typePart ||
      /^TABLE\b/i.test(typePart) ||
      !SCALAR_TYPE_RE.test(typePart) ||
      (eqIdx !== -1 && (!defaultPart || defaultPart.includes('\n')))
    ) {
      continue;
    }

    const pgType = mapType(typePart);
    let decl = `    p_${m[1]} ${pgType}`;
    if (defaultPart !== undefined) {
      decl += ` := ${convertDefault(defaultPart)}`;
    }
    decl += ';';
    declares.push(decl);

    out += sql.slice(lastIdx, m.index);
    lastIdx = semiIdx + 1;
    headRe.lastIndex = lastIdx;
  }
  const afterPass1 = lastIdx === 0 ? sql : out + sql.slice(lastIdx);

  // Pass 2: line-based DECLAREs without trailing semicolon (with or without `= default`)
  const lineDeclRe = /^DECLARE\s+p_(\w+)\s+([A-Za-z_]\w*(?:\s*\(\s*(?:\d+|MAX)(?:\s*,\s*\d+)?\s*\))?)(?:\s*=\s*(.+))?$/i;
  const lines = afterPass1.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const lm = lineDeclRe.exec(trimmed);
    if (!lm) continue;
    const varName = lm[1];
    const varType = lm[2].trim();
    if (/^TABLE$/i.test(varType)) continue;
    const pgType = mapType(varType);
    const defaultVal = lm[3]?.trim();
    if (defaultVal) {
      declares.push(`    p_${varName} ${pgType} := ${convertDefault(defaultVal)};`);
    } else {
      declares.push(`    p_${varName} ${pgType};`);
    }
    lines[i] = '';
  }
  return lines.join('\n');
}

/**
 * Replace 2-argument `FUNC(type, expr)` calls (`TRY_CONVERT` / `CONVERT`) with
 * `CAST(expr AS mappedType)` using a linear balanced-paren scanner (issue #6479).
 */
function replaceTwoArgCastCalls(
  sql: string,
  funcName: string,
  mapType: (t: string) => string,
): string {
  const re = new RegExp(`\\b${funcName}\\s*\\(`, 'gi');
  let out = '';
  let lastIdx = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql)) !== null) {
    const openIdx = m.index + m[0].length - 1;
    let depth = 1;
    let inStr = false;
    let commaIdx = -1;
    let commaCount = 0;
    let closeIdx = -1;
    for (let i = openIdx + 1; i < sql.length; i++) {
      const ch = sql[i];
      if (inStr) {
        if (ch === "'" && sql[i + 1] === "'") { i++; continue; }
        if (ch === "'") inStr = false;
        continue;
      }
      if (ch === "'") { inStr = true; continue; }
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) { closeIdx = i; break; }
      } else if (ch === ',' && depth === 1) {
        commaCount++;
        if (commaCount === 1) commaIdx = i;
      }
    }
    if (closeIdx === -1 || commaCount !== 1 || commaIdx === -1) {
      continue;
    }
    const typeRef = sql.slice(openIdx + 1, commaIdx).trim();
    const expr = sql.slice(commaIdx + 1, closeIdx).trim();
    if (!typeRef || !expr || !/^[\w(),\s]+$/.test(typeRef)) {
      continue;
    }
    out += sql.slice(lastIdx, m.index) + `CAST(${expr} AS ${mapType(typeRef)})`;
    lastIdx = closeIdx + 1;
    re.lastIndex = lastIdx;
  }
  return lastIdx === 0 ? sql : out + sql.slice(lastIdx);
}

/**
 * Find the byte index of the first `--` line comment outside single-quoted strings,
 * or `-1` if the line has no `--` comment. Strictly O(n).
 */
function findLineCommentStart(line: string): number {
  let inStr = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inStr) {
      if (ch === "'" && line[i + 1] === "'") {
        i++;
      } else if (ch === "'") {
        inStr = false;
      }
      continue;
    }
    if (ch === "'") {
      inStr = true;
    } else if (ch === '-' && line[i + 1] === '-') {
      return i;
    }
  }
  return -1;
}

/**
 * Append a `;` to the end of the SQL code on `line` (before any trailing `--` comment).
 */
function appendSemicolonToLine(line: string): string {
  const commentIdx = findLineCommentStart(line);
  if (commentIdx === -1) {
    return line.trimEnd() + ';';
  }
  const codePart = line.slice(0, commentIdx).trimEnd();
  const gap = line.slice(codePart.length, commentIdx);
  return `${codePart};${gap}${line.slice(commentIdx)}`;
}

/**
 * Update running parenthesis and CASE expression nesting depth for a single line
 * (outside single-quoted strings and `--` comments) in strictly O(n) time.
 */
function updateLineDepths(line: string, state: { parenDepth: number; caseDepth: number }): void {
  const commentIdx = findLineCommentStart(line);
  const limit = commentIdx === -1 ? line.length : commentIdx;
  let inStr = false;
  let i = 0;
  while (i < limit) {
    const ch = line[i];
    if (inStr) {
      if (ch === "'" && i + 1 < limit && line[i + 1] === "'") {
        i += 2;
      } else {
        if (ch === "'") inStr = false;
        i++;
      }
      continue;
    }
    if (ch === "'") {
      inStr = true;
      i++;
      continue;
    }
    if (ch === '(') {
      state.parenDepth++;
      i++;
      continue;
    }
    if (ch === ')') {
      if (state.parenDepth > 0) state.parenDepth--;
      i++;
      continue;
    }
    if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_') {
      const start = i;
      i++;
      while (i < limit && /[\w$]/.test(line[i])) i++;
      const word = line.slice(start, i).toUpperCase();
      if (word === 'CASE') {
        state.caseDepth++;
      } else if (word === 'END' && state.caseDepth > 0) {
        // Peek at the next word on this line to distinguish `END IF` / `END LOOP` from `CASE ... END`
        let j = i;
        while (j < limit && (line[j] === ' ' || line[j] === '\t')) j++;
        const nextStart = j;
        while (j < limit && /[\w$]/.test(line[j])) j++;
        const nextWord = line.slice(nextStart, j).toUpperCase();
        if (nextWord !== 'IF' && nextWord !== 'LOOP') {
          state.caseDepth--;
        }
      }
      continue;
    }
    i++;
  }
}

/**
 * Precompute the index of the next non-blank line (and optionally next non-comment code line)
 * after every line `i`, in a single O(n) reverse pass.
 */
function buildNextLineIndex(lines: string[], skipComments: boolean): Int32Array {
  const next = new Int32Array(lines.length);
  let lastSeen = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    next[i] = lastSeen;
    const trimmed = lines[i].trim();
    if (trimmed.length > 0 && (!skipComments || !trimmed.startsWith('--'))) {
      lastSeen = i;
    }
  }
  return next;
}

/**
 * Add missing trailing semicolons to single-line and multi-line DELETE / UPDATE / INSERT /
 * SELECT / RETURN QUERY statements and lines preceding PL/pgSQL statement or block boundaries
 * in strictly linear O(n) time (issue #6479).
 */
function addMissingSemicolons(sql: string): string {
  const lines = sql.split('\n');
  const nextNonBlank = buildNextLineIndex(lines, false);
  const nextCodeLine = buildNextLineIndex(lines, true);

  // Pass 1: single-line statement endings
  for (let i = 0; i < lines.length; i++) {
    const commentIdx = findLineCommentStart(lines[i]);
    const codeEnd = (commentIdx === -1 ? lines[i] : lines[i].slice(0, commentIdx)).trimEnd();
    if (!codeEnd || codeEnd.endsWith(';')) continue;
    const trimmed = codeEnd.trimStart();

    // Standalone DELETE FROM __mj."T" WHERE ... (or DELETE FROM with subquery ending in `)`)
    if (/^DELETE\s+FROM\s+__mj\."?\w+"?\s+WHERE\s+\S/i.test(trimmed)) {
      if (!codeEnd.includes(';') || codeEnd.endsWith(')')) {
        lines[i] = appendSemicolonToLine(lines[i]);
        continue;
      }
    }

    // Standalone WHERE line ending with p_var, unless next non-blank line continues with AND/OR
    if (/^WHERE\s+/i.test(trimmed) && !codeEnd.includes(';') && /\bp_\w+$/.test(codeEnd)) {
      const nextIdx = nextNonBlank[i];
      const nextTrimmed = nextIdx >= 0 ? lines[nextIdx].trimStart() : '';
      if (!/^(?:AND|OR)\b/i.test(nextTrimmed)) {
        lines[i] = appendSemicolonToLine(lines[i]);
        continue;
      }
    }

    // Standalone single-line UPDATE __mj."T" SET ... WHERE ...
    if (
      /^UPDATE\s+__mj\."?\w+"?\s+SET\s+/i.test(trimmed) &&
      !codeEnd.includes(';') &&
      /\bWHERE\s+\S/i.test(trimmed)
    ) {
      lines[i] = appendSemicolonToLine(lines[i]);
      continue;
    }

    // RETURN QUERY SELECT * FROM __mj."T" WHERE ...
    if (
      /\bRETURN\s+QUERY\s+SELECT\s+\*\s+FROM\s+__mj\."\w+"\s+WHERE\s+\S/i.test(codeEnd) &&
      !codeEnd.includes(';')
    ) {
      lines[i] = appendSemicolonToLine(lines[i]);
    }
  }

  // Pass 2: multi-line DML/query statements and lines immediately before PL/pgSQL boundaries
  const depthState = { parenDepth: 0, caseDepth: 0 };
  let inDmlOrQuery = false;

  for (let i = 0; i < lines.length; i++) {
    const commentIdx = findLineCommentStart(lines[i]);
    const codeEnd = (commentIdx === -1 ? lines[i] : lines[i].slice(0, commentIdx)).trimEnd();
    const trimmed = codeEnd.trimStart();

    if (!trimmed) continue;

    if (
      depthState.parenDepth === 0 &&
      depthState.caseDepth === 0 &&
      /^(?:DELETE|UPDATE|INSERT|RETURN\s+QUERY|SELECT|PERFORM)\b/i.test(trimmed)
    ) {
      inDmlOrQuery = true;
    }

    updateLineDepths(lines[i], depthState);

    if (codeEnd.endsWith(';')) {
      inDmlOrQuery = false;
      continue;
    }

    if (depthState.parenDepth !== 0 || depthState.caseDepth !== 0) {
      continue;
    }

    // Control-flow / block headers and incomplete clause starters must never receive a semicolon
    if (
      /^(?:BEGIN|DECLARE|EXCEPTION|ELSE|ELSIF|IF|FOR|WHILE|LOOP|THEN|WHEN|END(?:\s+IF|\s+LOOP)?)\b/i.test(trimmed) ||
      /^(?:DELETE(?:\s+FROM)?|UPDATE|INSERT(?:\s+INTO)?|SET|FROM|WHERE|VALUES|INTO|AND|OR|SELECT|UNION(?:\s+ALL)?)$/i.test(trimmed) ||
      codeEnd.endsWith(',') ||
      codeEnd.endsWith('(')
    ) {
      continue;
    }

    const nextNbIdx = nextNonBlank[i];
    const nextNbTrimmed = nextNbIdx >= 0 ? lines[nextNbIdx].trimStart() : '';
    const nextCodeIdx = nextCodeLine[i];
    const nextCodeTrimmed = nextCodeIdx >= 0 ? lines[nextCodeIdx].trimStart() : '';

    // Closing `)` before ELSE / END IF / comment / RETURN / GET
    if (codeEnd.endsWith(')') && /^(?:ELSE|END\s+IF|--|RETURN|GET)\b/i.test(nextNbTrimmed)) {
      lines[i] = appendSemicolonToLine(lines[i]);
      inDmlOrQuery = false;
      continue;
    }

    // Line immediately before `END;`
    if (!codeEnd.includes(';') && /^END;/.test(nextNbTrimmed)) {
      lines[i] = appendSemicolonToLine(lines[i]);
      inDmlOrQuery = false;
      continue;
    }

    // Active multi-line DELETE / UPDATE / INSERT / SELECT / RETURN QUERY / PERFORM ending before
    // a new PL/pgSQL statement or block boundary (or end of procedure body)
    if (
      inDmlOrQuery &&
      (nextCodeIdx === -1 ||
        /^(?:GET\s+DIAGNOSTICS|IF|ELSIF|ELSE|END(?:\s+IF|\s+LOOP|;|$)|RETURN|PERFORM|RAISE|DELETE|UPDATE|INSERT|FOR|WHILE|BEGIN|EXCEPTION)\b/i.test(nextCodeTrimmed))
    ) {
      lines[i] = appendSemicolonToLine(lines[i]);
      inDmlOrQuery = false;
    }
  }

  return lines.join('\n');
}

/**
 * Linear-time detection of `SELECT <cols|*> FROM [__mj].[vwX]` for RETURNS SETOF detection (#6479).
 */
function findReturnedViewName(body: string): string | null {
  const fromRe = /\bFROM\s+\[?__mj\]?\.\[?(vw\w+)\]?/gi;
  let prevEnd = 0;
  let m: RegExpExecArray | null;
  while ((m = fromRe.exec(body)) !== null) {
    // Walk backwards through characters valid in a simple SELECT column list (`[\w\s,.*]`)
    let k = m.index - 1;
    while (k >= prevEnd && /[\w\s,.*]/.test(body[k])) {
      k--;
    }
    const span = body.slice(k + 1, m.index);
    if (/\bSELECT\s+\S/i.test(span)) {
      return m[1];
    }
    prevEnd = m.index + m[0].length;
  }
  return null;
}

/**
 * Linear-time detection of `SELECT ... AS [ID]` on a single line for delete-proc return type (#6479).
 */
function hasSelectAsId(body: string): boolean {
  for (const line of body.split('\n')) {
    const selMatch = /\bSELECT\s+/i.exec(line);
    if (!selMatch) continue;
    const rest = line.slice(selMatch.index + selMatch[0].length);
    if (/(?:^|\s)AS\s+\[?ID\]?/i.test(rest)) {
      return true;
    }
  }
  return false;
}

// =============================================================================
// Block / statement converters
// =============================================================================

/**
 * Convert IF...BEGIN...END blocks to IF...THEN...END IF in strictly linear O(n) time (issue #6479).
 * Handles both same-line and multi-line `IF`/`ELSE IF`/`ELSE`/`END ELSE` followed by `BEGIN`.
 * Ported from Python convert_if_blocks().
 */
function convertIfBlocks(sql: string): string {
  const lines = sql.split('\n');
  const nextNonBlank = buildNextLineIndex(lines, false);
  const consumed = new Uint8Array(lines.length);

  const findNextActiveNonBlank = (idx: number): number => {
    let j = nextNonBlank[idx];
    while (j >= 0 && consumed[j]) {
      j = nextNonBlank[j];
    }
    return j;
  };

  const consumeFollowingBegin = (nextIdx: number): boolean => {
    if (nextIdx < 0) return false;
    const nextLine = lines[nextIdx];
    const nextTrimmed = nextLine.trim();
    if (!/^BEGIN(?:\b|$)/i.test(nextTrimmed)) return false;
    const afterBegin = nextTrimmed.slice(5).trimStart();
    if (afterBegin.length === 0) {
      consumed[nextIdx] = 1;
    } else {
      const nextIndent = nextLine.slice(0, nextLine.length - nextLine.trimStart().length);
      lines[nextIdx] = nextIndent + afterBegin;
    }
    return true;
  };

  const appendThenBeforeComment = (prefix: string, rest: string): string => {
    const commentIdx = findLineCommentStart(rest);
    if (commentIdx === -1) {
      return `${prefix}${rest.trimEnd()} THEN`;
    }
    const condPart = rest.slice(0, commentIdx).trimEnd();
    const gap = rest.slice(condPart.length, commentIdx);
    return `${prefix}${condPart} THEN${gap}${rest.slice(commentIdx)}`;
  };

  for (let i = 0; i < lines.length; i++) {
    if (consumed[i]) continue;
    const line = lines[i];
    const leadLen = line.length - line.trimStart().length;
    const indent = line.slice(0, leadLen);
    let trimmed = line.slice(leadLen).trimEnd();
    if (!trimmed || trimmed.startsWith('--')) continue;

    // Same-line `END ELSE ...` or `END ELSIF ...` → drop leading `END`
    const endElseMatch = /^END[ \t]+((?:ELSE|ELSIF)\b.*)$/i.exec(trimmed);
    if (endElseMatch) {
      trimmed = endElseMatch[1];
    }

    // Same-line `ELSE IF ...` → `ELSIF ...`
    const elseIfMatch = /^ELSE[ \t]+IF([ \t]+.*)$/i.exec(trimmed);
    if (elseIfMatch) {
      trimmed = `ELSIF${elseIfMatch[1]}`;
    }

    // Same-line `ELSE BEGIN ...` → `ELSE ...`
    const elseBeginMatch = /^ELSE[ \t]+BEGIN(?:\b(.*))?$/i.exec(trimmed);
    if (elseBeginMatch) {
      lines[i] = `${indent}ELSE${elseBeginMatch[1] ?? ''}`;
      continue;
    }

    // Standalone `ELSE` (with optional trailing `--` comment)
    const elseCommentIdx = findLineCommentStart(trimmed);
    const elseCode = (elseCommentIdx === -1 ? trimmed : trimmed.slice(0, elseCommentIdx)).trimEnd();
    if (/^ELSE$/i.test(elseCode)) {
      const nextIdx = findNextActiveNonBlank(i);
      if (!consumeFollowingBegin(nextIdx) && nextIdx >= 0) {
        // `ELSE` followed by `IF <cond>` on next non-blank line → `ELSIF <cond>`
        const nextLine = lines[nextIdx];
        const nextTrimmed = nextLine.trim();
        const nextIfMatch = /^IF([ \t]+.*)$/i.exec(nextTrimmed);
        if (nextIfMatch && elseCommentIdx === -1) {
          consumed[i] = 1;
          lines[nextIdx] = `${indent}ELSIF${nextIfMatch[1]}`;
          continue;
        }
      }
      lines[i] = `${indent}${trimmed}`;
      continue;
    }

    // `IF <cond>` or `ELSIF <cond>` with same-line `BEGIN`, next-non-blank-line `BEGIN`,
    // or single-line `IF <cond>\n    [RETURN QUERY ]SELECT`
    const condHead = /^(ELSIF|IF)[ \t]+/i.exec(trimmed);
    if (condHead) {
      const kw = condHead[1].toUpperCase();
      const rest = trimmed.slice(condHead[0].length);
      const restCommentIdx = findLineCommentStart(rest);
      const restCode = (restCommentIdx === -1 ? rest : rest.slice(0, restCommentIdx)).trimEnd();
      const beginMatch = /[ \t]BEGIN\b/i.exec(restCode);
      if (beginMatch) {
        const cond = restCode.slice(0, beginMatch.index).trim();
        const afterBegin = restCode.slice(beginMatch.index + beginMatch[0].length);
        const commentTail = restCommentIdx === -1 ? '' : rest.slice(restCommentIdx);
        lines[i] = `${indent}${kw} ${cond} THEN${afterBegin}${commentTail}`;
      } else if (restCode.length > 0 && !/\bTHEN$/i.test(restCode)) {
        const nextIdx = findNextActiveNonBlank(i);
        if (consumeFollowingBegin(nextIdx)) {
          lines[i] = appendThenBeforeComment(`${indent}${kw} `, rest);
        } else if (i + 1 < lines.length && /^[ \t]+(?:RETURN QUERY\s+SELECT|SELECT)\b/i.test(lines[i + 1])) {
          lines[i] = appendThenBeforeComment(`${indent}${kw} `, rest);
        } else {
          lines[i] = `${indent}${kw} ${rest}`;
        }
      } else {
        lines[i] = `${indent}${kw} ${rest}`;
      }
      continue;
    }

    // Standalone `END` line
    if (/^END$/i.test(trimmed)) {
      const nextIdx = findNextActiveNonBlank(i);
      if (nextIdx >= 0 && /^(?:ELSE|ELSIF)\b/i.test(lines[nextIdx].trim())) {
        consumed[i] = 1;
      } else if (indent.length > 0) {
        lines[i] = `${indent}END IF;`;
      }
      continue;
    }

    lines[i] = `${indent}${trimmed}`;
  }

  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!consumed[i]) out.push(lines[i]);
  }
  return out.join('\n');
}

/**
 * Convert T-SQL cursor pattern to PostgreSQL FOR...LOOP pattern.
 * Ported from Python convert_cursor_loops().
 */
function convertCursorLoops(sql: string): string {
  const lines = sql.split('\n');
  const result: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const stripped = lines[i].trim();

    // Detect: DECLARE cursor_name CURSOR FOR ...
    let cursorMatch = stripped.match(
      /^DECLARE\s+(\w+)\s+CURSOR\s+FOR$/i
    );
    if (!cursorMatch) {
      cursorMatch = stripped.match(
        /^DECLARE\s+(\w+)\s+CURSOR\s+FOR\s+(SELECT\s+.+)/i
      );
    }

    if (cursorMatch) {
      const cursorName = cursorMatch[1];
      const cursorNameEscaped = cursorName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // Collect the SELECT query (may be multi-line)
      const selectLines: string[] = [];
      if (cursorMatch.length >= 3 && cursorMatch[2]) {
        selectLines.push(cursorMatch[2]);
      }

      i++;
      // Collect remaining SELECT lines until OPEN cursor_name
      while (i < lines.length) {
        const s = lines[i].trim();
        if (new RegExp(`^OPEN\\s+${cursorNameEscaped}`, 'i').test(s)) {
          break;
        }
        if (s && !s.startsWith('--')) {
          selectLines.push(s);
        }
        i++;
      }

      const selectQuery = selectLines.join(' ').trim().replace(/;$/, '');

      // Extract column names from the SELECT query for variable mapping (linear scan)
      const selectCols: string[] = [];
      const selHead = /^SELECT\s+/i.exec(selectQuery);
      const fromHit = selHead ? /\sFROM\s+/i.exec(selectQuery.slice(selHead[0].length)) : null;
      if (selHead && fromHit) {
        const colsStr = selectQuery.slice(selHead[0].length, selHead[0].length + fromHit.index);
        for (let c of colsStr.split(',')) {
          c = c.trim().replace(/"/g, '');
          if (c.includes('.')) {
            c = c.split('.').pop()!.replace(/"/g, '');
          }
          selectCols.push(c);
        }
      }

      // Skip OPEN cursor_name line
      i++;

      // Find FETCH NEXT FROM cursor_name INTO @var1, @var2, ...
      const fetchVars: string[] = [];
      while (i < lines.length) {
        const s = lines[i].trim();
        const fetchMatch = s.match(
          new RegExp(`^FETCH\\s+NEXT\\s+FROM\\s+${cursorNameEscaped}\\s+INTO\\s+(.*)`, 'i')
        );
        if (fetchMatch) {
          const varsStr = fetchMatch[1].replace(/;$/, '');
          for (const v of varsStr.split(',')) {
            fetchVars.push(v.trim());
          }
          i++;
          break;
        }
        i++;
      }

      // Find WHILE @@FETCH_STATUS = 0 / BEGIN
      while (i < lines.length) {
        const s = lines[i].trim();
        if (/^WHILE\s/i.test(s) && /FETCH_STATUS/i.test(s)) {
          i++;
          break;
        }
        i++;
      }

      // Skip BEGIN
      while (i < lines.length) {
        const s = lines[i].trim();
        if (s.toUpperCase() === 'BEGIN' || s.toUpperCase() === 'THEN') {
          i++;
          break;
        }
        if (s) break;
        i++;
      }

      // Collect body lines until we hit END + CLOSE/DEALLOCATE
      const bodyLines: string[] = [];
      let depth = 0;
      while (i < lines.length) {
        const s = lines[i].trim();
        // Skip FETCH NEXT inside body
        if (new RegExp(`^FETCH\\s+NEXT\\s+FROM\\s+${cursorNameEscaped}`, 'i').test(s)) {
          i++;
          continue;
        }
        // Detect END of the WHILE block
        if (['END', 'END IF;', 'END;'].includes(s.toUpperCase()) && depth === 0) {
          i++;
          break;
        }
        if (/BEGIN/i.test(s)) depth++;
        if (['END', 'END IF;', 'END;'].includes(s.toUpperCase()) && depth > 0) depth--;
        bodyLines.push(lines[i]);
        i++;
      }

      // Skip CLOSE and DEALLOCATE
      while (i < lines.length) {
        const s = lines[i].trim();
        if (new RegExp(`^(CLOSE|DEALLOCATE)\\s+${cursorNameEscaped}`, 'i').test(s)) {
          i++;
          continue;
        }
        break;
      }

      // Build variable assignments from cursor record
      const assignments: string[] = [];
      for (let vi = 0; vi < fetchVars.length; vi++) {
        if (vi < selectCols.length) {
          assignments.push(`        ${fetchVars[vi]} := _rec."${selectCols[vi]}";`);
        }
      }

      // Emit the PostgreSQL FOR LOOP
      const indent = '    ';
      result.push(`${indent}FOR _rec IN ${selectQuery}`);
      result.push(`${indent}LOOP`);
      for (const a of assignments) {
        result.push(a);
      }
      for (const bl of bodyLines) {
        result.push(bl);
      }
      result.push(`${indent}END LOOP;`);
    } else {
      // Remove standalone CLOSE/DEALLOCATE lines for any cursor
      if (/^(CLOSE|DEALLOCATE)\s+\w+/i.test(stripped)) {
        i++;
        continue;
      }
      result.push(lines[i]);
      i++;
    }
  }

  return result.join('\n');
}

/**
 * Convert T-SQL EXEC/sp_executesql to PostgreSQL EXECUTE/PERFORM.
 * Ported from Python convert_exec_calls().
 */
function convertExecCalls(sql: string, context: ConversionContext): string {
  // EXEC sp_executesql @sql → EXECUTE p_sql
  sql = sql.replace(/\bEXEC\s+sp_executesql\s+/gi, 'EXECUTE ');

  // EXEC @sql → EXECUTE p_sql
  sql = sql.replace(/\bEXEC\s+(p_\w+)\s*;/gi, 'EXECUTE $1;');

  // EXEC __mj."spProc" @param = value → PERFORM __mj."spProc"(p_param => value, ...)
  //
  // Use NAMED-arg PG syntax (`p_x => value`) rather than positional. T-SQL
  // EXEC always uses named-arg syntax (`@X = value`); PG positional PERFORM
  // would silently bind to the wrong parameter slots if the called function's
  // signature changes (e.g. when a `_Clear` companion gets inserted between
  // existing params). Named-arg PERFORM survives signature insertion because
  // PG matches by parameter name. The `@var` → `p_var` rename has already
  // happened earlier in the body conversion, so the EXEC param names here
  // already use the `p_` prefix that matches the target function's parameter
  // declarations. Uses non-overlapping `([^\n;]*)(;?)` for O(n) runtime (#6479).
  sql = sql.replace(
    /\bEXEC\s+(__mj\."sp\w+")([^\n;]*)(;?)/gi,
    (_match: string, procRef: string, paramsStr: string, _semi: string, offset: number, whole: string) => {
      const trimmedParams = paramsStr.trim();
      if (!trimmedParams) {
        return `PERFORM ${procRef}();`;
      }
      const lineStart = whole.lastIndexOf('\n', offset - 1) + 1;
      const indent = whole.slice(lineStart, offset).match(/^[ \t]*/)?.[0] ?? '';
      return convertNamedExec(procRef, trimmedParams.split(/,\s*/), indent, context);
    }
  );

  return sql;
}

/**
 * PERFORM for an EXEC whose arguments are `p_param = value` pairs. The call works whether
 * the callee takes typed parameters or a single `p_data JSONB` argument, and passes `0`/`1`
 * to boolean parameters as `FALSE`/`TRUE`. The first line carries no indent, because the
 * EXEC's own indent stays in place; later lines get `indent`.
 */
function convertNamedExec(procRef: string, paramParts: string[], indent: string, context: ConversionContext): string {
  const args: CrudCallArg[] = [];
  for (const p of paramParts) {
    const eqMatch = p.trim().match(/^(p_\w+)\s*=\s*(.+)/);
    if (!eqMatch) {
      return `PERFORM ${procRef}(${positionalExecArgs(paramParts)});`;
    }
    args.push({ ParamName: eqMatch[1], ValueExpr: eqMatch[2].trim() });
  }
  const lines = CrudCallPerformLines(procRef, args, context, indent, {
    ParamLimit: POSTGRESQL_PROCEDURE_PARAM_LIMIT,
    NamedArgOperator: '=>',
  });
  return lines.join('\n').trimStart();
}

/**
 * Argument list for an EXEC that has positional arguments. Rare for MJ-generated SS sprocs;
 * named arguments become `name => value` and positional ones pass through.
 */
function positionalExecArgs(paramParts: string[]): string {
  return paramParts
    .map(p => {
      const eqMatch = p.trim().match(/^(p_\w+)\s*=\s*(.+)/);
      return eqMatch ? `${eqMatch[1]} => ${eqMatch[2].trim()}` : p.trim();
    })
    .join(', ');
}

/**
 * Convert BEGIN TRY/CATCH to PostgreSQL EXCEPTION blocks.
 * Ported from Python convert_begin_try_catch().
 */
function convertBeginTryCatch(sql: string): string {
  sql = sql.replace(/\bBEGIN\s+TRY\b/gi, 'BEGIN');
  sql = sql.replace(/\bEND\s+TRY\s+BEGIN\s+CATCH\b/gi, 'EXCEPTION WHEN OTHERS THEN');
  sql = sql.replace(/\bEND\s+CATCH\b/gi, 'END');
  return sql;
}

/**
 * Find the row-returning SELECT of a single-write CRUD rowcount block — the ELSE branch's
 * `SELECT "ID", "__mj_CreatedAt", "__mj_UpdatedAt" FROM __mj."T" WHERE "ID" = p_ID`, after identifier
 * and parameter conversion. The `WHERE 1=0` / `TOP 0` branch is skipped: plpgsql returns an empty
 * set by simply not returning rows.
 *
 * @param blockLines - The lines after the `-- Check if the ... was successful` comment.
 * @returns The statement (no trailing semicolon) and its line index, or null for any other shape.
 */
function findBaseTableReturnSelect(blockLines: string[]): { Select: string; Index: number } | null {
  const pattern = /^(SELECT\s+(?:"\w+"\s*,\s*)*"\w+"\s+FROM\s+__mj\."(?!vw)\w+"\s+WHERE\s+(?!1\s*=\s*0\b)[^;]+)$/i;
  for (let k = 0; k < blockLines.length; k++) {
    let cleaned = blockLines[k].trim();
    if (cleaned.endsWith(';')) cleaned = cleaned.slice(0, -1).trimEnd();
    const match = cleaned.match(pattern);
    if (match && /"__mj_UpdatedAt"/i.test(match[1])) return { Select: match[1], Index: k };
  }
  return null;
}

/**
 * True when the lines before `returnIndex` are exactly an unbraced `IF`'s empty-result branch and its
 * `ELSE`: one `SELECT … WHERE 1=0` line, then `ELSE`, with only comments and blank lines between.
 * Anything else (a `BEGIN`, a second statement) means the block is not the CRUD shape.
 */
function isUnbracedEmptyResultIfElse(lines: string[], returnIndex: number): boolean {
  const code = lines
    .slice(0, returnIndex)
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('--'));
  if (code.length !== 2 || !/^ELSE$/i.test(code[1])) return false;
  const firstNoSemi = code[0].endsWith(';') ? code[0].slice(0, -1).trimEnd() : code[0];
  return /^SELECT\b/i.test(firstNoSemi) && /\bWHERE\s+1\s*=\s*0$/i.test(firstNoSemi);
}

/**
 * The plpgsql for a CRUD rowcount block, matching what native PostgreSQL CodeGen emits: return nothing
 * when no row changed, otherwise the changed row.
 *
 * @param select - The row-returning SELECT from {@link findBaseTableReturnSelect}.
 * @returns The replacement lines.
 */
export function BuildRowcountReturnBlock(select: string): string[] {
  return [
    '    GET DIAGNOSTICS _v_row_count = ROW_COUNT;',
    '',
    '    IF _v_row_count = 0 THEN',
    '        RETURN;',
    '    END IF;',
    '',
    `    RETURN QUERY ${select};`,
  ];
}

/**
 * Convert the MJ CRUD rowcount check pattern to proper plpgsql.
 * Uses a line-based parser to handle varied whitespace/formatting.
 * Ported from Python convert_rowcount_if_block().
 */
function convertRowcountIfBlock(sql: string): string {
  const lines = sql.split('\n');
  const result: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const stripped = lines[i].trim();

    // Detect: -- Check if the update/delete/insert was successful
    const checkMatch = stripped.match(
      /^--\s*Check if the (update|delete|insert|create) was successful/i
    );

    // The single-write spUpdate written by hand, WITHOUT CodeGen's marker comment (V202611140845
    // restored one that way): its SELECTs name base-table columns. The view-returning and delete
    // shapes of the uncommented block are tryConvertUncommentedRowcountIf's, below.
    if (!checkMatch && /^IF\s+_v_row_count\s*=\s*0$/i.test(stripped)) {
      const rest = lines.slice(i + 1);
      const found = findBaseTableReturnSelect(rest);
      if (found && isUnbracedEmptyResultIfElse(rest, found.Index)) {
        ensureTrailingSemicolon(result);
        result.push(...BuildRowcountReturnBlock(found.Select));
        i = i + 1 + found.Index + 1;
        continue;
      }
    }

    if (checkMatch) {
      const opType = checkMatch[1].toLowerCase();

      // Collect the entire IF/ELSE block
      const blockLines: string[] = [];
      let j = i + 1;

      while (j < lines.length) {
        const s = lines[j].trim();
        blockLines.push(lines[j]);
        if (s.toUpperCase() === 'END' || s.toUpperCase().startsWith('END IF')) {
          break;
        }
        j++;
      }

      // Parse the block to find view reference
      const blockText = blockLines.join('\n');
      const viewMatch = blockText.match(/FROM\s+(__mj\."(vw\w+)")/i);
      const viewRef = viewMatch ? viewMatch[1] : null;
      const baseReturn = opType !== 'delete' && !viewRef ? findBaseTableReturnSelect(blockLines) : null;

      ensureTrailingSemicolon(result);

      if (opType === 'delete') {
        // Delete pattern: SELECT NULL/p_ID AS "ID"
        const idMatch = blockText.match(/SELECT\s+(p_\w+)\s+AS/i);
        const idVar = idMatch ? idMatch[1] : 'p_ID';

        result.push('    GET DIAGNOSTICS _v_row_count = ROW_COUNT;');
        result.push('');
        result.push('    IF _v_row_count = 0 THEN');
        result.push('        RETURN QUERY SELECT NULL::UUID AS "_result_id";');
        result.push('    ELSE');
        result.push(`        RETURN QUERY SELECT ${idVar}::UUID AS "_result_id";`);
        result.push('    END IF;');
      } else if (viewRef) {
        // Update/Create pattern with view reference
        result.push('    GET DIAGNOSTICS _v_row_count = ROW_COUNT;');
        result.push('');
        result.push('    IF _v_row_count = 0 THEN');
        result.push(`        RETURN QUERY SELECT * FROM ${viewRef} WHERE 1=0;`);
        result.push('    ELSE');
        result.push(`        RETURN QUERY SELECT * FROM ${viewRef} WHERE "ID" = p_ID;`);
        result.push('    END IF;');
      } else if (baseReturn) {
        // Single-write spUpdate (MJ 6.3): an unbraced IF/ELSE whose SELECTs read named columns from
        // the base table. It has no END of its own, so consume only through the returning SELECT
        // and let any following lines be processed normally.
        result.push(...BuildRowcountReturnBlock(baseReturn.Select));
        i = i + 1 + baseReturn.Index + 1;
        continue;
      } else {
        // Unknown pattern, keep as-is with GET DIAGNOSTICS
        result.push('    GET DIAGNOSTICS _v_row_count = ROW_COUNT;');
        result.push(lines[i]); // the comment
        for (const bl of blockLines) {
          result.push(bl);
        }
      }

      i = j + 1;
    } else if (/^IF\s+_v_row_count\s*=\s*0\s*$/i.test(stripped)) {
      const converted = tryConvertUncommentedRowcountIf(lines, i, result);
      if (converted) {
        result.push(...converted.replacement);
        i = converted.nextIdx;
      } else {
        result.push(lines[i]);
        i++;
      }
    } else {
      result.push(lines[i]);
      i++;
    }
  }

  return result.join('\n');
}

/**
 * Ensure the last non-empty, non-comment line in `result` ends with a semicolon
 * before emitting an `IF NOT FOUND THEN` block.
 */
function ensureTrailingSemicolon(result: string[]): void {
  for (let k = result.length - 1; k >= 0; k--) {
    const trimmed = result[k].trim();
    if (!trimmed || trimmed.startsWith('--')) continue;
    if (!trimmed.endsWith(';') && !/^(?:BEGIN|THEN|ELSE|LOOP)$/i.test(trimmed)) {
      result[k] = result[k].trimEnd() + ';';
    }
    break;
  }
}

/**
 * Collect a single branch (either a `BEGIN ... END` block or a single SQL statement)
 * starting at `startIdx`, stopping at `ELSE` when `stopAtElse` is true.
 */
function collectRowcountBranch(
  lines: string[],
  startIdx: number,
  stopAtElse: boolean
): { stmtText: string; nextIdx: number; hitElse: boolean } | null {
  let j = startIdx;
  while (j < lines.length && (!lines[j].trim() || lines[j].trim().startsWith('--'))) {
    j++;
  }
  if (j >= lines.length) return null;

  const first = lines[j].trim();
  const branchLines: string[] = [];

  if (/^BEGIN\b/i.test(first)) {
    let depth = 1;
    j++;
    while (j < lines.length && depth > 0) {
      const s = lines[j].trim();
      if (/^BEGIN\b/i.test(s)) depth++;
      else if (/^END\b/i.test(s)) {
        depth--;
        if (depth === 0) {
          j++;
          break;
        }
      }
      if (s && !s.startsWith('--')) branchLines.push(s);
      j++;
    }
    if (depth !== 0) return null;

    if (stopAtElse) {
      let k = j;
      while (k < lines.length && (!lines[k].trim() || lines[k].trim().startsWith('--'))) {
        k++;
      }
      if (k < lines.length && /^ELSE\b/i.test(lines[k].trim())) {
        return { stmtText: branchLines.join(' ').trim(), nextIdx: k + 1, hitElse: true };
      }
    }
    return { stmtText: branchLines.join(' ').trim(), nextIdx: j, hitElse: false };
  }

  // Single-statement branch (no BEGIN/END)
  while (j < lines.length) {
    const s = lines[j].trim();
    if (!s) {
      if (branchLines.length > 0 && !stopAtElse) break;
      j++;
      continue;
    }
    if (s.startsWith('--')) {
      j++;
      continue;
    }
    if (stopAtElse && /^ELSE\b/i.test(s)) {
      return { stmtText: branchLines.join(' ').trim(), nextIdx: j + 1, hitElse: true };
    }
    if (/^(?:END|IF|RETURN|GRANT|REVOKE|GO)\b/i.test(s)) {
      break;
    }
    if (branchLines.length > 0 && !/^(?:FROM|WHERE|JOIN|LEFT|RIGHT|INNER|OUTER|CROSS|ORDER|GROUP|HAVING|LIMIT|AND|OR|"[^"]+"\s*=)/i.test(s)) {
      break;
    }
    branchLines.push(s);
    j++;
  }

  return branchLines.length > 0
    ? { stmtText: branchLines.join(' ').trim(), nextIdx: j, hitElse: false }
    : null;
}

/**
 * Convert an uncommented T-SQL `IF @@ROWCOUNT = 0 ... ELSE ...` CRUD check
 * (already rewritten to `IF _v_row_count = 0`) into PL/pgSQL `IF NOT FOUND THEN ... END IF;`.
 */
function tryConvertUncommentedRowcountIf(
  lines: string[],
  startIdx: number,
  result: string[]
): { replacement: string[]; nextIdx: number } | null {
  const indent = lines[startIdx].match(/^(\s*)/)?.[1] ?? '    ';
  const ifBranch = collectRowcountBranch(lines, startIdx + 1, true);
  if (!ifBranch || !ifBranch.hitElse) return null;

  const elseBranch = collectRowcountBranch(lines, ifBranch.nextIdx, false);
  if (!elseBranch) return null;

  const ifStmt = ifBranch.stmtText.replace(/;\s*$/, '').trim();
  const elseStmt = elseBranch.stmtText.replace(/;\s*$/, '').trim();

  // Pattern 1: Update/Create CRUD returning SETOF view
  // IF @@ROWCOUNT = 0 SELECT TOP 0 * FROM __mj."vwX" WHERE 1=0 ELSE SELECT * FROM __mj."vwX" WHERE ...
  const emptyViewMatch = ifStmt.match(
    /^SELECT\s+(?:TOP\s+0\s+)?\*\s+FROM\s+((?:\w+\.)?"vw\w+")\s+WHERE\s+1\s*=\s*0$/i
  );
  const fullSelectMatch = elseStmt.match(
    /^(SELECT\s+\*\s+FROM\s+(?:\w+\.)?"vw\w+"\s+WHERE\s+[\s\S]+)$/i
  );
  if (emptyViewMatch && fullSelectMatch && !/\bTOP\b/i.test(elseStmt)) {
    ensureTrailingSemicolon(result);
    return {
      replacement: [
        `${indent}IF NOT FOUND THEN`,
        `${indent}    RETURN;`,
        `${indent}ELSE`,
        `${indent}    RETURN QUERY ${fullSelectMatch[1].trim()};`,
        `${indent}END IF;`,
      ],
      nextIdx: elseBranch.nextIdx,
    };
  }

  // Pattern 2: Delete CRUD returning _result_id UUID
  // IF @@ROWCOUNT = 0 SELECT NULL AS "ID" ELSE SELECT p_ID AS "ID"
  const nullIdMatch = ifStmt.match(/^SELECT\s+NULL\s+AS\s+"?(\w+)"?$/i);
  const varIdMatch = elseStmt.match(/^SELECT\s+(p_\w+)\s+AS\s+"?(\w+)"?$/i);
  if (nullIdMatch && varIdMatch) {
    ensureTrailingSemicolon(result);
    return {
      replacement: [
        `${indent}IF NOT FOUND THEN`,
        `${indent}    RETURN QUERY SELECT NULL::UUID AS "_result_id";`,
        `${indent}ELSE`,
        `${indent}    RETURN QUERY SELECT ${varIdMatch[1]}::UUID AS "_result_id";`,
        `${indent}END IF;`,
      ],
      nextIdx: elseBranch.nextIdx,
    };
  }

  return null;
}

/**
 * Fix multi-line RETURN QUERY SELECT that got split across lines.
 * Ported from Python fix_crud_if_else_pattern().
 */
function fixCrudIfElsePattern(sql: string): string {
  const lines = sql.split('\n');
  const result: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const stripped = line.trim();

    // If we see RETURN QUERY SELECT * on its own line (no FROM on same line),
    // join with the following lines until we find a complete statement
    const strippedNoSemi = stripped.endsWith(';') ? stripped.slice(0, -1).trimEnd() : stripped;
    if (/^RETURN QUERY\s+SELECT\s+\*$/i.test(strippedNoSemi)) {
      // Remove any trailing semicolons that were prematurely added
      let combined = line.trimEnd();
      if (combined.endsWith(';')) combined = combined.slice(0, -1).trimEnd();
      i++;
      // Absorb subsequent lines that are part of the SELECT statement
      while (i < lines.length) {
        const nextStripped = lines[i].trim();
        if (/^(FROM|WHERE|JOIN|LEFT|RIGHT|INNER|OUTER|CROSS|ORDER|GROUP|HAVING|LIMIT|AND|OR)\b/i.test(nextStripped)) {
          combined += '\n' + lines[i];
          i++;
        } else if (/^"[^"]+"\s*=\s*p_\w+/i.test(nextStripped)) {
          // "ID" = p_ID continuation of WHERE clause
          combined += '\n' + lines[i];
          i++;
        } else {
          break;
        }
      }
      // Add semicolon to the end of the complete RETURN QUERY statement
      combined = combined.trimEnd();
      if (!combined.endsWith(';')) {
        combined += ';';
      }
      result.push(combined);
    } else if (
      // Standalone SELECT * that should be RETURN QUERY SELECT *
      /^\s+SELECT\s+\*\s+FROM\s+__mj\."\w+"/i.test(stripped) &&
      !stripped.includes('RETURN QUERY')
    ) {
      // Check context: are we inside an IF block? (preceded by IF or ELSE)
      let inIf = false;
      for (let j = result.length - 1; j >= Math.max(result.length - 5, 0); j--) {
        const prev = result[j].trim();
        if (prev.startsWith('IF ') || prev === 'ELSE' || prev.startsWith('--')) {
          inIf = true;
          break;
        }
        if (prev) break;
      }
      let modifiedLine = line;
      if (inIf) {
        const indentMatch = line.match(/^(\s+)/);
        const indent = indentMatch ? indentMatch[1] : '    ';
        modifiedLine = indent + 'RETURN QUERY ' + line.trim();
        if (!modifiedLine.trimEnd().endsWith(';')) {
          modifiedLine = modifiedLine.trimEnd() + ';';
        }
      }
      result.push(modifiedLine);
      i++;
    } else {
      result.push(line);
      i++;
    }
  }

  return result.join('\n');
}
