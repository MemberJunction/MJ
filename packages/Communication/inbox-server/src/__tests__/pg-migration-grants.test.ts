import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const PG_V6_DIR = path.join(REPO_ROOT, 'migrations-pg', 'v6');
const SS_V6_DIR = path.join(REPO_ROOT, 'migrations', 'v6');
const PERMISSIONS_JSON_PATH = path.join(REPO_ROOT, 'metadata', 'entity-permissions', '.inbox-entity-permissions.json');
const INBOX_SERVER_SRC_DIR = path.join(REPO_ROOT, 'packages', 'Communication', 'inbox-server', 'src');

const APPLICATION_ROLES = ['cdp_UI', 'cdp_Developer', 'cdp_Integration'] as const;
type AppRole = (typeof APPLICATION_ROLES)[number];

const ROLE_NAME_TO_SQL_ROLE: Record<string, AppRole> = {
  UI: 'cdp_UI',
  Developer: 'cdp_Developer',
  Integration: 'cdp_Integration',
};

interface InboxEntityDescriptor {
  entityName: string;
  tableName: string;
  viewName: string;
  spCreate: string;
  spUpdate: string;
  spDelete: string;
}

const ALL_INBOX_ENTITIES: ReadonlyArray<InboxEntityDescriptor> = [
  {
    entityName: 'MJ: Inbox Channel Types',
    tableName: 'InboxChannelType',
    viewName: 'vwInboxChannelTypes',
    spCreate: 'spCreateInboxChannelType',
    spUpdate: 'spUpdateInboxChannelType',
    spDelete: 'spDeleteInboxChannelType',
  },
  {
    entityName: 'MJ: Inbox Accounts',
    tableName: 'InboxAccount',
    viewName: 'vwInboxAccounts',
    spCreate: 'spCreateInboxAccount',
    spUpdate: 'spUpdateInboxAccount',
    spDelete: 'spDeleteInboxAccount',
  },
  {
    entityName: 'MJ: Inbox Categories',
    tableName: 'InboxCategory',
    viewName: 'vwInboxCategories',
    spCreate: 'spCreateInboxCategory',
    spUpdate: 'spUpdateInboxCategory',
    spDelete: 'spDeleteInboxCategory',
  },
  {
    entityName: 'MJ: Inbox Threads',
    tableName: 'InboxThread',
    viewName: 'vwInboxThreads',
    spCreate: 'spCreateInboxThread',
    spUpdate: 'spUpdateInboxThread',
    spDelete: 'spDeleteInboxThread',
  },
  {
    entityName: 'MJ: Inbox Messages',
    tableName: 'InboxMessage',
    viewName: 'vwInboxMessages',
    spCreate: 'spCreateInboxMessage',
    spUpdate: 'spUpdateInboxMessage',
    spDelete: 'spDeleteInboxMessage',
  },
  {
    entityName: 'MJ: Inbox Entity Resolvers',
    tableName: 'InboxEntityResolver',
    viewName: 'vwInboxEntityResolvers',
    spCreate: 'spCreateInboxEntityResolver',
    spUpdate: 'spUpdateInboxEntityResolver',
    spDelete: 'spDeleteInboxEntityResolver',
  },
  {
    entityName: 'MJ: Inbox Promotion Sinks',
    tableName: 'InboxPromotionSink',
    viewName: 'vwInboxPromotionSinks',
    spCreate: 'spCreateInboxPromotionSink',
    spUpdate: 'spUpdateInboxPromotionSink',
    spDelete: 'spDeleteInboxPromotionSink',
  },
  {
    entityName: 'MJ: Inbox Entity Links',
    tableName: 'InboxEntityLink',
    viewName: 'vwInboxEntityLinks',
    spCreate: 'spCreateInboxEntityLink',
    spUpdate: 'spUpdateInboxEntityLink',
    spDelete: 'spDeleteInboxEntityLink',
  },
  {
    entityName: 'MJ: Inbox Rules',
    tableName: 'InboxRule',
    viewName: 'vwInboxRules',
    spCreate: 'spCreateInboxRule',
    spUpdate: 'spUpdateInboxRule',
    spDelete: 'spDeleteInboxRule',
  },
  {
    entityName: 'MJ: Inbox Agent Extensions',
    tableName: 'InboxAgentExtension',
    viewName: 'vwInboxAgentExtensions',
    spCreate: 'spCreateInboxAgentExtension',
    spUpdate: 'spUpdateInboxAgentExtension',
    spDelete: 'spDeleteInboxAgentExtension',
  },
  {
    entityName: 'MJ: Inbox Governance Policies',
    tableName: 'InboxGovernancePolicy',
    viewName: 'vwInboxGovernancePolicies',
    spCreate: 'spCreateInboxGovernancePolicy',
    spUpdate: 'spUpdateInboxGovernancePolicy',
    spDelete: 'spDeleteInboxGovernancePolicy',
  },
];

const GUARDED_OUTBOX_PROCS = [
  'spInboxClaimMessageForSend',
  'spInboxCancelMessageByState',
] as const;

const GUARDED_SYNC_LEASE_PROCS = [
  'spInboxAcquireAccountSyncLease',
  'spInboxRenewAccountSyncLease',
  'spInboxReleaseAccountSyncLease',
  'spInboxAssertAccountSyncLeaseHeld',
  'spInboxCommitAccountSyncBookkeeping',
  'spInboxClaimReauthNotificationDelivery',
  'spInboxAssertReauthClaimHeld',
  'spInboxMarkReauthNotificationDelivered',
  'spInboxResetAccountAfterReconnect',
  'spInboxUpdateAccountSyncConfig',
] as const;

const ALL_GUARDED_INBOX_PROCS = [
  ...GUARDED_OUTBOX_PROCS,
  ...GUARDED_SYNC_LEASE_PROCS,
] as const;

interface ObjectPrivileges {
  select: Set<AppRole>;
  insert: Set<AppRole>;
  update: Set<AppRole>;
  delete: Set<AppRole>;
  execute: Set<AppRole>;
  columnSelect: Set<AppRole>;
}

interface PermissionMetadataRow {
  fields: {
    EntityID: string;
    RoleID: string;
    Type: string;
    CanRead: boolean;
    CanCreate: boolean;
    CanUpdate: boolean;
    CanDelete: boolean;
  };
}

interface ExpectedRolePerm {
  CanRead: boolean;
  CanCreate: boolean;
  CanUpdate: boolean;
  CanDelete: boolean;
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

function loadPermissionMetadata(): Map<string, Map<AppRole, ExpectedRolePerm>> {
  const raw = JSON.parse(fs.readFileSync(PERMISSIONS_JSON_PATH, 'utf8')) as PermissionMetadataRow[];
  const byEntity = new Map<string, Map<AppRole, ExpectedRolePerm>>();
  for (const row of raw) {
    const entityMatch = /^@lookup:MJ: Entities\.Name=(.+)$/.exec(row.fields.EntityID);
    const roleMatch = /^@lookup:MJ: Roles\.Name=(.+)$/.exec(row.fields.RoleID);
    if (!entityMatch || !roleMatch) continue;
    const sqlRole = ROLE_NAME_TO_SQL_ROLE[roleMatch[1]];
    if (!sqlRole) continue;
    let roleMap = byEntity.get(entityMatch[1]);
    if (!roleMap) {
      roleMap = new Map<AppRole, ExpectedRolePerm>();
      byEntity.set(entityMatch[1], roleMap);
    }
    roleMap.set(sqlRole, {
      CanRead: Boolean(row.fields.CanRead),
      CanCreate: Boolean(row.fields.CanCreate),
      CanUpdate: Boolean(row.fields.CanUpdate),
      CanDelete: Boolean(row.fields.CanDelete),
    });
  }
  return byEntity;
}

/**
 * Replays PostgreSQL GRANT/REVOKE statements across a sequence of `.pg.sql` migration
 * files for the given target objects (`vw*`, base tables, and `sp*` routines).
 *
 * Models:
 *   1. PostgreSQL `ALTER DEFAULT PRIVILEGES` when an Inbox table or routine is created
 *      (`cdp_UI` starts with table `SELECT` + routine `EXECUTE`; `cdp_Developer` and
 *      `cdp_Integration` start with full table DML + routine `EXECUTE`).
 *   2. Direct and `EXECUTE '...'` statements for `GRANT`/`REVOKE` on views, tables (including
 *      column-level `SELECT (...)`), and `FUNCTION`/`ROUTINE`.
 *   3. `PostgreSQLCodeGenProvider.emitRoutineGuardedRevokes` `DO $$ ... p.proname = '<fn>' ...`
 *      loops that `EXECUTE format('REVOKE/GRANT EXECUTE ON ROUTINE %s ...')`.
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
    const events: Array<{ index: number; apply: () => void }> = [];

    // 1a. Model default table privileges when a target table is first created in a migration.
    for (const match of sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"?__mj"?\.)?"([A-Za-z0-9_]+)"/gi)) {
      const tableName = match[1];
      if (!targetSet.has(tableName)) continue;
      events.push({
        index: match.index ?? 0,
        apply: () => {
          const priv = getObj(tableName);
          if (!priv) return;
          priv.select.add('cdp_UI');
          for (const r of ['cdp_Developer', 'cdp_Integration'] as const) {
            priv.select.add(r);
            priv.insert.add(r);
            priv.update.add(r);
            priv.delete.add(r);
          }
        },
      });
    }

    // 1b. Model default routine EXECUTE privileges when a target function is created.
    for (const match of sql.matchAll(
      /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:"?__mj"?\.)?"([A-Za-z0-9_]+)"/gi,
    )) {
      const fnName = match[1];
      if (!targetSet.has(fnName)) continue;
      events.push({
        index: match.index ?? 0,
        apply: () => {
          const priv = getObj(fnName);
          if (!priv) return;
          for (const r of APPLICATION_ROLES) {
            priv.execute.add(r);
          }
        },
      });
    }

    // 2a. Routine-guarded revoke/grant blocks:
    //     WHERE n.nspname = '__mj' AND p.proname = 'spCreateInboxThread' ...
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

/**
 * Replays SQL Server GRANT/REVOKE statements across a sequence of `.sql` migration files
 * for the given target objects (`vw*`, base tables, and `sp*` stored procedures).
 *
 * SQL Server has no default table/routine grants for application roles, so every privilege
 * starts empty and is driven strictly by explicit GRANT/REVOKE statements (and cleared on
 * `DROP VIEW`/`DROP PROCEDURE` since dropping an object clears its permissions).
 */
function replaySqlServerGrants(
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
    const events: Array<{ index: number; apply: () => void }> = [];

    // Dropping a view or procedure resets its object-level permissions in SQL Server.
    const dropRe =
      /\bDROP\s+(?:VIEW|PROCEDURE|PROC)\s+(?:IF\s+EXISTS\s+)?(?:\[\$\{flyway:defaultSchema\}\]|\$\{flyway:defaultSchema\}|\[?__mj\]?)\.\[?([A-Za-z0-9_]+)\]?/gi;
    for (const m of sql.matchAll(dropRe)) {
      const objectName = m[1];
      if (!targetSet.has(objectName)) continue;
      events.push({
        index: m.index ?? 0,
        apply: () => {
          state.set(objectName, emptyPrivileges());
        },
      });
    }

    const stmtRe =
      /\b(GRANT|REVOKE)\s+((?:SELECT|INSERT|UPDATE|DELETE|EXECUTE|ALL)(?:\s*,\s*(?:SELECT|INSERT|UPDATE|DELETE|EXECUTE|ALL))*)\s+ON\s+(?:OBJECT::)?(?:\[\$\{flyway:defaultSchema\}\]|\$\{flyway:defaultSchema\}|\[?__mj\]?)\.\[?([A-Za-z0-9_]+)\]?\s+(TO|FROM)\s+([^;\r\n]+)/gi;

    for (const m of sql.matchAll(stmtRe)) {
      const action = m[1].toUpperCase();
      const privExpr = m[2];
      const objectName = m[3];
      const roleExpr = m[5];
      if (!targetSet.has(objectName)) continue;

      const roles: AppRole[] = [];
      for (const r of APPLICATION_ROLES) {
        if (roleExpr.includes(`[${r}]`) || new RegExp(`\\b${r}\\b`).test(roleExpr)) {
          roles.push(r);
        }
      }
      if (roles.length === 0) continue;

      const tokens = privExpr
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
                if (action === 'GRANT') obj.select.add(role);
                else obj.select.delete(role);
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

function loadSqlServerMigrationsFromInboxCore(): Array<{ name: string; sql: string }> {
  const files = fs
    .readdirSync(SS_V6_DIR)
    .filter((f) => /^V\d{12}__.*\.sql$/.test(f))
    .filter((f) => f.slice(0, 13) >= 'V202612250100')
    .sort();
  return files.map((name) => ({
    name,
    sql: fs.readFileSync(path.join(SS_V6_DIR, name), 'utf8'),
  }));
}

function collectSourceTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue;
      results.push(...collectSourceTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      results.push(full);
    }
  }
  return results;
}

function allInboxTargetObjects(): string[] {
  const targets: string[] = [...ALL_GUARDED_INBOX_PROCS];
  for (const entity of ALL_INBOX_ENTITIES) {
    targets.push(entity.tableName, entity.viewName, entity.spCreate, entity.spUpdate, entity.spDelete);
  }
  return targets;
}

describe('PostgreSQL & SQL Server Inbox migration role grants & guarded outbox sprocs', () => {
  it('declares explicit UI, Developer, and Integration metadata permissions for all 11 Inbox entities', () => {
    const permMetadata = loadPermissionMetadata();
    for (const entity of ALL_INBOX_ENTITIES) {
      const roleMap = permMetadata.get(entity.entityName);
      expect(roleMap, `Missing metadata permissions for ${entity.entityName}`).toBeDefined();
      for (const role of APPLICATION_ROLES) {
        expect(
          roleMap?.get(role),
          `Missing explicit ${role} permission row for ${entity.entityName} in .inbox-entity-permissions.json`,
        ).toBeDefined();
      }
    }
  });

  it('matches final PostgreSQL grants for ALL 11 Inbox entities against .inbox-entity-permissions.json', () => {
    const permMetadata = loadPermissionMetadata();
    const migrations = loadPgMigrationsFromInboxCore();
    expect(migrations.some((m) => m.name.includes('V202612250100'))).toBe(true);
    expect(migrations.some((m) => m.name.includes('V202612250600'))).toBe(true);
    expect(migrations.some((m) => m.name.includes('V202612250700'))).toBe(true);

    const finalState = replayPostgresGrants(migrations, allInboxTargetObjects());

    for (const entity of ALL_INBOX_ENTITIES) {
      const roleMap = permMetadata.get(entity.entityName)!;
      const viewPriv = finalState.get(entity.viewName)!;
      const tablePriv = finalState.get(entity.tableName)!;
      const spCreatePriv = finalState.get(entity.spCreate)!;
      const spUpdatePriv = finalState.get(entity.spUpdate)!;
      const spDeletePriv = finalState.get(entity.spDelete)!;

      for (const role of APPLICATION_ROLES) {
        const expected = roleMap.get(role)!;

        // Base view SELECT matches CanRead
        expect(viewPriv.select.has(role), `PG ${entity.viewName} SELECT for ${role}`).toBe(expected.CanRead);

        // PG base table DML matches CRUD permissions (SECURITY INVOKER routines need table DML)
        expect(tablePriv.select.has(role), `PG ${entity.tableName} TABLE SELECT for ${role}`).toBe(expected.CanRead);
        expect(tablePriv.insert.has(role), `PG ${entity.tableName} TABLE INSERT for ${role}`).toBe(expected.CanCreate);
        expect(tablePriv.update.has(role), `PG ${entity.tableName} TABLE UPDATE for ${role}`).toBe(expected.CanUpdate);
        expect(tablePriv.delete.has(role), `PG ${entity.tableName} TABLE DELETE for ${role}`).toBe(expected.CanDelete);

        // CRUD function EXECUTE matches CanCreate / CanUpdate / CanDelete
        expect(spCreatePriv.execute.has(role), `PG ${entity.spCreate} EXECUTE for ${role}`).toBe(expected.CanCreate);
        expect(spUpdatePriv.execute.has(role), `PG ${entity.spUpdate} EXECUTE for ${role}`).toBe(expected.CanUpdate);
        expect(spDeletePriv.execute.has(role), `PG ${entity.spDelete} EXECUTE for ${role}`).toBe(expected.CanDelete);
      }
    }
  });

  it('matches final SQL Server grants for ALL 11 Inbox entities against .inbox-entity-permissions.json', () => {
    const permMetadata = loadPermissionMetadata();
    const migrations = loadSqlServerMigrationsFromInboxCore();
    expect(migrations.some((m) => m.name.includes('V202612250100'))).toBe(true);
    expect(migrations.some((m) => m.name.includes('V202612250600'))).toBe(true);
    expect(migrations.some((m) => m.name.includes('V202612250700'))).toBe(true);

    const finalState = replaySqlServerGrants(migrations, allInboxTargetObjects());

    for (const entity of ALL_INBOX_ENTITIES) {
      const roleMap = permMetadata.get(entity.entityName)!;
      const viewPriv = finalState.get(entity.viewName)!;
      const tablePriv = finalState.get(entity.tableName)!;
      const spCreatePriv = finalState.get(entity.spCreate)!;
      const spUpdatePriv = finalState.get(entity.spUpdate)!;
      const spDeletePriv = finalState.get(entity.spDelete)!;

      for (const role of APPLICATION_ROLES) {
        const expected = roleMap.get(role)!;

        // SQL Server never grants direct base-table DML to application roles (ownership chaining only)
        expect(tablePriv.select.has(role), `SS ${entity.tableName} TABLE SELECT for ${role}`).toBe(false);
        expect(tablePriv.insert.has(role), `SS ${entity.tableName} TABLE INSERT for ${role}`).toBe(false);
        expect(tablePriv.update.has(role), `SS ${entity.tableName} TABLE UPDATE for ${role}`).toBe(false);
        expect(tablePriv.delete.has(role), `SS ${entity.tableName} TABLE DELETE for ${role}`).toBe(false);

        // Base view SELECT matches CanRead
        expect(viewPriv.select.has(role), `SS ${entity.viewName} SELECT for ${role}`).toBe(expected.CanRead);

        // CRUD stored procedure EXECUTE matches CanCreate / CanUpdate / CanDelete
        expect(spCreatePriv.execute.has(role), `SS ${entity.spCreate} EXECUTE for ${role}`).toBe(expected.CanCreate);
        expect(spUpdatePriv.execute.has(role), `SS ${entity.spUpdate} EXECUTE for ${role}`).toBe(expected.CanUpdate);
        expect(spDeletePriv.execute.has(role), `SS ${entity.spDelete} EXECUTE for ${role}`).toBe(expected.CanDelete);
      }
    }
  });

  it('grants EXECUTE on guarded outbox procedures to cdp_UI only on both SQL Server and PostgreSQL, with no dynamic SQL', () => {
    const ssMigrations = loadSqlServerMigrationsFromInboxCore();
    const pgMigrations = loadPgMigrationsFromInboxCore();

    const ssFinal = replaySqlServerGrants(ssMigrations, allInboxTargetObjects());
    const pgFinal = replayPostgresGrants(pgMigrations, allInboxTargetObjects());

    // F-19: User-callable outbox procs remain cdp_UI-only (with SESSION_CONTEXT / current_setting
    // ownership enforcement), while all 10 server-internal sync/reauth procs have EXECUTE revoked
    // from cdp_UI, cdp_Developer, and cdp_Integration on BOTH SQL Server and PostgreSQL.
    for (const procName of GUARDED_OUTBOX_PROCS) {
      const ssPriv = ssFinal.get(procName)!;
      expect(ssPriv.execute.has('cdp_UI'), `SS ${procName} must grant EXECUTE to cdp_UI`).toBe(true);
      expect(ssPriv.execute.has('cdp_Developer'), `SS ${procName} must revoke EXECUTE from cdp_Developer`).toBe(false);
      expect(ssPriv.execute.has('cdp_Integration'), `SS ${procName} must revoke EXECUTE from cdp_Integration`).toBe(false);

      const pgPriv = pgFinal.get(procName)!;
      expect(pgPriv.execute.has('cdp_UI'), `PG ${procName} must grant EXECUTE to cdp_UI`).toBe(true);
      expect(pgPriv.execute.has('cdp_Developer'), `PG ${procName} must revoke EXECUTE from cdp_Developer`).toBe(false);
      expect(pgPriv.execute.has('cdp_Integration'), `PG ${procName} must revoke EXECUTE from cdp_Integration`).toBe(false);
    }

    for (const procName of GUARDED_SYNC_LEASE_PROCS) {
      const ssPriv = ssFinal.get(procName)!;
      expect(ssPriv.execute.has('cdp_UI'), `SS ${procName} must revoke EXECUTE from cdp_UI (F-19)`).toBe(false);
      expect(ssPriv.execute.has('cdp_Developer'), `SS ${procName} must revoke EXECUTE from cdp_Developer`).toBe(false);
      expect(ssPriv.execute.has('cdp_Integration'), `SS ${procName} must revoke EXECUTE from cdp_Integration`).toBe(false);

      const pgPriv = pgFinal.get(procName)!;
      expect(pgPriv.execute.has('cdp_UI'), `PG ${procName} must revoke EXECUTE from cdp_UI (F-19)`).toBe(false);
      expect(pgPriv.execute.has('cdp_Developer'), `PG ${procName} must revoke EXECUTE from cdp_Developer`).toBe(false);
      expect(pgPriv.execute.has('cdp_Integration'), `PG ${procName} must revoke EXECUTE from cdp_Integration`).toBe(false);
    }

    // Verify SQL Server V202612310005 migration uses static T-SQL (no sp_executesql / dynamic EXEC) across its entire hand-written section.
    const ss310005 = ssMigrations.find((m) => m.name.includes('V202612310005'));
    expect(ss310005, 'V202612310005 SQL Server migration must exist').toBeDefined();
    const ss310005HandWritten = ss310005!.sql.split(/-- CODEGEN /i)[0] ?? ss310005!.sql;
    expect(ss310005HandWritten).not.toMatch(/\bsp_executesql\b|\bEXEC\s*\(|\bEXECUTE\s*\(/i);
        const ss0700 = ssMigrations.find((m) => m.name.includes('V202612250700'))!;
    expect(ss0700).toBeDefined();
    expect(ss0700.sql).not.toMatch(/\bsp_executesql\b/i);
    expect(ss0700.sql).not.toMatch(/\bEXEC\s*\(/i);
    expect(ss0700.sql).not.toMatch(/\bEXECUTE\s*\(/i);
  });

  it('enforces that NO raw UPDATE statement against InboxMessage remains in inbox-server source', () => {
    const srcFiles = collectSourceTsFiles(INBOX_SERVER_SRC_DIR);
    expect(srcFiles.length).toBeGreaterThan(0);

    for (const filePath of srcFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(
        content,
        `Raw UPDATE against InboxMessage found in ${path.relative(REPO_ROOT, filePath)} — must call spInboxClaimMessageForSend / spInboxCancelMessageByState instead`,
      ).not.toMatch(/\bUPDATE\b[^;\n]*\bInboxMessage\b/i);
      expect(
        content,
        `Raw UPDATE against InboxAccount found in ${path.relative(REPO_ROOT, filePath)} — must call spInbox*AccountSyncLease instead`,
      ).not.toMatch(/\bUPDATE\b[^;\n]*\bInboxAccount\b/i);
    }
  });

  it('guarantees no individual PG migration after V202612250700 drops cdp_UI grants on user-writable Inbox objects', () => {
    const migrations = loadPgMigrationsFromInboxCore();
    const idx0700 = migrations.findIndex((m) => m.name.includes('V202612250700'));
    expect(idx0700).toBeGreaterThanOrEqual(0);

    const permMetadata = loadPermissionMetadata();
    const targets = allInboxTargetObjects();

    for (let i = idx0700; i < migrations.length; i++) {
      const prefix = migrations.slice(0, i + 1);
      const stateAfter = replayPostgresGrants(prefix, targets);
      const currentName = migrations[i].name;

      for (const entity of ALL_INBOX_ENTITIES) {
        const uiExpected = permMetadata.get(entity.entityName)!.get('cdp_UI')!;
        expect(
          stateAfter.get(entity.viewName)?.select.has('cdp_UI'),
          `Migration ${currentName} dropped cdp_UI SELECT on ${entity.viewName}`,
        ).toBe(uiExpected.CanRead);
        if (uiExpected.CanCreate) {
          expect(
            stateAfter.get(entity.spCreate)?.execute.has('cdp_UI'),
            `Migration ${currentName} dropped cdp_UI EXECUTE on ${entity.spCreate}`,
          ).toBe(true);
        }
        if (uiExpected.CanUpdate) {
          expect(
            stateAfter.get(entity.spUpdate)?.execute.has('cdp_UI'),
            `Migration ${currentName} dropped cdp_UI EXECUTE on ${entity.spUpdate}`,
          ).toBe(true);
        }
        if (uiExpected.CanDelete) {
          expect(
            stateAfter.get(entity.spDelete)?.execute.has('cdp_UI'),
            `Migration ${currentName} dropped cdp_UI EXECUTE on ${entity.spDelete}`,
          ).toBe(true);
        }
      }

      for (const procName of GUARDED_OUTBOX_PROCS) {
        expect(
          stateAfter.get(procName)?.execute.has('cdp_UI'),
          `Migration ${currentName} dropped cdp_UI EXECUTE on ${procName}`,
        ).toBe(true);
      }
      if (currentName >= 'V202612310005') {
        // F-19: From V202701020800 onward, server-internal sync/reauth sprocs revoke cdp_UI EXECUTE.
        const expectUiOnSyncProcs = currentName < 'V202701020800';
        for (const procName of GUARDED_SYNC_LEASE_PROCS) {
          const priv = stateAfter.get(procName);
          expect(
            priv?.execute.has('cdp_UI'),
            `Migration ${currentName} unexpected cdp_UI EXECUTE on ${procName}`,
          ).toBe(expectUiOnSyncProcs);
          expect(
            priv?.execute.has('cdp_Developer'),
            `Migration ${currentName} granted cdp_Developer EXECUTE on ${procName}`,
          ).toBe(false);
          expect(
            priv?.execute.has('cdp_Integration'),
            `Migration ${currentName} granted cdp_Integration EXECUTE on ${procName}`,
          ).toBe(false);
        }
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
                EXECUTE 'REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwInboxAccounts" FROM "cdp_UI"';
                EXECUTE 'REVOKE INSERT ON TABLE "__mj"."InboxAccount" FROM "cdp_UI"';
            END IF;
        END $$;
        DO $$
        DECLARE r RECORD;
        BEGIN
            FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_catalog.pg_proc p
                JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = '__mj' AND p.proname = 'spInboxClaimMessageForSend'
            LOOP
                IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
                    EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
                END IF;
            END LOOP;
        END $$;
      `,
    };
    const afterBad = replayPostgresGrants([...migrations, badMigration], allInboxTargetObjects());
    expect(afterBad.get('vwInboxAccounts')?.select.has('cdp_UI')).toBe(false);
    expect(afterBad.get('InboxAccount')?.insert.has('cdp_UI')).toBe(false);
    expect(afterBad.get('spInboxClaimMessageForSend')?.execute.has('cdp_UI')).toBe(false);
  });

  it('R3-H01, R3-M02 & R3-L06: verifies PG dependency replay preserves matview indexes and raises on function failure, strips all 17 operational columns from SS/PG generic CRUD, and syncs PG EntityIndex metadata', () => {
    const ssMigrations = loadSqlServerMigrationsFromInboxCore();
    const pgMigrations = loadPgMigrationsFromInboxCore();
    const ss310005 = ssMigrations.find((m) => m.name.includes('V202612310005'));
    const pg310005 = pgMigrations.find((m) => m.name.includes('V202612310005'));
    expect(ss310005).toBeDefined();
    expect(pg310005).toBeDefined();

    // R3-H01 / R4-H10: PG _vw_regen_deps replay preserves matview indexes, captures composite-type/row-arg/transitive routines recursively, and raises on restore failure
    expect(pg310005!.sql).toMatch(/SELECT[\s\S]{0,300}indexes_sql[\s\S]{0,200}FROM _vw_regen_deps/i);
    expect(pg310005!.sql).not.toMatch(/RAISE NOTICE 'Could not recreate dependent function/i);
    expect(pg310005!.sql).toMatch(/RAISE EXCEPTION 'Failed to restore dependent function/i);
    expect(pg310005!.sql).toMatch(/WITH RECURSIVE\s+target_views\s*\(view_oid,\s*reltype_oid\)/i);
    expect(pg310005!.sql).toMatch(/target_types\s*\(type_oid\)/i);
    expect(pg310005!.sql).toMatch(/dep_procs\s*\(fn_oid,\s*depth\)/i);
    expect(pg310005!.sql).toMatch(/proargtypes|proallargtypes/i);
    expect(pg310005!.sql).toMatch(/d\.refclassid\s*=\s*'pg_proc'::regclass/i);
    // R4-H05: Guarded spInboxAssertReauthClaimHeld exists in both SQL Server & PostgreSQL
    expect(ss310005!.sql).toContain('spInboxAssertReauthClaimHeld');
    expect(pg310005!.sql).toContain('spInboxAssertReauthClaimHeld');

    // R4-H07: Both SQL Server and PG ship TR_InboxAccount_GuardOperationalUpdate preserving live HealthStatus and bumping SyncConfigRevision on generic updates
    expect(ss310005!.sql).toContain('TR_InboxAccount_GuardOperationalUpdate');
    expect(pg310005!.sql).toContain('TR_InboxAccount_GuardOperationalUpdate');

    // R4-M10: PG unconditional cdp_UI column SELECT grant covers ReauthEpisodeID, ReauthNotificationClaimExpiresAt, CursorResetRevision, and UserConnectedAccount columns
    expect(pg310005!.sql).toContain('"ReauthEpisodeID"');
    expect(pg310005!.sql).toContain('"ReauthNotificationClaimExpiresAt"');
    expect(pg310005!.sql).toContain('"CursorResetRevision"');
    expect(pg310005!.sql).toMatch(/GRANT SELECT \("ID", "Status", "ConnectedAt"\) ON TABLE "__mj"\."UserConnectedAccount" TO "cdp_UI"/);

    // R3-L06: PG migration synchronizes EntityIndex & EntityIndexField for both new InboxAccount indexes
    expect(pg310005!.sql).toContain('IDX_InboxAccount_BackgroundSyncDue');
    expect(pg310005!.sql).toContain('IDX_InboxAccount_ReauthReconcile');
    expect(pg310005!.sql).toMatch(/INSERT INTO __mj\."EntityIndex"/i);
    expect(pg310005!.sql).toMatch(/INSERT INTO __mj\."EntityIndexField"/i);

    // R3-M02: Both SQL Server and PG spCreateInboxAccount & spUpdateInboxAccount exclude all 17 server-owned operational columns
    const strippedOps = [
      'SyncCursorJSON',
      'LastSyncError',
      'LastSyncedAt',
      'SyncLeaseOwner',
      'SyncLeaseExpiresAt',
      'LastBackgroundSyncAt',
      'NextBackgroundSyncAt',
      'ConsecutiveSyncErrors',
      'ReauthNotifiedAt',
      'ReauthNotificationPending',
      'LastReauthEpisodeConnectedAt',
      'ReauthEpisodeID',
      'ReauthNotificationClaimExpiresAt',
      'BackgroundSyncIntervalMinutes',
      'SyncConfigRevision',
      'CursorResetRevision',
      'ProviderRetryAfterUntil',
    ];
    const ssCreateMatch = ss310005!.sql.match(/CREATE PROCEDURE[\s\S]*?spCreateInboxAccount[\s\S]*?\bAS\b/i);
    const ssUpdateMatch = ss310005!.sql.match(/CREATE PROCEDURE[\s\S]*?spUpdateInboxAccount[\s\S]*?\bAS\b/i);
    const pgCreateMatch = pg310005!.sql.match(/CREATE OR REPLACE FUNCTION "?__mj"?\."spCreateInboxAccount"\([\s\S]*?\)\s*RETURNS/i);
    const pgUpdateMatch = pg310005!.sql.match(/CREATE OR REPLACE FUNCTION "?__mj"?\."spUpdateInboxAccount"\([\s\S]*?\)\s*RETURNS/i);
    expect(ssCreateMatch, 'SS spCreateInboxAccount signature').not.toBeNull();
    expect(ssUpdateMatch, 'SS spUpdateInboxAccount signature').not.toBeNull();
    expect(pgCreateMatch, 'PG spCreateInboxAccount signature').not.toBeNull();
    expect(pgUpdateMatch, 'PG spUpdateInboxAccount signature').not.toBeNull();

    for (const col of strippedOps) {
      const ssParam = new RegExp(`@${col}\\b`, 'i');
      const pgParam = new RegExp(`\\bp_${col}\\b`, 'i');
      expect(ssCreateMatch![0], `SS spCreateInboxAccount must omit @${col}`).not.toMatch(ssParam);
      expect(ssUpdateMatch![0], `SS spUpdateInboxAccount must omit @${col}`).not.toMatch(ssParam);
      expect(pgCreateMatch![0], `PG spCreateInboxAccount must omit p_${col}`).not.toMatch(pgParam);
      expect(pgUpdateMatch![0], `PG spUpdateInboxAccount must omit p_${col}`).not.toMatch(pgParam);
    }
  });
});
