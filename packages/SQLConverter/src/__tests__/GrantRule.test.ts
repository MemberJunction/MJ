import { describe, it, expect } from 'vitest';
import { GrantRule } from '../rules/GrantRule.js';
import { CreateConversionContext } from '../rules/types.js';
import type { ConversionContext } from '../rules/types.js';

const rule = new GrantRule();

function convert(sql: string, context?: ConversionContext): string {
  const ctx = context ?? CreateConversionContext('tsql', 'postgres');
  return rule.PostProcess!(sql, sql, ctx);
}

function contextWithFunctions(...names: string[]): ConversionContext {
  const ctx = CreateConversionContext('tsql', 'postgres');
  for (const name of names) {
    ctx.CreatedFunctions.add(name);
  }
  return ctx;
}

function contextWithViews(...names: string[]): ConversionContext {
  const ctx = CreateConversionContext('tsql', 'postgres');
  for (const name of names) {
    ctx.CreatedViews.add(name);
  }
  return ctx;
}

describe('GrantRule', () => {
  describe('metadata', () => {
    it('should have the correct name, priority, and applies-to types', () => {
      expect(rule.Name).toBe('GrantRule');
      expect(rule.Priority).toBe(80);
      expect(rule.AppliesTo).toEqual(['GRANT', 'REVOKE']);
      expect(rule.BypassSqlglot).toBe(true);
    });
  });

  describe('GRANT SELECT on table', () => {
    it('should convert bracket identifiers in a GRANT SELECT', () => {
      const sql = 'GRANT SELECT ON [__mj].[Users] TO [cdp_Developer]';
      const result = convert(sql);
      expect(result).toContain('__mj."Users"');
      expect(result).toContain('"cdp_Developer"');
      expect(result).not.toContain('[');
      expect(result).not.toContain(']');
    });

    it('should ensure semicolon at end', () => {
      const sql = 'GRANT SELECT ON [__mj].[Users] TO [cdp_Developer]';
      const result = convert(sql);
      expect(result).toMatch(/;\n$/);
    });

    it('should not double semicolons', () => {
      const sql = 'GRANT SELECT ON [__mj].[Users] TO [cdp_Developer];';
      const result = convert(sql);
      expect(result).not.toContain(';;');
    });
  });

  describe('GRANT EXECUTE on function', () => {
    it('should add FUNCTION keyword for GRANT EXECUTE', () => {
      const ctx = contextWithFunctions('spMyProc');
      const sql = 'GRANT EXECUTE ON [__mj].[spMyProc] TO [cdp_Developer]';
      const result = convert(sql, ctx);
      expect(result).toContain('GRANT EXECUTE ON FUNCTION');
    });

    it('should not duplicate FUNCTION keyword if already present', () => {
      const ctx = contextWithFunctions('spMyProc');
      const sql = 'GRANT EXECUTE ON FUNCTION [__mj].[spMyProc] TO [cdp_Developer]';
      const result = convert(sql, ctx);
      // Should not have "FUNCTION FUNCTION"
      expect(result).not.toContain('FUNCTION FUNCTION');
      expect(result).toContain('GRANT EXECUTE ON FUNCTION');
    });

    it('should emit EXECUTE grant even when function is defined in earlier migration', () => {
      // Many v5.x migrations contain pure GRANT files (e.g. Grant_Dataset_SP_Execute_Permissions)
      // that target sprocs defined in the baseline or an earlier migration. Previously
      // we skipped these grants, silently dropping permissions. Now we emit them and let
      // PG fail loudly at apply time if the sproc genuinely doesn't exist.
      const ctx = CreateConversionContext('tsql', 'postgres');
      const sql = 'GRANT EXECUTE ON [__mj].[spDefinedEarlier] TO [cdp_Developer]';
      const result = convert(sql, ctx);
      expect(result).not.toContain('-- SKIPPED');
      expect(result).toContain('GRANT EXECUTE ON FUNCTION');
    });

    it('should convert EXECUTE grant when function IS in CreatedFunctions', () => {
      const ctx = contextWithFunctions('spCreateUser');
      const sql = 'GRANT EXECUTE ON [__mj].[spCreateUser] TO [cdp_Developer]';
      const result = convert(sql, ctx);
      expect(result).not.toContain('-- SKIPPED');
      expect(result).toContain('GRANT EXECUTE ON FUNCTION');
    });
  });

  describe('REVOKE EXECUTE on function', () => {
    it('should add FUNCTION keyword for REVOKE EXECUTE', () => {
      const ctx = contextWithFunctions('spMyProc');
      const sql = 'REVOKE EXECUTE ON [__mj].[spMyProc] TO [cdp_Developer]';
      const result = convert(sql, ctx);
      expect(result).toContain('REVOKE EXECUTE ON FUNCTION');
    });
  });

  describe('GRANT on views', () => {
    it('should emit GRANT on view even when view is defined in earlier migration', () => {
      // Same rationale as the function case: views typically live in the baseline
      // and are referenced by grants in later migrations. Skipping silently dropped
      // permissions; now we emit and let PG fail loudly if the view is missing.
      const ctx = CreateConversionContext('tsql', 'postgres');
      const sql = 'GRANT SELECT ON [__mj].[vwActiveUsers] TO [cdp_Developer]';
      const result = convert(sql, ctx);
      expect(result).not.toContain('-- SKIPPED');
      expect(result).toContain('GRANT SELECT');
    });

    it('should allow GRANT on view that IS in CreatedViews', () => {
      const ctx = contextWithViews('vwActiveUsers');
      const sql = 'GRANT SELECT ON [__mj].[vwActiveUsers] TO [cdp_Developer]';
      const result = convert(sql, ctx);
      expect(result).not.toContain('-- SKIPPED');
      expect(result).toContain('GRANT SELECT');
    });

    it('should not skip GRANT on non-view table even without CreatedViews', () => {
      const ctx = CreateConversionContext('tsql', 'postgres');
      // "Users" doesn't start with "vw" so it shouldn't be checked against CreatedViews
      const sql = 'GRANT SELECT ON [__mj].[Users] TO [cdp_Developer]';
      const result = convert(sql, ctx);
      expect(result).not.toContain('-- SKIPPED');
      expect(result).toContain('GRANT SELECT');
    });
  });

  describe('GRANT CONNECT (login connect grant)', () => {
    it('should emit an INTENTIONAL skip for GRANT CONNECT TO login', () => {
      const sql = 'GRANT CONNECT TO [MJ_CodeGen_Dev];';
      const result = convert(sql);
      expect(result).toContain('-- SKIPPED (INTENTIONAL)');
      expect(result).toContain('GRANT CONNECT TO "MJ_CodeGen_Dev"');
      expect(result).toContain('no PostgreSQL equivalent');
    });

    it('should not pass GRANT CONNECT through as raw (invalid) PG SQL', () => {
      const sql = 'GRANT CONNECT TO [MJ_Connect];';
      const result = convert(sql);
      // Must not emit an executable GRANT CONNECT statement (only the comment).
      expect(result).not.toMatch(/^\s*GRANT\s+CONNECT/im);
    });

    it('should mark the skip with (INTENTIONAL) so the quality gate allows it', () => {
      const sql = 'GRANT CONNECT TO [MJ_Connect_Dev]';
      const result = convert(sql);
      // The /pg-migrate gate blocks "-- SKIPPED" lines unless tagged (INTENTIONAL).
      const skipLines = result.split('\n').filter((l) => l.includes('-- SKIPPED'));
      expect(skipLines.length).toBeGreaterThan(0);
      expect(skipLines.every((l) => l.includes('(INTENTIONAL)'))).toBe(true);
    });
  });

  describe('GRANT on SCHEMA', () => {
    it('should convert GRANT SELECT ON SCHEMA:: to ALL TABLES IN SCHEMA', () => {
      const sql = 'GRANT SELECT ON SCHEMA::sample_inv TO InventoryReader';
      const result = convert(sql);
      expect(result).toContain('GRANT SELECT ON ALL TABLES IN SCHEMA sample_inv TO InventoryReader');
      expect(result).not.toContain('::');
    });

    it('should handle quoted schema names from convertIdentifiers', () => {
      // After convertIdentifiers runs, brackets become double-quotes
      const sql = 'GRANT SELECT ON SCHEMA::"sample_inv" TO "InventoryReader"';
      const result = convert(sql);
      expect(result).toContain('GRANT SELECT ON ALL TABLES IN SCHEMA "sample_inv" TO "InventoryReader"');
      expect(result).not.toContain('::');
    });

    it('should handle REVOKE on SCHEMA', () => {
      const sql = 'REVOKE SELECT ON SCHEMA::"myschema" TO "myrole"';
      const result = convert(sql);
      expect(result).toContain('REVOKE SELECT ON ALL TABLES IN SCHEMA "myschema" TO "myrole"');
    });
  });

  describe('N-prefix removal', () => {
    it('should remove N prefix from string literals in GRANT statements', () => {
      const sql = "GRANT SELECT ON [__mj].[Users] TO [cdp_Developer] -- N'Comment'";
      const result = convert(sql);
      expect(result).not.toMatch(/(?<![a-zA-Z])N'/);
    });
  });

  describe('GRANT with multiple permissions', () => {
    it('should handle GRANT INSERT on table', () => {
      const sql = 'GRANT INSERT ON [__mj].[Users] TO [cdp_Developer]';
      const result = convert(sql);
      expect(result).toContain('GRANT INSERT');
      expect(result).toContain('__mj."Users"');
    });

    it('should handle GRANT UPDATE on table', () => {
      const sql = 'GRANT UPDATE ON [__mj].[Users] TO [cdp_Developer]';
      const result = convert(sql);
      expect(result).toContain('GRANT UPDATE');
    });

    it('should handle GRANT DELETE on table', () => {
      const sql = 'GRANT DELETE ON [__mj].[Users] TO [cdp_Developer]';
      const result = convert(sql);
      expect(result).toContain('GRANT DELETE');
    });
  });

  describe('output formatting', () => {
    it('should end with semicolon and newline', () => {
      const sql = 'GRANT SELECT ON [__mj].[Foo] TO [cdp_Developer]';
      const result = convert(sql);
      expect(result).toMatch(/;\n$/);
    });

    it('should trim trailing whitespace before semicolon', () => {
      const sql = 'GRANT SELECT ON [__mj].[Foo] TO [cdp_Developer]   ';
      const result = convert(sql);
      // Should be trimmed, not have trailing spaces before semicolon
      expect(result).toMatch(/;\n$/);
      expect(result).not.toMatch(/\s+;\n$/);
    });
  });
});

describe('GrantRule — guarded grants (issue #5567)', () => {
  it('converts a principal-guarded sp_executesql GRANT to a pg_roles-guarded DO block', () => {
    const out = convert(`IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'cdp_UI')
    EXEC sp_executesql N'GRANT SELECT ON [dbo].[vwFoo] TO [cdp_UI]'`);
    expect(out).toBe([
      'DO $$',
      'BEGIN',
      "    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cdp_UI') THEN",
      '        GRANT SELECT ON dbo."vwFoo" TO "cdp_UI";',
      '    END IF;',
      'END $$;',
      '',
    ].join('\n'));
  });

  it('converts CodeGen\'s OBJECT_ID-guarded layered-view grant to a to_regclass guard', () => {
    const out = convert(`IF OBJECT_ID('[app].[vwOrganizations]', 'V') IS NOT NULL
BEGIN
    EXEC sp_executesql N'GRANT SELECT ON [app].[vwOrganizations] TO [cdp_UI], [cdp_Developer]';
END;`);
    expect(out).toContain(`IF to_regclass('app."vwOrganizations"') IS NOT NULL THEN`);
    expect(out).toContain('GRANT SELECT ON app."vwOrganizations" TO "cdp_UI", "cdp_Developer";');
    expect(out).not.toMatch(/sp_executesql|OBJECT_ID/i);
  });

  it('reports a guard or body it cannot read as a NEEDS HAND AUTHORING gap', () => {
    expect(convert(`IF EXISTS (SELECT 1 FROM sys.objects WHERE name = 'x')
    EXEC sp_executesql N'GRANT SELECT ON [dbo].[x] TO [r]'`)).toMatch(/^-- NEEDS HAND AUTHORING: GUARDED GRANT/);
    expect(convert(`IF OBJECT_ID('[dbo].[spX]', 'P') IS NOT NULL
    EXEC sp_executesql N'GRANT EXECUTE ON [dbo].[spX] TO [r]'`)).toMatch(/^-- NEEDS HAND AUTHORING: GUARDED GRANT/);
    expect(convert(`IF OBJECT_ID('[dbo].[vwX]', 'V') IS NOT NULL
BEGIN
    EXEC sp_executesql N'GRANT SELECT ON [dbo].[vwX] TO [r]';
    DROP VIEW [dbo].[vwY];
END`)).toMatch(/^-- NEEDS HAND AUTHORING: GUARDED GRANT/);
  });

  it('leaves a plain GRANT unchanged in shape', () => {
    expect(convert('GRANT SELECT ON [__mj].[vwFoo] TO [cdp_UI]')).toBe('GRANT SELECT ON __mj."vwFoo" TO "cdp_UI";\n');
  });
});

describe('GrantRule — EXEC shorthand, REVOKE FROM, placeholders, unbracketed names (#3345 item 3)', () => {
  it('converts GRANT EXEC ON (shorthand) to GRANT EXECUTE ON FUNCTION', () => {
    expect(convert('GRANT EXEC ON [__mj].[spCreateList] TO [cdp_UI]')).toBe(
      'GRANT EXECUTE ON FUNCTION __mj."spCreateList" TO "cdp_UI";\n'
    );
    expect(convert('GRANT EXEC ON __mj.spCreateList TO cdp_UI')).toBe(
      'GRANT EXECUTE ON FUNCTION __mj."spCreateList" TO cdp_UI;\n'
    );
  });

  it('quotes unbracketed mixed-case function names in GRANT EXECUTE and REVOKE EXECUTE ... FROM', () => {
    expect(convert('GRANT EXECUTE ON __mj.spCreateList TO cdp_UI')).toBe(
      'GRANT EXECUTE ON FUNCTION __mj."spCreateList" TO cdp_UI;\n'
    );
    expect(convert('REVOKE EXECUTE ON __mj.spCreateList FROM cdp_UI')).toBe(
      'REVOKE EXECUTE ON FUNCTION __mj."spCreateList" FROM cdp_UI;\n'
    );
  });

  it('supports ${flyway:defaultSchema} and ${mjSchema} schema placeholders', () => {
    expect(convert('GRANT EXECUTE ON ${flyway:defaultSchema}.spCreateList TO [cdp_UI]')).toBe(
      'GRANT EXECUTE ON FUNCTION ${flyway:defaultSchema}."spCreateList" TO "cdp_UI";\n'
    );
    expect(convert('REVOKE EXEC ON ${flyway:defaultSchema}.spCreateList FROM [cdp_UI]')).toBe(
      'REVOKE EXECUTE ON FUNCTION ${flyway:defaultSchema}."spCreateList" FROM "cdp_UI";\n'
    );
    expect(convert('GRANT SELECT ON ${mjSchema}.vwEntities TO [cdp_UI]')).toBe(
      'GRANT SELECT ON ${mjSchema}."vwEntities" TO "cdp_UI";\n'
    );
    expect(convert('REVOKE SELECT ON SCHEMA::${flyway:defaultSchema} FROM PUBLIC')).toBe(
      'REVOKE SELECT ON ALL TABLES IN SCHEMA ${flyway:defaultSchema} FROM PUBLIC;\n'
    );
  });
});
