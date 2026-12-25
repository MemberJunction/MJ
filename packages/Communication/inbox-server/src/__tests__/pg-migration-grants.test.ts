import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const PG_V6_DIR = path.join(REPO_ROOT, 'migrations-pg', 'v6');
const SS_V6_DIR = path.join(REPO_ROOT, 'migrations', 'v6');

const APPLICATION_ROLES = ['cdp_UI', 'cdp_Developer', 'cdp_Integration'] as const;
type AppRole = (typeof APPLICATION_ROLES)[number];

interface ObjectPrivileges {
  select: Set<AppRole>;
  insert: Set<AppRole>;
  update: Set<AppRole>;
  delete: Set<AppRole>;
  execute: Set<AppRole>;
  columnSelect: Set<AppRole>;
}

function emptyPrivileges(): ObjectPrivileges {
  return {
    select: new Set<AppRole>(),
    insert: new Set<AppRole>(),
    update: new Set<AppRole>(),
    delete: new Set<AppRole>(),
    execute: new Set<AppRole>(),
    columnSelect: new Set<AppRole>(),
  };
}

function isAppRole(role: string): role is AppRole {
  return (APPLICATION_ROLES as readonly string[]).includes(role);
}

/**
 * Replays PostgreSQL GRANT/REVOKE statements across a sequence of `.pg.sql` migration
 * files for the given target objects (`vw*`, base tables, and `sp*` routines).
 *
 * Models:
 *   1. PostgreSQL `ALTER DEFAULT PRIVILEGES` when an Inbox table is created in `V202612250100`
 *      (`cdp_UI` starts with `SELECT`; `cdp_Developer` and `cdp_Integration` start with full DML).
 *   2. Direct and `EXECUTE '...'` statements for `GRANT`/`REVOKE` on views, tables (including
 *      column-level `SELECT (...)`), and `FUNCTION`/`ROUTINE`.
 *   3. `PostgreSQLCodeGenProvider.emitRoutineGuardedRevokes` `DO $$ ... p.proname = '<fn>' ...`
 *      loops that `EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, '<role>')`.
 */
function replayPostgresGrants(
  migrations: ReadonlyArray<{ name: string; sql: string }>,
  targets: ReadonlyArray<string>,
): Map<string, ObjectPrivileges> {
  const state = new Map<string, ObjectPrivileges>();
  const targetSet = new Set(targets);
  for (const target of targets) {
    state.set(target, emptyPrivileges());
  }

  const getObj = (name: string): ObjectPrivileges | undefined => state.get(name);

  for (const migration of migrations) {
    const { sql } = migration;

    // 1. Model default table privileges when a target table is first created in a migration.
    for (const match of sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"?__mj"?\.)?"([A-Za-z0-9_]+)"/gi)) {
      const tableName = match[1];
      const priv = getObj(tableName);
      if (priv) {
        priv.select.add('cdp_UI');
        for (const r of ['cdp_Developer', 'cdp_Integration'] as const) {
          priv.select.add(r);
          priv.insert.add(r);
          priv.update.add(r);
          priv.delete.add(r);
        }
      }
    }

    // 2. Scan SQL sequentially in source order so later statements in the same migration
    //    properly override earlier ones (e.g. REVOKE followed by GRANT).
    const events: Array<{ index: number; apply: () => void }> = [];

    // 2a. Routine-guarded revoke blocks:
    //     WHERE n.nspname = '__mj' AND p.proname = 'spCreateInboxThread' ...
    //     EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
    const routineBlockRe =
      /DO\s+\$[A-Za-z0-9_]*\$[\s\S]*?p\.proname\s*=\s*'([A-Za-z0-9_]+)'[\s\S]*?END\s+\$[A-Za-z0-9_]*\$;/gi;
    for (const blockMatch of sql.matchAll(routineBlockRe)) {
      const fnName = blockMatch[1];
      if (!targetSet.has(fnName)) continue;
      const blockText = blockMatch[0];
      const baseIndex = blockMatch.index ?? 0;

      for (const roleMatch of blockText.matchAll(
        /REVOKE\s+EXECUTE\s+ON\s+ROUTINE\s+%s\s+FROM\s+%I'\s*,\s*r\.sig\s*,\s*'([^']+)'/gi,
      )) {
        const role = roleMatch[1];
        if (!isAppRole(role)) continue;
        events.push({
          index: baseIndex + (roleMatch.index ?? 0),
          apply: () => {
            getObj(fnName)?.execute.delete(role);
          },
        });
      }

      for (const roleListMatch of blockText.matchAll(
        /REVOKE\s+EXECUTE\s+ON\s+ROUTINE\s+%s\s+FROM\s+([^'"]+?(?:'|"[^"]+"(?:\s*,\s*"[^"]+")*))/gi,
      )) {
        const roleList = roleListMatch[1];
        for (const r of APPLICATION_ROLES) {
          if (roleList.includes(`"${r}"`)) {
            events.push({
              index: baseIndex + (roleListMatch.index ?? 0),
              apply: () => {
                getObj(fnName)?.execute.delete(r);
              },
            });
          }
        }
      }

      for (const grantMatch of blockText.matchAll(
        /GRANT\s+EXECUTE\s+ON\s+ROUTINE\s+%s\s+TO\s+([^']+)/gi,
      )) {
        const roleList = grantMatch[1];
        for (const r of APPLICATION_ROLES) {
          if (roleList.includes(`"${r}"`)) {
            events.push({
              index: baseIndex + (grantMatch.index ?? 0),
              apply: () => {
                getObj(fnName)?.execute.add(r);
              },
            });
          }
        }
      }
    }

    // 2b. Direct and EXECUTE '...' GRANT/REVOKE statements on views, tables, and functions.
    const stmtRe =
      /\b(GRANT|REVOKE)\s+((?:SELECT|INSERT|UPDATE|DELETE|EXECUTE|ALL)(?:\s*\([^)]*\))?(?:\s*,\s*(?:SELECT|INSERT|UPDATE|DELETE|EXECUTE|ALL)(?:\s*\([^)]*\))?)*)\s+ON\s+(?:(TABLE|FUNCTION|ROUTINE)\s+)?(?:"?__mj"?\.)?"([A-Za-z0-9_]+)"\s+(TO|FROM)\s+([^;'\n]+)/gi;

    for (const m of sql.matchAll(stmtRe)) {
      const action = m[1].toUpperCase();
      const privExpr = m[2];
      const objectName = m[4];
      const roleExpr = m[6];
      if (!targetSet.has(objectName)) continue;

      const roles: AppRole[] = [];
      for (const r of APPLICATION_ROLES) {
        if (roleExpr.includes(`"${r}"`) || new RegExp(`\\b${r}\\b`).test(roleExpr)) {
          roles.push(r);
        }
      }
      if (roles.length === 0) continue;

      const hasColSelect = /\bSELECT\s*\(/i.test(privExpr);
      const strippedPrivs = privExpr.replace(/\([^)]*\)/g, '');
      const tokens = strippedPrivs
        .split(',')
        .map((t) => t.trim().toUpperCase())
        .filter(Boolean);

      events.push({
        index: m.index ?? 0,
        apply: () => {
          const obj = getObj(objectName);
          if (!obj) return;
          for (const role of roles) {
            for (const tok of tokens) {
              if (tok === 'SELECT') {
                if (hasColSelect) {
                  if (action === 'GRANT') obj.columnSelect.add(role);
                  else obj.columnSelect.delete(role);
                } else {
                  if (action === 'GRANT') obj.select.add(role);
                  else obj.select.delete(role);
                }
              } else if (tok === 'INSERT') {
                if (action === 'GRANT') obj.insert.add(role);
                else obj.insert.delete(role);
              } else if (tok === 'UPDATE') {
                if (action === 'GRANT') obj.update.add(role);
                else obj.update.delete(role);
              } else if (tok === 'DELETE') {
                if (action === 'GRANT') obj.delete.add(role);
                else obj.delete.delete(role);
              } else if (tok === 'EXECUTE') {
                if (action === 'GRANT') obj.execute.add(role);
                else obj.execute.delete(role);
              } else if (tok === 'ALL') {
                if (action === 'GRANT') {
                  obj.select.add(role);
                  obj.insert.add(role);
                  obj.update.add(role);
                  obj.delete.add(role);
                } else {
                  obj.select.delete(role);
                  obj.insert.delete(role);
                  obj.update.delete(role);
                  obj.delete.delete(role);
                }
              }
            }
          }
        },
      });
    }

    events.sort((a, b) => a.index - b.index);
    for (const ev of events) {
      ev.apply();
    }
  }

  return state;
}

function loadPgMigrationsFromInboxCore(): Array<{ name: string; sql: string }> {
  const files = fs
    .readdirSync(PG_V6_DIR)
    .filter((f) => /^V\d{12}__.*\.pg\.sql$/.test(f))
    .filter((f) => f.slice(0, 13) >= 'V202612250100')
    .sort();
  return files.map((name) => ({
    name,
    sql: fs.readFileSync(path.join(PG_V6_DIR, name), 'utf8'),
  }));
}

describe('PostgreSQL & SQL Server Inbox migration role grants (Cycle 19 F-1 regression guard)', () => {
  const THREAD_AND_MESSAGE_TARGETS = [
    'vwInboxThreads',
    'vwInboxMessages',
    'InboxThread',
    'InboxMessage',
    'spCreateInboxThread',
    'spUpdateInboxThread',
    'spDeleteInboxThread',
    'spCreateInboxMessage',
    'spUpdateInboxMessage',
    'spDeleteInboxMessage',
  ] as const;

  const ALL_INBOX_VIEWS = [
    'vwInboxChannelTypes',
    'vwInboxAccounts',
    'vwInboxCategories',
    'vwInboxThreads',
    'vwInboxMessages',
    'vwInboxEntityResolvers',
    'vwInboxPromotionSinks',
    'vwInboxEntityLinks',
    'vwInboxRules',
    'vwInboxAgentExtensions',
    'vwInboxGovernancePolicies',
  ] as const;

  it('preserves cdp_UI SELECT on all 11 Inbox views and full CRUD grants on InboxThread/InboxMessage across all PG migrations', () => {
    const migrations = loadPgMigrationsFromInboxCore();
    expect(migrations.some((m) => m.name.includes('V202612250100'))).toBe(true);
    expect(migrations.some((m) => m.name.includes('V202612250600'))).toBe(true);

    const finalState = replayPostgresGrants(migrations, [
      ...new Set([...THREAD_AND_MESSAGE_TARGETS, ...ALL_INBOX_VIEWS]),
    ]);

    // Every Inbox view must remain readable by cdp_UI after the full PG migration sequence.
    for (const viewName of ALL_INBOX_VIEWS) {
      expect(
        finalState.get(viewName)?.select.has('cdp_UI'),
        `${viewName} must grant SELECT to cdp_UI`,
      ).toBe(true);
    }

    // InboxThread and InboxMessage must allow cdp_UI SELECT on views + tables,
    // INSERT/UPDATE/DELETE + column SELECT on tables, and EXECUTE on all six CRUD functions.
    for (const viewName of ['vwInboxThreads', 'vwInboxMessages'] as const) {
      const priv = finalState.get(viewName)!;
      expect(priv.select.has('cdp_UI')).toBe(true);
      expect(priv.select.has('cdp_Developer')).toBe(false);
      expect(priv.select.has('cdp_Integration')).toBe(false);
    }

    for (const tableName of ['InboxThread', 'InboxMessage'] as const) {
      const priv = finalState.get(tableName)!;
      expect(priv.select.has('cdp_UI'), `${tableName} must preserve table SELECT for cdp_UI`).toBe(true);
      expect(priv.columnSelect.has('cdp_UI'), `${tableName} must grant column SELECT for cdp_UI`).toBe(true);
      expect(priv.insert.has('cdp_UI'), `${tableName} must grant INSERT to cdp_UI`).toBe(true);
      expect(priv.update.has('cdp_UI'), `${tableName} must grant UPDATE to cdp_UI`).toBe(true);
      expect(priv.delete.has('cdp_UI'), `${tableName} must grant DELETE to cdp_UI`).toBe(true);

      // Deliberate sensitive-entity boundary: Developer and Integration have Can*=false in metadata.
      for (const restrictedRole of ['cdp_Developer', 'cdp_Integration'] as const) {
        expect(priv.select.has(restrictedRole), `${tableName} must revoke SELECT from ${restrictedRole}`).toBe(false);
        expect(priv.insert.has(restrictedRole), `${tableName} must revoke INSERT from ${restrictedRole}`).toBe(false);
        expect(priv.update.has(restrictedRole), `${tableName} must revoke UPDATE from ${restrictedRole}`).toBe(false);
        expect(priv.delete.has(restrictedRole), `${tableName} must revoke DELETE from ${restrictedRole}`).toBe(false);
      }
    }

    for (const fnName of [
      'spCreateInboxThread',
      'spUpdateInboxThread',
      'spDeleteInboxThread',
      'spCreateInboxMessage',
      'spUpdateInboxMessage',
      'spDeleteInboxMessage',
    ] as const) {
      const priv = finalState.get(fnName)!;
      expect(priv.execute.has('cdp_UI'), `${fnName} must grant EXECUTE to cdp_UI`).toBe(true);
      expect(priv.execute.has('cdp_Developer'), `${fnName} must revoke EXECUTE from cdp_Developer`).toBe(false);
      expect(priv.execute.has('cdp_Integration'), `${fnName} must revoke EXECUTE from cdp_Integration`).toBe(false);
    }
  });

  it('guarantees no individual PG migration after V202612250600 drops cdp_UI grants on InboxThread or InboxMessage objects', () => {
    const migrations = loadPgMigrationsFromInboxCore();
    const idx0600 = migrations.findIndex((m) => m.name.includes('V202612250600'));
    expect(idx0600).toBeGreaterThanOrEqual(0);

    // Check state after V202612250600 AND after every subsequent PG migration individually.
    for (let i = idx0600; i < migrations.length; i++) {
      const prefix = migrations.slice(0, i + 1);
      const stateAfter = replayPostgresGrants(prefix, THREAD_AND_MESSAGE_TARGETS);
      const currentName = migrations[i].name;

      for (const viewName of ['vwInboxThreads', 'vwInboxMessages'] as const) {
        expect(
          stateAfter.get(viewName)?.select.has('cdp_UI'),
          `Migration ${currentName} dropped cdp_UI SELECT on ${viewName}`,
        ).toBe(true);
      }
      for (const tableName of ['InboxThread', 'InboxMessage'] as const) {
        const priv = stateAfter.get(tableName)!;
        expect(priv.select.has('cdp_UI'), `Migration ${currentName} dropped cdp_UI SELECT on ${tableName}`).toBe(true);
        expect(priv.insert.has('cdp_UI'), `Migration ${currentName} dropped cdp_UI INSERT on ${tableName}`).toBe(true);
        expect(priv.update.has('cdp_UI'), `Migration ${currentName} dropped cdp_UI UPDATE on ${tableName}`).toBe(true);
        expect(priv.delete.has('cdp_UI'), `Migration ${currentName} dropped cdp_UI DELETE on ${tableName}`).toBe(true);
      }
      for (const fnName of [
        'spCreateInboxThread',
        'spUpdateInboxThread',
        'spDeleteInboxThread',
        'spCreateInboxMessage',
        'spUpdateInboxMessage',
        'spDeleteInboxMessage',
      ] as const) {
        expect(
          stateAfter.get(fnName)?.execute.has('cdp_UI'),
          `Migration ${currentName} dropped cdp_UI EXECUTE on ${fnName}`,
        ).toBe(true);
      }
    }
  });

  it('detects a hypothetical later PG migration that revokes cdp_UI access without restoring it (self-test)', () => {
    const migrations = loadPgMigrationsFromInboxCore();
    const badMigration = {
      name: 'V202612259999__v6.3.x__Synthetic_Bad_Rebake.pg.sql',
      sql: `
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
                EXECUTE 'REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwInboxThreads" FROM "cdp_UI"';
                EXECUTE 'REVOKE INSERT ON TABLE "__mj"."InboxThread" FROM "cdp_UI"';
            END IF;
        END $$;
        DO $$
        DECLARE r RECORD;
        BEGIN
            FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_catalog.pg_proc p
                JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = '__mj' AND p.proname = 'spCreateInboxThread'
            LOOP
                IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
                    EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
                END IF;
            END LOOP;
        END $$;
      `,
    };
    const afterBad = replayPostgresGrants([...migrations, badMigration], THREAD_AND_MESSAGE_TARGETS);
    expect(afterBad.get('vwInboxThreads')?.select.has('cdp_UI')).toBe(false);
    expect(afterBad.get('InboxThread')?.insert.has('cdp_UI')).toBe(false);
    expect(afterBad.get('spCreateInboxThread')?.execute.has('cdp_UI')).toBe(false);
  });

  it('aligns SQL Server V202612250600 role grants with PostgreSQL (cdp_UI granted, PUBLIC/cdp_Developer/cdp_Integration revoked)', () => {
    const ssPath = path.join(SS_V6_DIR, 'V202612250600__v6.3.x__Inbox_CaseSensitive_Provider_IDs.sql');
    const ssSql = fs.readFileSync(ssPath, 'utf8');

    for (const tableName of ['InboxThread', 'InboxMessage']) {
      expect(ssSql).toContain(
        `REVOKE SELECT, INSERT, UPDATE, DELETE ON [\${flyway:defaultSchema}].[${tableName}] FROM PUBLIC;`,
      );
      expect(ssSql).toContain(
        `REVOKE SELECT, INSERT, UPDATE, DELETE ON [\${flyway:defaultSchema}].[${tableName}] FROM [cdp_Developer], [cdp_Integration];`,
      );
    }

    for (const viewName of ['vwInboxThreads', 'vwInboxMessages']) {
      expect(ssSql).toContain(
        `REVOKE SELECT, INSERT, UPDATE, DELETE ON [\${flyway:defaultSchema}].[${viewName}] FROM PUBLIC;`,
      );
      expect(ssSql).toContain(
        `REVOKE SELECT, INSERT, UPDATE, DELETE ON [\${flyway:defaultSchema}].[${viewName}] FROM [cdp_Developer], [cdp_Integration];`,
      );
      expect(ssSql).toContain(
        `GRANT SELECT ON [\${flyway:defaultSchema}].[${viewName}] TO [cdp_UI];`,
      );
      expect(ssSql).not.toMatch(
        new RegExp(`GRANT SELECT ON \\[\\$\\{flyway:defaultSchema\\}\\]\\.\\[${viewName}\\] TO [^;]*(cdp_Developer|cdp_Integration)`),
      );
    }

    for (const spName of [
      'spCreateInboxThread',
      'spUpdateInboxThread',
      'spDeleteInboxThread',
      'spCreateInboxMessage',
      'spUpdateInboxMessage',
      'spDeleteInboxMessage',
    ]) {
      expect(ssSql).toContain(
        `REVOKE EXECUTE ON [\${flyway:defaultSchema}].[${spName}] FROM PUBLIC;`,
      );
      expect(ssSql).toContain(
        `REVOKE EXECUTE ON [\${flyway:defaultSchema}].[${spName}] FROM [cdp_Developer], [cdp_Integration];`,
      );
      expect(ssSql).toContain(
        `GRANT EXECUTE ON [\${flyway:defaultSchema}].[${spName}] TO [cdp_UI];`,
      );
    }
  });
});
