import type { IConversionRule, ConversionContext, StatementType } from './types.js';
import { ConvertIdentifiers, ConvertInRoutineSchema, NeedsHandAuthoring, RemoveNPrefix, RoutineSchema, TransformCodeOnly } from './ExpressionHelpers.js';

/**
 * Hand-written PG equivalents for complex triggers that use SQL Server-specific
 * functions (TRIGGER_NESTLEVEL, UPDATE(), etc.) which cannot be mechanically converted.
 * Keyed by trigger name (without schema prefix).
 */
const HAND_WRITTEN_TRIGGERS: ReadonlyMap<string, (tableName: string) => string> = new Map([
  ['tr_APIScope_UpdateFullPath', (tableName: string) => `CREATE OR REPLACE FUNCTION __mj."tr_APIScope_UpdateFullPath_fn"()
RETURNS TRIGGER AS $$
BEGIN
    -- Prevent recursive trigger firing
    IF pg_trigger_depth() > 1 THEN RETURN NEW; END IF;

    -- Only run if Name or ParentID changed (or new insert)
    IF TG_OP = 'INSERT'
       OR NEW."Name" IS DISTINCT FROM OLD."Name"
       OR NEW."ParentID" IS DISTINCT FROM OLD."ParentID" THEN

        -- Recalculate all FullPath values using recursive CTE
        WITH RECURSIVE "ScopePaths" AS (
            -- Base case: root scopes (no parent)
            SELECT
                "ID",
                "Name",
                "ParentID",
                CAST("Name" AS VARCHAR(500)) AS "ComputedPath"
            FROM __mj."${tableName}"
            WHERE "ParentID" IS NULL

            UNION ALL

            -- Recursive case: child scopes
            SELECT
                s."ID",
                s."Name",
                s."ParentID",
                CAST(sp."ComputedPath" || ':' || s."Name" AS VARCHAR(500)) AS "ComputedPath"
            FROM __mj."${tableName}" s
            INNER JOIN "ScopePaths" sp ON s."ParentID" = sp."ID"
        )
        UPDATE __mj."${tableName}" s
        SET "FullPath" = sp."ComputedPath"
        FROM "ScopePaths" sp
        WHERE s."ID" = sp."ID"
          AND (s."FullPath" != sp."ComputedPath" OR s."FullPath" IS NULL);
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "tr_APIScope_UpdateFullPath" ON __mj."${tableName}";
CREATE TRIGGER "tr_APIScope_UpdateFullPath"
    AFTER INSERT OR UPDATE ON __mj."${tableName}"
    FOR EACH ROW
    EXECUTE FUNCTION __mj."tr_APIScope_UpdateFullPath_fn"();
`],
]);

export class TriggerRule implements IConversionRule {
  Name = 'TriggerRule';
  SourceDialect = 'tsql';
  TargetDialect = 'postgres';
  AppliesTo: StatementType[] = ['CREATE_TRIGGER'];
  Priority = 40;
  BypassSqlglot = true;
  BypassJustification = 'T-SQL CREATE TRIGGER (AFTER/INSTEAD OF, INSERTED/DELETED virtual tables) → PG trigger function + CREATE TRIGGER pair. Different execution model entirely; sqlglot cannot produce the required two-statement PG output.';

  PostProcess(sql: string, originalSQL: string, _context: ConversionContext): string {
    const normalized = sql.replace(/\bCREATE\s+OR\s+ALTER\s+TRIGGER\b/i, 'CREATE TRIGGER');
    const schema = RoutineSchema(normalized);
    // In an Open App schema only CodeGen's `__mj_UpdatedAt` trigger is converted: its shape is
    // fixed. Generic conversion of a hand-written business trigger (inserted/deleted joins,
    // THROW, table variables) emits PL/pgSQL that does not compile, so those are left for a
    // person to author, as a counted gap (issue #5364 items 7 and 8).
    if (schema && schema.toLowerCase() !== '__mj') {
      if (!/__mj_UpdatedAt/i.test(normalized)) {
        return NeedsHandAuthoring('trigger', `hand-written trigger in schema ${schema}`, originalSQL);
      }
      const converted = ConvertInRoutineSchema(normalized, (aliased) => this.convertCoreSchemaTrigger(aliased));
      return converted ?? NeedsHandAuthoring('trigger', 'references the core schema by its literal name', originalSQL);
    }
    return this.convertCoreSchemaTrigger(normalized);
  }

  /**
   * Linear-time parser for `CREATE TRIGGER [__mj].[name] ON [__mj].[table] AFTER <events> AS <body>`
   * avoiding polynomial backtracking on long whitespace or unmatched BEGIN/END runs (issue #6479).
   */
  private parseCoreTrigger(sql: string): { triggerName: string; tableName: string; eventRaw: string; body: string } | null {
    const head = /CREATE\s+TRIGGER\s+\[?__mj\]?\.\[?(\w+)\]?\s+ON\s+\[?__mj\]?\.\[?(\w+)\]?\s+AFTER\s+/i.exec(sql);
    if (!head) return null;

    const afterStart = head.index + head[0].length;
    // Strictly non-overlapping comma-separated event list (e.g. "INSERT, UPDATE")
    const eventsMatch = /^(\w+(?:\s*,\s*\w+)*)\s+AS\b/i.exec(sql.slice(afterStart));
    if (!eventsMatch) return null;

    const bodyStart = afterStart + eventsMatch[0].length;
    let body = sql.slice(bodyStart).trim();

    // Strip outer BEGIN ... END in linear time if present
    if (/^BEGIN\b/i.test(body)) {
      body = body.replace(/^BEGIN\b\s*/i, '');
      body = this.stripTrailingEnd(body);
    }

    return {
      triggerName: head[1],
      tableName: head[2],
      eventRaw: eventsMatch[1].trim().toUpperCase(),
      body: body.trim(),
    };
  }

  /** Strip a trailing `END` (with optional trailing `;` and whitespace) in linear time. */
  private stripTrailingEnd(text: string): string {
    let trimmed = text.trimEnd();
    if (trimmed.endsWith(';')) {
      trimmed = trimmed.slice(0, -1).trimEnd();
    }
    if (trimmed.length >= 3 && trimmed.slice(-3).toUpperCase() === 'END') {
      const beforeEnd = trimmed.length === 3 ? '' : trimmed[trimmed.length - 4];
      if (!beforeEnd || !/\w/.test(beforeEnd)) {
        return trimmed.slice(0, -3).trimEnd();
      }
    }
    return text;
  }

  /** Convert a trigger created in MJ core's `__mj` schema (the shape every pattern below assumes). */
  private convertCoreSchemaTrigger(sql: string): string {
    const parsed = this.parseCoreTrigger(sql);
    if (!parsed) {
      // Every line commented: a multi-line slice with only its first line prefixed left the rest
      // of the trigger as live T-SQL in the PostgreSQL output (issue #5364 item 7).
      return `-- SKIPPED: trigger (auto-conversion not supported)\n-- ${sql.slice(0, 200).replace(/\n/g, '\n-- ')}\n`;
    }

    const { triggerName, tableName, eventRaw } = parsed;
    let body = parsed.body;

    // Convert comma-separated events: "INSERT, UPDATE" → "INSERT OR UPDATE"
    const event = eventRaw.split(',').map(e => e.trim()).join(' OR ');

    // Remove SET NOCOUNT ON (code only)
    body = TransformCodeOnly(body, (code) => code.replace(/\bSET\s+NOCOUNT\s+ON\s*;?/gi, '')).trim();

    // Remove any remaining outer BEGIN/END in linear time
    if (/^BEGIN\b/i.test(body)) {
      body = body.replace(/^BEGIN\b\s*/i, '');
    }
    body = this.stripTrailingEnd(body);

    // UpdatedAt trigger: use standard PG pattern
    if (body.includes('UpdatedAt') || body.includes('__mj_UpdatedAt')) {
      return this.buildUpdatedAtTrigger(triggerName, tableName);
    }

    // Check for hand-written conversion of complex triggers
    const handWritten = HAND_WRITTEN_TRIGGERS.get(triggerName);
    if (handWritten) {
      return handWritten(tableName);
    }

    // For any other trigger using SQL Server-specific functions, attempt generic conversion
    if (sql.includes('TRIGGER_NESTLEVEL') || sql.replace(/\s/g, '').includes('UPDATE(')) {
      return this.convertAdvancedTrigger(triggerName, tableName, event, body);
    }

    // Generic trigger conversion
    body = this.convertBasicBody(body);
    const timing = body.includes('NEW.') ? 'BEFORE' : 'AFTER';

    return this.buildTriggerSQL(triggerName, tableName, timing, event, body);
  }

  /** Convert basic T-SQL trigger body expressions to PG (code only, #5567) */
  private convertBasicBody(body: string): string {
    body = ConvertIdentifiers(body);
    body = RemoveNPrefix(body);
    return TransformCodeOnly(body, (code) => {
      code = code.replace(/\bINSERTED\b/gi, 'NEW');
      code = code.replace(/\bDELETED\b/gi, 'OLD');
      code = code.replace(/\bISNULL\s*\(/gi, 'COALESCE(');
      code = code.replace(/\bGETUTCDATE\s*\(\s*\)/gi, 'NOW()');
      return code;
    });
  }

  /** Build standard UpdatedAt trigger (BEFORE UPDATE) */
  private buildUpdatedAtTrigger(triggerName: string, tableName: string): string {
    return `CREATE OR REPLACE FUNCTION __mj."${triggerName}_func"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "${triggerName}" ON __mj."${tableName}";
CREATE TRIGGER "${triggerName}"
    BEFORE UPDATE ON __mj."${tableName}"
    FOR EACH ROW
    EXECUTE FUNCTION __mj."${triggerName}_func"();
`;
  }

  /**
   * Generic conversion for triggers with SQL Server-specific functions.
   * Falls back to a TODO comment if the conversion is too complex.
   */
  private convertAdvancedTrigger(
    triggerName: string, tableName: string, event: string, body: string,
  ): string {
    // Convert identifier brackets: [col] → "col" and strip N' prefix safely
    body = ConvertIdentifiers(body);
    body = RemoveNPrefix(body);

    // Code-only replacements so string literals containing T-SQL tokens survive intact (#5567)
    body = TransformCodeOnly(body, (code) => {
      // TRIGGER_NESTLEVEL() → pg_trigger_depth()
      code = code.replace(/\bTRIGGER_NESTLEVEL\s*\(\s*\)/gi, 'pg_trigger_depth()');

      // NOT EXISTS (SELECT 1 FROM deleted) → TG_OP = 'INSERT'
      code = code.replace(
        /NOT\s+EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+(?:"?deleted"?|OLD)\s*\)/gi,
        "TG_OP = 'INSERT'"
      );

      // UPDATE(ColName) → (TG_OP = 'UPDATE' AND NEW."ColName" IS DISTINCT FROM OLD."ColName")
      code = code.replace(
        /\bUPDATE\s*\(\s*"?(\w+)"?\s*\)/gi,
        (_match, col: string) =>
          `(TG_OP = 'UPDATE' AND NEW."${col}" IS DISTINCT FROM OLD."${col}")`
      );

      // Basic expression conversions
      code = code.replace(/\bINSERTED\b/gi, 'NEW');
      code = code.replace(/\bDELETED\b/gi, 'OLD');
      code = code.replace(/\bISNULL\s*\(/gi, 'COALESCE(');
      code = code.replace(/\bGETUTCDATE\s*\(\s*\)/gi, 'NOW()');
      code = code.replace(/\bNVARCHAR\s*\(/gi, 'VARCHAR(');
      return code;
    });

    const indentedBody = body
      .split('\n')
      .map(line => `    ${line}`)
      .join('\n');

    return `CREATE OR REPLACE FUNCTION __mj."${triggerName}_fn"()
RETURNS TRIGGER AS $$
BEGIN
${indentedBody}

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "${triggerName}" ON __mj."${tableName}";
CREATE TRIGGER "${triggerName}"
    AFTER ${event} ON __mj."${tableName}"
    FOR EACH ROW
    EXECUTE FUNCTION __mj."${triggerName}_fn"();
`;
  }

  /** Build the standard trigger function + trigger DDL */
  private buildTriggerSQL(
    triggerName: string, tableName: string,
    timing: string, event: string, body: string,
  ): string {
    return `CREATE OR REPLACE FUNCTION __mj."${triggerName}_func"()
RETURNS TRIGGER AS $$
BEGIN
    ${body}
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "${triggerName}" ON __mj."${tableName}";
CREATE TRIGGER "${triggerName}"
    ${timing} ${event} ON __mj."${tableName}"
    FOR EACH ROW
    EXECUTE FUNCTION __mj."${triggerName}_func"();
`;
  }
}
