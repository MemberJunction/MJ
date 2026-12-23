/**
 * Regression tests for #4774:
 * - Global default entity permissions MUST keep the UI role read-only so core/system
 *   entities and unconfigured schemas never gain unintended write access.
 * - `newEntityDefaults.PermissionDefaultsBySchema` lets an app schema declare its own
 *   default role permissions (e.g. UI CanCreate/CanUpdate) without widening other schemas
 *   or requiring hand-authored EntityPermission rows for every new entity.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const captured = vi.hoisted(() => ({
   executed: [] as string[],
}));

vi.mock('../Misc/sql_logging', () => ({
   SQLLogging: {
      LogSQLAndExecute: vi.fn(async (_pool: unknown, sql: string) => {
         captured.executed.push(sql);
         return undefined;
      }),
   },
}));

vi.mock('../Misc/status_logging', async (importOriginal) => {
   const actual = await importOriginal<typeof import('../Misc/status_logging')>();
   return { ...actual, LogWarning: vi.fn(), logStatus: vi.fn(), logError: vi.fn() };
});

import '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { EntityInfo, Metadata, UserInfo } from '@memberjunction/core';
import { ManageMetadataBase } from '../Database/manage-metadata';
import { ConfigInfoSchema, configInfo, DEFAULT_CODEGEN_CONFIG, MjCoreSchema } from '../Config/config';
import type { CodeGenConnection, CodeGenQueryResult } from '../Database/codeGenDatabaseProvider';

const ROLE_UI_ID = '11111111-1111-1111-1111-111111111111';
const ROLE_DEV_ID = '22222222-2222-2222-2222-222222222222';
const ROLE_INT_ID = '33333333-3333-3333-3333-333333333333';

const ROLE_NAME_BY_ID: Record<string, string> = {
   [ROLE_UI_ID]: 'UI',
   [ROLE_DEV_ID]: 'Developer',
   [ROLE_INT_ID]: 'Integration',
};

const POOL = {} as CodeGenConnection;
const USER = new UserInfo();

interface ParsedPermissionGrant {
   RoleName: string;
   CanRead: boolean;
   CanCreate: boolean;
   CanUpdate: boolean;
   CanDelete: boolean;
}

function createMetadataWithRoles(): Metadata {
   return {
      Entities: [],
      Roles: [
         { ID: ROLE_UI_ID, Name: 'UI' },
         { ID: ROLE_DEV_ID, Name: 'Developer' },
         { ID: ROLE_INT_ID, Name: 'Integration' },
      ],
   } as unknown as Metadata;
}

function parsePermissionInserts(sqlStatements: string[]): ParsedPermissionGrant[] {
   const grants: ParsedPermissionGrant[] = [];
   const uuidExpr = `(?:CAST\\('([^']+)'\\s+AS\\s+\\w+\\)|'([^']+)')`;
   const boolExpr = `(0|1|TRUE|FALSE)`;
   const pattern = new RegExp(`SELECT\\s+${uuidExpr},\\s*${uuidExpr},\\s*'Allow',\\s*${boolExpr},\\s*${boolExpr},\\s*${boolExpr},\\s*${boolExpr}`, 'i');
   for (const sql of sqlStatements) {
      if (!sql.includes('EntityPermission')) continue;
      const match = pattern.exec(sql);
      if (!match) continue;
      const toBool = (v: string): boolean => v === '1' || v.toUpperCase() === 'TRUE';
      const roleId = (match[3] ?? match[4]).toLowerCase();
      grants.push({
         RoleName: ROLE_NAME_BY_ID[roleId] ?? roleId,
         CanRead: toBool(match[5]),
         CanCreate: toBool(match[6]),
         CanUpdate: toBool(match[7]),
         CanDelete: toBool(match[8]),
      });
   }
   return grants;
}

class TestablePermissionMetadata extends ManageMetadataBase {
   private nextID = 1;

   protected override createNewUUID(): string {
      return `E0000000-0000-0000-0000-${String(this.nextID++).padStart(12, '0')}`;
   }

   protected override async shouldCreateNewEntity(): Promise<{ shouldCreate: boolean; validationMessage: string }> {
      return { shouldCreate: true, validationMessage: '' };
   }

   protected override async createNewEntityName(newEntity: { TableName: string }): Promise<string> {
      return newEntity.TableName;
   }

   protected override createNewEntityInsertSQL(id: string): string {
      return `INSERT INTO [__mj].[Entity] (ID) VALUES ('${id}')`;
   }

   protected override async addEntityToApplicationForSchema(): Promise<void> {
      return;
   }

   protected override async runQuery(): Promise<CodeGenQueryResult> {
      return { recordset: [] } as unknown as CodeGenQueryResult;
   }

   public CreateEntity(schemaName: string, tableName: string, md: Metadata): Promise<void> {
      return this.createNewEntity(POOL, { SchemaName: schemaName, TableName: tableName }, md, USER);
   }

   public CreateVirtualEntity(schemaName: string, viewName: string, entityName: string): Promise<boolean> {
      return this.createVirtualEntityFromConfig(
         POOL,
         { ViewName: viewName, SchemaName: schemaName, EntityName: entityName },
         entityName,
         schemaName,
         USER,
      );
   }

   public GrantMaterializedQueryPermissions(
      entityId: string,
      entityName: string,
      sourceEntities: EntityInfo[],
      schemaName?: string,
   ): Promise<void> {
      return Reflect.apply(this.addMaterializedQueryEntityPermissions, this, [
         POOL,
         entityId,
         entityName,
         sourceEntities,
         schemaName,
      ]);
   }
}

describe('default entity permissions & PermissionDefaultsBySchema (#4774)', () => {
   const savedDefaultsSnapshot = { ...configInfo.newEntityDefaults };

   beforeEach(() => {
      captured.executed.length = 0;
      ManageMetadataBase.NewEntityList = [];
      ManageMetadataBase.InvalidateSoftPKFKConfigCache();
      Object.assign(configInfo.newEntityDefaults, {
         ...savedDefaultsSnapshot,
         PermissionDefaults: {
            AutoAddPermissionsForNewEntities: true,
            Permissions: [
               { RoleName: 'UI', CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
               { RoleName: 'Developer', CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true },
               { RoleName: 'Integration', CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true },
            ],
         },
      });
      // Remove any override injected by a previous test without relying on head-only typings.
      Reflect.deleteProperty(configInfo.newEntityDefaults, 'PermissionDefaultsBySchema');
   });

   afterEach(() => {
      ManageMetadataBase.NewEntityList = [];
      ManageMetadataBase.InvalidateSoftPKFKConfigCache();
      Reflect.deleteProperty(configInfo.newEntityDefaults, 'PermissionDefaultsBySchema');
      Object.assign(configInfo.newEntityDefaults, savedDefaultsSnapshot);
      vi.restoreAllMocks();
   });

   it('keeps the global UI role default read-only', () => {
      const uiDefault = DEFAULT_CODEGEN_CONFIG.newEntityDefaults.PermissionDefaults.Permissions.find(
         (p) => p.RoleName === 'UI',
      );
      expect(uiDefault).toEqual({
         RoleName: 'UI',
         CanRead: true,
         CanCreate: false,
         CanUpdate: false,
         CanDelete: false,
      });

      const devDefault = DEFAULT_CODEGEN_CONFIG.newEntityDefaults.PermissionDefaults.Permissions.find(
         (p) => p.RoleName === 'Developer',
      );
      expect(devDefault?.CanCreate).toBe(true);
      expect(devDefault?.CanUpdate).toBe(true);
   });

   it('parses and preserves PermissionDefaultsBySchema in ConfigInfoSchema', () => {
      const override = [
         {
            SchemaName: 'orders',
            Permissions: [
               { RoleName: 'UI', CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false },
               { RoleName: 'Developer', CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true },
            ],
         },
      ];
      const parsed = ConfigInfoSchema.safeParse({
         ...DEFAULT_CODEGEN_CONFIG,
         newEntityDefaults: {
            ...DEFAULT_CODEGEN_CONFIG.newEntityDefaults,
            PermissionDefaultsBySchema: override,
         },
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
         const value = Reflect.get(parsed.data.newEntityDefaults, 'PermissionDefaultsBySchema');
         expect(value).toEqual(override);
      }
   });

   it('applies PermissionDefaultsBySchema to the matching app schema while keeping core and unconfigured schemas read-only for UI', async () => {
      Object.assign(configInfo.newEntityDefaults, {
         PermissionDefaultsBySchema: [
            {
               SchemaName: 'orders',
               Permissions: [
                  { RoleName: 'UI', CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false },
                  { RoleName: 'Developer', CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true },
                  { RoleName: 'Integration', CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true },
               ],
            },
         ],
      });

      const mm = new TestablePermissionMetadata();
      const md = createMetadataWithRoles();

      // Configured app schema gets UI CanCreate + CanUpdate
      await mm.CreateEntity('orders', 'OrderHeader', md);
      const ordersGrants = parsePermissionInserts(captured.executed);
      expect(ordersGrants.find((g) => g.RoleName === 'UI')).toEqual({
         RoleName: 'UI',
         CanRead: true,
         CanCreate: true,
         CanUpdate: true,
         CanDelete: false,
      });

      // Core schema stays read-only for UI
      captured.executed.length = 0;
      await mm.CreateEntity(MjCoreSchema(), 'SystemSetting', md);
      const coreGrants = parsePermissionInserts(captured.executed);
      expect(coreGrants.find((g) => g.RoleName === 'UI')).toEqual({
         RoleName: 'UI',
         CanRead: true,
         CanCreate: false,
         CanUpdate: false,
         CanDelete: false,
      });

      // Unconfigured schema stays read-only for UI
      captured.executed.length = 0;
      await mm.CreateEntity('dbo', 'LegacyItem', md);
      const dboGrants = parsePermissionInserts(captured.executed);
      expect(dboGrants.find((g) => g.RoleName === 'UI')).toEqual({
         RoleName: 'UI',
         CanRead: true,
         CanCreate: false,
         CanUpdate: false,
         CanDelete: false,
      });
   });

   it('matches schema names case-insensitively with whitespace trimmed and expands ${mj_core_schema}', async () => {
      Object.assign(configInfo.newEntityDefaults, {
         PermissionDefaultsBySchema: [
            {
               SchemaName: '  Orders  ',
               Permissions: [
                  { RoleName: 'UI', CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false },
               ],
            },
            {
               SchemaName: '${mj_core_schema}',
               Permissions: [
                  { RoleName: 'Developer', CanRead: true, CanCreate: true, CanUpdate: false, CanDelete: false },
               ],
            },
         ],
      });

      const mm = new TestablePermissionMetadata();
      const md = createMetadataWithRoles();

      await mm.CreateEntity('ORDERS', 'OrderLine', md);
      expect(parsePermissionInserts(captured.executed)).toEqual([
         { RoleName: 'UI', CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false },
      ]);

      captured.executed.length = 0;
      await mm.CreateEntity(MjCoreSchema(), 'CoreAudit', md);
      expect(parsePermissionInserts(captured.executed)).toEqual([
         { RoleName: 'Developer', CanRead: true, CanCreate: true, CanUpdate: false, CanDelete: false },
      ]);
   });

   it('honors schema-level AutoAddPermissionsForNewEntities: false without disabling other schemas', async () => {
      Object.assign(configInfo.newEntityDefaults, {
         PermissionDefaultsBySchema: [
            {
               SchemaName: 'internal_audit',
               AutoAddPermissionsForNewEntities: false,
            },
         ],
      });

      const mm = new TestablePermissionMetadata();
      const md = createMetadataWithRoles();

      await mm.CreateEntity('internal_audit', 'AuditEvent', md);
      expect(parsePermissionInserts(captured.executed)).toEqual([]);

      captured.executed.length = 0;
      await mm.CreateEntity('orders', 'OrderHeader', md);
      expect(parsePermissionInserts(captured.executed).find((g) => g.RoleName === 'UI')).toEqual({
         RoleName: 'UI',
         CanRead: true,
         CanCreate: false,
         CanUpdate: false,
         CanDelete: false,
      });
   });

   it('keeps per-table AutoAddPermissions: false ahead of PermissionDefaultsBySchema', async () => {
      Object.assign(configInfo.newEntityDefaults, {
         PermissionDefaultsBySchema: [
            {
               SchemaName: 'orders',
               Permissions: [
                  { RoleName: 'UI', CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false },
               ],
            },
         ],
      });
      vi.spyOn(ManageMetadataBase, 'GetSoftPKFKConfig').mockReturnValue({
         Entities: [
            {
               SchemaName: 'orders',
               BaseTable: 'RevenueLedger',
               AutoAddPermissions: false,
            },
         ],
      });

      const mm = new TestablePermissionMetadata();
      const md = createMetadataWithRoles();

      await mm.CreateEntity('orders', 'RevenueLedger', md);
      expect(parsePermissionInserts(captured.executed)).toEqual([]);
   });

   it('inherits global Permissions when a schema override omits Permissions', async () => {
      Object.assign(configInfo.newEntityDefaults, {
         PermissionDefaults: {
            AutoAddPermissionsForNewEntities: false,
            Permissions: [
               { RoleName: 'UI', CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
               { RoleName: 'Developer', CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true },
            ],
         },
         PermissionDefaultsBySchema: [
            {
               SchemaName: 'orders',
               AutoAddPermissionsForNewEntities: true,
            },
         ],
      });

      const mm = new TestablePermissionMetadata();
      const md = createMetadataWithRoles();

      await mm.CreateEntity('orders', 'OrderNote', md);
      expect(parsePermissionInserts(captured.executed)).toEqual([
         { RoleName: 'UI', CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
         { RoleName: 'Developer', CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true },
      ]);
   });

   it('applies PermissionDefaultsBySchema when creating virtual entities', async () => {
      Object.assign(configInfo.newEntityDefaults, {
         PermissionDefaultsBySchema: [
            {
               SchemaName: 'orders',
               Permissions: [
                  { RoleName: 'UI', CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false },
               ],
            },
         ],
      });
      vi.spyOn(Metadata.prototype, 'Roles', 'get').mockReturnValue([
         { ID: ROLE_UI_ID, Name: 'UI' },
         { ID: ROLE_DEV_ID, Name: 'Developer' },
      ] as unknown as Metadata['Roles']);

      const mm = new TestablePermissionMetadata();
      const created = await mm.CreateVirtualEntity('orders', 'vwOrderSummary', 'Order Summary');
      expect(created).toBe(true);
      expect(parsePermissionInserts(captured.executed)).toEqual([
         { RoleName: 'UI', CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false },
      ]);
   });

   it('keeps materialized query entities strictly read-only while honoring the schema role list', async () => {
      Object.assign(configInfo.newEntityDefaults, {
         PermissionDefaultsBySchema: [
            {
               SchemaName: 'orders',
               Permissions: [
                  { RoleName: 'UI', CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true },
               ],
            },
         ],
      });
      vi.spyOn(Metadata.prototype, 'Roles', 'get').mockReturnValue([
         { ID: ROLE_UI_ID, Name: 'UI' },
         { ID: ROLE_DEV_ID, Name: 'Developer' },
      ] as unknown as Metadata['Roles']);

      const sourceEntity = {
         Permissions: [
            { RoleID: ROLE_UI_ID, CanRead: true },
            { RoleID: ROLE_DEV_ID, CanRead: true },
         ],
      } as unknown as EntityInfo;

      const mm = new TestablePermissionMetadata();
      await mm.GrantMaterializedQueryPermissions('E0000000-0000-0000-0000-000000000099', 'Orders Snapshot', [sourceEntity], 'orders');
      expect(parsePermissionInserts(captured.executed)).toEqual([
         { RoleName: 'UI', CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
      ]);
   });
});
