import { logError, LogMessage } from "../Misc/status_logging";
import fs from 'fs';
import path from 'path';
import { EntityInfo, Metadata } from "@memberjunction/core";
import { CodeGenDatabaseProvider, CodeGenConnection } from './codeGenDatabaseProvider';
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

public async RecompileAllBaseViews(ds: CodeGenConnection, excludeSchemas: string[], applyPermissions: boolean, excludeEntities?: string[]): Promise<boolean> {
   let bSuccess: boolean = true; // start off true
   const md: Metadata = new Metadata(); // global-provider-ok: codegen runs offline against a single provider

   // Build the dependency order tree, provide ALL entities for this process
   const entityLevelTree = this.BuildEntityLevelsTree(md.Entities);
   // Process each level sequentially, but entities within a level in parallel
   for (const level of entityLevelTree) {
      // now filter out each LEVEL to only include entities that are not needed for recompilation
      const l = level.filter(e =>
        !excludeSchemas.includes(e.SchemaName) &&
        e.BaseViewGenerated &&
        e.IncludeInAPI &&
        !e.VirtualEntity &&
        !ManageMetadataBase.newEntityList.includes(e.Name));

      // Custom base views (BaseViewGenerated=false) also need sp_refreshview so SQL Server picks up
      // any schema changes (new columns, etc.) from migrations before CodeGen runs. They are NOT
      // regenerated if the refresh fails — we can only refresh, not replace, a custom view.
      const customViewEntities = level.filter(e =>
        !excludeSchemas.includes(e.SchemaName) &&
        !e.BaseViewGenerated &&
        e.IncludeInAPI &&
        !e.VirtualEntity &&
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

      // Now check which CodeGen-OWNED views failed to refresh and regenerate them. A fully custom
      // view is not in this list — we can't regenerate one. A layered entity IS, because the view
      // CodeGen writes for it is the inner one, and `GeneratedViewName` resolves to exactly that.
      const failedEntities = await this.identifyFailedViewRefreshes(ds, [...l, ...layeredEntities]);
      if (failedEntities.length > 0) {
        LogMessage(`Detected ${failedEntities.length} views that failed to refresh. Attempting to regenerate view definitions...`, 'Info');
        
        // Regenerate the failed views using the SQL CodeGen approach
        const regenerateSuccess = await this.regenerateFailedBaseViews(ds, failedEntities);
        if (!regenerateSuccess) {
          logError('Failed to regenerate some base views after refresh failure');
          bSuccess = false;
        }
        // The inner view was just recreated, so an application-owned outer view that selects
        // g.* is still cached against the previous column list. Refresh it after the rebuild
        // or a new related-name column (Band, for example) never reaches the public view.
        let outerRefresh = '';
        for (const entity of failedEntities) {
          if (!entity.HasLayeredBaseView) continue;
          const refreshSQL = this.dbProvider.generateViewRefreshSQL(entity.SchemaName, entity.BaseView);
          outerRefresh += this.dbProvider.generateIfViewExistsSQL(entity.SchemaName, entity.BaseView, refreshSQL);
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
  * Regenerates base views for entities that failed the refresh process using the full CodeGen approach.
  *
  * Every entity is attempted so the caller sees the full scope of failures in a single pass
  * rather than bisecting one at a time. At the end, a batch summary is logged listing every
  * entity that failed and the corresponding error. When `MJ_CODEGEN_STRICT_VIEW_REGEN=true`
  * is set in the environment, a non-empty failure list becomes a thrown error, halting the
  * install pipeline loudly rather than reporting success while views are missing.
  *
  * @param ds DataSource for database operations
  * @param entities List of entities whose views need to be regenerated
  * @returns True if all regenerations succeeded, false otherwise
  * @throws Error when `MJ_CODEGEN_STRICT_VIEW_REGEN=true` and any regeneration failed
  */
 private async regenerateFailedBaseViews(ds: CodeGenConnection, entities: EntityInfo[]): Promise<boolean> {
   const sqlCodeGen = new SQLCodeGenBase();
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

       // Generate the new view definition using the CodeGen approach
       const viewSQL = await sqlCodeGen.generateBaseView(ds, entity);

       // Route through the provider's dialect-specific fast path when present
       // (PG overrides with capture/drop/recreate/restore recovery); fall back
       // to the generic executeSQLScript path for dialects that don't override.
       if (this.dbProvider.regenerateBaseView) {
         await this.dbProvider.regenerateBaseView(entity, viewSQL, willRegenerate);
       } else {
         await this.ExecuteSQLScript(ds, viewSQL, false);
       }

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