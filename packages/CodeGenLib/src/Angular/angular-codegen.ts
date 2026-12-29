import { EntityInfo, EntityFieldInfo, GeneratedFormSectionType, EntityFieldTSType, EntityFieldValueListType, Metadata, UserInfo, EntityRelationshipInfo, EntityOrganicKeyInfo, EntityOrganicKeyRelatedEntityInfo, FieldCategoryInfo } from '@memberjunction/core';
import { logError, logStatus, LogWarning } from '../Misc/status_logging';
import { UUIDsEqual, ordinalCompare } from '@memberjunction/global';
import fs from 'fs';
import path from 'path';

/** FNV-1a 32-bit over UTF-16 code units — stable across Node versions and machines. */
export function StableHash32(s: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
}

/** @deprecated Use {@link StableHash32}. */
export function stableHash32(s: string): number {
    return StableHash32(s);
}

export function AssignSubModule(componentClassName: string, submoduleCount: number): number {
    return StableHash32(componentClassName) % submoduleCount;
}

/** @deprecated Use {@link AssignSubModule}. */
export function assignSubModule(componentClassName: string, submoduleCount: number): number {
    return AssignSubModule(componentClassName, submoduleCount);
}
import { mjCoreSchema, OutputOptionValue, configInfo, ResolveEntityPackageName } from '../Config/config';
import { IsSchemaExcludedByConfig } from '../Database/exclude-tables';
import { GenerationResult, RelatedEntityDisplayComponentGeneratorBase } from './related-entity-components';
import { SortBySequenceAndCreatedAt, SortRelatedEntities } from '../Misc/util';

/**
 * Returns `true` when `schemaName` should not appear as a related-entity or organic-key form tab.
 *
 * `excludeSchemas` defaults include `__mj` so CodeGen does not emit core entity *files* into a
 * downstream package. Those entities still exist at runtime via `@memberjunction/core-entities`,
 * so core-schema entities are never dropped from tabs; all other schemas honor `excludeSchemas`
 * including `%` wildcards via {@link IsSchemaExcludedByConfig}.
 */
export function IsSchemaExcludedFromGeneratedForms(
    schemaName: string | null | undefined,
    excludeSchemas: ReadonlyArray<string> | undefined = configInfo.excludeSchemas,
    coreSchema: string = String(mjCoreSchema ?? '__mj'),
): boolean {
    const normalized = (schemaName ?? '').trim().toLowerCase();
    if (normalized.length === 0) {
        return false;
    }
    const core = coreSchema.trim().toLowerCase();
    if (normalized === core || normalized === '__mj') {
        return false;
    }
    const nonCoreExcludes = (excludeSchemas ?? []).filter((s) => {
        const lower = (s ?? '').trim().toLowerCase();
        return lower.length > 0 && lower !== core && lower !== '__mj';
    });
    return IsSchemaExcludedByConfig(normalized, nonCoreExcludes);
}

/**
 * Represents metadata about an Angular form section that is generated for an entity
 */
export class AngularFormSectionInfo {
    /**
     * The type of form section (e.g., Top, Category, Details)
     */
    Type!: GeneratedFormSectionType;

    /**
     * The display name of the section
     */
    Name!: string;

    /**
     * The generated HTML code for the section (panel or tab)
     */
    TabCode!: string;
    
    /**
     * The TypeScript class name for the section component
     */
    ClassName?: string;
    
    /**
     * The filename where the section component will be saved
     */
    FileName?: string;
    
    /**
     * The complete TypeScript component code for the section
     */
    ComponentCode?: string;
    
    /**
     * Array of entity fields that belong to this section
     */
    Fields?: EntityFieldInfo[];
    
    /**
     * The filename without the .ts extension
     */
    FileNameWithoutExtension?: string;
    
    /**
     * The class name of the entity this section belongs to
     */
    EntityClassName?: string;
    
    /**
     * Indicates if this section represents a related entity tab
     */
    IsRelatedEntity?: boolean = false;
    
    /**
     * Specifies where related entity tabs should be displayed relative to field tabs
     */
    RelatedEntityDisplayLocation?: 'Before Field Tabs' | 'After Field Tabs' = 'After Field Tabs'
    
    /**
     * The generation result for related entity components
     */
    GeneratedOutput?: GenerationResult;

    /**
     * The minimum sequence number from fields in this section (used for sorting)
     */
    MinSequence?: number;

    /**
     * The unique camelCase key used for this section in the sectionsExpanded object
     */
    UniqueKey?: string;
}

/**
 * Base class for generating Angular client code for MemberJunction entities.
 * This class handles the generation of Angular components, forms, and modules based on entity metadata.
 * You can sub-class this class to create your own Angular client code generator logic.
 */
export class AngularClientGeneratorBase {
    /**
     * Recursively removes a directory and all its contents (files and subdirectories).
     * @param dirPath The path to the directory to remove
     */
    protected removeDirectoryRecursively(dirPath: string): void {
        if (!fs.existsSync(dirPath)) {
            return;
        }

        const entries = fs.readdirSync(dirPath, { withFileTypes: true });
        for (const entry of entries) {
            const fullPath = path.join(dirPath, entry.name);
            if (entry.isDirectory()) {
                // Recursively remove subdirectory
                this.removeDirectoryRecursively(fullPath);
            } else {
                // Remove file
                fs.unlinkSync(fullPath);
            }
        }
        // Remove the now-empty directory
        fs.rmdirSync(dirPath);
    }

    /**
     * Removes orphaned Angular entity form directories that no longer correspond to existing entities.
     * This handles cleanup when entities are renamed or deleted.
     * Out of scope means untouched, not deleted (#3384): `entities` is this run's scope-narrowed list,
     * so a directory whose entity sits in an excluded schema is kept. Only directories matching no
     * in-scope entity of this pass and no out-of-scope entity are removed.
     * @param entityPath The path to the Entities directory containing entity form subdirectories
     * @param entities Array of current EntityInfo objects that should have form directories
     * @param outOfScopeEntities Known entities outside this run's scope; defaults to the loaded
     *        metadata's entities in `configInfo.excludeSchemas`. When that cannot be read, nothing is removed.
     */
    protected cleanupOrphanedEntityDirectories(entityPath: string, entities: EntityInfo[], outOfScopeEntities?: EntityInfo[]): void {
        try {
            if (!fs.existsSync(entityPath)) {
                return; // Nothing to clean up if directory doesn't exist
            }
            outOfScopeEntities = outOfScopeEntities ?? this.outOfScopeEntities() ?? undefined;
            if (!outOfScopeEntities) {
                LogWarning(`   Skipped orphaned entity form cleanup in ${entityPath}: metadata is not loaded, so out-of-scope entities cannot be told apart from deleted ones`);
                return;
            }

            // Get the set of valid entity ClassNames (these should have directories)
            const validClassNames = new Set(
                entities
                    .filter(e => e.PrimaryKeys && e.PrimaryKeys.length > 0 && e.IncludeInAPI)
                    .map(e => e.ClassName)
            );
            for (const e of outOfScopeEntities) {
                validClassNames.add(e.ClassName);
            }

            // Read all subdirectories in the Entities folder
            const existingDirs = fs.readdirSync(entityPath, { withFileTypes: true })
                .filter(dirent => dirent.isDirectory())
                .map(dirent => dirent.name);

            // Delete directories that don't match any current entity ClassName
            for (const dir of existingDirs) {
                if (!validClassNames.has(dir)) {
                    const dirPath = path.join(entityPath, dir);
                    try {
                        // Recursively remove the directory and all its contents
                        this.removeDirectoryRecursively(dirPath);
                        logStatus(`   Removed orphaned entity form directory: ${dir}`);
                    } catch (err) {
                        logError(`   Failed to remove orphaned directory ${dir}: ${err}`);
                    }
                }
            }
        } catch (err) {
            logError(`Error cleaning up orphaned entity directories: ${err}`);
        }
    }

    /**
     * Loaded entities whose schema matches `configInfo.excludeSchemas` (case-insensitively,
     * honoring `%` wildcards via {@link IsSchemaExcludedByConfig} so orphan cleanup stays
     * consistent with `runCodeGen.ts` entity filtering), or null when the metadata cannot be read:
     * no provider loaded, or a provider with no entities yet. An empty list would read as
     * "nothing is out of scope" and let the caller delete their directories.
     */
    protected outOfScopeEntities(): EntityInfo[] | null {
        const excludeSchemas = (configInfo.excludeSchemas ?? []).map(s => s.trim()).filter(s => s.length > 0);
        if (excludeSchemas.length === 0) {
            return [];
        }
        try {
            const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
            const entities = md.Entities ?? [];
            if (entities.length === 0) {
                return null;
            }
            return entities.filter(e => IsSchemaExcludedByConfig(e.SchemaName ?? '', excludeSchemas));
        }
        catch {
            return null;
        }
    }

    /**
     * Main entry point for generating Angular code for a collection of entities
     * @param entities Array of EntityInfo objects to generate Angular code for
     * @param directory The output directory where generated files will be saved
     * @param modulePrefix A prefix to use for the generated module name
     * @param contextUser The user context for permission checking and personalization
     * @returns Promise<boolean> True if generation was successful, false otherwise
     */
    public async GenerateAngularCode(entities: EntityInfo[], directory: string, modulePrefix: string, contextUser: UserInfo, outputType: 'Angular' | 'AngularCoreEntities' = 'Angular'): Promise<boolean> {
        try {
          const entityPath = path.join(directory, 'Entities');

          // Clean up orphaned directories from renamed/deleted entities BEFORE generating new files
          this.cleanupOrphanedEntityDirectories(entityPath, entities);

          //const classMapEntries: string[] = [];
          const componentImports: string[] = [];
          const relatedEntityModuleImports: {library: string, modules: string[]}[] = [];
          const componentNames: {
                                    componentName: string, 
                                    relatedEntityItemsRequired: {itemClassName: string, moduleClassName: string}[] 
                                }[] = [];
          const sections: AngularFormSectionInfo[] = [];
      
          if (!fs.existsSync(entityPath))
              fs.mkdirSync(entityPath, { recursive: true }); // create the directory if it doesn't exist
      
          for (let i:number = 0; i < entities.length; ++i) {
              const entity = entities[i];
      
              if (entity.PrimaryKeys && entity.PrimaryKeys.length > 0 && entity.IncludeInAPI) {
                  const thisEntityPath = path.join(entityPath, entity.ClassName);
                  if (!fs.existsSync(thisEntityPath))
                      fs.mkdirSync(thisEntityPath, { recursive: true }); // create the directory if it doesn't exist
      
                  const { htmlCode, additionalSections, relatedEntitySections } = await this.generateSingleEntityHTMLForAngular(entity, contextUser)
                  const tsCode = this.generateSingleEntityTypeScriptForAngular(entity, additionalSections, relatedEntitySections)
      
                  fs.writeFileSync(path.join(thisEntityPath, `${entity.ClassName.toLowerCase()}.form.component.ts`), tsCode);
                  fs.writeFileSync(path.join(thisEntityPath, `${entity.ClassName.toLowerCase()}.form.component.html`), htmlCode);

                  // Sections are now inline in HTML templates, no separate files needed
                  // Just track them for module generation purposes
                  if (additionalSections.length > 0) {
                      additionalSections.forEach(section => {
                          sections.push(section);
                      });
                  }

                  const componentName: string = `${entity.ClassName}FormComponent`;
                  componentImports.push (`import { ${componentName} } from "./Entities/${entity.ClassName}/${entity.ClassName.toLowerCase()}.form.component";`);
                  const currentComponentDistinctRelatedEntityClassNames: {itemClassName: string, moduleClassName: string}[] = [];
                  relatedEntitySections.filter(s => s.GeneratedOutput?.Component?.ImportItems).forEach(s => s.GeneratedOutput!.Component!.ImportItems.forEach(i => {
                    if (!currentComponentDistinctRelatedEntityClassNames.find(ii => ii.itemClassName === i.ClassName))
                        currentComponentDistinctRelatedEntityClassNames.push({itemClassName: i.ClassName, moduleClassName: i.ModuleName});
                  }))

                  componentNames.push({
                    componentName: componentName, 
                    relatedEntityItemsRequired: currentComponentDistinctRelatedEntityClassNames,
                  });

                  // go through all related entities used by this component and add them to the relatedEntityModuleImports array, but distinct for the library and the module names within the library
                  relatedEntitySections.filter(s => s.GeneratedOutput?.Component?.ImportPath).forEach(s => {
                    let match = relatedEntityModuleImports.find(m => m.library === s.GeneratedOutput!.Component!.ImportPath)
                      if (!match) {
                        match = {library: s.GeneratedOutput!.Component!.ImportPath, modules: []};
                        relatedEntityModuleImports.push(match);
                      }
                      s.GeneratedOutput!.Component!.ImportItems.forEach(i => {
                        if (!match.modules.includes(i.ModuleName))
                            match.modules.push(i.ModuleName);
                      });
                  });

                  // now the imports are good
              }
              else {
                  logStatus(`   Entity ${entity.Name} does not have a primary key or is not included in the API, skipping code generation for this entity`);
              }
          }
      
          const maxComponentsPerModule = OutputOptionValue(outputType, 'maxComponentsPerModule', 25);
          const submoduleCount = OutputOptionValue(outputType, 'submoduleCount', 32);
      
          const moduleCode = this.generateAngularModule(componentImports, componentNames, relatedEntityModuleImports, sections, modulePrefix, maxComponentsPerModule, submoduleCount);
          fs.writeFileSync(path.join(directory, 'generated-forms.module.ts'), moduleCode);
      
          return true;
        } 
        catch (err) {
          logError(err as string);
          return false;
        }
      }

    /** @deprecated Use {@link GenerateAngularCode}. */
    public async generateAngularCode(entities: EntityInfo[], directory: string, modulePrefix: string, contextUser: UserInfo, outputType: 'Angular' | 'AngularCoreEntities' = 'Angular'): Promise<boolean> {
        return this.GenerateAngularCode(entities, directory, modulePrefix, contextUser, outputType);
    }
       
      
      /**
       * Generates the main Angular module that imports all generated components and sub-modules
       * @param componentImports Array of import statements for generated components
       * @param componentNames Array of component names with their required related entity items
       * @param relatedEntityModuleImports Array of library imports for related entity modules
       * @param sections Array of form section information
       * @param modulePrefix Prefix for the module name
       * @param maxComponentsPerModule Maximum number of components to include in each sub-module (default: 25)
       * @returns The generated TypeScript code for the Angular module
       */
      protected generateAngularModule(componentImports: string[], 
                                      componentNames: {componentName: string, relatedEntityItemsRequired: {itemClassName: string, moduleClassName: string}[]}[], 
                                      relatedEntityModuleImports: {library: string, modules: string[]}[], 
                                      sections: AngularFormSectionInfo[] | undefined, 
                                      modulePrefix: string, 
                                      maxComponentsPerModule: number = 25,
                                      submoduleCount: number = 32): string {
          // this function will generate the overall code for the module file.
          // there is one master angular module called GeneratedFormsModule, and this module will include all of the sub-modules
          // the reason we do this is because of limits in the size of the types you can create in TypeScript and if we have a very large 
          // number of generated components for large systems, we can exceed that limit. So, we break the generated components into
          // smaller modules and then import those modules into the master module, which is what this function does
      
          // first, generate the sub-modules
          const moduleCode: string = this.generateAngularModuleCode(componentNames, maxComponentsPerModule, modulePrefix, submoduleCount);

          const sortedRelatedEntityImports = [...relatedEntityModuleImports]
              .filter(remi => remi.library.trim().toLowerCase() !== '@memberjunction/ng-entity-viewer')
              .sort((a, b) => ordinalCompare(a.library, b.library));

          const relatedEntityImportLines = sortedRelatedEntityImports
              .map(remi => {
                  const sortedModules = [...remi.modules].sort(ordinalCompare);
                  return `import { ${sortedModules.join(', ')} } from "${remi.library}"`;
              })
              .join('\n');
      
          return `/**********************************************************************************
* GENERATED FILE - This file is automatically managed by the MJ CodeGen tool, 
* 
* DO NOT MODIFY THIS FILE - any changes you make will be wiped out the next time the file is
* generated
* 
**********************************************************************************/
import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';

// MemberJunction Imports
import { BaseFormsModule } from '@memberjunction/ng-base-forms';
import { EntityViewerModule } from '@memberjunction/ng-entity-viewer';
import { LinkDirectivesModule } from '@memberjunction/ng-link-directives';

// Import Generated Components
${[...componentImports].sort(ordinalCompare).join('\n')}
${relatedEntityImportLines}   
${moduleCode}
    
// Note: LoadXXXGeneratedForms() functions have been removed. Tree-shaking prevention
// is now handled by the pre-built class registration manifest system.
// See packages/CodeGenLib/CLASS_MANIFEST_GUIDE.md for details.
    `
      }
      
      /**
       * Generates sub-modules to handle large numbers of components by breaking them into stable hash buckets
       * @param componentNames Array of component names with their required related entity items
       * @param maxComponentsPerModule Maximum components per sub-module (soft limit)
       * @param modulePrefix Prefix for module naming
       * @param submoduleCount Number of hash buckets (default: 32)
       * @returns Generated TypeScript code for all sub-modules and the master module
       */
      protected generateAngularModuleCode(componentNames: {componentName: string, relatedEntityItemsRequired: {itemClassName: string, moduleClassName: string}[]}[],
                                          maxComponentsPerModule: number,
                                          modulePrefix: string,
                                          submoduleCount: number = 32): string {
          // Stable bucket assignment by component class name (FNV-1a hash % submoduleCount)
          const buckets = new Map<number, {
              componentName: string;
              relatedEntityItemsRequired: {itemClassName: string, moduleClassName: string}[];
          }[]>();

          for (const item of componentNames) {
              const bucketIndex = AssignSubModule(item.componentName, submoduleCount);
              let bucket = buckets.get(bucketIndex);
              if (!bucket) {
                   bucket = [];
                   buckets.set(bucketIndex, bucket);
              }
              bucket.push(item);
          }

          // Sort bucket indices numerically for deterministic iteration
          const activeBucketIndices = [...buckets.keys()].sort((a, b) => a - b);

          const subModules: string[] = [];
          const subModuleNames: string[] = [];

          for (const bucketIndex of activeBucketIndices) {
              const itemsInBucket = buckets.get(bucketIndex)!;

              // Soft limit warning if a bucket exceeds maxComponentsPerModule
              if (itemsInBucket.length > maxComponentsPerModule) {
                   LogWarning(
                       `Angular submodule ${this.SubModuleBaseName}${bucketIndex} has ${itemsInBucket.length} components, ` +
                       `exceeding maxComponentsPerModule (${maxComponentsPerModule}). Consider increasing submoduleCount.`
                   );
              }

              // Within a bucket, sort components deterministically with ordinalCompare
              itemsInBucket.sort((a, b) => ordinalCompare(a.componentName, b.componentName));

              // Collect distinct additional modules required for related entities in this bucket
              const additionalModulesSet = new Set<string>();
              for (const item of itemsInBucket) {
                   if (item.relatedEntityItemsRequired) {
                       for (const req of item.relatedEntityItemsRequired) {
                            if (req.moduleClassName) {
                                additionalModulesSet.add(req.moduleClassName);
                            }
                       }
                   }
              }
              // Sort additional modules deterministically with ordinalCompare
              const sortedAdditionalModules = [...additionalModulesSet].sort(ordinalCompare);

              const subModuleName = `${this.SubModuleBaseName}${bucketIndex}`;
              subModuleNames.push(subModuleName);

              const componentDeclarations = itemsInBucket.map(c => `    ${c.componentName}`).join(',\n');
              const subModuleCode = `
@NgModule({
declarations: [
${componentDeclarations}
${this.generateSubModuleEnding(bucketIndex, sortedAdditionalModules)}`;

              subModules.push(subModuleCode);
          }

          // at this point, we have a list of sub-modules that are generated into the subModules array, now we need to generate the main module that imports each of the sub-modules.
          const masterModuleCode: string = `
@NgModule({
declarations: [
],
imports: [
    ${subModuleNames.join(',\n    ')}
]
})
export class ${modulePrefix}GeneratedFormsModule { }`;

          return subModules.join('\n\n') + '\n\n' + masterModuleCode; 
      }
      
      /**
       * Base name used for generating sub-module names
       * @protected
       */
      protected subModule_BaseName: string = 'GeneratedForms_SubModule_';
      
      /**
       * Get the base name for the sub-modules. Override this method to change the base name.
       * @returns The base name for sub-modules (default: 'GeneratedForms_SubModule_')
       */
      public get SubModuleBaseName(): string { 
        return this.subModule_BaseName;
      }

      /**
       * Generates the closing section of a sub-module including imports and exports
       * @param moduleNumber The sequential number of this sub-module
       * @param additionalModulesToImport Array of additional module names to import
       * @returns TypeScript code for the sub-module ending
       */
      protected generateSubModuleEnding(moduleNumber: number, additionalModulesToImport: string[]): string {
      return `],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule${additionalModulesToImport.length > 0 ? ',\n    ' + additionalModulesToImport.join(',\n    ') : ''}
],
exports: [
]
})
export class ${this.SubModuleBaseName}${moduleNumber} { }
    `;
      }
      
      
      /**
       * Generates the TypeScript component code for a single entity
       * @param entity The entity to generate the component for
       * @param additionalSections Array of additional form sections for this entity
       * @param relatedEntitySections Array of related entity sections
       * @returns Generated TypeScript component code
       */
      protected generateSingleEntityTypeScriptForAngular(entity: EntityInfo, additionalSections: AngularFormSectionInfo[], relatedEntitySections: AngularFormSectionInfo[]): string {
        const entityObjectClass: string = entity.ClassName

        // next, build a list of distinct imports at the library level and for components within the library
        const libs: {lib: string, items: string[]}[] = relatedEntitySections.length > 0 ? relatedEntitySections.filter(s => s.GeneratedOutput && s.GeneratedOutput.Component && s.GeneratedOutput.Component.ImportPath)
                                                                                                                  .map(s => {
                                                                                                                                return {
                                                                                                                                    lib: s.GeneratedOutput!.Component!.ImportPath,
                                                                                                                                    items: []
                                                                                                                                }
                                                                                                                            }
                                                                                                                        ) : [];
        const distinctLibs: {lib: string, items: string[]}[] = [];
        libs.forEach(l => {
            if (!distinctLibs.find(ll => ll.lib === l.lib))
                distinctLibs.push(l);
        });
        // now we have a list of distinct libraries, next we go through all the ITEMS and add them to the appropriate library but make sure to keep those items distinct too
        relatedEntitySections.filter(s => s.GeneratedOutput && s.GeneratedOutput.Component && s.GeneratedOutput.Component.ImportItems)
                            .forEach(s => {
                                const lib = distinctLibs.find(l => l.lib === s.GeneratedOutput!.Component!.ImportPath);
                                if (lib) {
                                    s.GeneratedOutput!.Component!.ImportItems.forEach(i => {
                                        if (!lib.items.includes(i.ClassName))
                                            lib.items.push(i.ClassName);
                                    });
                                }
                            });

        // now our libs array is good to go, we can generate the import statements for the libraries and the items within the libraries
        const generationImports: string = distinctLibs.map(l => `import { ${l.items.join(", ")} } from "${l.lib}"`).join('\n');
        const generationInjectedCode: string = relatedEntitySections.length > 0 ?
                                                        relatedEntitySections.filter(s => s.GeneratedOutput && s.GeneratedOutput!.CodeOutput!.length > 0)
                                                                                .map(s => s.GeneratedOutput!.CodeOutput!.split("\n").map(l => `    ${l}`).join("\n")).join('\n') : '';

        // Generate unique keys for all sections FIRST, then use them everywhere
        const sectionsWithoutTop = additionalSections.filter(s => s.Type !== GeneratedFormSectionType.Top && s.Name);
        const allSections = [...sectionsWithoutTop, ...relatedEntitySections];

        // Assign unique keys to each section.
        // Related entity sections already have UniqueKey pre-set (derived from entity name);
        // field sections derive theirs from the display name here.
        const usedKeys = new Set<string>();
        allSections.forEach((s) => {
            if (s.UniqueKey) {
                // Already set (e.g. related entity tabs) — just register it
                usedKeys.add(s.UniqueKey);
                return;
            }
            let sectionKey = this.camelCase(s.Name);
            // Ensure unique keys by tracking used keys and adding suffix for duplicates
            let suffix = 1;
            while (usedKeys.has(sectionKey)) {
                sectionKey = this.camelCase(s.Name) + suffix++;
            }
            usedKeys.add(sectionKey);
            s.UniqueKey = sectionKey;
        });

        // Now update all TabCode with the correct unique keys (for field sections that got deduped)
        allSections.forEach(s => {
            if (s.TabCode && s.UniqueKey) {
                // Replace placeholder camelCase keys with actual unique keys in the HTML
                const placeholderKey = this.camelCase(s.Name);
                if (placeholderKey !== s.UniqueKey) {
                    // Only replace if they're different (i.e., there was a duplicate)
                    const keyRegex = new RegExp(placeholderKey, 'g');
                    s.TabCode = s.TabCode.replace(keyRegex, s.UniqueKey);
                }
            }
        });

        // Generate plain objects for section initialization.
        // Field panels are expanded by default so the record's data is visible on open;
        // the System Metadata panel and related-entity grids stay collapsed (the grids defer
        // their data fetch until expanded/scrolled into view — see ExplorerEntityDataGridComponent).
        const sectionInitEntries = allSections.map((s) => {
            const isExpanded = !s.IsRelatedEntity && !s.Name.toLowerCase().includes('metadata');
            return `            { sectionKey: '${s.UniqueKey}', sectionName: '${s.Name}', isExpanded: ${isExpanded} }`;
        });

        const sectionInitCode = sectionInitEntries.length > 0
            ? `\n\n    override async ngOnInit() {\n        await super.ngOnInit();\n        this.initSections([\n${sectionInitEntries.join(',\n')}\n        ]);\n    }`
            : '';

        const entityPkg = entity.SchemaName === mjCoreSchema
            ? '@memberjunction/core-entities'
            : ResolveEntityPackageName(entity.SchemaName);
        return `import { Component } from '@angular/core';
import { ${entityObjectClass}Entity } from '${entityPkg}';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
${generationImports.length > 0 ? generationImports + '\n' : ''}
@RegisterClass(BaseFormComponent, '${entity.Name}') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-${entity.ClassName.toLowerCase()}-form',
    templateUrl: './${entity.ClassName.toLowerCase()}.form.component.html'
})
export class ${entity.ClassName}FormComponent extends BaseFormComponent {
    public record!: ${entityObjectClass}Entity;${generationInjectedCode.length > 0 ? '\n' + generationInjectedCode : ''}${sectionInitCode}
}

`
      }
      
      /**
       * Checks if an entity has any fields designated for the top area section
       * @param entity The entity to check
       * @returns True if the entity has top area fields, false otherwise
       */
      protected entityHasTopArea(entity: EntityInfo): boolean {
          return entity.Fields.some(f => f.GeneratedFormSectionType === GeneratedFormSectionType.Top);
      }
      /**
       * Generates HTML for the top area section of an entity form
       * @param entity The entity to generate top area HTML for
       * @returns HTML string for the top area section, or empty string if no top area exists
       */
      protected generateTopAreaHTMLForAngular(entity: EntityInfo): string {
          if (!this.entityHasTopArea(entity)) 
              return '';
          else
              return `<mj-form-section Entity="${entity.Name}" Section="top-area" [record]="record" [EditMode]="this.EditMode"></mj-form-section>`
      } 
      
      /**
       * Adds a new section to the sections array if it doesn't already exist
       * @param entity The entity the section belongs to
       * @param sections Array of existing sections
       * @param type The type of section to add
       * @param name The name of the section
       * @param fieldSequence Optional sequence number of the field (used to track minimum sequence for sorting)
       */
      protected AddSectionIfNeeded(entity: EntityInfo, sections: AngularFormSectionInfo[], type: GeneratedFormSectionType, name: string, fieldSequence?: number) {
          const section = sections.find(s => s.Name === name && s.Type === type);
          const fName = `${this.sanitizeFilename(name)}.component`
          if (!section) {
              sections.push({
                  Type: type,
                  Name: name,
                  FileName: `${fName}.ts`,
                  ComponentCode: '',
                  ClassName: `${entity.ClassName}${this.pascalCase(name)}Component`,
                  TabCode: '',
                  Fields: [],
                  EntityClassName: entity.ClassName,
                  FileNameWithoutExtension: fName,
                  MinSequence: fieldSequence
              });
          } else if (fieldSequence != null && (section.MinSequence == null || fieldSequence < section.MinSequence)) {
              // Update the minimum sequence if this field has a lower sequence
              section.MinSequence = fieldSequence;
          }
      }
      /**
       * Generates additional form sections based on entity field metadata
       * @param entity The entity to generate sections for
       * @param startIndex Starting index for tab ordering
       * @param categoryIcons Optional map of category names to Font Awesome icon classes
       * @returns Array of generated form sections
       */
      protected generateAngularAdditionalSections(entity: EntityInfo, startIndex: number, fieldCategories?: Record<string, FieldCategoryInfo> | null): AngularFormSectionInfo[] {
          const sections: AngularFormSectionInfo[] = [];
          let index = startIndex;
          const sortedFields = SortBySequenceAndCreatedAt(entity.Fields);
          for (const field of sortedFields) {
              // A section exists because a RENDERED field lands in it. Use the same predicate the
              // HTML walk uses, so a section whose only members are skipped (a binary column, an
              // FK's virtual name field) is never created — the HTML and the component's section
              // list both come from this array, so an empty panel here would also be a dangling key.
              if (this.isFieldRenderedInForm(entity, field)) {
                  if (field.GeneratedFormSectionType === GeneratedFormSectionType.Category && field.Category && field.Category !== '')
                      this.AddSectionIfNeeded(entity, sections, GeneratedFormSectionType.Category, field.Category, field.Sequence);
                  else if (field.GeneratedFormSectionType === GeneratedFormSectionType.Details)
                      this.AddSectionIfNeeded(entity, sections, GeneratedFormSectionType.Details, "Details", field.Sequence);
                  else if (field.GeneratedFormSectionType === GeneratedFormSectionType.Top)
                      this.AddSectionIfNeeded(entity, sections, GeneratedFormSectionType.Top, "Top", field.Sequence);
              }
          }
          // Section ORDER is unchanged by the rule above: a skipped field still contributes its
          // sequence to a section that exists (it always did), so an FK's virtual name field or a
          // binary column that happens to be first in its section keeps that section where it was.
          for (const field of sortedFields) {
              if (!field.IncludeInGeneratedForm || this.isFieldRenderedInForm(entity, field)) continue;
              const type = field.GeneratedFormSectionType;
              const name = type === GeneratedFormSectionType.Category ? field.Category : type === GeneratedFormSectionType.Details ? 'Details' : type === GeneratedFormSectionType.Top ? 'Top' : null;
              if (!name) continue;
              const section = sections.find(s => s.Name === name && s.Type === type);
              if (section && field.Sequence != null && (section.MinSequence == null || field.Sequence < section.MinSequence)) {
                  section.MinSequence = field.Sequence;
              }
          }

          // Sort sections: Top first, then own categories, then inherited categories
          // (nearest parent first), then System Metadata last
          sections.sort((a, b) => {
              // Top sections always first
              if (a.Type === GeneratedFormSectionType.Top) return -1;
              if (b.Type === GeneratedFormSectionType.Top) return 1;

              // System sections always last (after related entities)
              const aIsSystem = a.Name.toLowerCase() === 'system' || a.Name.toLowerCase() === 'system metadata';
              const bIsSystem = b.Name.toLowerCase() === 'system' || b.Name.toLowerCase() === 'system metadata';
              if (aIsSystem && !bIsSystem) return 1;
              if (!aIsSystem && bIsSystem) return -1;

              // Inherited sections come after own sections (but before System)
              const aIsInherited = fieldCategories?.[a.Name]?.inheritedFromEntityName != null;
              const bIsInherited = fieldCategories?.[b.Name]?.inheritedFromEntityName != null;
              if (aIsInherited && !bIsInherited) return 1;
              if (!aIsInherited && bIsInherited) return -1;

              // Otherwise sort by sequence, tiebreak by Name
              const aSeq = a.MinSequence ?? Number.MAX_SAFE_INTEGER;
              const bSeq = b.MinSequence ?? Number.MAX_SAFE_INTEGER;
              return (aSeq - bSeq) || ordinalCompare(a.Name, b.Name);
          });

          // now we have a distinct list of section names set, generate HTML for each section
          let sectionIndex = 0;
          for (const section of sections) {
              let sectionName: string = ''
              if (section.Type === GeneratedFormSectionType.Top) {
                  section.TabCode = this.generateTopAreaHTMLForAngular(entity);
                  sectionName = 'top-area'
              }
              else {
                  if (section.Type === GeneratedFormSectionType.Category)
                      sectionName = this.stripWhiteSpace(section.Name.toLowerCase());
                  else if (section.Type === GeneratedFormSectionType.Details)
                      sectionName = 'details';

                  // Generate collapsible panel HTML inline instead of using separate components
                  const formHTML = this.generateSectionHTMLForAngular(entity, section);
                  // Use category-specific icon from metadata if available, otherwise fall back to keyword matching
                  const categoryInfo = fieldCategories ? fieldCategories[section.Name] : undefined;
                  const icon = this.normalizeIconClass(categoryInfo?.icon) || this.getIconForCategory(section.Name);
                  // NOTE: We'll set the UniqueKey later in generateSingleEntityTypeScriptForAngular()
                  // For now, just use a placeholder that will be replaced
                  const sectionKey = this.camelCase(section.Name);

                  // Build field names string for search functionality (includes both CodeName and DisplayName)
                  const fieldSearchTerms = section.Fields ? section.Fields.map(f => {
                      const terms = [f.CodeName.toLowerCase()];
                      if (f.DisplayName && f.DisplayName.toLowerCase() !== f.CodeName.toLowerCase()) {
                          terms.push(f.DisplayName.toLowerCase());
                      }
                      return terms.join(' ');
                  }).join(' ') : '';

                  // No additional indentation needed - formHTML is already properly indented
                  const indentedFormHTML = formHTML;

                  // Build inherited variant attributes if this category comes from a parent entity
                  const inheritedAttrs = categoryInfo?.inheritedFromEntityName
                      ? `\n        Variant="inherited"\n        InheritedFromEntity="${categoryInfo.inheritedFromEntityName}"`
                      : '';

                  section.TabCode = `${sectionIndex > 0 ? '\n' : ''}    <!-- ${section.Name} Section -->
    <mj-collapsible-panel
        SectionKey="${sectionKey}"
        SectionName="${section.Name}"
        Icon="${icon}"${inheritedAttrs}
        [Form]="this"
        [FormContext]="formContext">
${indentedFormHTML}
    </mj-collapsible-panel>`

                  sectionIndex++;
              }

              if (section.Type !== GeneratedFormSectionType.Top)
                  index++; // don't increment the tab index for TOP AREA, becuse it won't be rendered as a tab
          }

          return sections;
      }
      
      /**
       * Generates HTML for a specific form section
       * @param entity The entity containing the fields
       * @param section The section to generate HTML for
       * @returns HTML string for the form section
       */
      protected generateSectionHTMLForAngular(entity: EntityInfo, section: AngularFormSectionInfo): string {
          let html: string = ''
      
          // figure out which fields will be in this section first
          section.Fields = [];
          const sortedFields = SortBySequenceAndCreatedAt(entity.Fields);
          for (const field of sortedFields) {
              if (this.isFieldRenderedInForm(entity, field)) {
                  let bMatch: boolean = false;
                  if (field.GeneratedFormSectionType === GeneratedFormSectionType.Top && section.Type === GeneratedFormSectionType.Top) {
                      // match, include the field in the output
                      bMatch = true;
                  }
                  else if (field.GeneratedFormSectionType === GeneratedFormSectionType.Category && field.Category && section.Name && field.Category.trim().toLowerCase() === section.Name.trim().toLowerCase()) {
                      // match, include the field in the output
                      bMatch = true;
                  }
                  else if (field.GeneratedFormSectionType === GeneratedFormSectionType.Details && section.Type === GeneratedFormSectionType.Details) {
                      // match, include the field in the output
                      bMatch = true;
                  }
                  if (bMatch) {
                      section.Fields.push(field) // add the field to the section fields array
                  }
              }
          }

          // now iterate through the selected fields for the section
          for (const field of section.Fields) {
            let editControl = 'textbox'; // default to textbox
            if (!field.ReadOnly) {
                // first, check to see if we have a ValueListType != None, if so, generate a dropdown. 
                // If value list type is ListOrUserEntry, then generate a combobox, if ValueListType = List, then generate a dropdown
                if (field.ValueListTypeEnum !== EntityFieldValueListType.None) {
                    // build the possible values list
                    if (field.ValueListTypeEnum === EntityFieldValueListType.ListOrUserEntry) {
                        // autocomplete (allows user-entered values)
                        editControl = `autocomplete`
                    }
                    else if (field.ValueListTypeEnum === EntityFieldValueListType.List) {
                        // select (fixed list)
                        editControl = `select`
                    }
                }
                else {
                    // no value list, generate a text box, checkbox, or date picker
                    if (field.TSType === EntityFieldTSType.Boolean)
                        editControl = `checkbox`
                    else if (field.TSType === EntityFieldTSType.Date)
                        editControl = `datepicker`  
                    else if (field.TSType === EntityFieldTSType.Number)
                        editControl = `number`
                    else if (field.TSType === EntityFieldTSType.String) {
                        if (field.Length < 0 || field.MaxLength > 1000) // length < 0 means nvarchar(max) or similar, so use textarea; nvarchar(1000) and below get single-line textbox
                            editControl = `textarea`
                        else
                            editControl = `textbox`
                    }
                }
            }
            if (field.ExtendedType === 'Code') {
              editControl = 'code';
            }

            let linkType = null;
            if (field.RelatedEntity && field.RelatedEntity.length > 0) {
                linkType = 'Record'
            }
            else if (field.ExtendedType && field.ExtendedType.length > 0) {
                switch (field.ExtendedType.trim().toLowerCase()) {
                    case 'url':
                        linkType = 'URL'
                        break;
                    case 'email':
                        linkType = 'Email'
                        break;
                }
            }
            // next, generate HTML for the field. The space after the tag name is kept so the
            // regenerated forms stay byte-identical apart from their labels.
            html += `        <mj-form-field${' '}
            [Record]="record"
            [ShowLabel]="${ this.shouldShowFieldLabel(section, field) ? 'true' : 'false'}"
            FieldName="${field.CodeName}"
            Type="${editControl}"
            [EditMode]="EditMode"
            [FormContext]="formContext"${linkType ? `\n            LinkType="${linkType}"` : ''}
        ></mj-form-field>
`
          }
      
          return html;
      }

      /**
       * Whether a generated form field shows its label. Every field is labelled, except the only
       * field of a section whose title already names it (the section title equals the field's
       * display name, ignoring case and surrounding whitespace); there the label would repeat
       * the section header right above it.
       */
      protected shouldShowFieldLabel(section: AngularFormSectionInfo, field: EntityFieldInfo): boolean {
          if ((section.Fields?.length ?? 0) !== 1) return true;
          const sectionTitle = (section.Name ?? '').trim().toLowerCase();
          const fieldTitle = (field.DisplayNameOrName ?? '').trim().toLowerCase();
          return sectionTitle.length === 0 || sectionTitle !== fieldTitle;
      }

      /**
       * Whether a field is rendered on the generated form at all. This is the single rule behind
       * both section derivation ({@link generateAngularAdditionalSections}) and field placement
       * ({@link generateSectionHTMLForAngular}): a section is created only for fields that pass,
       * so no section is ever emitted empty.
       *
       * Excluded:
       *  - fields not flagged `IncludeInGeneratedForm`, and the `ID` column;
       *  - virtual fields that are the name-field-map of an FK on the same entity — the FK field
       *    shows the name at runtime via `RelatedEntityNameFieldMap`, so this would be redundant;
       *  - binary fields (varbinary / bytea / binary / image). Their value is base64-encoded data —
       *    an embedding, a file — that a form can neither display nor edit meaningfully, and
       *    rendering it would put kilobytes of base64 in a textarea.
       */
      protected isFieldRenderedInForm(entity: EntityInfo, field: EntityFieldInfo): boolean {
          if (!field.IncludeInGeneratedForm) return false;
          if (field.Status === 'Deprecated' || field.Status === 'Disabled') return false;
          if (field.Name.toLowerCase() === 'id') return false;
          if (field.IsVirtual && this.isVirtualNameFieldForFK(entity, field)) return false;
          if (field.IsBinaryFieldType) return false;
          return true;
      }

      /**
       * Checks whether a virtual field is the name-field-map target of an FK field on the same entity.
       * For example, if entity has `ParentID` (FK) with `RelatedEntityNameFieldMap = 'Parent'`,
       * then the virtual `Parent` field is redundant on the form since the FK field will display
       * the name at runtime.
       */
      protected isVirtualNameFieldForFK(entity: EntityInfo, virtualField: EntityFieldInfo): boolean {
          const vNameLower = virtualField.Name.toLowerCase();
          return entity.Fields.some(f => {
              if (f === virtualField || !f.RelatedEntity) return false;

              // 1. Exact match via RelatedEntityNameFieldMap
              if (f.RelatedEntityNameFieldMap === virtualField.Name) return true;

              // 2. Case-insensitive convention: virtual "Foo" matches FK "FooID"
              const fkLower = f.Name.toLowerCase();
              if (fkLower === vNameLower + 'id') return true;

              return false;
          });
      }

      /**
       * Generates the tab name for a related entity tab. Appends the field's display name to the tab name
       * if there are multiple tabs for the same related entity to differentiate them.
       * @param relatedEntity The relationship information for the related entity
       * @param sortedRelatedEntities All related entities sorted by sequence
       * @returns The generated tab name
       */
      protected generateRelatedEntityTabName(relatedEntity: EntityRelationshipInfo, sortedRelatedEntities: EntityRelationshipInfo[]): string {  
        if (relatedEntity.DisplayName && relatedEntity.DisplayName.length > 0) {
            // the metadata has a display name for the related entity, so use that without any changes
            return relatedEntity.DisplayName;
        }
        else {
            // Use the entity's DisplayName (human-friendly) when available, falling back to the technical Name
            const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
            const re = md.EntityByID(relatedEntity.RelatedEntityID);
            let tabName = re ? re.DisplayNameOrName : relatedEntity.RelatedEntity;

            // check to see if we have > 1 related entities for this entity for the current RelatedEntityID
            const relationships = sortedRelatedEntities.filter(re => UUIDsEqual(re.RelatedEntityID, relatedEntity.RelatedEntityID));
            if (relationships.length > 1) {
                // we have more than one related entity for this entity, so we need to append the field name to the tab name
                let fkeyField = relatedEntity.RelatedEntityJoinField;
                if (fkeyField) {
                    // if the fkeyField has wrapping [] then remove them
                    fkeyField = fkeyField.trim().replace('[', '').replace(']', '');

                    // let's get the actual entityInfo for the related entity so we can get the field and see if it has a display name
                    const f = re?.Fields.find(f => f.Name.trim().toLowerCase() === fkeyField.trim().toLowerCase());
                    if (f)
                        tabName += ` (${f.DisplayNameOrName})`
                }
            }
            return tabName;
        }
      }
      
      /**
       * Generates tabs for all related entities that should be displayed in the form
       * @param entity The parent entity
       * @param startIndex Starting index for tab ordering
       * @param contextUser User context for permission checking
       * @returns Promise resolving to array of related entity tab sections
       */
      protected async generateRelatedEntityTabs(entity: EntityInfo, startIndex: number, contextUser: UserInfo): Promise<AngularFormSectionInfo[]> {
        const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
        const tabs: AngularFormSectionInfo[] = [];
        // IS-A child entity IDs — these are shown in the toolbar breadcrumb and
        // can only have 0 or 1 records (disjoint subtypes), so a grid panel is redundant
        const isaChildIDs = new Set(entity.ChildEntities.map(c => c.ID));

        // Sort related entities deterministically using the shared sort with cascading tiebreakers
        const sortedRelatedEntities = SortRelatedEntities(
            entity.RelatedEntities.filter(re => {
                if (!re.DisplayInForm || isaChildIDs.has(re.RelatedEntityID)) {
                    return false;
                }
                const targetEntity = md.EntityByID(re.RelatedEntityID);
                if (targetEntity && IsSchemaExcludedFromGeneratedForms(targetEntity.SchemaName)) {
                    return false;
                }
                return true;
            })
        );
        let index = startIndex;
        for (const relatedEntity of sortedRelatedEntities) {
            const tabName: string = this.generateRelatedEntityTabName(relatedEntity, sortedRelatedEntities)
            
            let icon: string = '';
            let iconClass: string = '';

            // First, check for custom icon
            if (relatedEntity.DisplayIconType === 'Custom' && relatedEntity.DisplayIcon && relatedEntity.DisplayIcon.length > 0) {
                iconClass = this.normalizeIconClass(relatedEntity.DisplayIcon) || 'fa-solid fa-table';
                icon = `<span class="${iconClass} tab-header-icon"></span>`;
            }
            // If no custom icon, try to use the related entity's icon
            else {
                const re: EntityInfo | undefined = md.EntityByID(relatedEntity.RelatedEntityID)
                if (re && re.Icon && re.Icon.length > 0) {
                    iconClass = this.normalizeIconClass(re.Icon) || 'fa-solid fa-table';
                    icon = `<span class="${iconClass} tab-header-icon"></span>`;
                }
                else {
                    // Fall back to default table icon
                    iconClass = 'fa-solid fa-table';
                }
            }

            // Build section key from the stable entity name (not the display name which can change).
            // When multiple relationships point to the same entity, append the join field for uniqueness.
            const sameEntityRelationships = sortedRelatedEntities.filter(re => UUIDsEqual(re.RelatedEntityID, relatedEntity.RelatedEntityID));
            const sectionKey = sameEntityRelationships.length > 1
                ? this.camelCase(relatedEntity.RelatedEntity + ' ' + relatedEntity.RelatedEntityJoinField)
                : this.camelCase(relatedEntity.RelatedEntity);

            let generateResults: GenerationResult;
            try {
                const component = await RelatedEntityDisplayComponentGeneratorBase.GetComponent(relatedEntity, contextUser);
                generateResults = await component.Generate({
                    Entity: entity,
                    RelationshipInfo: relatedEntity,
                    TabName: tabName,
                    SectionKey: sectionKey  // Pass section key for IsSectionExpanded() calls
                });
            }
            catch (genErr) {
                logStatus(`   WARNING: Skipping related entity tab "${tabName}" for entity "${entity.Name}" — component generation failed: ${genErr instanceof Error ? genErr.message : genErr}`);
                continue; // Skip this tab, keep generating the rest
            }
            // Add proper indentation for collapsible panel body (12 spaces for div content)
            const componentCodeWithIndent = generateResults.TemplateOutput.split('\n').map(l => `            ${l}`).join('\n')

            // For related entities, use the related entity name as searchable term
            const relatedEntitySearchTerms = relatedEntity.RelatedEntity.toLowerCase();

            const tabCode = `${index > 0 ? '\n' : ''}    <!-- ${tabName} Section -->
    <mj-collapsible-panel
        SectionKey="${sectionKey}"
        SectionName="${tabName}"
        Icon="${iconClass}"
        Variant="related-entity"
        [Form]="this"
        [FormContext]="formContext"
        [BadgeCount]="GetSectionRowCount('${sectionKey}')"
        [DefaultExpanded]="false">
        @if (record.IsSaved) {
        <div>
${componentCodeWithIndent}
        </div>
        }
    </mj-collapsible-panel>`

            tabs.push({
                Type: GeneratedFormSectionType.Category,
                IsRelatedEntity: true,
                RelatedEntityDisplayLocation: relatedEntity.DisplayLocation,
                Name: tabName,
                TabCode: tabCode,
                GeneratedOutput: generateResults,
                EntityClassName: entity.ClassName,
                UniqueKey: sectionKey, // Pre-set from entity name so dedup logic doesn't re-derive from display name
            })
            index++;
        }

        return tabs;
      }

      /**
       * Generates organic key tab sections for an entity form. Organic keys enable
       * cross-entity relationships based on shared business data (email, phone, etc.).
       * Each organic key related entity gets its own collapsible panel with an EntityDataGrid.
       * @param entity The entity to generate organic key tabs for
       * @param startIndex Starting index for tab ordering
       * @returns Array of organic key tab sections
       */
      protected generateOrganicKeyTabs(entity: EntityInfo, startIndex: number): AngularFormSectionInfo[] {
        const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
        const tabs: AngularFormSectionInfo[] = [];
        const organicKeys = entity.OrganicKeys;

        if (!organicKeys || organicKeys.length === 0) {
            return tabs;
        }

        let index = startIndex;
        for (const organicKey of organicKeys) {
            for (const relatedEntity of organicKey.RelatedEntities) {
                const re: EntityInfo | undefined = md.EntityByID(relatedEntity.RelatedEntityID);
                if (re && IsSchemaExcludedFromGeneratedForms(re.SchemaName)) {
                    continue;
                }
                const tabName = relatedEntity.DisplayName || relatedEntity.RelatedEntity;

                // Determine icon from the related entity
                let iconClass = 'fa-solid fa-link';
                if (re && re.Icon && re.Icon.length > 0) {
                    iconClass = this.normalizeIconClass(re.Icon) || 'fa-solid fa-link';
                }

                // Build a unique section key
                const sectionKey = this.camelCase('organic ' + organicKey.Name + ' ' + relatedEntity.RelatedEntity);

                // Generate the EntityDataGrid template for this organic key match
                const allowLoadCheck = `IsSectionExpanded('${sectionKey}')`;
                const afterDataLoadEvent = `(AfterDataLoad)="SetSectionRowCount('${sectionKey}', $event.totalRowCount)"`;

                // Use BuildOrganicKeyViewParamsByNames instead of BuildRelationshipViewParamsByEntityName
                const template = `<mj-explorer-entity-data-grid
    [Params]="BuildOrganicKeyViewParamsByNames('${organicKey.Name.replace(/'/g, "\\'")}','${relatedEntity.RelatedEntity.replace(/'/g, "\\'")}')"
    [AllowLoad]="${allowLoadCheck}"
    [ShowToolbar]="true"
    (Navigate)="OnFormNavigate($event)"
    ${afterDataLoadEvent}
    >
</mj-explorer-entity-data-grid>`;

                const componentCodeWithIndent = template.split('\n').map(l => `            ${l}`).join('\n');
                const relatedEntitySearchTerms = (relatedEntity.RelatedEntity + ' ' + organicKey.Name).toLowerCase();

                const tabCode = `${index > 0 ? '\n' : ''}    <!-- Organic Key: ${organicKey.Name} → ${tabName} Section -->
    <mj-collapsible-panel
        SectionKey="${sectionKey}"
        SectionName="${tabName}"
        Icon="${iconClass}"
        Variant="related-entity"
        [Form]="this"
        [FormContext]="formContext"
        [BadgeCount]="GetSectionRowCount('${sectionKey}')"
        [DefaultExpanded]="false">
        @if (record.IsSaved) {
        <div>
${componentCodeWithIndent}
        </div>
        }
    </mj-collapsible-panel>`;

                tabs.push({
                    Type: GeneratedFormSectionType.Category,
                    IsRelatedEntity: true,
                    RelatedEntityDisplayLocation: relatedEntity.DisplayLocation,
                    Name: tabName,
                    TabCode: tabCode,
                    EntityClassName: entity.ClassName,
                    UniqueKey: sectionKey,
                });
                index++;
            }
        }

        return tabs;
      }

      /**
       * Removes all whitespace from a string
       * @param s The string to process
       * @returns String with all whitespace removed
       */
      protected stripWhiteSpace(s: string): string {
          return s.replace(/\s/g, '');
      }

      /**
       * Converts a string to camelCase and sanitizes it for use as a JavaScript identifier
       * @param str The string to convert
       * @returns String in camelCase format, safe for use as object key or variable name
       */
      protected camelCase(str: string): string {
          // First, replace non-alphanumeric characters (except spaces) with spaces
          let sanitized = str.replace(/[^a-zA-Z0-9\s]/g, ' ');

          // Convert to camelCase
          let result = sanitized
              .replace(/\s(.)/g, (match, char) => char.toUpperCase())
              .replace(/\s/g, '')
              .replace(/^(.)/, (match, char) => char.toLowerCase());

          // If starts with a digit, prefix with underscore
          if (/^\d/.test(result)) {
              result = '_' + result;
          }

          // If result is empty (all special chars), use a default
          if (result.length === 0) {
              result = 'section';
          }

          return result;
      }

      /**
       * Converts a string to PascalCase and sanitizes it for use as a class name
       * @param str The string to convert
       * @returns String in PascalCase format, safe for use as a class name
       */
      protected pascalCase(str: string): string {
          // First, replace non-alphanumeric characters (except spaces) with spaces
          let sanitized = str.replace(/[^a-zA-Z0-9\s]/g, ' ');

          // Convert to PascalCase (capitalize first letter of each word)
          let result = sanitized
              .replace(/\s(.)/g, (match, char) => char.toUpperCase())
              .replace(/\s/g, '')
              .replace(/^(.)/, (match, char) => char.toUpperCase());

          // If starts with a digit, prefix with underscore
          if (/^\d/.test(result)) {
              result = '_' + result;
          }

          // If result is empty (all special chars), use a default
          if (result.length === 0) {
              result = 'Section';
          }

          return result;
      }

      /**
       * Sanitizes a string to create a valid filename in lowercase format.
       * Removes all non-alphanumeric characters (except spaces) and converts to lowercase.
       * Used for creating component filenames that are safe across all file systems.
       *
       * Example: "Timeline & Budget" → "timelinebudget"
       *
       * @param str The string to sanitize
       * @returns A sanitized lowercase filename string
       */
      protected sanitizeFilename(str: string): string {
          // Remove all non-alphanumeric characters (except spaces)
          let sanitized = str.replace(/[^a-zA-Z0-9\s]/g, '');

          // Convert to lowercase and remove all spaces
          let result = sanitized.toLowerCase().replace(/\s/g, '');

          // If result is empty (all special chars), use a default
          if (result.length === 0) {
              result = 'section';
          }

          return result;
      }

      /**
       * Normalizes any Font Awesome icon class string (legacy `fa fa-*`, FA Pro `fa-light`/`fa-duotone`/`fa-thin`,
       * or renamed FA5 glyphs) to Font Awesome 6 Free Solid (`fa-solid fa-*`).
       */
      protected normalizeIconClass(icon: string | null | undefined): string {
          const trimmed = (icon ?? '').trim();
          if (!trimmed) {
              return '';
          }
          const iconRenameMap: Record<string, string> = {
              'fa-map-marker-alt': 'fa-location-dot',
              'fa-cog': 'fa-gear',
              'fa-sliders-h': 'fa-sliders',
              'fa-info-circle': 'fa-circle-info',
              'fa-calendar': 'fa-calendar-days',
          };
          const replacedPrefixes = new Set(['fa', 'fa-light', 'fa-duotone', 'fa-thin', 'fa-regular', 'fa-brands', 'fas', 'far', 'fal', 'fad', 'fat', 'fab']);
          const tokens = trimmed.split(/\s+/).filter(Boolean);
          const glyphTokens: string[] = [];
          for (const token of tokens) {
              if (token === 'fa-solid' || replacedPrefixes.has(token)) {
                  continue;
              }
              glyphTokens.push(iconRenameMap[token] ?? token);
          }
          if (glyphTokens.length === 0) {
              return 'fa-solid fa-circle-info';
          }
          return `fa-solid ${glyphTokens.join(' ')}`;
      }

      /**
       * Maps category names to Font Awesome 6 Free Solid icon classes (`fa-solid fa-*`).
       * @param category The category name to map
       * @returns Font Awesome 6 Free Solid icon class string
       */
      protected getIconForCategory(category: string): string {
          const lowerCategory = category.toLowerCase();

          // Address/Location categories
          if (lowerCategory.includes('address') || lowerCategory.includes('location')) {
              return 'fa-solid fa-location-dot';
          }
          // Contact Information
          if (lowerCategory.includes('contact')) {
              return 'fa-solid fa-address-card';
          }
          // Financial/Pricing categories
          if (lowerCategory.includes('pric') || lowerCategory.includes('cost') ||
              lowerCategory.includes('payment') || lowerCategory.includes('financial') ||
              lowerCategory.includes('billing')) {
              return 'fa-solid fa-dollar-sign';
          }
          // Date/Time categories
          if (lowerCategory.includes('date') || lowerCategory.includes('time') ||
              lowerCategory.includes('schedule')) {
              return 'fa-solid fa-calendar-days';
          }
          // Status/State categories
          if (lowerCategory.includes('status') || lowerCategory.includes('state')) {
              return 'fa-solid fa-flag';
          }
          // Metadata/Technical categories
          if (lowerCategory.includes('metadata') || lowerCategory.includes('technical') ||
              lowerCategory.includes('system')) {
              return 'fa-solid fa-gear';
          }
          // Description/Details categories
          if (lowerCategory.includes('description') || lowerCategory.includes('detail')) {
              return 'fa-solid fa-align-left';
          }
          // Settings/Configuration categories
          if (lowerCategory.includes('setting') || lowerCategory.includes('config') ||
              lowerCategory.includes('preference')) {
              return 'fa-solid fa-sliders';
          }
          // Shipping/Delivery categories
          if (lowerCategory.includes('ship') || lowerCategory.includes('delivery')) {
              return 'fa-solid fa-truck';
          }
          // User/Person categories
          if (lowerCategory.includes('user') || lowerCategory.includes('person') ||
              lowerCategory.includes('customer') || lowerCategory.includes('employee')) {
              return 'fa-solid fa-user';
          }
          // Default icon for uncategorized sections
          return 'fa-solid fa-circle-info';
      }

      /**
       * Generates the complete HTML template for a single entity form
       * @param entity The entity to generate HTML for
       * @param contextUser User context for permission checking
       * @returns Promise resolving to an object containing the HTML code and section information
       */
      protected async generateSingleEntityHTMLForAngular(entity: EntityInfo, contextUser: UserInfo): Promise<{htmlCode: string,
                                                                                                              additionalSections: AngularFormSectionInfo[],
                                                                                                              relatedEntitySections: AngularFormSectionInfo[]}> {
          // Load category metadata (icons + inheritance info) from the typed FieldCategories property
          const fieldCategories = entity.FieldCategories;

          const topArea = this.generateTopAreaHTMLForAngular(entity);
          const additionalSections = this.generateAngularAdditionalSections(entity, 0, fieldCategories);
          // calc ending index for additional sections so we can pass taht into the related entity tabs because they need to start incrementally up from there...
          const endingIndex = additionalSections && additionalSections.length ? (topArea && topArea.length > 0 ? additionalSections.length - 1 : additionalSections.length) : 0;
          const relatedEntitySections = await this.generateRelatedEntityTabs(entity, endingIndex, contextUser);
          // Generate organic key tabs (cross-entity matching by shared business data)
          const organicKeySections = this.generateOrganicKeyTabs(entity, endingIndex + relatedEntitySections.length);
          relatedEntitySections.push(...organicKeySections);
          const htmlCode = topArea.length > 0 ? this.generateSingleEntityHTMLWithSplitterForAngular(topArea, additionalSections, relatedEntitySections) :
                                                this.generateSingleEntityHTMLWithOUTSplitterForAngular(topArea, additionalSections, relatedEntitySections);
          return {htmlCode, additionalSections, relatedEntitySections};
      }
      
      
      /**
       * Generates HTML with a vertical splitter layout for entities with a top area
       * @param topArea HTML for the top area section
       * @param additionalSections Array of additional form sections
       * @param relatedEntitySections Array of related entity sections
       * @returns Generated HTML with splitter layout
       */
      protected generateSingleEntityHTMLWithSplitterForAngular(topArea: string, additionalSections: AngularFormSectionInfo[], relatedEntitySections: AngularFormSectionInfo[]): string {
          const htmlCode: string =  `<mj-record-form-container [Record]="record" [FormComponent]="this"
    (Navigate)="OnFormNavigate($event)"
    (DeleteRequested)="OnDeleteRequested()"
    (FavoriteToggled)="OnFavoriteToggled()"
    (HistoryRequested)="OnHistoryRequested()"
    (ListManagementRequested)="OnListManagementRequested()">
    <!-- TODO: Evaluate restoring resizable splitter between top/bottom areas.
         Previously a fixed 300px top pane, then as-split (percentage-based).
         as-split caused empty space on forms with few top-area fields (40% of nothing = blank).
         Using plain divs for now until a better sizing strategy is determined.
         See: angular-split (as-split) or CSS resize for future options. -->
    <div class="form-top-area">
${this.innerTopAreaHTML(topArea)}
    </div>
    <div class="form-bottom-area">
${this.innerCollapsiblePanelsHTML(additionalSections, relatedEntitySections)}
    </div>
</mj-record-form-container>
        `
          return htmlCode;
      }
      
      /**
       * Generates the inner HTML for the top area section
       * @param topArea The top area content
       * @returns HTML string for the top area container, or empty string if no content
       */
      protected innerTopAreaHTML(topArea: string): string {
        if (topArea.trim().length === 0)
            return '';
        else
      return `                <div #topArea class="record-form-group">
                    ${topArea}
                </div>`
      }
      /**
       * Generates the HTML for collapsible panels containing all form sections
       * @param additionalSections Array of field-based form sections
       * @param relatedEntitySections Array of related entity sections
       * @returns HTML string for all collapsible panels
       */
      protected innerCollapsiblePanelsHTML(additionalSections: AngularFormSectionInfo[], relatedEntitySections: AngularFormSectionInfo[]): string {
        // Filter out Top sections as they're handled separately
        const sectionsToRender = additionalSections.filter(s => s.Type !== GeneratedFormSectionType.Top);

        // All panels are siblings in a single flex container. Template order determines
        // the default visual order; user-persisted sectionOrder overrides via CSS order.
        // Natural order: before-panels → field-panels → after-panels
        const beforePanels = relatedEntitySections.filter(s => s.RelatedEntityDisplayLocation === 'Before Field Tabs');
        const afterPanels = relatedEntitySections.filter(s => s.RelatedEntityDisplayLocation === 'After Field Tabs');

        // Slot markers — dynamic injection points for BaseFormPanel registrations.
        // See @memberjunction/ng-base-forms PANELS.md for the authoring guide.
        // Every generated form gets these three slots so registered panels can target a
        // position WITHOUT requiring CodeGen to know about the panel ahead of time. Empty
        // slots have zero rendering cost (anchor only). `after-everything` is not emitted
        // here — the container always terminates the fallback chain with it — and
        // `top-area` is not emitted at all, so a panel registered there falls through to
        // the bottom of the form.
        const slot = (slotKey: string): string =>
            `    <mj-form-panel-slot Entity="{{record.EntityInfo.Name}}" Slot="${slotKey}" [Record]="record" [FormComponent]="this" [FormContext]="formContext"></mj-form-panel-slot>`;

        const parts: string[] = [];

        // before-fields slot: rare placement, useful for status banners / warnings
        // above the field stack (e.g., "this record has pending changes").
        parts.push(slot('before-fields'));

        if (beforePanels.length > 0) {
            parts.push(beforePanels.map(s => s.TabCode).join('\n'));
        }

        if (sectionsToRender.length > 0) {
            if (parts.length > 0) parts.push('');
            parts.push('    <!-- ========================================');
            parts.push('         FIELD PANELS');
            parts.push('         ======================================== -->');
            parts.push(sectionsToRender.map(s => s.TabCode).join('\n'));
        }

        // after-fields slot: THE most common slot. Add typed-config / settings
        // panels that belong with the entity's data but aren't simple fields.
        parts.push('');
        parts.push(slot('after-fields'));

        if (afterPanels.length > 0) {
            if (parts.length > 0) parts.push('');
            parts.push('    <!-- ========================================');
            parts.push('         RELATED ENTITY PANELS');
            parts.push('         ======================================== -->');
            parts.push(afterPanels.map(s => s.TabCode).join('\n'));
        }

        // after-related slot: bottom-of-form addenda (audit, governance, anything
        // that's secondary to both the fields and the related-entity grids).
        parts.push('');
        parts.push(slot('after-related'));

        return parts.join('\n');
      }

      /**
       * Generates HTML without a splitter layout for entities without a top area
       * @param topArea HTML for the top area section (expected to be empty)
       * @param additionalSections Array of additional form sections
       * @param relatedEntitySections Array of related entity sections
       * @returns Generated HTML without splitter layout
       */
      protected generateSingleEntityHTMLWithOUTSplitterForAngular(topArea: string, additionalSections: AngularFormSectionInfo[], relatedEntitySections: AngularFormSectionInfo[]): string {
          const htmlCode: string =  `<mj-record-form-container [Record]="record" [FormComponent]="this"
    (Navigate)="OnFormNavigate($event)"
    (DeleteRequested)="OnDeleteRequested()"
    (FavoriteToggled)="OnFavoriteToggled()"
    (HistoryRequested)="OnHistoryRequested()"
    (ListManagementRequested)="OnListManagementRequested()">
${this.innerTopAreaHTML(topArea)}
${this.innerCollapsiblePanelsHTML(additionalSections, relatedEntitySections)}
</mj-record-form-container>
        `
          return htmlCode;
      }
}