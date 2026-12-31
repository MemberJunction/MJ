import { logError, LogMessage } from "../Misc/status_logging";
import fs from 'fs';
import path from 'path';
import { EntityInfo, Metadata } from "@memberjunction/core";
import { CodeGenDatabaseProvider, CodeGenConnection, ExcludedBaseViewFieldNames } from './codeGenDatabaseProvider';
import { IsSchemaExcludedByConfig } from './exclude-tables';
// Side-effect import — registers `SQLServerCodeGenProvider` with `MJGlobal.ClassFactory`
// under the `'sqlserver'` key via its `@RegisterClass` decorator. Without this import,
// `ClassFactory.CreateInstance(CodeGenDatabaseProvider, 'sqlserver')` returns nothing
// and the SS code path silently fails.
import './providers/sqlserver/SQLServerCodeGenProvider';
import { configInfo, OutputDir } from "../Config/config";
import { ManageMetadataBase } from "../Database/manage-metadata";
import { FindTrueCycles } from "./entity-level-tree-cycles";
import { MJGlobal } from "@memberjunction/global";
import { SQLCodeGenBase } from './sql_codegen';

import * as crypto from 'crypto';
import { mkdirSync } from "fs";
import { AttemptDeleteFile, LogIf } from "../Misc/util";


/**
 * Base class for SQL Utility functions, you can sub-class this class to create your own SQL Utility functions/override existing functionality.
 */
export class SQLUtilityBase {
/**
 * Entities whose base views were regenerated during early Pass-0 view repair
 * (`RecompileAllBaseViews`). Tracked so Step 2 (`checkBaseViewChangedInDB`)
 * force-logs their regenerated CREATE VIEW SQL into the captured migration even
 * though the working database already matches after the early repair.
 */
public static readonly RepairedBaseViewEntityNames: Set<string> = new Set<string>();

private _dbProvider: CodeGenDatabaseProvider | null = null;

/**
 * Lazy-initialized database provider. Uses the same factory pattern as ManageMetadataBase
 * and SQLCodeGenBase to resolve the correct provider for the configured database platform.
 *
 * Lookup goes through `MJGlobal.ClassFactory` keyed by the platform string,
 * which matches the `@RegisterClass(CodeGenDatabaseProvider, '<platform>')`
 * decorators on the concrete providers (`'sqlserver'`, `'postgresql'`).
 * Mismatched keys silently fall back to the abstract base class — fail loud
 * with an explicit error so a misconfigured platform doesn't ship as a
 * runtime breakage in dialect-specific methods.
 */
protected get dbProvider(): CodeGenDatabaseProvider {
   if (!this._dbProvider) {
      const platform = configInfo.dbPlatform;
      const provider = MJGlobal.Instance.ClassFactory.CreateInstance<CodeGenDatabaseProvider>(
         CodeGenDatabaseProvider,
         platform
      );
      if (!provider || provider.constructor === CodeGenDatabaseProvider) {
         throw new Error(
            `CodeGen provider for dbPlatform='${platform}' not found. Ensure the corresponding ` +
            `provider package is installed and registered via @RegisterClass(CodeGenDatabaseProvider, '${platform}').`
         );
      }
      this._dbProvider = provider;
   }
   return this._dbProvider;
}

/**
 * The provider this utility executes SQL through. `SQLCodeGenBase` sets it to its own provider,
 * so the object failures the provider records while executing files are the ones the SQL pass
 * reads (#3975).
 */
public get DBProvider(): CodeGenDatabaseProvider {
   return this.dbProvider;
}
public set DBProvider(value: CodeGenDatabaseProvider) {
   this._dbProvider = value;
}

/**
 * Returns a file name for a given DB Object given a type, schema and object name.
 * The basic format is to have a directory for each schema, and within each directory
 * the file name for each object has this format: <type>.<objectName>.<permissions>.<generated>.sql
 * Where in the above format the <permissions> is only included if the isPermissions flag is true.
 * For example:
 *    getDBObjectFileName('view', 'dbo', 'MyView', false, true) => 'dbo/MyView.view.generated.sql'
 *    getDBObjectFileName('view', 'dbo', 'MyView', true, true)  => 'dbo/MyView.view.permissions.generated.sql'
 *    getDBObjectFileName('full_text_search_function', 'dbo', 'tableName', false, true) => 'dbo/tableName.fulltext.generated.sql'
 * @param type 
 * @param schema 
 * @param objectName 
 */
public GetDBObjectFileName(type: 'view' | 'sp' | 'function' | 'full_text_search_function' | 'index',
                                    schema: string,
                                    objectName: string,
                                    isPermissions: boolean,
                                    isGenerated: boolean): string {
   let extraText: string = '';
   switch (type) {
    case 'full_text_search_function':
      extraText = '.fulltext';
      break;
   }
   return path.join(schema, `${objectName}.${type}${extraText}${isPermissions ? '.permissions' : ''}${isGenerated ? '.generated' : ''}.sql`);
}

/** @deprecated Use {@link GetDBObjectFileName}. */
public getDBObjectFileName(type: 'view' | 'sp' | 'function' | 'full_text_search_function' | 'index',
                                    schema: string,
                                    objectName: string,
                                    isPermissions: boolean,
                                    isGenerated: boolean): string {
 return this.GetDBObjectFileName(type, schema, objectName, isPermissions, isGenerated);
}

/**
 * This method will build a two dimensional array of EntityInfo objects. The first dimension of the array is the level of the entity in the dependency tree.
 * The second dimension of the array is the entities at that level. The entities at each level are NOT dependent on any other entity in that level or any level below it.
 * This method uses the foreign key information witin the Entity Fields array to find these dependencies. self-referencing foreign keys are ignored.
 */
public BuildEntityLevelsTree(entities: EntityInfo[]): EntityInfo[][] {
   const entityLevelTree: EntityInfo[][] = [];
   const entityMap = new Map<string, EntityInfo>();
   const dependencyMap = new Map<string, Set<string>>();

   // Initialize entity map and dependency map
   entities.forEach(entity => {
     entityMap.set(entity.Name, entity);
     dependencyMap.set(entity.Name, new Set<string>());
   });

   // Populate dependency map based on foreign keys
   entities.forEach(entity => {
     entity.Fields.forEach(field => {
       if (field.RelatedEntity && field.RelatedEntity !== entity.Name) {
         dependencyMap.get(entity.Name)?.add(field.RelatedEntity);
       }
     });
   });

   // Process entities to build levels
   while (dependencyMap.size > 0) {
     const currentLevel: EntityInfo[] = [];

     // Find entities with no dependencies
     for (const item of dependencyMap) {
         const entityName = item[0];
         const dependencies = item[1];
         if (dependencies.size === 0) {
            currentLevel.push(entityMap.get(entityName)!);
         }
     }

     if (currentLevel.length === 0) {
      // We have a cyclical dependency at this level, so we can't continue. Instead of bombing completely, emit a focused
      // diagnostic — the true cycles (strongly connected components) and the FK fields creating their edges — then
      // include ALL remaining entities in the final level.
      this.logCyclicalDependencyDiagnostics(dependencyMap, entityMap);

      for (const item of dependencyMap) {
        const entityName = item[0];
        currentLevel.push(entityMap.get(entityName)!);
      }
    }


     // Add current level to the tree
     entityLevelTree.push(currentLevel);

     // Remove current level entities from the dependency map and other entities' dependencies
     currentLevel.forEach(entity => {
       dependencyMap.delete(entity.Name);
     });

     dependencyMap.forEach(dependencies => {
       currentLevel.forEach(entity => {
         dependencies.delete(entity.Name);
       });
     });
   }

   return entityLevelTree;
 }

/** @deprecated Use {@link BuildEntityLevelsTree}. */
public buildEntityLevelsTree(entities: EntityInfo[]): EntityInfo[][] {
 return this.BuildEntityLevelsTree(entities);
}

/**
 * Emits the cyclical-dependency warning for buildEntityLevelsTree's stuck branch. Rather than dumping every
 * remaining entity's dependency list (most of which are merely downstream of a cycle), this computes the true
 * cycles (strongly connected components) and prints, for each one, its members plus the specific FK fields
 * creating the edges between them, followed by a single summary line for the downstream entities.
 */
private logCyclicalDependencyDiagnostics(dependencyMap: Map<string, Set<string>>, entityMap: Map<string, EntityInfo>): void {
   const cycles = FindTrueCycles(dependencyMap);
   const cycleMemberCount = cycles.reduce((sum, cycle) => sum + cycle.length, 0);
   const downstreamCount = dependencyMap.size - cycleMemberCount;

   console.warn(`      ⚠️  Cyclical Dependency Detected (non-fatal), including remaining entities in final level. Details:`);
   cycles.forEach((cycle, index) => {
      console.warn(`        * Cycle ${index + 1}: ${cycle.join(' ↔ ')}`);
      this.describeCycleEdges(cycle, entityMap).forEach(edge => console.warn(`            - ${edge}`));
   });
   if (downstreamCount > 0) {
      console.warn(`        * ${downstreamCount} other entities are downstream of these cycles and were included in the final level (recompile order within a level is not dependency-safe, but base-view recompilation only requires referenced views to exist, so this is non-fatal).`);
   }
}

/**
 * Returns one human-readable line per FK edge between members of the same cycle,
 * e.g. `MJ: AI Agents.TypeID → MJ: AI Agent Types`. Self-referencing FKs are skipped
 * (they are also excluded from the dependency map upstream).
 */
private describeCycleEdges(cycle: string[], entityMap: Map<string, EntityInfo>): string[] {
   const members = new Set(cycle);
   const edges: string[] = [];
   for (const entityName of cycle) {
      const entity = entityMap.get(entityName);
      if (!entity) {
         continue;
      }
      for (const field of entity.Fields) {
         if (field.RelatedEntity && field.RelatedEntity !== entityName && members.has(field.RelatedEntity)) {
            edges.push(`${entityName}.${field.Name} → ${field.RelatedEntity}`);
         }
      }
   }
   return edges;
}

/**
 * Set to true by {@link RecompileAllBaseViews} ONLY when a catalog drift probe fails (actual DB
 * connectivity or catalog query error), distinguishing hard probe failures from transient Pass 1
 * view refresh/regeneration errors (e.g., an entity transitioning to soft delete before
 * `__mj_DeletedAt` is added later in the same run) that subsequent CodeGen phases repair.
 */
public LastRecompileHadHardFailure: boolean = false;

public async RecompileAllBaseViews(ds: CodeGenConnection, excludeSchemas: string[], applyPermissions: boolean, excludeEntities?: string[]): Promise<boolean> {
   let bSuccess: boolean = true; // start off true
   this.LastRecompileHadHardFailure = false;
   SQLUtilityBase.RepairedBaseViewEntityNames.clear();
   const md: Metadata = new Metadata(); // global-provider-ok: codegen runs offline against a single provider

   // Build the dependency order tree, provide ALL entities for this process
   const entityLevelTree = this.BuildEntityLevelsTree(md.Entities);
   // Process each level sequentially, but entities within a level in parallel
   for (const level of entityLevelTree) {
      // now filter out each LEVEL to only include entities that are not needed for recompilation
      // M11: Exclude external-data-source entities (no local table or base view), matching sql_codegen.ts.
      const l = level.filter(e =>
        !IsSchemaExcludedByConfig(e.SchemaName, excludeSchemas) &&
        e.BaseViewGenerated &&
        e.IncludeInAPI &&
        !e.VirtualEntity &&
        !e.ExternalDataSourceID &&
        !ManageMetadataBase.newEntityList.includes(e.Name));

      // Custom base views (BaseViewGenerated=false) also need sp_refreshview so SQL Server picks up
      // any schema changes (new columns, etc.) from migrations before CodeGen runs. They are NOT
      // regenerated if the refresh fails — we can only refresh, not replace, a custom view.
      const customViewEntities = level.filter(e =>
        !IsSchemaExcludedByConfig(e.SchemaName, excludeSchemas) &&
        !e.BaseViewGenerated &&
        e.IncludeInAPI &&
        !e.VirtualEntity &&
        !e.ExternalDataSourceID &&
        (!excludeEntities || !excludeEntities.includes(e.Name)));

      // LAYERED entities are a subset of the above — BaseViewGenerated is false because the
      // application owns BaseView, but CodeGen still writes the INNER view, so unlike a fully
      // custom view that inner half CAN be regenerated when it fails to refresh.
      const layeredEntities = customViewEntities.filter(e => e.HasLayeredBaseView);

      let sqlCommand: string = '';

      if (this.dbProvider.NeedsViewRefresh) {
        // Refresh custom views first so they're up to date before generated views are processed.
        //
        // LAYERED entities need their INNER view refreshed BEFORE the outer one. The custom view
        // selects `g.*` from the generated view, and SQL Server caches a view's column list when the
        // view is created: refreshing the outer against a stale inner re-caches the OLD column set,
        // so a newly added column stays missing. That failure is indistinguishable from the column
        // never having been added at all, which is why the order is explicit rather than incidental.
        //
        // Both halves are guarded on existence, because on the first run after layering is enabled
        // NEITHER exists yet: the inner view is created later in this same run, and the outer one
        // only afterwards by an application migration that selects from it. An unguarded refresh
        // would fail the whole run on the one pass that is supposed to bootstrap the arrangement.
        // The missing inner view is not lost — identifyFailedViewRefreshes below detects and
        // regenerates it.
        for (const entity of layeredEntities) {
          sqlCommand += this.dbProvider.generateIfViewExistsSQL(entity.SchemaName, entity.GeneratedViewName,
            this.dbProvider.generateViewRefreshSQL(entity.SchemaName, entity.GeneratedViewName));
        }
        for (const entity of customViewEntities) {
          const refreshSQL = this.dbProvider.generateViewRefreshSQL(entity.SchemaName, entity.BaseView);
          sqlCommand += entity.HasLayeredBaseView
            ? this.dbProvider.generateIfViewExistsSQL(entity.SchemaName, entity.BaseView, refreshSQL)
            : refreshSQL;
        }
        for (const entity of l) {
          // if an excludeEntities variable was provided, skip this entity if it's in the list
          if (!excludeEntities || !excludeEntities.includes(entity.Name)) {
            sqlCommand += this.dbProvider.generateViewRefreshSQL(entity.SchemaName, entity.BaseView);
          }
        }
      }

      // Execute the initial refresh attempts (custom views + generated views together)
      bSuccess = await this.ExecuteSQLScript(ds, sqlCommand, false) && bSuccess;

      const candidates = [
        ...l.filter(e => !excludeEntities || !excludeEntities.includes(e.Name)),
        ...layeredEntities,
      ];

      // Now check which CodeGen-OWNED views failed to refresh and regenerate them. A fully custom
      // view is not in this list — we can't regenerate one. A layered entity IS, because the view
      // CodeGen writes for it is the inner one, and `GeneratedViewName` resolves to exactly that.
      const failedEntities = await this.identifyFailedViewRefreshes(ds, candidates);

      // PostgreSQL has no `sp_refreshview`: `SELECT * FROM vwFoo LIMIT 0` succeeds on a stale view
      // even after `ALTER TABLE Foo ADD COLUMN ...` added physical columns to the base table. If
      // that view is not regenerated BEFORE Pass 1 `ManageEntityFields`, Pass 1 misses the new
      // column (never adding the entity to `modifiedEntityList`), Step 2 then rebuilds the view
      // shifting virtual FK columns to higher ordinals, and Pass 2 skips the entity — causing
      // `entityFieldsSequenceCheck` to fail. Probe pg_catalog for base-table columns missing from
      // generated views so PostgreSQL matches SQL Server's `sp_refreshview` behavior in Pass 1.
      const missingColumnsByEntity = new Map<string, string[]>();
      const configuredExclusions = configInfo?.baseViewExcludedFields ?? [];
      if (!this.dbProvider.NeedsViewRefresh) {
        const alreadyFailed = new Set(failedEntities.map(e => e.Name));
        // Probe ALL candidates (including missing/failed views) via LEFT JOIN to pg_class vw so
        // missing views with `baseViewExcludedFields` also receive newly added physical columns
        // ordered by `attnum`.
        const staleResult = await this.identifyStaleBaseViewsWithoutRefresh(ds, candidates);
        if (staleResult.probeFailed) {
          bSuccess = false;
          this.LastRecompileHadHardFailure = true;
          if (process.env.MJ_CODEGEN_STRICT_VIEW_REGEN === 'true') {
            throw new Error(`Strict base view regeneration check failed: stale-view catalog probe errored (${staleResult.errorMessage ?? 'unknown error'})`);
          }
        }
        for (const stale of staleResult.staleEntities) {
          if (!alreadyFailed.has(stale.Name)) {
            failedEntities.push(stale);
            alreadyFailed.add(stale.Name);
          }
        }
        for (const [name, cols] of staleResult.missingColumnsByEntity) {
          missingColumnsByEntity.set(name, cols);
        }
      } else if (configuredExclusions.length > 0) {
        // M12: Even on SQL Server (NeedsViewRefresh=true), `sp_refreshview` CANNOT add new physical
        // base-table columns to an explicit-projection base view generated for `baseViewExcludedFields`.
        // Probe `sys.columns` for any candidate entity with configured exclusions so added columns
        // are detected and regenerated before Pass 1 metadata discovery.
        const explicitProjCandidates = candidates.filter(
          e => ExcludedBaseViewFieldNames(e.Name, configuredExclusions).size > 0,
        );
        if (explicitProjCandidates.length > 0) {
          const alreadyFailed = new Set(failedEntities.map(e => e.Name));
          const sqlServerStale = await this.identifyStaleBaseViewsSQLServer(ds, explicitProjCandidates);
          if (sqlServerStale.probeFailed) {
            bSuccess = false;
            this.LastRecompileHadHardFailure = true;
            if (process.env.MJ_CODEGEN_STRICT_VIEW_REGEN === 'true') {
              throw new Error(`Strict base view regeneration check failed: SQL Server stale-view catalog probe errored (${sqlServerStale.errorMessage ?? 'unknown error'})`);
            }
          }
          for (const stale of sqlServerStale.staleEntities) {
            if (!alreadyFailed.has(stale.Name)) {
              failedEntities.push(stale);
              alreadyFailed.add(stale.Name);
            }
          }
          for (const [name, cols] of sqlServerStale.missingColumnsByEntity) {
            missingColumnsByEntity.set(name, cols);
          }
        }
      }

      if (failedEntities.length > 0) {
        LogMessage(`Detected ${failedEntities.length} views that failed to refresh. Attempting to regenerate view definitions...`, 'Info');
        
        // Regenerate the failed views using the SQL CodeGen approach
        const regenerateSuccess = await this.regenerateFailedBaseViews(ds, failedEntities, excludeSchemas, missingColumnsByEntity);
        if (!regenerateSuccess) {
          logError('Failed to regenerate some base views after refresh failure');
          bSuccess = false;
        }
        // The inner view was just recreated, so an application-owned outer view that selects
        // g.* is still cached against the previous column list. Refresh/rebind it after the rebuild
        // or a new related-name column (Band, for example) never reaches the public view.
        let outerRefresh = '';
        for (const entity of failedEntities) {
          if (!entity.HasLayeredBaseView) continue;
          if (this.dbProvider.NeedsViewRefresh) {
            const refreshSQL = this.dbProvider.generateViewRefreshSQL(entity.SchemaName, entity.BaseView);
            outerRefresh += this.dbProvider.generateIfViewExistsSQL(entity.SchemaName, entity.BaseView, refreshSQL);
          } else {
            const rebindSQL = this.dbProvider.generateLayeredOuterRebindSQL(entity);
            if (rebindSQL) {
              outerRefresh += this.dbProvider.generateIfViewExistsSQL(entity.SchemaName, entity.BaseView, rebindSQL) + '\n';
            }
          }
        }
        if (outerRefresh.length > 0) {
          bSuccess = await this.ExecuteSQLScript(ds, outerRefresh, false) && bSuccess;
        }
      }
    }

   if (!bSuccess) {
     // temp thing for debug, let's dump the new entity list to see what's up
     console.warn('New Entity List:');
     console.warn('    ' + ManageMetadataBase.newEntityList.join('\n    '));
   }

   return bSuccess;
 }

/** @deprecated Use {@link RecompileAllBaseViews}. */
public async recompileAllBaseViews(ds: CodeGenConnection, excludeSchemas: string[], applyPermissions: boolean, excludeEntities?: string[]): Promise<boolean> {
 return this.RecompileAllBaseViews(ds, excludeSchemas, applyPermissions, excludeEntities);
}


 public GetBaseViewFiles(entity: EntityInfo): string[] {
    const files: string[] = [];
    // The VIEW file holds what CodeGen wrote — the inner view for a layered entity. The PERMISSIONS
    // file targets the PUBLIC view, because that is the object consumers read.
    const isGenerated = entity.BaseViewGenerated || entity.HasLayeredBaseView;
    const baseViewFile = this.GetDBObjectFileName('view', entity.SchemaName, entity.GeneratedViewName, false, isGenerated);
    const baseViewPermissionsFile = this.GetDBObjectFileName('view', entity.SchemaName, entity.BaseView, true, isGenerated);
    const baseViewFilePath = path.join(OutputDir('SQL', true)!, baseViewFile);
    const baseViewPermissionsFilePath = path.join(OutputDir('SQL', true)!, baseViewPermissionsFile);
    if (fs.existsSync(baseViewFilePath)) {
      files.push(baseViewFile);
    }
    if (fs.existsSync(baseViewPermissionsFilePath)) {
      files.push(baseViewPermissionsFile);
    }
    return files;
 }

 /** @deprecated Use {@link GetBaseViewFiles}. */
 public getBaseViewFiles(entity: EntityInfo): string[] {
  return this.GetBaseViewFiles(entity);
 }

 public CombineMultipleSQLFiles(files: string[]): string {
    let combinedSQL: string = "";
    for (const file of files) {
      const filePath = path.join(OutputDir('SQL', true)!, file);
      if (fs.existsSync(filePath)) {
        combinedSQL += (combinedSQL.length === 0 ? "" : "\n\nGO\n\n") + fs.readFileSync(filePath, 'utf-8');
      }
      else {
        logError(`     Error Combining SQL Files: File ${filePath} does not exist`)
      }
    }
    return combinedSQL;
 }

 /** @deprecated Use {@link CombineMultipleSQLFiles}. */
 public combineMultipleSQLFiles(files: string[]): string {
  return this.CombineMultipleSQLFiles(files);
 }
 
 /**
  * Refreshes an entity's base view so its cached column list matches the objects it selects from.
  * For a LAYERED entity the CodeGen-owned inner view is refreshed first and the application-owned
  * outer view second: the outer view selects from the inner one, so refreshing it first would bind
  * it to the inner view's stale column list (#4336). The outer refresh is skipped while the outer
  * view does not exist yet (the bootstrap pass of a newly layered entity). Returns false when any
  * refresh failed.
  */
 public async RecompileSingleBaseView(ds: CodeGenConnection, entity: EntityInfo, applyPermissions: boolean): Promise<boolean> {
  try {
    if (!this.dbProvider.NeedsViewRefresh) {
      return true;
    }
    const outerRefresh = this.dbProvider.generateViewRefreshSQL(entity.SchemaName, entity.BaseView);
    const statements: string[] = entity.HasLayeredBaseView
      ? [
          this.dbProvider.generateViewRefreshSQL(entity.SchemaName, entity.GeneratedViewName),
          this.dbProvider.generateIfViewExistsSQL(entity.SchemaName, entity.BaseView, outerRefresh.trim()),
        ]
      : [outerRefresh];
    let success = true;
    for (const statement of statements) {
      if (!await this.ExecuteSQLScript(ds, statement, false)) {
        success = false;
      }
    }
    return success;
  }
  catch (e) {
    logError(e as string);
    return false;
  }
 }

 /** @deprecated Use {@link RecompileSingleBaseView}. */
 public async recompileSingleBaseView(ds: CodeGenConnection, entity: EntityInfo, applyPermissions: boolean): Promise<boolean> {
  return this.RecompileSingleBaseView(ds, entity, applyPermissions);
 }
 
 /**
  * Identifies which entities had views that failed to refresh by checking if their base views are still valid
  * @param ds DataSource for database queries
  * @param entities List of entities to check
  * @returns Array of entities whose views failed to refresh
  */
 private async identifyFailedViewRefreshes(ds: CodeGenConnection, entities: EntityInfo[]): Promise<EntityInfo[]> {
   const failedEntities: EntityInfo[] = [];

   for (const entity of entities) {
     try {
       // GeneratedViewName, not BaseView: for a layered entity the object CodeGen can actually
       // rebuild is the inner view. Testing the application-owned outer view instead would report
       // failures regeneration cannot fix. Identical to BaseView for every non-layered entity.
       const testQuery = this.dbProvider.generateViewTestQuerySQL(entity.SchemaName, entity.GeneratedViewName);
       await ds.query(testQuery);
     } catch (e) {
       LogMessage(`View ${entity.SchemaName}.${entity.GeneratedViewName} is invalid and will be regenerated`, 'Warning');
       failedEntities.push(entity);
     }
   }

   return failedEntities;
 }

 /**
  * On platforms without `sp_refreshview` (PostgreSQL), `SELECT * FROM vwFoo LIMIT 0` succeeds on a
  * stale view even when `ALTER TABLE BaseTable ADD COLUMN ...` added new physical columns. Compare
  * each candidate entity's base table attributes against its generated view's attributes in
  * `pg_catalog.pg_attribute`, ignoring configured base-view exclusions, and return any entities
  * whose generated view is missing one or more physical base-table columns.
  */
 private async identifyStaleBaseViewsWithoutRefresh(
   ds: CodeGenConnection,
   entities: EntityInfo[]
 ): Promise<{ staleEntities: EntityInfo[]; missingColumnsByEntity: Map<string, string[]>; probeFailed: boolean; errorMessage?: string }> {
   const missingColumnsByEntity = new Map<string, string[]>();
   if (entities.length === 0) {
     return { staleEntities: [], missingColumnsByEntity, probeFailed: false };
   }
   try {
     const esc = (s: string): string => s.replace(/'/g, "''");
     const valuesSql = entities
       .map(e => `('${esc(e.SchemaName)}', '${esc(e.BaseTable)}', '${esc(e.GeneratedViewName)}', '${esc(e.Name)}')`)
       .join(', ');
     // Restrict base tables to ordinary tables (`bt.relkind = 'r'`) matching `vwSQLTablesAndEntities`
     // so partitioned parents (which downstream catalog introspection excludes) are not partially
     // repaired without matching field introspection. LEFT JOIN `vw` so missing views also return
     // every physical base-table column in `attnum` order for `baseViewExcludedFields` rebuilds.
     const driftSql = `SELECT t."SchemaName", t."ViewName", t."EntityName", a.attname AS "MissingColumn"
FROM (VALUES ${valuesSql}) AS t("SchemaName", "TableName", "ViewName", "EntityName")
JOIN pg_catalog.pg_namespace n ON n.nspname = t."SchemaName"
JOIN pg_catalog.pg_class bt ON bt.relnamespace = n.oid AND bt.relname = t."TableName" AND bt.relkind = 'r'
LEFT JOIN pg_catalog.pg_class vw ON vw.relnamespace = n.oid AND vw.relname = t."ViewName" AND vw.relkind = 'v'
JOIN pg_catalog.pg_attribute a ON a.attrelid = bt.oid AND a.attnum > 0 AND NOT a.attisdropped
LEFT JOIN pg_catalog.pg_attribute va ON va.attrelid = vw.oid AND va.attname = a.attname AND va.attnum > 0 AND NOT va.attisdropped
WHERE va.attnum IS NULL
ORDER BY t."EntityName", a.attnum`;

     const result = await ds.query(driftSql);
     const rows = (result.recordset ?? []) as Array<Record<string, unknown>>;
     if (rows.length === 0) {
       return { staleEntities: [], missingColumnsByEntity, probeFailed: false };
     }

     const entityByName = new Map<string, EntityInfo>(entities.map(e => [e.Name, e]));
     const entityByView = new Map<string, EntityInfo>(entities.map(e => [`${e.SchemaName}.${e.GeneratedViewName}`, e]));
     const staleNames = new Set<string>();
     const configuredExclusions = configInfo?.baseViewExcludedFields ?? [];

     for (const row of rows) {
       const entityName = String(row.EntityName ?? row.entityname ?? '').trim();
       const schemaName = String(row.SchemaName ?? row.schemaname ?? '').trim();
       const viewName = String(row.ViewName ?? row.viewname ?? '').trim();
       const entity = entityByName.get(entityName) ?? entityByView.get(`${schemaName}.${viewName}`);
       if (!entity) {
         continue;
       }
       const excluded = ExcludedBaseViewFieldNames(entity.Name, configuredExclusions);
       // Query returns one pg_attribute.attname per row — compare the column name directly
       // (never split on commas, which could mangle a quoted column name containing a comma).
       const missingCol = String(row.MissingColumn ?? row.missingcolumn ?? '').trim();
       if (!missingCol) {
         staleNames.add(entity.Name);
         continue;
       }
       if (!excluded.has(missingCol.toLowerCase())) {
         staleNames.add(entity.Name);
         const list = missingColumnsByEntity.get(entity.Name) ?? [];
         if (!list.some(c => c.toLowerCase() === missingCol.toLowerCase())) {
           list.push(missingCol);
           missingColumnsByEntity.set(entity.Name, list);
         }
       }
     }

     const staleEntities = entities.filter(e => staleNames.has(e.Name));
     for (const entity of staleEntities) {
       LogMessage(`View ${entity.SchemaName}.${entity.GeneratedViewName} is missing new base-table column(s) and will be regenerated`, 'Info');
     }
     return { staleEntities, missingColumnsByEntity, probeFailed: false };
   } catch (e) {
     const errorMessage = e instanceof Error ? e.message : String(e);
     logError(`Failed checking for stale base views missing new base-table columns: ${errorMessage}`);
     return { staleEntities: [], missingColumnsByEntity, probeFailed: true, errorMessage };
   }
 }

 /**
  * SQL Server counterpart for explicit-projection base views (M12): when `baseViewExcludedFields`
  * causes CodeGen to enumerate base-table columns instead of `b.*`, `sp_refreshview` succeeds
  * without adding newly-added physical table columns. Compare `sys.columns` on base table vs view.
  */
 private async identifyStaleBaseViewsSQLServer(
   ds: CodeGenConnection,
   entities: EntityInfo[]
 ): Promise<{ staleEntities: EntityInfo[]; missingColumnsByEntity: Map<string, string[]>; probeFailed: boolean; errorMessage?: string }> {
   const missingColumnsByEntity = new Map<string, string[]>();
   if (entities.length === 0) {
     return { staleEntities: [], missingColumnsByEntity, probeFailed: false };
   }
   try {
     const esc = (s: string): string => s.replace(/'/g, "''");
     const valuesSql = entities
       .map(e => `(N'${esc(e.SchemaName)}', N'${esc(e.BaseTable)}', N'${esc(e.GeneratedViewName)}', N'${esc(e.Name)}')`)
       .join(', ');
     const driftSql = `SELECT t.[SchemaName], t.[ViewName], t.[EntityName], tc.[name] AS [MissingColumn]
FROM (VALUES ${valuesSql}) AS t([SchemaName], [TableName], [ViewName], [EntityName])
JOIN sys.schemas s ON s.[name] = t.[SchemaName]
JOIN sys.tables bt ON bt.[schema_id] = s.[schema_id] AND bt.[name] = t.[TableName]
LEFT JOIN sys.views vw ON vw.[schema_id] = s.[schema_id] AND vw.[name] = t.[ViewName]
JOIN sys.columns tc ON tc.[object_id] = bt.[object_id]
LEFT JOIN sys.columns vc ON vc.[object_id] = vw.[object_id] AND vc.[name] = tc.[name]
WHERE vc.[column_id] IS NULL
ORDER BY t.[EntityName], tc.[column_id]`;

     const result = await ds.query(driftSql);
     const rows = (result.recordset ?? []) as Array<Record<string, unknown>>;
     if (rows.length === 0) {
       return { staleEntities: [], missingColumnsByEntity, probeFailed: false };
     }

     const entityByName = new Map<string, EntityInfo>(entities.map(e => [e.Name, e]));
     const entityByView = new Map<string, EntityInfo>(entities.map(e => [`${e.SchemaName}.${e.GeneratedViewName}`, e]));
     const staleNames = new Set<string>();
     const configuredExclusions = configInfo?.baseViewExcludedFields ?? [];

     for (const row of rows) {
       const entityName = String(row.EntityName ?? '').trim();
       const schemaName = String(row.SchemaName ?? '').trim();
       const viewName = String(row.ViewName ?? '').trim();
       const entity = entityByName.get(entityName) ?? entityByView.get(`${schemaName}.${viewName}`);
       if (!entity) continue;
       const excluded = ExcludedBaseViewFieldNames(entity.Name, configuredExclusions);
       const missingCol = String(row.MissingColumn ?? '').trim();
       if (!missingCol) {
         staleNames.add(entity.Name);
         continue;
       }
       if (!excluded.has(missingCol.toLowerCase())) {
         staleNames.add(entity.Name);
         const list = missingColumnsByEntity.get(entity.Name) ?? [];
         if (!list.some(c => c.toLowerCase() === missingCol.toLowerCase())) {
           list.push(missingCol);
           missingColumnsByEntity.set(entity.Name, list);
         }
       }
     }

     const staleEntities = entities.filter(e => staleNames.has(e.Name));
     for (const entity of staleEntities) {
       LogMessage(`SQL Server explicit-projection view ${entity.SchemaName}.${entity.GeneratedViewName} is missing new base-table column(s) and will be regenerated`, 'Info');
     }
     return { staleEntities, missingColumnsByEntity, probeFailed: false };
   } catch (e) {
     const errorMessage = e instanceof Error ? e.message : String(e);
     logError(`Failed checking SQL Server explicit-projection base views for missing columns: ${errorMessage}`);
     return { staleEntities: [], missingColumnsByEntity, probeFailed: true, errorMessage };
   }
 }
 
 /**
  * Regenerates base views for entities that failed the refresh process using the full CodeGen approach.
  *
  * Every entity is attempted so the caller sees the full scope of failures in a single pass
  * rather than bisecting one at a time. At the end, a batch summary is logged listing every
  * entity that failed and the corresponding error. When `MJ_CODEGEN_STRICT_VIEW_REGEN=true`
  * is set in the environment, a non-empty failure list becomes a thrown error, halting the
  * install pipeline loudly rather than reporting success while views are missing.
  *
  * Declared columns are written as CodeGen last applied them. A view whose declared columns cannot
  * be written is a failure and stays as it is; the SQL pass writes it once declarations are valid.
  *
  * @param ds DataSource for database operations
  * @param entities List of entities whose views need to be regenerated
  * @param excludeSchemas Schemas this run leaves alone
  * @param missingColumnsByEntity Optional newly discovered physical columns per entity to include
  *   when `baseViewExcludedFields` forces an explicit base-table SELECT list
  * @returns True if all regenerations succeeded, false otherwise
  * @throws Error when `MJ_CODEGEN_STRICT_VIEW_REGEN=true` and any regeneration failed
  */
 private async regenerateFailedBaseViews(
   ds: CodeGenConnection,
   entities: EntityInfo[],
   excludeSchemas: readonly string[],
   missingColumnsByEntity?: ReadonlyMap<string, readonly string[]>
 ): Promise<boolean> {
   const sqlCodeGen = new SQLCodeGenBase();
   sqlCodeGen.UseAppliedDeclaredColumns(excludeSchemas);
   const failures: Array<{ entity: EntityInfo; error: unknown }> = [];

   // Build the will-regenerate set once for the whole batch. Dialect-specific
   // regeneration paths (like the PG 42P16 fallback) use this to avoid
   // restoring dependents that CodeGen is about to rebuild with a fresh
   // definition — the stale captured definition could otherwise be
   // incompatible with the newly-regenerated target.
   // Keyed on the view CodeGen writes — the inner view for a layered entity — since that is the
   // object about to be rebuilt with a fresh definition.
   const willRegenerate = new Set(entities.map(e => `${e.SchemaName}.${e.GeneratedViewName}`));

   for (const entity of entities) {
     try {
       LogMessage(`Regenerating base view for ${entity.Name}...`, 'Info');

       // Generate the new view definition using the CodeGen approach, merging any newly
       // discovered base-table columns that aren't in stale entity.Fields metadata yet.
       const extraCols = missingColumnsByEntity?.get(entity.Name);
       const viewSQL = await sqlCodeGen.GenerateAppliedBaseView(ds, entity, extraCols);

       // Route through the provider's dialect-specific fast path when present
       // (PG overrides with capture/drop/recreate/restore recovery); fall back
       // to the generic executeSQLScript path for dialects that don't override.
       if (this.dbProvider.regenerateBaseView) {
         await this.dbProvider.regenerateBaseView(entity, viewSQL, willRegenerate);
       } else {
         const executed = await this.ExecuteSQLScript(ds, viewSQL, false);
         if (!executed) {
           throw new Error(`ExecuteSQLScript returned false while regenerating base view ${entity.SchemaName}.${entity.GeneratedViewName}`);
         }
       }

       // Record the repaired view so Step 2 force-logs its regenerated CREATE VIEW DDL into the
       // captured migration even though the working DB now already reflects the repaired columns.
       SQLUtilityBase.RepairedBaseViewEntityNames.add(entity.Name);
       LogMessage(`Successfully regenerated base view for ${entity.Name}`, 'Info');
     } catch (e) {
       logError(`Failed to regenerate base view for ${entity.Name}: ${e}`);
       failures.push({ entity, error: e });
     }
   }

   if (failures.length > 0) {
     const summary = failures
       .map(f => {
         const msg = f.error instanceof Error ? f.error.message : String(f.error);
         return `  - ${f.entity.SchemaName}.${f.entity.Name}: ${msg}`;
       })
       .join('\n');
     logError(`Base view regeneration failed for ${failures.length} of ${entities.length} entity(ies):\n${summary}`);

     if (process.env.MJ_CODEGEN_STRICT_VIEW_REGEN === 'true') {
       throw new Error(
         `Base view regeneration failed for ${failures.length} entity(ies) with MJ_CODEGEN_STRICT_VIEW_REGEN=true. ` +
         `See the log above for per-entity errors.`
       );
     }
   }

   return failures.length === 0;
 }
 
 private failedSQLFiles: readonly string[] = [];

 /** The files that failed in the last {@link ExecuteSQLFiles}, as they were given to it. */
 public get FailedSQLFiles(): readonly string[] {
    return this.failedSQLFiles;
 }

 /**
  * Executes every file, in order, even after one fails, so a single run surfaces every broken
  * object instead of stopping at the first (each provider logs its own failures). Returns false
  * when any file failed, and names those in {@link FailedSQLFiles}.
  */
 public async ExecuteSQLFiles(filePaths: string[], outputMessages: boolean): Promise<boolean> {
    const failedFiles: string[] = [];
    this.failedSQLFiles = failedFiles;
    for (const filePath of filePaths) {
       const startTime = Date.now();
       const ok = await this.ExecuteSQLFile(filePath);
       if (!ok) {
          failedFiles.push(filePath);
       }
       const endTime = Date.now();
       if (outputMessages)
          console.log(`      ${ok ? 'Executed' : 'FAILED'} ${filePath} in ${endTime - startTime}ms`);
    }
    if (failedFiles.length > 0) {
       logError(`${failedFiles.length} of ${filePaths.length} SQL file(s) had failures:\n${failedFiles.map(f => `  - ${path.basename(f)}`).join('\n')}`);
       return false;
    }
    return true;
 }

 /** @deprecated Use {@link ExecuteSQLFiles}. */
 public async executeSQLFiles(filePaths: string[], outputMessages: boolean): Promise<boolean> {
  return this.ExecuteSQLFiles(filePaths, outputMessages);
 }

 private static _batchScriptCounter: number = 0;
 public async ExecuteSQLFile(filePath: string): Promise<boolean> {
  return this.dbProvider.executeSQLFileViaShell(filePath);
 }

 /** @deprecated Use {@link ExecuteSQLFile}. */
 public async executeSQLFile(filePath: string): Promise<boolean> {
  return this.ExecuteSQLFile(filePath);
 }

 public async ExecuteBatchSQLScript(scriptText: string): Promise<boolean> {
  try {
    if (!scriptText || scriptText.length === 0) return true; // nothing to do

    // Write the scriptText to a temporary file
    const uniqueFileName = `temp_script_${SQLUtilityBase._batchScriptCounter++}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.sql`;
    const tempDir = path.join(process.cwd(), 'temp_sql_scripts');
    mkdirSync(tempDir, { recursive: true });
    const scriptFilePath = path.join(tempDir, uniqueFileName);
    fs.writeFileSync(scriptFilePath, scriptText);

    LogIf(configInfo.verboseOutput, `Executing batch SQL script: ${scriptFilePath}`);
    const success = await this.ExecuteSQLFile(scriptFilePath);

    // Remove the temporary file
    AttemptDeleteFile(scriptFilePath, 3, 2000); // don't await this, just fire and forget

    return success;
  } 
  catch (error) {
    console.error(error);
    return false;
  }
}

 /** @deprecated Use {@link ExecuteBatchSQLScript}. */
 public async executeBatchSQLScript(scriptText: string): Promise<boolean> {
  return this.ExecuteBatchSQLScript(scriptText);
 }




 public async ExecuteSQLScript(ds: CodeGenConnection, scriptText: string, inChunks : boolean): Promise<boolean> {
    try {
      if (!scriptText || scriptText.length == 0)
         return true; // nothing to do

      LogIf(configInfo.verboseOutput, `Executing SQL Script: ${scriptText?.length > 100 ? scriptText.substring(0, 100) + '...' : scriptText}`);

      return this.ExecuteBatchSQLScript(scriptText);
    }
    catch (e) {
       logError(e as string);
       return false;
    }
 }

 /** @deprecated Use {@link ExecuteSQLScript}. */
 public async executeSQLScript(ds: CodeGenConnection, scriptText: string, inChunks : boolean): Promise<boolean> {
  return this.ExecuteSQLScript(ds, scriptText, inChunks);
 }
}