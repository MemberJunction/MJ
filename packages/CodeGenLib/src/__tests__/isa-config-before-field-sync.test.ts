/**
 * Regression test: in the run that first gives an entity an IS-A parent through additionalSchemaInfo
 * `ISARelationships`, the inherited fields must be synced BEFORE the SQL pass generates views and
 * procedures.
 *
 * Before the fix, ManageMetadata ran the first field sync (ManageEntityFields → manageParentEntityFields)
 * and only afterwards set Entity.ParentID from config. The child was not yet IS-A when its fields were
 * synced, so the SQL pass generated its spCreate/spUpdate, and the views of entities joining it, from the
 * columns a migration had just dropped in favour of the inherited ones. Those CREATEs failed and only a
 * second CodeGen run produced them.
 *
 * Two parts are covered:
 *   1. ManageMetadata applies the IS-A config before the first field sync, and validates it afterwards.
 *   2. The IS-A field sync does not treat the stale, still non-virtual EntityField row of a dropped child
 *      column as a collision with the inherited field (the first sync defers that row's prune), so it
 *      converts it into the inherited virtual field in that same first sync.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { ManageMetadataBase, OrganicKeyConfigResult } from '../Database/manage-metadata';
import { SQLUtilityBase } from '../Database/sql';
import { OrganicKeyStateRow } from '../Database/config-retraction';
import { CodeGenConnection, CodeGenQueryResult } from '../Database/codeGenDatabaseProvider';
import { SQLLogging } from '../Misc/sql_logging';
import { Metadata, EntityInfo, UserInfo } from '@memberjunction/core';

function createMockConnection(queryHandler: (sql: string) => Record<string, unknown>[], executed: string[] = []): CodeGenConnection {
   const run = async (sql: string): Promise<CodeGenQueryResult> => {
      executed.push(sql);
      return { recordset: queryHandler(sql) } as unknown as CodeGenQueryResult;
   };
   return {
      query: run,
      queryWithParams: run,
      beginTransaction: async () => ({ commit: async () => {}, rollback: async () => {} }),
   } as unknown as CodeGenConnection;
}

/** Every step ManageMetadata calls, replaced by a recorder, so the run's step order can be asserted. */
class StepRecordingManageMetadata extends ManageMetadataBase {
   public readonly Steps: string[] = [];

   private record(step: string): void {
      this.Steps.push(step);
   }

   public override async ResolveIncludeSchemaScope(_pool: CodeGenConnection): Promise<boolean | null> { this.record('ResolveIncludeSchemaScope'); return true; }
   protected override async resolveBaseViewExclusionSupport(_pool: CodeGenConnection): Promise<void> { this.record('resolveBaseViewExclusionSupport'); }
   protected override async loadSchemaInfoRecords(_pool: CodeGenConnection): Promise<boolean> { this.record('loadSchemaInfoRecords'); return true; }
   protected override applySchemaPrefixesFromConfig(): void { this.record('applySchemaPrefixesFromConfig'); }
   protected override async createNewEntities(_pool: CodeGenConnection, _currentUser: UserInfo): Promise<boolean> { this.record('createNewEntities'); return true; }
   protected override async updateExistingEntitiesFromSchema(_pool: CodeGenConnection, _excludeSchemas: string[]): Promise<boolean> { this.record('updateExistingEntitiesFromSchema'); return true; }
   protected override async checkAndRemoveMetadataForDeletedTables(_pool: CodeGenConnection, _excludeSchemas: string[]): Promise<boolean> { this.record('checkAndRemoveMetadataForDeletedTables'); return true; }
   protected override async seedLegacyHierarchyConfiguration(_pool: CodeGenConnection, _excludeSchemas: string[]): Promise<boolean> { this.record('seedLegacyHierarchyConfiguration'); return true; }
   public override async ManageEntityFields(_pool: CodeGenConnection, _excludeSchemas: string[], _skipCreatedAtUpdatedAtDeletedAtFieldValidation: boolean, _skipEntityFieldValues: boolean, _currentUser: UserInfo, _skipAdvancedGeneration: boolean): Promise<boolean> { this.record('ManageEntityFields'); return true; }
   protected override async manageEntityRelationships(_pool: CodeGenConnection, _excludeSchemas: string[], _md: Metadata): Promise<boolean> { this.record('manageEntityRelationships'); return true; }
   protected override async generateNewEntityDescriptions(_pool: CodeGenConnection, _md: Metadata, _currentUser: UserInfo): Promise<void> { this.record('generateNewEntityDescriptions'); }
   protected override async processVirtualEntityConfig(_pool: CodeGenConnection, _currentUser: UserInfo, _md: Metadata): Promise<{ success: boolean; createdCount: number; createdEntityNames: string[] }> { this.record('processVirtualEntityConfig'); return { success: true, createdCount: 0, createdEntityNames: [] }; }
   protected override async processQueryMaterializations(_pool: CodeGenConnection, _currentUser: UserInfo): Promise<{ success: boolean; processedCount: number; mintedCount: number }> { this.record('processQueryMaterializations'); return { success: true, processedCount: 0, mintedCount: 0 }; }
   protected override async manageVirtualEntities(_pool: CodeGenConnection): Promise<{ success: boolean; anyUpdates: boolean }> { this.record('manageVirtualEntities'); return { success: true, anyUpdates: false }; }
   protected override async applyConfiguredVirtualEntityKeys(_pool: CodeGenConnection, _excludeSchemas: string[], _md: Metadata): Promise<boolean> { this.record('applyConfiguredVirtualEntityKeys'); return true; }
   protected override async manageExternalEntities(_pool: CodeGenConnection, _currentUser: UserInfo): Promise<{ success: boolean; anyUpdates: boolean; relationshipsUpdated: boolean }> { this.record('manageExternalEntities'); return { success: true, anyUpdates: false, relationshipsUpdated: false }; }
   protected override async decorateVirtualEntitiesWithLLM(_pool: CodeGenConnection, _currentUser: UserInfo): Promise<void> { this.record('decorateVirtualEntitiesWithLLM'); }
   protected override async processISARelationshipConfig(_pool: CodeGenConnection): Promise<{ success: boolean; updatedCount: number }> { this.record('processISARelationshipConfig'); return { success: true, updatedCount: 1 }; }
   protected override async validateISARelationships(_pool: CodeGenConnection): Promise<{ success: boolean; errorCount: number }> { this.record('validateISARelationships'); return { success: true, errorCount: 0 }; }
   protected override async processEntityConfigs(_pool: CodeGenConnection): Promise<{ success: boolean; updatedCount: number }> { this.record('processEntityConfigs'); return { success: true, updatedCount: 0 }; }
   protected override async loadOrganicKeyStateForRetraction(_pool: CodeGenConnection): Promise<OrganicKeyStateRow[] | null> { this.record('loadOrganicKeyStateForRetraction'); return null; }
   protected override async processOrganicKeyConfig(_pool: CodeGenConnection): Promise<OrganicKeyConfigResult> { this.record('processOrganicKeyConfig'); return { success: true, createdCount: 0, updatedCount: 0, unchangedCount: 0, failedCount: 0 }; }
   protected override async retractRemovedConfigDeclarations(_pool: CodeGenConnection, _organicKeysBefore: OrganicKeyStateRow[] | null): Promise<boolean> { this.record('retractRemovedConfigDeclarations'); return true; }
   protected override async processBaseViewMaterializations(_pool: CodeGenConnection): Promise<{ success: boolean; processedCount: number }> { this.record('processBaseViewMaterializations'); return { success: true, processedCount: 0 }; }
   protected override async detectMaterializationDrift(_pool: CodeGenConnection): Promise<{ success: boolean; heldCount: number }> { this.record('detectMaterializationDrift'); return { success: true, heldCount: 0 }; }
   protected override async updateSchemaInfoFromDatabase(_pool: CodeGenConnection, _excludeSchemas: string[]): Promise<boolean> { this.record('updateSchemaInfoFromDatabase'); return true; }
   protected override async checkEntityFieldSequenceIntegrity(_pool: CodeGenConnection, _excludeSchemas: string[]): Promise<void> { this.record('checkEntityFieldSequenceIntegrity'); }
}

/** Exposes the per-child IS-A field sync. */
class ParentFieldSyncManageMetadata extends ManageMetadataBase {
   public CallManageSingleEntityParentFields(pool: CodeGenConnection, child: EntityInfo) {
      return this.manageSingleEntityParentFields(pool, child);
   }
}

type FieldStub = { Name: string; IsVirtual: boolean };
type ParentFieldStub = { Name: string; Entity: string; Type: string; Length: number; Precision: number; Scale: number; AllowsNull: boolean; RelatedEntityID: string | null };

const CLOSED_AT: ParentFieldStub = { Name: 'ClosedAt', Entity: 'Spaces', Type: 'datetimeoffset', Length: 10, Precision: 34, Scale: 7, AllowsNull: true, RelatedEntityID: null };

/** An Application that was just made an IS-A child of Spaces, after a migration dropped its own ClosedAt. */
function makeApplicationChild(): EntityInfo {
   const fields: FieldStub[] = [{ Name: 'ID', IsVirtual: false }, { Name: 'ClosedAt', IsVirtual: false }];
   return {
      ID: '32C23034-191B-412A-98DA-837F13525AAA',
      Name: 'Applications',
      SchemaName: 'cred',
      BaseTable: 'Application',
      IsChildType: true,
      Fields: fields,
      AllParentFields: [CLOSED_AT],
   } as unknown as EntityInfo;
}

/** The stale EntityField row of the dropped column: still non-virtual because the prune is deferred. */
const STALE_CLOSED_AT_ROW = {
   ID: 'F0000000-0000-0000-0000-000000000001',
   IsVirtual: false,
   Type: 'datetimeoffset',
   Length: 10,
   Precision: 34,
   Scale: 7,
   AllowsNull: true,
   AllowUpdateAPI: true,
   RelatedEntityID: null,
   RelatedEntityFieldName: null,
   RelatedEntityDisplayType: 'Search',
   IncludeRelatedEntityNameFieldInBaseView: false,
   AutoUpdateRelatedEntityInfo: true,
};

describe('IS-A config is applied before the first field sync', () => {
   beforeEach(() => {
      SQLLogging.suppressOutputForTests();
      ManageMetadataBase.clearFieldTracking();
      ManageMetadataBase.ModifiedEntityList = [];
   });

   afterEach(() => {
      vi.restoreAllMocks();
      SQLLogging.resetForTests();
      ManageMetadataBase.clearFieldTracking();
      ManageMetadataBase.ModifiedEntityList = [];
   });

   it('sets ParentID from config after the entities exist and before ManageEntityFields syncs inherited fields', async () => {
      vi.spyOn(SQLUtilityBase.prototype, 'recompileAllBaseViews').mockResolvedValue(true);
      const mm = new StepRecordingManageMetadata();

      await mm.ManageMetadata(createMockConnection(() => []), {} as UserInfo);

      const at = (step: string): number => {
         const index = mm.Steps.indexOf(step);
         expect(index, `${step} ran`).toBeGreaterThanOrEqual(0);
         return index;
      };
      expect(mm.Steps.filter(s => s === 'ManageEntityFields')).toHaveLength(1);
      expect(at('createNewEntities')).toBeLessThan(at('processISARelationshipConfig'));
      expect(at('processISARelationshipConfig')).toBeLessThan(at('ManageEntityFields'));
      // Validation reads the primary-key EntityField rows the field sync creates for a new entity.
      expect(at('ManageEntityFields')).toBeLessThan(at('validateISARelationships'));
   });

   describe('the sync converts the stale row of a dropped child column into the inherited field', () => {
      it('is not a collision when the column is no longer in the child table', async () => {
         vi.spyOn(Metadata.prototype, 'Entities', 'get').mockReturnValue([]);
         const executed: string[] = [];
         const pool = createMockConnection((sql) => {
            if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) return [{ cn: 'ID' }];
            if (sql.includes('IsVirtual') && sql.includes('FROM')) return [STALE_CLOSED_AT_ROW];
            return [];
         }, executed);

         const result = await new ParentFieldSyncManageMetadata().CallManageSingleEntityParentFields(pool, makeApplicationChild());

         expect(result).toEqual({ success: true, updated: true });
         const conversion = executed.find(sql => sql.includes('UPDATE') && sql.includes(STALE_CLOSED_AT_ROW.ID));
         expect(conversion).toBeDefined();
         expect(conversion).toMatch(/\[IsVirtual\]=1/);
      });

      it('is still a collision when the child table has the column', async () => {
         vi.spyOn(Metadata.prototype, 'Entities', 'get').mockReturnValue([]);
         const executed: string[] = [];
         const pool = createMockConnection((sql) => {
            if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) return [{ cn: 'ID' }, { cn: 'ClosedAt' }];
            return [];
         }, executed);

         const result = await new ParentFieldSyncManageMetadata().CallManageSingleEntityParentFields(pool, makeApplicationChild());

         expect(result).toEqual({ success: false, updated: false });
         expect(executed.some(sql => sql.includes('UPDATE'))).toBe(false);
      });
   });
});
