import { BaseEntity, EntityFieldExtendedType, EntityFieldInfo, EntityFieldValueListType, EntityInfo, EntityRelationshipInfo, Metadata, TypeScriptTypeFromSQLType } from '@memberjunction/core';
import { RegisterClass, UUIDsEqual, ordinalCompare } from '@memberjunction/global';
import fs from 'fs';
import path from 'path';
import ts from 'typescript';
import { MakeDir, SortBySequenceAndCreatedAt } from '../Misc/util';
import { logError, logStatus, LogWarning } from './status_logging';
import { ValidatorResult, ManageMetadataBase } from '../Database/manage-metadata';
import type { JSONValidatorResult } from '../Database/json-check-validators';
import { FindUnattachedTagComments, JSONTypeModel, ParseJSONTypeDefinition, RewriteJSONTypeDefinition } from './json-type-model';
import { GenerateJSONTypeZod, JSONSchemaConstName } from './json-type-zod';
import { BuildJSONRuleSet, JSONCheckTranslation } from './json-type-rules';
import { configInfo, DbPlatform, MjCoreSchema, ResolveEntityImportPackage, type ConfigInfo } from '../Config/config';
import { SQLLogging } from './sql_logging';
import { CodeGenConnection, ResolveCodeGenDatabaseProvider } from '../Database/codeGenDatabaseProvider';
import { CodeGenReporter } from './codegen-reporter';
import {
  NormalizeGeneratedValidatorText,
  RewriteBinaryLengthAccess,
  RewriteUUIDComparisons,
  TRY_BASE64_TO_BYTES_FUNCTION_NAME,
  UUIDS_EQUAL_FUNCTION_NAME,
} from './validator-text';
import { v4 as uuidv4 } from 'uuid';
import { WriteFileIfChanged } from './file-write';
import { EmitStats } from './emit-stats';
import {
  SchemaEmitOptions,
  BuildSchemaBarrel,
  GroupEntitiesBySchema,
  MapLimit,
  EmitSchemaFile,
  PruneOrphanedSchemaFiles,
  ResolveSchemaEmitOptions,
  SanitizeSchemaFileName,
  SchemasToEmit,
} from './schema-emit';

/**
 * Narrow typed view over a parsed `ts.SourceFile` exposing the internal-but-stable
 * `parseDiagnostics` property the parser populates during `ts.createSourceFile`.
 * Lets us read syntax diagnostics without constructing a full `ts.Program`.
 */
interface ParsedSourceFile extends ts.SourceFile {
    parseDiagnostics?: ts.Diagnostic[];
}

/**
 * Dynamically collects all own property names from BaseEntity's prototype chain
 * (excluding Object.prototype). Any entity field whose CodeName matches one of
 * these is suffixed with `_` to avoid shadowing base-class members at the
 * getter/setter level. Computed once at module load time.
 */
function getBaseEntityMemberNames(): Set<string> {
    const names = new Set<string>();
    let proto = BaseEntity.prototype;
    while (proto && proto !== Object.prototype) {
        for (const name of Object.getOwnPropertyNames(proto)) {
            if (name !== 'constructor') {
                names.add(name);
            }
        }
        proto = Object.getPrototypeOf(proto);
    }
    return names;
}

const BASE_ENTITY_RESERVED_NAMES = getBaseEntityMemberNames();

/**
 * Returns a safe property name for a generated field getter/setter.
 * If the field's CodeName collides with a BaseEntity member, appends `_` to avoid shadowing.
 */
function safeCodeName(field: EntityFieldInfo): string {
    const raw = field.CodeName;
    return BASE_ENTITY_RESERVED_NAMES.has(raw) ? `${raw}_` : raw;
}

/**
 * Whether a field's value list becomes a literal union in its generated property type and Zod schema.
 *
 * A boolean field's value list never does. Its values are STRINGS, and a boolean field is never quoted
 * (`NeedsQuotes` is false), so a declared list of "False"/"True" came out as the bare identifiers
 * `False | True` and `z.literal(False)`: TS2304, and a generated package that no longer compiles. DbAutoDoc
 * declares exactly that for `bit` columns, and on one SQL Server tenant every CodeGen build failed from the
 * run that picked it up. Such a field keeps `boolean` / `z.boolean()`, and its values are still listed in
 * its doc comment. Both sites ask this one predicate, so the property type and the schema cannot disagree.
 */
function emitsValueListUnion(field: EntityFieldInfo): boolean {
    return TypeScriptTypeFromSQLType(field.Type) !== 'boolean'
        && field.ValueListTypeEnum !== EntityFieldValueListType.None
        && !!field.EntityFieldValues
        && field.EntityFieldValues.length > 0;
}

/**
 * The parsed shape of `EntityRelationship.RelatedRecordCollection` — the policy half of a
 * `DeclareRelatedRecords(...)` declaration.
 *
 * Mirrors `metadata/entities/JSONType-interfaces/IRelatedRecordCollectionConfig.ts`, which is the
 * definition pushed into `EntityField.JSONTypeDefinition`. Keep the two in step when adding an
 * option; this local copy exists so CodeGen can validate the blob without importing metadata.
 *
 * `RelatedEntity` and `RelatedEntityJoinField` are deliberately absent — they are columns on the
 * same `EntityRelationship` row, and duplicating them here would create two sources of truth.
 */
/**
 * A generated subclass that is referenced from this file (embed or related-record
 * collection) but is not itself being emitted here, so it must be imported.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type PeerClassImport = {
  className: string;
  packageName: string;
};

export type RelatedRecordCollectionConfig = {
  /** Generated property name on the entity subclass, e.g. `Lines`. Must be a valid TS identifier. */
  Name: string;
  /** When the collection populates itself. Defaults to `'explicit'`. */
  Load?: 'explicit' | 'immediate' | 'lazy' | 'never';
  Source?: 'database' | 'cache';
  ReadOnly?: boolean;
  /** What removal means. Defaults to `'delete'`. */
  OnRemove?: 'delete' | 'orphan' | 'refuse';
  /** `OrderBy` clause applied when loading. */
  OrderBy?: string;
  /** Automatic gap-free sequence numbering. */
  Sequence?: { Field: string; From?: number };
  /** Whether the collection empties itself after a successful save. Defaults to `false`. */
  ClearAfterSave?: boolean;
};

/**
 * Policy half of a `DeclareEmbeddedRecord(...)` declaration, stored in `EntityField.EmbeddedRecord`.
 * `RelatedEntity` and the FK field name are columns on the same `EntityField` row.
 */
export type EmbeddedRecordConfig = {
  OnClear?: 'delete' | 'orphan' | 'refuse';
  LoadNested?: 'inherit' | 'related';
};

/**
 * Base class for generating entity sub-classes, you can sub-class this class to modify/extend your own entity sub-class generator logic
 */
export class EntitySubClassGeneratorBase {
  /**
   * Escapes sequences in description text that would break generated code.
   * Handles JSDoc comment terminators, nested comment openers, backticks,
   * and template literal interpolation sequences.
   */
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected static SanitizeDescription(text: string): string {
    if (text && text.length > 0){
      return text.replace(/\*\//g, '*\\/').replace(/\/\*/g, '/\\*').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
    }
    else {
      return '';
    }
  }

  /**
   * Validates that a JSONTypeDefinition string contains valid TypeScript and (optionally)
   * exports the expected type name. Uses the TypeScript compiler API to parse without
   * writing any files to disk.
   *
   * @param definition - The raw TypeScript code from EntityField.JSONTypeDefinition
   * @param expectedTypeName - The JSONType name that should be defined/exported in the definition
   * @param entityName - Entity name for error messages
   * @param fieldName - Field name for error messages
   * @returns An object with `valid` boolean and optional `errors` array of diagnostic messages
   */
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected static ValidateJSONTypeDefinition(
      definition: string,
      expectedTypeName: string,
      entityName: string,
      fieldName: string
  ): { valid: boolean; errors: string[] } {
      const errors: string[] = [];
      const prefix = `[JSONType] ${entityName}.${fieldName}`;

      // Parse the definition as a TypeScript source file
      const sourceFile = ts.createSourceFile(
          'jsontype-validation.ts',
          definition,
          ts.ScriptTarget.Latest,
          true,
          ts.ScriptKind.TS
      );

      // Read syntax errors directly from the parser-populated diagnostics on the
      // source file — avoids constructing a full ts.Program (which loads the TS
      // default-lib .d.ts files on every call).
      const syntacticDiagnostics = (sourceFile as ParsedSourceFile).parseDiagnostics ?? [];
      for (const diag of syntacticDiagnostics) {
          const message = ts.flattenDiagnosticMessageText(diag.messageText, '\n');
          errors.push(`${prefix}: Syntax error — ${message}`);
      }

      if (errors.length > 0) {
          return { valid: false, errors };
      }

      // Check that the expected type name is defined in the source
      const definedNames = new Set<string>();
      ts.forEachChild(sourceFile, (node) => {
          if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) ||
              ts.isEnumDeclaration(node) || ts.isClassDeclaration(node)) {
              if (node.name) {
                  definedNames.add(node.name.text);
              }
          }
      });

      if (!definedNames.has(expectedTypeName)) {
          errors.push(
              `${prefix}: JSONType "${expectedTypeName}" is not defined in JSONTypeDefinition. ` +
              `Found: ${definedNames.size > 0 ? Array.from(definedNames).join(', ') : '(none)'}`
          );
          return { valid: false, errors };
      }

      return { valid: true, errors: [] };
  }

  /**
   *
   * @param pool
   * @param entities
   * @param directory
   * @param skipDBUpdate - when set to true, no updates are written back to the database - which happens after code generation when newly generated code from AI has been generated, but in the case where this flag is true, we don't ever write back to the DB because the assumption is we are only emitting code to the file that was already in the DB.
   * @param options - per-schema emit / dirty-schema / parallelism. Defaults come from `configInfo.fileEmit`.
   * @returns
   */
  public async GenerateAllEntitySubClasses(
    pool: CodeGenConnection,
    entities: EntityInfo[],
    directory: string,
    skipDBUpdate: boolean,
    options?: SchemaEmitOptions,
  ): Promise<boolean> {
    try {
      const emit = this.resolveEmitOptions(options);
      MakeDir(directory);

      if (!emit.perSchema) {
        const allContent = await this.AssembleEntitySubclassFile(pool, entities, skipDBUpdate, true);
        this.emitFile(path.join(directory, 'entity_subclasses.ts'), allContent, emit.writeIfChanged);
        return true;
      }

      const grouped = GroupEntitiesBySchema(entities);
      const schemas = [...grouped.keys()].sort((a, b) => ordinalCompare(a, b));
      const schemasDir = path.join(directory, 'entities');
      MakeDir(schemasDir);
      const standaloneSchemasDir = path.join(directory, 'schemas');
      MakeDir(standaloneSchemasDir);

      const toEmit = SchemasToEmit(schemas, emit.dirtySchemas, (schemaName) =>
        fs.existsSync(path.join(schemasDir, `${SanitizeSchemaFileName(schemaName)}.ts`)),
      );
      const emitSet = new Set(toEmit);
      for (const schemaName of schemas) {
        EmitStats.RecordSchemaEmit(emitSet.has(schemaName));
      }

      const concurrency = emit.parallel ? emit.concurrency : 1;
      const assembleStarted = Date.now();
      await MapLimit(toEmit, concurrency, async (schemaName) => {
        const schemaEntities = grouped.get(schemaName) ?? [];
        const sanitizedSchemaName = SanitizeSchemaFileName(schemaName);
        const content = await this.AssembleEntitySubclassFile(pool, schemaEntities, skipDBUpdate, false, sanitizedSchemaName);
        const filePath = path.join(schemasDir, `${sanitizedSchemaName}.ts`);
        this.emitFile(filePath, content, emit.writeIfChanged);

        const schemaContent = this.AssembleSchemaFile(schemaEntities);
        const schemaFilePath = path.join(standaloneSchemasDir, `${sanitizedSchemaName}.ts`);
        this.emitFile(schemaFilePath, schemaContent, emit.writeIfChanged);
      });
      EmitStats.AddAssembleMs(Date.now() - assembleStarted);

      // Before the barrel, so the directory and the barrel always agree.
      const pruned = PruneOrphanedSchemaFiles(schemasDir, schemas);
      if (pruned.length > 0) {
        logStatus(`   Removed ${pruned.length} orphaned entity schema file(s): ${pruned.join(', ')}`);
      }
      PruneOrphanedSchemaFiles(standaloneSchemasDir, schemas);

      const barrel = BuildSchemaBarrel(
        schemas,
        'entities',
        `export const loadModule = () => {
  // no-op — importing this barrel loads every per-schema module via the re-exports below
}

`,
      );
      this.emitFile(path.join(directory, 'entity_subclasses.ts'), barrel, emit.writeIfChanged);

      const schemaBarrelPath = path.join(directory, 'schemas.ts');
      if (schemas.length > 0 || fs.existsSync(schemaBarrelPath)) {
        const schemaBarrel = BuildSchemaBarrel(schemas, 'schemas', '');
        this.emitFile(schemaBarrelPath, schemaBarrel, emit.writeIfChanged);
      }
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logError(message);
      console.error(err);
      return false;
    }
  }

  /** @deprecated Use {@link GenerateAllEntitySubClasses}. */
  public async generateAllEntitySubClasses(
    pool: CodeGenConnection,
    entities: EntityInfo[],
    directory: string,
    skipDBUpdate: boolean,
    options?: SchemaEmitOptions,
  ): Promise<boolean> {
    return this.GenerateAllEntitySubClasses(pool, entities, directory, skipDBUpdate, options);
  }

  /**
   * Build the TypeScript source for one emit file (one schema, or the legacy monolith).
   * Hoists and de-duplicates two kinds of import into the file header: the generated
   * base class each entity extends, and the embedded-record peers an entity references.
   * Emitting each once per file — instead of once per entity — prevents a TS2300
   * duplicate-identifier error in a file holding 2+ external entities.
   *
   * Entities without primary keys are excluded because {@link generateEntitySubClass}
   * emits nothing for them; hoisting their imports would leave an unused import that
   * fails a downstream consumer's `noUnusedLocals`.
   */
  public async AssembleEntitySubclassFile(
    pool: CodeGenConnection,
    entities: EntityInfo[],
    skipDBUpdate: boolean,
    includeLoadModule: boolean,
    splitSchemaFileName?: string,
  ): Promise<string> {
    let sContent = '';
    for (const e of entities) {
      sContent += await this.GenerateEntitySubClass(pool, e, false, skipDBUpdate);
    }
    // Only entities that actually emit a class: generateEntitySubClass skips PK-less entities
    // (returns ''), so hoisting their imports would leave a dangling/unused import that fails a
    // downstream consumer's noUnusedLocals.
    const entitiesWithPK = entities.filter((e) => e.PrimaryKeys.length > 0);
    const localClassNames = new Set(entitiesWithPK.map((e) => `${e.ClassName}Entity`));
    // De-duplicated so a file holding 2+ external entities does not emit
    // `import { ReadOnlyExternalBaseEntity }` twice (TS2300).
    const baseClassImports: string = [...new Set(
      entitiesWithPK
        .map((e) => this.resolveEntityBaseClass(e).importStatement)
        .filter((s) => s.length > 0),
    )].join('');
    // Collect every embed + related-record-collection peer across the file, then emit
    // one grouped `import { A, B } from 'pkg'` per npm package. Per-entity import
    // lines would duplicate packages (Address on two owners → two import lines).
    const peerImports = entitiesWithPK.flatMap((e) =>
      EntitySubClassGeneratorBase.CollectPeerClassImports(e, localClassNames),
    );
    const peerImportStatements = EntitySubClassGeneratorBase.FormatPeerImportStatements(peerImports).join('');
    const subclassImports = `${baseClassImports}${peerImportStatements}`;
    const usesUUIDsEqual = EntitySubClassGeneratorBase.CallsUUIDsEqual(sContent);
    const usesTryBase64ToBytes = EntitySubClassGeneratorBase.CallsTryBase64ToBytes(sContent);

    if (splitSchemaFileName) {
      // Split-schema emit puts Zod schemas and `*EntityType` aliases in `../schemas/<schema>.js`
      // so entity subclass files don't pull `zod` into downstream module graphs unnecessarily.
      const header = this.GenerateEntitySubClassFileHeader(includeLoadModule, usesUUIDsEqual, false, usesTryBase64ToBytes).trimEnd();
      const entityTypeNames = entitiesWithPK.map((e) => `${e.ClassName}EntityType`);
      const typeImport =
        entityTypeNames.length > 0
          ? `\nimport type {\n  ${entityTypeNames.join(',\n  ')}\n} from '../schemas/${splitSchemaFileName}.js';`
          : '';
      const extraImports = subclassImports ? `\n${subclassImports.trimEnd()}` : '';
      return `${header}\nexport * from '../schemas/${splitSchemaFileName}.js';${typeImport}${extraImports}${sContent}`;
    }

    const zodContent = this.assembleEntitySchemas(entities);
    return `${this.GenerateEntitySubClassFileHeader(includeLoadModule, usesUUIDsEqual, true, usesTryBase64ToBytes)} \n ${subclassImports}${zodContent} \n ${sContent}`;
  }

  /** @deprecated Use {@link AssembleEntitySubclassFile}. */
  public async assembleEntitySubclassFile(
    pool: CodeGenConnection,
    entities: EntityInfo[],
    skipDBUpdate: boolean,
    includeLoadModule: boolean,
    splitSchemaFileName?: string,
  ): Promise<string> {
    return this.AssembleEntitySubclassFile(pool, entities, skipDBUpdate, includeLoadModule, splitSchemaFileName);
  }

  /**
   * Builds the standalone Zod schema file content for an entity list (e.g. for a database schema).
   * Contains only `import { z } from "zod";` and the Zod schema definitions and entity types,
   * without BaseEntity or class registrations.
   */
  public AssembleSchemaFile(entities: EntityInfo[]): string {
    const zodContent = this.assembleEntitySchemas(entities);
    return `import { z } from "zod";\n\n${zodContent}`;
  }

  /** Delegates so both generators share one set of defaults; override to change them. */
  protected resolveEmitOptions(options?: SchemaEmitOptions): Required<SchemaEmitOptions> {
    return ResolveSchemaEmitOptions(options, configInfo?.fileEmit);
  }

  /** Delegates so both generators write identically; override to change that. */
  protected emitFile(filePath: string, content: string, useWriteIfChanged: boolean): void {
    EmitSchemaFile(filePath, content, useWriteIfChanged);
  }

  /**
   * @param includeLoadModule - Emit the `loadModule` no-op export.
   * @param usesUUIDsEqual - Import `UUIDsEqual` as well; set when a generated validator in the file calls it.
   * @param includeZodImport - Import `z` from `zod` (omitted when schemas are emitted to a separate file).
   * @param usesTryBase64ToBytes - Import `TryBase64ToBytes` as well; set when a generated validator decodes binary field length.
   */
  public GenerateEntitySubClassFileHeader(
    includeLoadModule: boolean = true,
    usesUUIDsEqual: boolean = false,
    includeZodImport: boolean = true,
    usesTryBase64ToBytes: boolean = false,
  ): string {
    const loadModule = includeLoadModule
      ? `
export const loadModule = () => {
  // no-op, only used to ensure this file is a valid module and to allow easy loading
}
`
      : '';
    const zodImport = includeZodImport ? '\nimport { z } from "zod";' : '';
    const trailing = includeZodImport ? `\n${loadModule}\n    ` : loadModule ? `\n${loadModule}` : '';
    const globalImports = ['RegisterClass'];
    if (usesUUIDsEqual) globalImports.push(UUIDS_EQUAL_FUNCTION_NAME);
    if (usesTryBase64ToBytes) globalImports.push(TRY_BASE64_TO_BYTES_FUNCTION_NAME);
    return `import { BaseEntity, EntitySaveOptions, EntityDeleteOptions, CompositeKey, ValidationResult, ValidationErrorInfo, ValidationErrorType, Metadata, ProviderType, DatabaseProviderBase, RunView } from "@memberjunction/core";
import { ${globalImports.join(', ')} } from "@memberjunction/global";${zodImport}${trailing}`;
  }

  /** @deprecated Use {@link GenerateEntitySubClassFileHeader}. */
  public generateEntitySubClassFileHeader(
    includeLoadModule: boolean = true,
    usesUUIDsEqual: boolean = false,
    includeZodImport: boolean = true,
    usesTryBase64ToBytes: boolean = false,
  ): string {
    return this.GenerateEntitySubClassFileHeader(includeLoadModule, usesUUIDsEqual, includeZodImport, usesTryBase64ToBytes);
  }

  /**
   * Resolves an entity's generated base class and the import statement that class requires.
   * Pure (no side effects) so BOTH {@link generateEntitySubClass} and the file assembler can call it —
   * the assembler uses it to hoist and DE-DUPLICATE these imports into the file header. Emitting the
   * import once per file instead of once per entity avoids a TS2300 duplicate-identifier error when a
   * file contains 2+ external entities (each previously emitted `import { ReadOnlyExternalBaseEntity }`).
   * Precedence: explicit custom subclass → ReadOnlyExternalBaseEntity (external entities) → BaseEntity.
   */
  protected resolveEntityBaseClass(entity: EntityInfo): { baseClass: string; importStatement: string } {
    const explicitSubClass: string = entity.EntityObjectSubclassName ? entity.EntityObjectSubclassName : '';
    const explicitSubClassImport: string = entity.EntityObjectSubclassImport ? entity.EntityObjectSubclassImport : '';
    if (explicitSubClass.length > 0 && explicitSubClassImport.length > 0) {
      return { baseClass: explicitSubClass, importStatement: `import { ${explicitSubClass} } from '${explicitSubClassImport}';\n` };
    } else if (entity.ExternalDataSourceID) {
      return { baseClass: 'ReadOnlyExternalBaseEntity', importStatement: `import { ReadOnlyExternalBaseEntity } from '@memberjunction/core-entities';\n` };
    }
    return { baseClass: 'BaseEntity', importStatement: '' };
  }

  /**
   * Collects and de-duplicates the JSONTypeDefinitions of this entity into the block of interface
   * declarations emitted above the entity class (a Set, because several fields may share one
   * definition). Each definition is validated through the TypeScript compiler API first; an invalid
   * one is logged and its field is demoted to a plain string getter/setter (`JSONType` is nulled).
   *
   * Type names are prefixed with the entity class name so entities can reuse a JSONType name. An
   * opted-in definition (`@mjValidate`) is prefixed through the AST so words inside its JSDoc tag
   * bodies are never rewritten; every other definition keeps the historical whole-text rewrite, so
   * untagged output is unchanged byte for byte.
   */
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected static CollectJSONTypeBlock(entity: EntityInfo, sortedFields: EntityFieldInfo[], sClassName: string): string {
      const jsonTypeDefinitions = new Set<string>();
      for (const field of sortedFields) {
          if (field.JSONTypeDefinition && field.JSONTypeDefinition.trim().length > 0) {
              const definition = field.JSONTypeDefinition.trim();
              if (field.JSONType && field.JSONType.trim().length > 0) {
                  const validation = EntitySubClassGeneratorBase.ValidateJSONTypeDefinition(
                      definition, field.JSONType.trim(), entity.Name, field.Name
                  );
                  if (!validation.valid) {
                      for (const err of validation.errors) {
                          logError(err);
                      }
                      logError(`[JSONType] Skipping JSONTypeDefinition for ${entity.Name}.${field.Name} due to validation errors. The field will use a plain string getter/setter instead.`);
                      (field as unknown as Record<string, unknown>).JSONType = null;
                      continue;
                  }
              }
              jsonTypeDefinitions.add(EntitySubClassGeneratorBase.PrefixJSONTypeDefinition(definition, field.JSONType, sClassName));
          }
      }
      return jsonTypeDefinitions.size > 0
          ? '\n' + Array.from(jsonTypeDefinitions).join('\n\n') + '\n'
          : '';
  }

  /** Prefixes a definition's type names with the entity class name (see {@link CollectJSONTypeBlock}). */
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected static PrefixJSONTypeDefinition(definition: string, jsonType: string | null, sClassName: string): string {
      const model = jsonType && jsonType.trim().length > 0 ? ParseJSONTypeDefinition(definition, jsonType.trim()) : null;
      // AST rewrite whenever ANY declaration opts in, not only the bound root: the same definition can be
      // bound to an opted-in root on one field and an untagged root on another, and both bindings must
      // produce identical text so the block emits the declarations once.
      const anyOptIn = model !== null && Array.from(model.Declarations.values()).some((d) => d.Tags.some((t) => t.Name === 'mjValidate'));
      if (anyOptIn) {
          return RewriteJSONTypeDefinition(definition, sClassName);
      }
      // Historical rewrite: every top-level declared name, `\b`-matched over the whole text.
      let rewrittenDef = definition;
      const sourceFile = ts.createSourceFile('temp.ts', definition, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
      ts.forEachChild(sourceFile, (node) => {
          if ((ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) ||
               ts.isEnumDeclaration(node) || ts.isClassDeclaration(node)) && node.name) {
              const originalName = node.name.text;
              const prefixedName = `${sClassName}_${originalName}`;
              rewrittenDef = rewrittenDef.replace(new RegExp('\\b' + originalName + '\\b', 'g'), () => prefixedName);
          }
      });
      return rewrittenDef;
  }

  /**
   * The parsed model of a field's JSONTypeDefinition when — and only when — the field is bound to an
   * opted-in (`@mjValidate`) type whose definition is valid TypeScript. Silent: validity problems are
   * reported once, by {@link CollectJSONTypeBlock}.
   */
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected static GetOptedInJSONModel(field: EntityFieldInfo, entityName: string): JSONTypeModel | null {
      const name = field.JSONType?.trim();
      const definition = field.JSONTypeDefinition?.trim();
      if (!name || !definition) {
          return null;
      }
      if (!EntitySubClassGeneratorBase.ValidateJSONTypeDefinition(definition, name, entityName, field.Name).valid) {
          return null;
      }
      const model = ParseJSONTypeDefinition(definition, name);
      return model?.OptedIn ? model : null;
  }

  public async GenerateEntitySubClass(pool: CodeGenConnection, entity: EntityInfo, includeFileHeader: boolean = false, skipDBUpdate: boolean = false): Promise<string> {
    if (entity.PrimaryKeys.length === 0) {
      console.warn(`SKIPPING TYPESCRIPT GENERATION: Entity ${entity.Name} has no primary keys in metadata. If using soft primary keys, ensure metadata was refreshed after applySoftPKFKConfig().`);
      return '';
    }

    const sClassName: string = `${entity.ClassName}Entity`;
    // Sort fields by Sequence, then by __mj_CreatedAt for consistent ordering
    const sortedFields = SortBySequenceAndCreatedAt(entity.Fields);
    // Validated BEFORE the accessors are emitted: a field whose JSONTypeDefinition does not parse is
    // demoted to a plain string here, so it never gets a typed accessor naming a type that is not emitted.
    const jsonTypeBlock: string = EntitySubClassGeneratorBase.CollectJSONTypeBlock(entity, sortedFields, sClassName);
    const fields: string = sortedFields.map((e) => {
        let values: string = '';
        let valueList: string = '';
        if (e.ValueListType && e.ValueListType.length > 0 && e.ValueListType.trim().toLowerCase() !== 'none') {
          // Sort by Sequence to ensure consistent ordering in comments
          const sortedValues = SortBySequenceAndCreatedAt([...e.EntityFieldValues]);
          values = sortedValues.map(
            (v) => `\n    *   * ${EntitySubClassGeneratorBase.SanitizeDescription(v.Value)}${v.Description && v.Description.length > 0 ? ' - ' + EntitySubClassGeneratorBase.SanitizeDescription(v.Description) : ''}`
          ).join('');
          valueList = `\n    * * Value List Type: ${e.ValueListType}\n    * * Possible Values ` + values;
        }
        // JSONType: when a field has JSONType metadata, we emit the standard string getter/setter
        // unchanged, plus an additional typed "Object" accessor (e.g., DefaultNavItemsObject) that
        // handles JSON.parse/stringify with caching. Interface names are entity-prefixed for safety.
        const hasJSONType = e.JSONType && e.JSONType.trim().length > 0;
        let typeString: string = TypeScriptTypeFromSQLType(e.Type) + (e.AllowsNull ? ' | null' : '');
        // Build the typed accessor info (used later for the Object suffix property)
        let jsonTypeAccessorInfo: { prefixedTypeName: string; fullTypeString: string; isArray: boolean } | null = null;
        if (hasJSONType) {
          const originalTypeName = e.JSONType.trim();
          const prefixedTypeName = `${sClassName}_${originalTypeName}`;
          const isArray = e.JSONTypeIsArray === true;
          const fullTypeString = isArray ? `Array<${prefixedTypeName}>` : prefixedTypeName;
          jsonTypeAccessorInfo = { prefixedTypeName, fullTypeString: fullTypeString + (e.AllowsNull ? ' | null' : ''), isArray };
          // typeString stays as the standard SQL-mapped type (string | null) for the base getter
        }
        if (!hasJSONType && emitsValueListUnion(e)) {
          // construct a typeString that is a union of the possible values
          // Sort deterministically by Sequence, CreatedAt, then Value to prevent flip-flopping across runs
          const sortedValues = SortBySequenceAndCreatedAt([...e.EntityFieldValues]);
          typeString = sortedValues.map((v) => EntitySubClassGeneratorBase.ValueListLiteral(e, v.Value)).join(' | ');
          if (e.ValueListTypeEnum === EntityFieldValueListType.ListOrUserEntry) {
            // special case becuase a user can enter whatever they want
            typeString += ' | ' + TypeScriptTypeFromSQLType(e.Type);
          }
          // finally, add the null type if it allows null
          if (e.AllowsNull) {
            typeString += ' | null';
          }
        }
        const fieldDeprecatedFlag: string = e.Status === 'Deprecated' || e.Status === 'Disabled' ?
            `\n    * * @deprecated This field is deprecated and will be removed in a future version. Using it will result in console warnings.` : '';
        const fieldDisabledFlag: string = e.Status === 'Disabled' ?
            `\n    * * @disabled This field is disabled and will not be available in the application. Attempting to use it will result in exceptions being thrown` : '';

        // IS-A parent field detection: virtual fields with AllowUpdateAPI on child entities
        const isISAParentField = e.IsVirtual && e.AllowUpdateAPI && entity.IsChildType;
        const isaSourceComment = isISAParentField
            ? `\n    * * IS-A Source: Inherited from ${this.getISAFieldSourceEntity(entity, e)}`
            : '';

        const jsonTypeComment = hasJSONType && jsonTypeAccessorInfo
            ? `\n    * * JSON Type: ${jsonTypeAccessorInfo.isArray ? `Array<${jsonTypeAccessorInfo.prefixedTypeName}>` : jsonTypeAccessorInfo.prefixedTypeName}`
            : '';

        const safeName = safeCodeName(e);
        const conflictNote = safeName !== e.CodeName
            ? `\n    * * NOTE: Property renamed to \`${safeName}\` to avoid conflict with BaseEntity.${e.CodeName}`
            : '';

        // Standard getter/setter (always uses raw string, even for JSONType fields)
        const getterBody = `return this.Get('${e.Name}');`;
        const setterBody = `this.Set('${e.Name}', value);`;

        let sRet: string = `    /**
    * * Field Name: ${e.Name}${e.DisplayName && e.DisplayName.length > 0 ? '\n    * * Display Name: ' + e.DisplayName : ''}
    * * ${fieldDeprecatedFlag}${fieldDisabledFlag}SQL Data Type: ${e.SQLFullType}${e.IsBinaryFieldType ? '\n    * * Binary Value: base64-encoded string. Decode with Base64ToBytes() — or Base64ToFloat32Vector() for an embedding — from @memberjunction/global.' : ''}${e.RelatedEntity ? '\n    * * Related Entity/Foreign Key: ' + e.RelatedEntity + ' (' + e.RelatedEntityBaseView + '.' + e.RelatedEntityFieldName + ')' : ''}${e.DefaultValue && e.DefaultValue.length > 0 ? '\n    * * Default Value: ' + e.DefaultValue : ''}${valueList}${jsonTypeComment}${e.Description && e.Description.length > 0 ? '\n    * * Description: ' + EntitySubClassGeneratorBase.SanitizeDescription(e.Description) : ''}${isaSourceComment}${conflictNote}
    */
    get ${safeName}(): ${typeString} {
        ${getterBody}
    }`;
        if (!e.ReadOnly || (e.IsPrimaryKey && !e.AutoIncrement) || isISAParentField) {
          sRet += `
    set ${safeName}(value: ${typeString}) {
        ${setterBody}
    }`;
        }

        // JSONType: emit additional typed "Object" accessor. Both halves delegate to the framework
        // (BaseEntity.GetJSONFieldObject / SetJSONFieldObject) so the object <-> string logic lives once,
        // in core, and edits made in place (obj.a.b = 1, arr.push(x)) are written back to the field.
        if (hasJSONType && jsonTypeAccessorInfo) {
          const objName = `${safeName}Object`;
          const ft = jsonTypeAccessorInfo.fullTypeString;
          const elementType = jsonTypeAccessorInfo.isArray ? `Array<${jsonTypeAccessorInfo.prefixedTypeName}>` : jsonTypeAccessorInfo.prefixedTypeName;

          sRet += `

    /**
    * Typed accessor for ${e.Name} — a live view of the parsed JSON as ${elementType}.
    * Edits made through it, at any depth (\`obj.a.b = 1\`, \`arr.push(x)\`, \`delete obj.k\`), update the
    * underlying ${e.Name} field, so it becomes dirty and Save() persists them. If the raw value changes by
    * any other route (Load, Set, revert) the next read re-parses, and objects obtained earlier are
    * detached: writing through one throws. To clone, structuredClone or postMessage the value use
    * ToPlainJSON() from @memberjunction/core.
    */
    get ${objName}(): ${ft} {
        return this.GetJSONFieldObject<${elementType}>('${e.Name}')${e.AllowsNull ? '' : '!'};
    }
    set ${objName}(value: ${ft}) {
        this.SetJSONFieldObject<${elementType}>('${e.Name}', value);
    }`;
        }

        return sRet;
      }).join('\n\n');

      // Base-class resolution, in precedence order:
      //   1. An explicit custom subclass configured on the entity (EntityObjectSubclassName/Import).
      //   2. ReadOnlyExternalBaseEntity for entities backed by an external data source — they
      //      proxy a remote system live and must reject Save/Delete. (External entities only ever
      //      appear in downstream generated packages, so the @memberjunction/core-entities import
      //      is always a clean cross-package import, never a self-import.)
      //   3. BaseEntity for everything else.
      // Base class + its import come from resolveEntityBaseClass (pure) so the file assembler can hoist
      // and de-duplicate the imports into the header. The per-entity inline import (below) is emitted
      // ONLY in the standalone includeFileHeader path (single entity → no duplication); in the
      // multi-entity file path the assembler owns the (deduped) imports.
      const { baseClass: sBaseClass, importStatement: subClassImportStatement } = this.resolveEntityBaseClass(entity);
      if (entity.ExternalDataSourceID && entity.EntityObjectSubclassName && entity.EntityObjectSubclassImport) {
        // Custom subclass takes precedence over ReadOnlyExternalBaseEntity, so this external entity's
        // read-only guarantee holds ONLY if that subclass itself extends ReadOnlyExternalBaseEntity.
        // Warn so the author doesn't silently lose Save/Delete rejection.
        logStatus(`   ⚠️  External entity '${entity.Name}' has a custom subclass ('${entity.EntityObjectSubclassName}') that overrides ReadOnlyExternalBaseEntity — Save/Delete will be rejected only if '${entity.EntityObjectSubclassName}' extends ReadOnlyExternalBaseEntity.`);
      }
      const loadFieldString: string = entity.PrimaryKeys.map((f) => `${f.CodeName}: ${f.TSType}`).join(', ');
      const loadFunction: string = `    /**
    * Loads the ${entity.Name} record from the database
    ${entity.PrimaryKeys.map((f) => `* @param ${f.CodeName}: ${f.TSType} - primary key value to load the ${entity.Name} record.`).join('\n    ')}
    * @param EntityRelationshipsToLoad - (optional) the relationships to load
    * @returns {Promise<boolean>} - true if successful, false otherwise
    * @public
    * @async
    * @memberof ${sClassName}
    * @method
    * @override
    */
    public async Load(${loadFieldString}, EntityRelationshipsToLoad?: string[]) : Promise<boolean> {
        const compositeKey: CompositeKey = new CompositeKey();
        ${entity.PrimaryKeys.map((f) => `compositeKey.KeyValuePairs.push({ FieldName: '${f.Name}', Value: ${f.CodeName} });`).join('\n        ')}
        return await super.InnerLoad(compositeKey, EntityRelationshipsToLoad);
    }`;
      let deleteFunction: string = '';
      if (!entity.AllowDeleteAPI) {
        // Entity doesn't allow delete at all
        deleteFunction = `    /**
    * ${entity.Name} - AllowDeleteAPI is set to 0 in the database.  Delete is not allowed, so this method is generated to override the base class method and throw an error. To enable delete for this entity, set AllowDeleteAPI to 1 in the database.
    * @public
    * @method
    * @override
    * @memberof ${sClassName}
    * @throws {Error} - Delete is not allowed for ${entity.Name}, to enable it set AllowDeleteAPI to 1 in the database.
    */
    public override async Delete(): Promise<boolean> {
        throw new Error('Delete is not allowed for ${entity.Name}, to enable it set AllowDeleteAPI to 1 in the database.');
    }`;
      } else if (entity.CascadeDeletes) {
        // Entity has cascading deletes, wrap in transaction
        deleteFunction = `    /**
    * ${entity.Name} - Delete method override to wrap in transaction since CascadeDeletes is true.
    * Wrapping in a transaction ensures that all cascade delete operations are handled atomically.
    * @public
    * @method
    * @override
    * @memberof ${sClassName}
    * @returns {Promise<boolean>} - true if successful, false otherwise
    */
    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (Metadata.Provider.ProviderType === ProviderType.Database) { // global-provider-ok: codegen runs offline against a single provider
            // For database providers, use the transaction methods directly
            const provider = Metadata.Provider as DatabaseProviderBase; // global-provider-ok: codegen runs offline against a single provider
            
            try {
                await provider.BeginTransaction();
                const result = await super.Delete(options);
                
                if (result) {
                    await provider.CommitTransaction();
                    return true;
                } else {
                    await provider.RollbackTransaction();
                    return false;
                }
            } catch (error) {
                await provider.RollbackTransaction();
                throw error;
            }
        } else {
            // For network providers, cascading deletes are handled server-side
            return super.Delete(options);
        }
    }`;
      }

      const saveFunction: string =
        entity.AllowCreateAPI || entity.AllowUpdateAPI
          ? ''
          : `    /**
    * ${entity.Name} - AllowCreateAPI and AllowUpdateAPI are both set to 0 in the database.  Save is not allowed, so this method is generated to override the base class method and throw an error. To enable save for this entity, set AllowCreateAPI and/or AllowUpdateAPI to 1 in the database.
    * @public
    * @method
    * @override
    * @memberof ${sClassName}
    * @throws {Error} - Save is not allowed for ${entity.Name}, to enable it set AllowCreateAPI and/or AllowUpdateAPI to 1 in the database.
    */
    public override async Save(options?: EntitySaveOptions) : Promise<boolean> {
        throw new Error('Save is not allowed for ${entity.Name}, to enable it set AllowCreateAPI and/or AllowUpdateAPI to 1 in the database.');
    }`;

    const validateFunction: string | null = await this.LogAndGenerateValidateFunction(pool, entity, skipDBUpdate);

    const status = entity.Status.trim().toLowerCase();
    const deprecatedFlag: string = status === 'deprecated' || status === 'disabled' ? 
        `\n * @deprecated This entity is deprecated and will be removed in a future version. Using it will result in console warnings.` : '';
    const disabledFlag: string = status === 'disabled' ? 
        `\n * @disabled This entity is disabled and will not be available in the application. Attempting to use it will result in exceptions being thrown` : '';
      const relatedRecordCollections = EntitySubClassGeneratorBase.GenerateRelatedRecordCollections(entity);
      const embeddedRecords = EntitySubClassGeneratorBase.GenerateEmbeddedRecords(entity);
      const hierarchyMethods = EntitySubClassGeneratorBase.GenerateHierarchyMethods(entity, sClassName);

      let sRet: string = `
${jsonTypeBlock}
/**
 * ${entity.Name} - strongly typed entity sub-class
 * * Schema: ${entity.SchemaName}
 * * Base Table: ${entity.BaseTable}
 * * Base View: ${entity.BaseView}${entity.Description && entity.Description.length > 0 ? '\n * * @description ' + EntitySubClassGeneratorBase.SanitizeDescription(entity.Description) : ''}
 * * Primary Key${entity.PrimaryKeys.length > 1 ? 's' : ''}: ${entity.PrimaryKeys.map((f) => f.Name).join(', ')}
 * @extends {BaseEntity}
 * @class${disabledFlag}
 * @public${deprecatedFlag}
 */
${includeFileHeader ? subClassImportStatement : ''}@RegisterClass(BaseEntity, '${entity.Name}')
export class ${sClassName} extends ${sBaseClass}<${sClassName}Type> {${relatedRecordCollections}${embeddedRecords}${hierarchyMethods}${loadFunction ? '\n' + loadFunction : ''}${saveFunction ? '\n\n' + saveFunction : ''}${deleteFunction ? '\n\n' + deleteFunction : ''}${validateFunction ? '\n\n' + validateFunction : ''}

${fields}
}
`;
      if (includeFileHeader) {
        sRet =
          this.GenerateEntitySubClassFileHeader(
            true,
            EntitySubClassGeneratorBase.CallsUUIDsEqual(sRet),
            true,
            EntitySubClassGeneratorBase.CallsTryBase64ToBytes(sRet),
          ) + sRet;
      }

      return sRet;
  }

  /** @deprecated Use {@link GenerateEntitySubClass}. */
  public async generateEntitySubClass(pool: CodeGenConnection, entity: EntityInfo, includeFileHeader: boolean = false, skipDBUpdate: boolean = false): Promise<string> {
    return this.GenerateEntitySubClass(pool, entity, includeFileHeader, skipDBUpdate);
  }

  /**
   * Emits `DeclareRelatedRecords(...)` declarations for every relationship on this entity whose
   * `RelatedRecordCollection` column holds a config object.
   *
   * A related-record collection makes a parent and its related rows load, validate and persist as
   * one unit — see `guides/TRANSACTIONS_AND_BATCHING_GUIDE.md`. Before this generator, every
   * application hand-wrote the declaration on a subclass; now two columns plus one JSON blob on
   * `EntityRelationship` produce it.
   *
   * **Two option values come from the row's own columns, not the JSON**: `RelatedEntity` and
   * `RelatedEntityJoinField`. Duplicating them inside the blob would create two sources of truth
   * that can disagree, with the JSON copy winning silently.
   *
   * Emitted as a field initialiser rather than constructor code because generated subclasses have
   * no constructor — TypeScript runs initialisers immediately after `super()`, by which point
   * `EntityInfo` and the provider are both set, which is everything `DeclareRelatedRecords` needs.
   *
   * @param entity - The entity being generated.
   * @returns The declarations block, or an empty string when the entity declares none (the
   *          overwhelmingly common case, which must add nothing to the generated output).
   */
  public static GenerateRelatedRecordCollections(entity: EntityInfo): string {
    const declared = (entity.RelatedEntities ?? []).filter(
      r => r.RelatedRecordCollection && r.RelatedRecordCollection.trim().length > 0,
    );
    if (declared.length === 0) {
      return '';
    }

    const blocks: string[] = [];
    const seenNames = new Set<string>();

    for (const relationship of declared) {
      const config = EntitySubClassGeneratorBase.ParseRelatedRecordCollectionConfig(entity, relationship);
      if (!config) {
        continue; // ParseRelatedRecordCollectionConfig already logged the reason
      }

      // A duplicate property name would emit a class with two identical members — a TypeScript
      // error in a 100k-line generated file, which is a miserable thing to diagnose. Refuse here,
      // where the offending metadata row can be named.
      const nameKey = config.Name.trim().toLowerCase();
      if (seenNames.has(nameKey)) {
        logError(
          `[RelatedRecordCollection] ${entity.Name}: duplicate collection name '${config.Name}' ` +
          `(relationship to ${relationship.RelatedEntity}). Names must be unique per entity; skipping.`,
        );
        continue;
      }
      seenNames.add(nameKey);

      blocks.push(EntitySubClassGeneratorBase.RenderRelatedRecordCollection(entity, relationship, config));
    }

    return blocks.length > 0 ? '\n' + blocks.join('\n') : '';
  }

  /**
   * Parses and validates one relationship's `RelatedRecordCollection` JSON.
   *
   * Invalid metadata is **skipped with a logged error rather than throwing**: a single malformed
   * row must not abort a whole CodeGen run and leave the repository with no generated entities at
   * all. The property simply does not appear, and the log names the row.
   *
   * @param entity - The owning entity, for error messages.
   * @param relationship - The relationship carrying the config.
   * @returns The validated config, or null when it cannot be used.
   */
  public static ParseRelatedRecordCollectionConfig(
    entity: EntityInfo,
    relationship: EntityRelationshipInfo,
  ): RelatedRecordCollectionConfig | null {
    const label = `${entity.Name} → ${relationship.RelatedEntity}`;

    let parsed: unknown;
    try {
      parsed = JSON.parse(relationship.RelatedRecordCollection);
    } catch (e) {
      logError(
        `[RelatedRecordCollection] ${label}: RelatedRecordCollection is not valid JSON ` +
        `(${e instanceof Error ? e.message : String(e)}); skipping.`,
      );
      return null;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      logError(`[RelatedRecordCollection] ${label}: expected a JSON object; skipping.`);
      return null;
    }

    const config = parsed as RelatedRecordCollectionConfig;

    if (!config.Name || typeof config.Name !== 'string' || config.Name.trim().length === 0) {
      logError(`[RelatedRecordCollection] ${label}: 'Name' is required and must be a non-empty string; skipping.`);
      return null;
    }
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(config.Name.trim())) {
      // Name becomes a class member identifier. Anything else emits code that will not compile.
      logError(
        `[RelatedRecordCollection] ${label}: 'Name' ('${config.Name}') is not a valid TypeScript ` +
        `identifier; skipping.`,
      );
      return null;
    }

    // The join field is read from the ROW, not the JSON — without it there is no way to filter
    // related records, so the declaration cannot be generated.
    if (!relationship.RelatedEntityJoinField || relationship.RelatedEntityJoinField.trim().length === 0) {
      logError(
        `[RelatedRecordCollection] ${label}: relationship has no RelatedEntityJoinField, so the ` +
        `related records cannot be filtered to this parent; skipping.`,
      );
      return null;
    }

    // Many-to-many has no single owning foreign key, so the parent/child persistence semantics a
    // collection provides (stamp the FK, delete orphans) do not apply.
    if (relationship.Type && relationship.Type.trim().toLowerCase() !== 'one to many') {
      logError(
        `[RelatedRecordCollection] ${label}: only 'One To Many' relationships can be declared as ` +
        `related-record collections (found '${relationship.Type}'); skipping.`,
      );
      return null;
    }

    const loadModes = ['explicit', 'immediate', 'lazy', 'never'];
    if (config.Load && !loadModes.includes(config.Load)) {
      logError(`[RelatedRecordCollection] ${label}: invalid Load '${config.Load}'; skipping.`);
      return null;
    }
    const sources = ['database', 'cache'];
    if (config.Source && !sources.includes(config.Source)) {
      logError(`[RelatedRecordCollection] ${label}: invalid Source '${config.Source}'; skipping.`);
      return null;
    }
    if (config.ReadOnly !== undefined && typeof config.ReadOnly !== 'boolean') {
      logError(`[RelatedRecordCollection] ${label}: ReadOnly must be a boolean; skipping.`);
      return null;
    }

    // `lazy` fills on a property read, and a getter cannot await. Only a cache lookup is
    // synchronous, and only SHARING the engine's instances is synchronous — copying needs
    // GetEntityObject. So lazy requires both cache and read-only. Rejecting here beats emitting a
    // declaration that compiles and then never fills.
    const source = config.Source ?? 'database';
    const readOnly = config.ReadOnly ?? source === 'cache';
    if (config.Load === 'lazy') {
      if (source !== 'cache') {
        logError(
          `[RelatedRecordCollection] ${label}: Load 'lazy' requires Source 'cache' (a property getter ` +
          `cannot await a database load); skipping.`,
        );
        return null;
      }
      if (!readOnly) {
        logError(
          `[RelatedRecordCollection] ${label}: Load 'lazy' requires ReadOnly (a writable cache-backed ` +
          `collection must copy records, which is async); skipping.`,
        );
        return null;
      }
    }
    const removalModes = ['delete', 'orphan', 'refuse'];
    if (config.OnRemove && !removalModes.includes(config.OnRemove)) {
      logError(`[RelatedRecordCollection] ${label}: invalid OnRemove '${config.OnRemove}'; skipping.`);
      return null;
    }
    if (config.Sequence && (!config.Sequence.Field || typeof config.Sequence.Field !== 'string')) {
      logError(`[RelatedRecordCollection] ${label}: Sequence requires a 'Field'; skipping.`);
      return null;
    }

    return config;
  }

  /**
   * Renders one validated declaration.
   *
   * @param entity - The owning entity.
   * @param relationship - The relationship supplying `RelatedEntity` / `RelatedEntityJoinField`.
   * @param config - The validated policy object.
   * @returns The TypeScript field initialiser.
   */
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected static RenderRelatedRecordCollection(
    entity: EntityInfo,
    relationship: EntityRelationshipInfo,
    config: RelatedRecordCollectionConfig,
  ): string {
    const name = config.Name.trim();
    // `RelatedEntityClassName` is the entity's BASE class name (e.g. `MJActionParam`); the generated
    // subclass this file actually emits is that plus the `Entity` suffix (`MJActionParamEntity`) —
    // the same `${entity.ClassName}Entity` convention used where the classes are declared. Emitting
    // the bare name produced a file that could not compile: `Cannot find name 'MJActionParam'`.
    // Fixture-based generator tests cannot catch this, because nothing there resolves the symbol;
    // it only surfaced on a real CodeGen run against real metadata.
    const relatedBase = relationship.RelatedEntityClassName?.trim();
    // When metadata has no class name, fall back to BaseEntity so the declaration still compiles —
    // untyped is a worse developer experience, but a build break is worse still.
    const relatedClass = relatedBase ? `${relatedBase}Entity` : 'BaseEntity';

    // Source and mutability are invisible at the call site otherwise, and both change what the
    // caller may safely do with the records — so they are spelled out rather than left to the
    // metadata row nobody reading this file has open.
    const source = config.Source ?? 'database';
    const readOnly = config.ReadOnly ?? source === 'cache';
    const docLines: string[] = [];
    if (source === 'cache') {
      docLines.push(
        ` **Source: cache.** Records come from whichever loaded BaseEngine already caches`,
        ` '${relationship.RelatedEntity}', discovered via BaseEngineRegistry — zero queries. Falls back to a`,
        ` database load when no loaded engine offers it.`,
      );
      docLines.push(
        readOnly
          ? ` **These are the engine's own entity instances, not copies.** Do not modify them: you would be`
          : ` Writable, so records are COPIED out of the cache on load — the engine's instances are never`,
      );
      docLines.push(
        readOnly
          ? ` mutating shared cached state that other holders can see.`
          : ` mutated in place.`,
      );
    }
    if (readOnly) {
      docLines.push(
        ` **Read-only.** Add/Create/Remove/Clear throw, the collection contributes nothing to a save,`,
        ` and it never reports Dirty.`,
      );
    }
    if (config.Load === 'lazy') {
      docLines.push(
        ` **Lazy.** Reading Items POPULATES the collection as a side effect and flips IsLoaded. If no`,
        ` loaded engine caches '${relationship.RelatedEntity}', reading it THROWS rather than returning an`,
        ` empty array — a lazy declaration asserts that such an engine exists.`,
      );
    }

    const lines: string[] = [
      `Name: '${EntitySubClassGeneratorBase.EscapeSingleQuotes(name)}'`,
      `RelatedEntity: '${EntitySubClassGeneratorBase.EscapeSingleQuotes(relationship.RelatedEntity)}'`,
      `RelatedEntityJoinField: '${EntitySubClassGeneratorBase.EscapeSingleQuotes(relationship.RelatedEntityJoinField)}'`,
    ];
    if (config.OrderBy) {
      lines.push(`OrderBy: '${EntitySubClassGeneratorBase.EscapeSingleQuotes(config.OrderBy)}'`);
    }
    if (config.Load) {
      lines.push(`Load: '${config.Load}'`);
    }
    if (config.OnRemove) {
      lines.push(`OnRemove: '${config.OnRemove}'`);
    }
    if (config.Source) {
      lines.push(`Source: '${config.Source}'`);
    }
    if (config.ReadOnly !== undefined) {
      lines.push(`ReadOnly: ${config.ReadOnly}`);
    }
    if (config.Sequence) {
      const from = typeof config.Sequence.From === 'number' ? config.Sequence.From : 1;
      lines.push(
        `Sequence: { Field: '${EntitySubClassGeneratorBase.EscapeSingleQuotes(config.Sequence.Field)}', From: ${from} }`,
      );
    }
    if (config.ClearAfterSave === true) {
      lines.push('ClearAfterSave: true');
    }

    return `
  /**
  * Related records: ${relationship.RelatedEntity}
  *
  * Loads, validates and persists as one unit with this ${entity.Name} record — see
  * guides/TRANSACTIONS_AND_BATCHING_GUIDE.md. Declared by the RelatedRecordCollection metadata on
  * the '${entity.Name} → ${relationship.RelatedEntity}' relationship; edit that row, not this file.
  *${docLines.join('\n  *')}
  */
  public readonly ${name} = this.DeclareRelatedRecords<${relatedClass}>({
      ${lines.join(',\n        ')},
  });
`;
  }

  /**
   * Escapes a value for safe embedding in a single-quoted TypeScript string literal: backslash,
   * single quote, and the line terminators a string literal cannot hold (CR, LF, U+2028, U+2029).
   *
   * @param value - The raw value.
   * @returns The escaped value.
   */
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected static EscapeSingleQuotes(value: string): string {
    return String(value ?? '')
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "\\'")
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
  }

  /**
   * Escapes a value for embedding in a template literal (the `describe()` text): backslash, backtick and `${`.
   *
   * @param value - The raw value.
   * @returns The escaped value.
   */
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected static EscapeTemplateLiteralText(value: string): string {
    return String(value ?? '').replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
  }

  /** Whether generated class source calls `UUIDsEqual`, so the file header must import it. */
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected static CallsUUIDsEqual(source: string): boolean {
    return source.includes(`${UUIDS_EQUAL_FUNCTION_NAME}(`);
  }

  /** Whether generated class source calls `TryBase64ToBytes`, so the file header must import it. */
  // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
  protected static CallsTryBase64ToBytes(source: string): boolean {
    return source.includes(`${TRY_BASE64_TO_BYTES_FUNCTION_NAME}(`);
  }

  /** Quotes a value-list value for the TS union / `z.literal`, escaping it when the field's values are strings. */
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected static ValueListLiteral(field: EntityFieldInfo, value: string): string {
    return field.NeedsQuotes ? `'${EntitySubClassGeneratorBase.EscapeSingleQuotes(value)}'` : value;
  }

  /**
   * Emits `{Field}_Object` / `{Field}_EnsureObject()` for every FK field whose
   * `EmbeddedRecord` column holds a config object.
   *
   * RelatedEntity and the FK field name come from the row (`RelatedEntityID`, `Name`),
   * not the JSON. `AllowsNull` on the same row decides the getter's nullability.
   *
   * @param entity - The entity being generated.
   * @returns The declarations block, or an empty string when none are declared.
   */
  public static GenerateEmbeddedRecords(entity: EntityInfo): string {
    const declared = (entity.Fields ?? []).filter(
      f => f.EmbeddedRecord && String(f.EmbeddedRecord).trim().length > 0,
    );
    if (declared.length === 0) {
      return '';
    }

    const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
    const blocks: string[] = [];
    const seen = new Set<string>();

    for (const field of declared) {
      const config = EntitySubClassGeneratorBase.ParseEmbeddedRecordConfig(entity, field);
      if (!config) {
        continue;
      }
      const nameKey = `${field.Name}_Object`.toLowerCase();
      if (seen.has(nameKey)) {
        logError(
          `[EmbeddedRecord] ${entity.Name}.${field.Name}: duplicate generated name '${field.Name}_Object'; skipping.`,
        );
        continue;
      }
      seen.add(nameKey);
      const related = field.RelatedEntityID ? md.EntityByID(field.RelatedEntityID) : undefined;
      if (!related) {
        logError(
          `[EmbeddedRecord] ${entity.Name}.${field.Name}: RelatedEntityID is missing or unknown; skipping.`,
        );
        continue;
      }
      blocks.push(EntitySubClassGeneratorBase.RenderEmbeddedRecord(entity, field, related, config));
    }

    return blocks.length > 0 ? '\n' + blocks.join('\n') : '';
  }

  /**
   * Emits strongly-typed hierarchy traversal helper methods (`GetDescendants`, `GetAncestors`, `GetChildren`)
   * for entities with recursive self-referencing foreign keys.
   *
   * @param entity - The entity being generated.
   * @param sClassName - The generated subclass name.
   * @returns The generated methods block, or an empty string when the entity has no recursive FKs.
   */
  public static GenerateHierarchyMethods(entity: EntityInfo, sClassName: string): string {
    const recursiveFKs = (entity.Fields ?? []).filter(
      f => f.RelatedEntityID != null && (UUIDsEqual(f.RelatedEntityID, entity.ID) || f.RelatedEntity === entity.Name) && !f.IsVirtual && f.IsHierarchy === true
    );
    if (recursiveFKs.length === 0) {
      return '';
    }

    if (entity.PrimaryKeys.length !== 1) {
      LogWarning(
        `[Hierarchy] Entity '${entity.Name}' has ${recursiveFKs.length} hierarchy foreign key(s) ` +
        `(${recursiveFKs.map(f => f.Name).join(', ')}), but has ${entity.PrimaryKeys.length} primary key fields. ` +
        `MemberJunction hierarchy traversal requires a single-column primary key; skipping subclass hierarchy methods.`
      );
      return '';
    }

    const methods: string[] = [];

    for (const field of recursiveFKs) {
      const fieldName = field.Name;
      const rootField = `Root${fieldName}`;
      const depthField = `${fieldName}Depth`;
      const pathField = `${fieldName}Path`;

      const isPrimaryHierarchy = recursiveFKs.length === 1 || fieldName === 'ParentID';

      // For primary hierarchies (e.g. ParentID), BaseEntity already provides strongly-typed
      // GetDescendants<T = this>(), GetAncestors<T = this>(), and GetChildren<T = this>().
      // We only generate named helper methods for non-primary hierarchy fields (e.g. ManagerID).
      if (isPrimaryHierarchy) {
        continue;
      }

      methods.push(`
  /**
   * Retrieves all descendant records in the ${fieldName} hierarchy under this record using a single RunView query.
   * @param maxDepth Optional maximum relative depth to retrieve.
   * @returns Array of descendant entity instances ordered by hierarchy depth.
   */
  public async Get${fieldName}Descendants<T extends BaseEntity = this>(maxDepth?: number): Promise<T[]> {
    return this.GetDescendants<T>({ parentFieldName: '${fieldName}', maxDepth });
  }

  /**
   * Retrieves all ancestor records in the ${fieldName} hierarchy from the top-level root down to this record using a single RunView query.
   * @returns Array of ancestor entity instances ordered from root down to parent.
   */
  public async Get${fieldName}Ancestors<T extends BaseEntity = this>(): Promise<T[]> {
    return this.GetAncestors<T>('${fieldName}');
  }

  /**
   * Retrieves all direct child records in the ${fieldName} hierarchy of this record using a single RunView query.
   * @returns Array of direct child entity instances.
   */
  public async Get${fieldName}Children<T extends BaseEntity = this>(): Promise<T[]> {
    return this.GetChildren<T>('${fieldName}');
  }`);
    }

    return methods.length > 0 ? '\n' + methods.join('\n') : '';
  }

  /**
   * One peer class that must be imported because it is referenced by an embed or
   * related-record collection and is not being emitted in this file.
   */
  public static CollectPeerClassImports(
    entity: EntityInfo,
    localClassNames: Set<string>,
    config?: ConfigInfo,
  ): PeerClassImport[] {
    const owningSchema = (entity.SchemaName ?? '').trim();
    if (!owningSchema) {
      throw new Error(
        `[CodeGen] entity import: entity '${entity.Name}' has no SchemaName; cannot resolve peer import packages.`,
      );
    }

    const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
    const byClass = new Map<string, string>();

    const addPeer = (className: string | undefined, relatedSchema: string | undefined, context: string) => {
      if (!className || className === 'BaseEntity') {
        return;
      }
      if (localClassNames.has(className)) {
        return;
      }
      const schema = (relatedSchema ?? '').trim();
      if (!schema) {
        throw new Error(
          `[CodeGen] entity import: ${context} refers to class '${className}' but the related entity has no SchemaName. ` +
          `CodeGen cannot pick an npm package to import it from.`,
        );
      }
      const packageName = ResolveEntityImportPackage(schema, owningSchema, config);
      const existing = byClass.get(className);
      if (existing && existing !== packageName) {
        throw new Error(
          `[CodeGen] entity import: class '${className}' resolved to both '${existing}' and '${packageName}' on entity '${entity.Name}'.`,
        );
      }
      byClass.set(className, packageName);
    };

    for (const field of (entity.Fields ?? []).filter(
      (f) => f.EmbeddedRecord && String(f.EmbeddedRecord).trim().length > 0 && f.RelatedEntityID,
    )) {
      const related = md.EntityByID?.(field.RelatedEntityID);
      if (!related) {
        continue;
      }
      addPeer(
        `${related.ClassName}Entity`,
        related.SchemaName,
        `${entity.Name}.${field.Name} (embedded record)`,
      );
    }

    for (const relationship of (entity.RelatedEntities ?? []).filter(
      (r) => r.RelatedRecordCollection && r.RelatedRecordCollection.trim().length > 0,
    )) {
      const parsed = EntitySubClassGeneratorBase.ParseRelatedRecordCollectionConfig(entity, relationship);
      if (!parsed) {
        continue;
      }
      const relatedBase = relationship.RelatedEntityClassName?.trim();
      if (!relatedBase) {
        continue;
      }
      let related: { SchemaName?: string } | undefined;
      if (relationship.RelatedEntityID && typeof md.EntityByID === 'function') {
        related = md.EntityByID(relationship.RelatedEntityID);
      }
      if (!related && relationship.RelatedEntity && typeof md.EntityByName === 'function') {
        related = md.EntityByName(relationship.RelatedEntity);
      }
      addPeer(
        `${relatedBase}Entity`,
        related?.SchemaName,
        `${entity.Name} → ${relationship.RelatedEntity} (related-record collection)`,
      );
    }

    return [...byClass.entries()].map(([className, packageName]) => ({ className, packageName }));
  }

  /**
   * Groups peer imports into one `import { A, B } from 'pkg'` line per npm package.
   * `@memberjunction/core-entities` is emitted first; remaining packages are alphabetical.
   */
  public static FormatPeerImportStatements(imports: PeerClassImport[]): string[] {
    const byPackage = new Map<string, Set<string>>();
    for (const item of imports) {
      if (!item.className || !item.packageName) {
        continue;
      }
      let set = byPackage.get(item.packageName);
      if (!set) {
        set = new Set();
        byPackage.set(item.packageName, set);
      }
      set.add(item.className);
    }
    const packages = [...byPackage.keys()].sort((a, b) => {
      if (a === '@memberjunction/core-entities') return -1;
      if (b === '@memberjunction/core-entities') return 1;
      return ordinalCompare(a, b);
    });
    return packages.map((pkg) => {
      const names = [...byPackage.get(pkg)!].sort((a, b) => ordinalCompare(a, b));
      return `import { ${names.join(', ')} } from '${pkg}';\n`;
    });
  }

  /**
   * @deprecated Use {@link CollectPeerClassImports} + {@link FormatPeerImportStatements}.
   * Kept so existing call sites still compile; includes related-record collections as well as embeds.
   */
  public static CollectEmbeddedImports(entity: EntityInfo, localClassNames: Set<string>, config?: ConfigInfo): string[] {
    return EntitySubClassGeneratorBase.FormatPeerImportStatements(
      EntitySubClassGeneratorBase.CollectPeerClassImports(entity, localClassNames, config),
    );
  }

  /**
   * Parses and validates one field's `EmbeddedRecord` JSON.
   * Invalid metadata is skipped with a logged error rather than throwing.
   */
  public static ParseEmbeddedRecordConfig(
    entity: EntityInfo,
    field: EntityFieldInfo,
  ): EmbeddedRecordConfig | null {
    const label = `${entity.Name}.${field.Name}`;
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(field.EmbeddedRecord));
    } catch (e) {
      logError(
        `[EmbeddedRecord] ${label}: EmbeddedRecord is not valid JSON ` +
        `(${e instanceof Error ? e.message : String(e)}); skipping.`,
      );
      return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      logError(`[EmbeddedRecord] ${label}: expected a JSON object; skipping.`);
      return null;
    }
    const config = parsed as EmbeddedRecordConfig;
    const clearModes = ['delete', 'orphan', 'refuse'];
    if (config.OnClear && !clearModes.includes(config.OnClear)) {
      logError(`[EmbeddedRecord] ${label}: invalid OnClear '${config.OnClear}'; skipping.`);
      return null;
    }
    const nestedModes = ['inherit', 'related'];
    if (config.LoadNested && !nestedModes.includes(config.LoadNested)) {
      logError(`[EmbeddedRecord] ${label}: invalid LoadNested '${config.LoadNested}'; skipping.`);
      return null;
    }
    const emittedName = field.CodeName ? safeCodeName(field) : field.Name;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(emittedName)) {
      logError(`[EmbeddedRecord] ${label}: emitted name '${emittedName}' is not a valid TypeScript identifier; skipping.`);
      return null;
    }
    return config;
  }

  /**
   * Renders the private companion plus the public `{Field}_Object` / `{Field}_EnsureObject` API.
   */
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected static RenderEmbeddedRecord(
    entity: EntityInfo,
    field: EntityFieldInfo,
    related: EntityInfo,
    config: EmbeddedRecordConfig,
  ): string {
    const relatedClass = `${related.ClassName}Entity`;
    const getterType = field.AllowsNull ? `${relatedClass} | null` : relatedClass;
    const code = field.CodeName ? safeCodeName(field) : field.Name;
    const lines: string[] = [
      `ForeignKeyField: '${EntitySubClassGeneratorBase.EscapeSingleQuotes(field.Name)}'`,
      `RelatedEntity: '${EntitySubClassGeneratorBase.EscapeSingleQuotes(related.Name)}'`,
    ];
    if (config.OnClear) {
      lines.push(`OnClear: '${config.OnClear}'`);
    }
    if (config.LoadNested) {
      lines.push(`LoadNested: '${config.LoadNested}'`);
    }
    const requiredNote = field.AllowsNull
      ? ` Null until ${code}_EnsureObject() or Load() finds a value.`
      : ` Always present after GetEntityObject / NewRecord.`;

    return `
  /**
  * Embedded record: ${related.Name}
  *
  * 1:1 peer joined by this record's ${field.Name}. Loaded and saved with this
  * ${entity.Name} record — see packages/MJCore/docs/embedded-records.md.
  * Declared by EntityField.EmbeddedRecord on '${entity.Name}.${field.Name}'; edit that row, not this file.
  *${requiredNote}
  */
  private readonly __emb_${code} = this.DeclareEmbeddedRecord<${relatedClass}>({
      ${lines.join(',\n        ')},
  });
  public get ${code}_Object(): ${getterType} {
      return this.__emb_${code}.Value${field.AllowsNull ? '' : '!'};
  }
  public ${code}_EnsureObject(): ${relatedClass} {
      return this.__emb_${code}.Ensure();
  }
`;
  }

  /**
   * Finds the source parent entity for an IS-A inherited field by walking the parent chain.
   * Returns the name of the parent entity that originally defines the field (as a non-virtual column).
   */
  protected getISAFieldSourceEntity(entity: EntityInfo, field: EntityFieldInfo): string {
    for (const parent of entity.ParentChain) {
      const parentField = parent.Fields.find(
        pf => pf.Name === field.Name && !pf.IsVirtual
      );
      if (parentField) {
        return parent.Name;
      }
    }
    // Fallback: return the immediate parent entity name
    return entity.ParentEntityInfo?.Name ?? 'parent entity';
  }

  public async LogAndGenerateValidateFunction(pool: CodeGenConnection, entity: EntityInfo, skipDBUpdate: boolean): Promise<string | null> {
    // first generate the validate function
    const ret = this.GenerateValidateFunction(entity);
    if (ret && ret.code) {
      // logging the generated function means that we want to EMIT SQL that will update the EntityField table for the fields that had emitted validation functions
      // so that we have a record of what was generated
      // we need to update the database for each of the generated field validators where there was a change in the CHECK constraint for the generation results
      const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
      const entityFieldsEntityID = md.EntityByName('MJ: Entity Fields')?.ID;
      const entitiesEntityID = md.EntityByName('MJ: Entities')?.ID;

      if (!skipDBUpdate) {
        // only do the database update stuff if we are not skipping the DB update, of course the .justGenerated flag SHOULD be false in all of the records
        // we have in the ret.validators array but this is an explicit flag to ensure we don't even bother checking
        // Build SQL through the dialect rather than hardcoding T-SQL syntax — `[brackets]` and
        // `GETUTCDATE()` are SS-only and PG's strict parser rejects both.
        const dialect = pool.Dialect;
        const qi = (n: string) => dialect.QuoteIdentifier(n);
        const lit = (v: string) => dialect.QuoteStringLiteral(v);
        const provider = ResolveCodeGenDatabaseProvider(DbPlatform());
        // GeneratedCode.GeneratedAt is TIMESTAMPTZ on PG: use SpecialDateTimestampUTC (`NOW()`) when the
        // resolved provider matches the pool dialect, falling back safely for partial test mocks.
        const utcNow =
          provider.PlatformKey === dialect.PlatformKey && provider.SpecialDateTimestampUTC
            ? provider.SpecialDateTimestampUTC
            : (dialect.PlatformKey === 'postgresql' ? 'NOW()' : dialect.CurrentTimestampUTC());
        const generatedCodeTbl = dialect.QuoteSchema(MjCoreSchema(), 'GeneratedCode');
        const generatedCodeCatsView = dialect.QuoteSchema(MjCoreSchema(), 'vwGeneratedCodeCategories');
        const validatorCodeCategoryID = `(SELECT ${qi('ID')} FROM ${generatedCodeCatsView} WHERE ${qi('Name')}=${lit('CodeGen: Validators')})`;

        let sSQL: string  = '';
        const justGenerated = ret.validators.filter((f) => f.wasGenerated);
        if (justGenerated.length > 0) {
          CodeGenReporter.Instance.counter('ai.validatorCalls', justGenerated.length);
        }
        for (const v of justGenerated) {
          // only update the DB for the fields that were actually generated/regenerated, otherwise not needed
          const f = entity.Fields.find((f) => f.Name.trim().toLowerCase() === v.fieldName?.trim().toLowerCase());
          sSQL += `-- CHECK constraint for ${entity.Name}${f ? ': Field: ' + f.Name : ' @ Table Level'} was newly set or modified since the last generation of the validation function, the code was regenerated and updating the GeneratedCode table with the new generated validation function\n`;
          if (v.generatedCodeId) {
            // need to update the existing record in the __mj.GeneratedCode table
            sSQL += `UPDATE ${generatedCodeTbl} SET
                        ${qi('Source')}=${lit(v.sourceCheckConstraint)},
                        ${qi('Code')}=${lit(v.functionText)},
                        ${qi('Description')}=${lit(v.functionDescription)},
                        ${qi('Name')}=${lit(v.functionName)},
                        ${qi('GeneratedAt')}=${utcNow},
                        ${qi('GeneratedByModelID')}=${lit(v.aiModelID)}
                     WHERE
                        ${qi('ID')}=${lit(v.generatedCodeId)};\n\n`;
          }
          else {
            // need to create a row inside the __mj.GeneratedCode table with literal host-stable ID
            const linkedEntityID = f ? entityFieldsEntityID : entitiesEntityID;
            const linkedRecordPK = f ? f.ID : entity.ID;
            const newGeneratedCodeId = uuidv4();
            v.generatedCodeId = newGeneratedCodeId;
            // Every table-level validator links to the entity row, so its guard also names the validator.
            const nameMatch = f ? '' : ` AND ${qi('Name')} = ${lit(v.functionName)}`;
            const checkQuery = `SELECT 1 FROM ${generatedCodeTbl} WHERE ${qi('CategoryID')} = ${validatorCodeCategoryID} AND ${qi('LinkedEntityID')} = ${lit(linkedEntityID ?? '')} AND ${qi('LinkedRecordPrimaryKey')} = ${lit(linkedRecordPK)}${nameMatch}`;
            const insertSQL = `INSERT INTO ${generatedCodeTbl} (${qi('ID')}, ${qi('CategoryID')}, ${qi('GeneratedByModelID')}, ${qi('GeneratedAt')}, ${qi('Language')}, ${qi('Status')}, ${qi('Source')}, ${qi('Code')}, ${qi('Description')}, ${qi('Name')}, ${qi('LinkedEntityID')}, ${qi('LinkedRecordPrimaryKey')})
VALUES (${lit(newGeneratedCodeId)}, ${validatorCodeCategoryID}, ${lit(v.aiModelID)}, ${utcNow}, ${lit('TypeScript')}, ${lit('Approved')}, ${lit(v.sourceCheckConstraint)}, ${lit(v.functionText)}, ${lit(v.functionDescription)}, ${lit(v.functionName)}, ${lit(linkedEntityID ?? '')}, ${lit(linkedRecordPK)})`;
            sSQL += `${provider.conditionalInsertSQL(checkQuery, insertSQL)};\n\n`;
          }
        }

        // now Log and Execute the SQL
        if (sSQL.trim().length > 0) {
          try {
            await SQLLogging.LogSQLAndExecute(pool, sSQL, `Generated Validation Functions for ${entity.Name}`, false);
          }
          catch (e) {
            logError(`Error logging and executing SQL for ${entity.Name}: ${e}`);
          }
        }
      }

      return ret.code;
    }
    else {
      return null;
    }
  }
  /**
   * The `Validate()` contributions of an entity's opted-in JSONType fields: one
   * `this.ValidateJSONField(...)` call per field (structural Zod schema, then the field's `@CHECK`
   * rules) and one doc line per field. Empty when no field is opted in — the common case, in which
   * generated output is exactly what it was before JSONType validation existed.
   *
   * Fields that are read-only, or that are IS-A parent fields mirrored onto a child, are skipped: the
   * former cannot be written, and the latter are validated by the parent's own generated `Validate()`.
   *
   * SQL `@CHECK` rules are emitted from translations already resolved by CodeGen's metadata phase
   * (`ManageMetadataBase.GeneratedJSONValidators`); one with no translation is skipped with a warning.
   */
  protected buildJSONValidation(entity: EntityInfo): { Calls: string[]; DocLines: string[] } {
    const calls: string[] = [];
    const docLines: string[] = [];
    const prefix = `${entity.ClassName}Entity`;
    const translations = this.collectJSONTranslations();
    for (const field of SortBySequenceAndCreatedAt(entity.Fields)) {
      const isISAParentField = field.IsVirtual && field.AllowUpdateAPI && entity.IsChildType;
      const model = field.ReadOnly || isISAParentField ? null : EntitySubClassGeneratorBase.GetOptedInJSONModel(field, entity.Name);
      if (!model) {
        continue;
      }
      const isArray = field.JSONTypeIsArray === true;
      const ruleSet = BuildJSONRuleSet(model, prefix, prefix, isArray, translations, entity.Name);
      ruleSet.Errors.forEach((message) => logError(`[JSONType] ${entity.Name}.${field.Name}: ${message}`));
      ruleSet.Missing.forEach((rule) => LogWarning(`[JSONType] ${entity.Name}.${field.Name}: SQL @CHECK on ${rule.Path} ('${rule.NormalizedText}') has no generated validator and is not emitted`));
      const root = JSONSchemaConstName(prefix, model.RootName);
      const schema = isArray ? `z.array(${root})` : root;
      const rules = ruleSet.Source ? ruleSet.Source.split('\n').map((l, i) => (i === 0 ? l : `        ${l}`)).join('\n') : 'null';
      calls.push(`        this.ValidateJSONField(${JSON.stringify(field.Name)}, ${schema}, ${rules}, '${model.Severity}', result);`);
      docLines.push(`    * * ${field.Name}: JSON structure${ruleSet.Source ? ' and @CHECK rules' : ''} (@mjValidate${model.Severity === 'Warning' ? ' warn' : ''})`);
    }
    return { Calls: calls, DocLines: docLines };
  }

  /** Key → translation for every resolved SQL `@CHECK` of the run. Tolerates a manage-metadata that predates them. */
  private collectJSONTranslations(): Map<string, JSONCheckTranslation> {
    const resolved: JSONValidatorResult[] = ManageMetadataBase.GeneratedJSONValidators ?? [];
    return new Map(resolved.map((r) => [r.Key, { Description: r.FunctionDescription, Body: r.FunctionText }]));
  }

  /**
   * Keeps one validator per CHECK constraint source (#5834). Two stored `GeneratedCode` rows can
   * carry the same constraint under different function names (an app's pinned row beside the one
   * CodeGen generated earlier); emitting both would run the same check twice. The key is the field
   * (or table level) plus the constraint text; the first validator in the given order is kept and
   * the dropped rows' GeneratedCode IDs are logged so they can be cleaned up.
   *
   * @param entityName - Entity name, for the warning.
   * @param validators - The entity's validators, already in emit order.
   * @returns The validators with later same-source duplicates removed.
   */
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected static DedupeValidatorsBySource(entityName: string, validators: ValidatorResult[]): ValidatorResult[] {
    const firstBySource = new Map<string, { Kept: ValidatorResult; Dropped: ValidatorResult[] }>();
    const result: ValidatorResult[] = [];
    for (const v of validators) {
      const key = `${v.fieldName ? v.fieldName.trim().toLowerCase() : ''}\u0000${(v.sourceCheckConstraint ?? '').trim()}`;
      const existing = firstBySource.get(key);
      if (existing) {
        existing.Dropped.push(v);
      } else {
        firstBySource.set(key, { Kept: v, Dropped: [] });
        result.push(v);
      }
    }
    for (const { Kept, Dropped } of firstBySource.values()) {
      if (Dropped.length === 0) continue;
      const ids = Dropped.map((v) => v.generatedCodeId || '(unsaved)').join(', ');
      LogWarning(`${entityName}${Kept.fieldName ? '.' + Kept.fieldName : ' (table level)'}: ${Dropped.length + 1} generated validators share one CHECK constraint; emitting ${Kept.functionName} (GeneratedCode ${Kept.generatedCodeId || '(unsaved)'}) and dropping GeneratedCode ${ids}. Delete the dropped rows to stop this warning.`);
    }
    return result;
  }

  public GenerateValidateFunction(entity: EntityInfo): null | { code: string, validators: ValidatorResult[] } {
    // go through the ManageMetadataBase.generatedFieldValidators to see if we have anything to generate
    const unsortedValidators = ManageMetadataBase.generatedValidators.filter((f) => f.entityName.trim().toLowerCase() === entity.Name.trim().toLowerCase());
    const sortedValidators = unsortedValidators.sort((a, b) => {
      // sort by field name, then by function name, then by generatedCodeId as last-resort tiebreaker
      if (a.fieldName && b.fieldName) {
        const cmp = ordinalCompare(a.fieldName, b.fieldName) || ordinalCompare(a.functionName, b.functionName);
        if (cmp !== 0) return cmp;
      } else if (a.fieldName) {
        return -1; // a comes first
      } else if (b.fieldName) {
        return 1; // b comes first
      } else {
        const cmp = ordinalCompare(a.functionName, b.functionName); // both are table-level, sort by function name
        if (cmp !== 0) return cmp;
      }
      // last-resort tiebreaker for absolute determinism
      return ordinalCompare(a.generatedCodeId, b.generatedCodeId);
    });

    // Deduplicate by functionName — duplicate GeneratedCode records can exist if the view JOIN
    // previously failed to match (e.g., whitespace differences in CHECK constraint text).
    // Keep the first occurrence of each functionName (which is the earliest by sort order).
    const seenFunctionNames = new Set<string>();
    const validators = EntitySubClassGeneratorBase.DedupeValidatorsBySource(entity.Name, sortedValidators).filter((v) => {
      if (seenFunctionNames.has(v.functionName)) {
        return false;
      }
      seenFunctionNames.add(v.functionName);
      return true;
    });

    const jsonValidation = this.buildJSONValidation(entity);

    if (validators.length === 0 && jsonValidation.Calls.length === 0) {
      return null;
    }
    else {
      // Property names of UUID and binary fields, so generated validators use UUIDsEqual (#3984)
      // and decoded base64 byte length via TryBase64ToBytes for varbinary/bytea columns.
      const uuidFieldNames = new Set((entity.Fields ?? []).filter((ef) => ef.IsUniqueIdentifier).map((ef) => safeCodeName(ef)));
      const binaryFieldNames = new Set((entity.Fields ?? []).filter((ef) => ef.IsBinaryFieldType).map((ef) => safeCodeName(ef)));
      const validationFunctions = validators.map((f) => {
        // output the function text and the function description in a JSDoc block

        const normalizedText = NormalizeGeneratedValidatorText(f.functionText, `${f.functionName} on entity '${entity.Name}'`);
        const cleansedText = RewriteBinaryLengthAccess(
          RewriteUUIDComparisons(normalizedText, uuidFieldNames),
          binaryFieldNames,
        );
        // next up, format the function text to have proper indentation with 4 spaces preceding the start of each line
        const formattedText = cleansedText.split('\n').map((l) => `    ${l}`).join('\n');

        return `    /**
    * ${EntitySubClassGeneratorBase.SanitizeDescription(f.functionDescription)}
    * @param result - the ValidationResult object to add any errors or warnings to
    * @public
    * @method
    */
${formattedText}`
      }).join('\n\n')

      const ret = `    /**
    * Validate() method override for ${entity.Name} entity. This is an auto-generated method that invokes the generated validators for this entity for the following fields:
${[...validators.map((f) => `    * * ${f.fieldName ? f.fieldName : 'Table-Level'}: ${EntitySubClassGeneratorBase.SanitizeDescription(f.functionDescription)}`), ...jsonValidation.DocLines].join('\n')}
    * @public
    * @method
    * @override
    */
    public override Validate(): ValidationResult {
        const result = super.Validate();
${[...validators.map((f) => `        this.${f.functionName}(result);`), ...jsonValidation.Calls].join('\n')}
        result.Success = result.Success && ${jsonValidation.Calls.length > 0 ? '!result.Errors.some((e) => e.Type === ValidationErrorType.Failure)' : '(result.Errors.length === 0)'};

        return result;
    }
${validationFunctions.length > 0 ? '\n' + validationFunctions : ''}`
      return {code: ret, validators: validators};
  }
}

  /**
   * Collects the exported structural Zod consts of a field bound to an opted-in JSONType (nothing for
   * a field that is not opted in). The consts are used ONLY by the generated `Validate()` and by
   * consumers that want to `z.infer` / `safeParse` the object shape; the field's own column entry in
   * `<Entity>Schema` stays `z.any()` because the column's value everywhere (Get, GetAll, LoadFromData,
   * GraphQL, raw rows) is JSON TEXT, and the typed object view is the `<Field>Object` accessor. `consts`
   * is keyed by const name, so a declaration reached from several fields or definitions is emitted
   * once. Constructs Zod cannot express are reported here as warnings and become unchecked sub-trees;
   * they never fail the run.
   */
  protected collectStructuralJSONSchema(entity: EntityInfo, field: EntityFieldInfo, consts: Map<string, string>): void {
    const model = EntitySubClassGeneratorBase.GetOptedInJSONModel(field, entity.Name);
    if (!model) {
      return;
    }
    const prefix = `${entity.ClassName}Entity`;
    const converted = GenerateJSONTypeZod(model, prefix);
    for (const warning of converted.Warnings) {
      LogWarning(`[JSONType] ${entity.Name}.${field.Name}: ${warning}`);
    }
    for (const orphan of FindUnattachedTagComments(model)) {
      LogWarning(`[JSONType] ${entity.Name}.${field.Name}: a comment carrying tags is attached to nothing and its tags are ignored — start the comment on its own line, not on the line of the opening '{' (${orphan})`);
    }
    for (const [name, source] of converted.Consts) {
      const existing = consts.get(name);
      if (existing === undefined) {
        consts.set(name, source);
      } else if (existing !== source) {
        // Same prefixed name, different shape: two definitions on this entity declare the type differently.
        logError(`[JSONType] ${entity.Name}.${field.Name}: '${name}' is declared differently by another JSONType definition on this entity; the first declaration's schema is used. Give the types distinct names.`);
      }
    }
  }

  /** Both split and monolithic files share one factory. Standalone snippets remain self-contained. */
  private assembleEntitySchemas(entities: EntityInfo[]): string {
    const schemas = entities.map(entity => this.GenerateSchemaAndType(entity, true)).join('');
    if (!schemas) return '';
    return `/**
 * Keep a regular ZodObject while deferring field construction. Memoize the
 * shape because Zod can invoke its factory again on every .shape access.
 */
function deferredEntitySchema<Fields extends z.ZodRawShape>(build: () => ReturnType<typeof z.object<Fields>>) {
  type Schema = ReturnType<typeof build>;
  // Hosts without Zod 3's late.object keep ordinary eager construction.
  const lazyCreate = (z.ZodObject as typeof z.ZodObject & { lazycreate?: (shape: () => Fields) => Schema }).lazycreate;
  let fields: Fields | undefined;
  return lazyCreate ? lazyCreate(() => fields ??= build().shape) : build();
}

${schemas}`;
  }

  public GenerateSchemaAndType(entity: EntityInfo, deferFields = false): string {
    let content: string = '';
    if (entity.PrimaryKeys.length === 0) {
      logStatus(`SKIPPING SCHEMA GENERATION: Entity ${entity.Name} has no primary keys in metadata. If using soft primary keys, ensure metadata was refreshed after applySoftPKFKConfig().`);
    } else {
      // Sort fields by Sequence, then by __mj_CreatedAt for consistent ordering
      const sortedFields = SortBySequenceAndCreatedAt(entity.Fields);
      
      const jsonSchemaConsts = new Map<string, string>();
      const fields: string = sortedFields.map((e) => {
        let values: string = '';
        let valueList: string = '';
        if (e.ValueListType && e.ValueListType.length > 0 && e.ValueListType.trim().toLowerCase() !== 'none') {
          // Sort by Sequence to ensure consistent ordering in comments
          const sortedValues = SortBySequenceAndCreatedAt([...e.EntityFieldValues]);
          values = sortedValues.map(
            (v) => `\n    *   * ${v.Value}${v.Description && v.Description.length > 0 ? ' - ' + v.Description : ''}`
          ).join('');
          valueList = `\n    * * Value List Type: ${e.ValueListType}\n    * * Possible Values ` + values;
        }
        // JSONType fields ALWAYS use z.any() in the entity Zod schema (the column value is JSON text).
        // A type that opted in with @mjValidate additionally gets exported structural schema consts,
        // converted from the type's AST, that Validate() uses to check the parsed shape.
        const hasJSONType = e.JSONType && e.JSONType.trim().length > 0;
        let typeString: string = `${TypeScriptTypeFromSQLType(e.Type).toLowerCase()}()` + (e.AllowsNull ? '.nullable()' : '');
        if (hasJSONType) {
          typeString = `any()${e.AllowsNull ? '.nullable()' : ''}`;
          this.collectStructuralJSONSchema(entity, e, jsonSchemaConsts);
        } else if (emitsValueListUnion(e)) {
          // construct a typeString that is a union of the possible values
          // Sort deterministically by Sequence, CreatedAt, then Value to prevent flip-flopping across runs
          const sortedValues = SortBySequenceAndCreatedAt([...e.EntityFieldValues]);
          // z.union() requires at least 2 members. When there's only one allowed
          // value (single-value CHECK constraint), emit z.literal() directly.
          const literals = sortedValues.map((v) => `z.literal(${EntitySubClassGeneratorBase.ValueListLiteral(e, v.Value)})`);
          typeString = literals.length === 1
            ? literals[0].substring(2) // strip leading 'z.' since caller prepends it
            : `union([${literals.join(', ')}])`;
          if (e.ValueListTypeEnum === EntityFieldValueListType.ListOrUserEntry) {
            // special case becuase a user can enter whatever they want
            typeString += `.or(z.${TypeScriptTypeFromSQLType(e.Type)}()) `;
          }

          // finally, add the null type if it allows null
          if (e.AllowsNull) {
            typeString += '.nullable()';
          }
        }
        let sRet: string = `    ${safeCodeName(e)}: z.${typeString}.describe(\`\n${this.GenerateZodDescription(e, entity)}\`),`;
        return sRet;
      }).join('\n');

      const schemaName: string = `${entity.ClassName}Schema`;
      const jsonSchemaBlock = jsonSchemaConsts.size > 0 ? `\n${Array.from(jsonSchemaConsts.values()).join('\n\n')}\n` : '';
      // Keep the field lines and z.object block recognizable by the generated-schema readers.
      // Only this side-effect-free factory can be dropped by bundlers. Entity registrations must run.
      const definition = deferFields
        ? `/* @__PURE__ */ deferredEntitySchema(() => {
  return z.object({
${fields}
  });
})`
        : `z.object({
${fields}
})`;
      content = `${jsonSchemaBlock}
/**
 * zod schema definition for the entity ${entity.Name}
 */
export const ${schemaName} = ${definition};

export type ${entity.ClassName}EntityType = z.infer<typeof ${schemaName}>;
`;
    }

    return content;
  }

  /**
   * Generates the description string for a Zod schema field, including field metadata,
   * value list documentation, and JSONType annotations with entity-prefixed type names.
   * @param entityField - The entity field to generate a description for
   * @param entity - Optional entity context, used to compute the entity-prefixed JSONType name
   * @returns A formatted description string for the Zod `.describe()` call
   */
  public GenerateZodDescription(entityField: EntityFieldInfo, entity?: EntityInfo): string {
    let result: string = '';

    let valueList: string = '';
    if (entityField.ValueListType && entityField.ValueListType.length > 0 && entityField.ValueListType.trim().toLowerCase() !== 'none') {
      // Sort by Sequence to ensure consistent ordering in comments
      const sortedValues = SortBySequenceAndCreatedAt([...entityField.EntityFieldValues]);
      let values = sortedValues.map(
        (v) => `\n    *   * ${EntitySubClassGeneratorBase.EscapeTemplateLiteralText(v.Value)}${v.Description && v.Description.length > 0 ? ' - ' + EntitySubClassGeneratorBase.SanitizeDescription(v.Description) : ''}`
      ).join('');
      valueList = `\n    * * Value List Type: ${entityField.ValueListType}\n    * * Possible Values ` + values;
    }

    result += `        * * Field Name: ${entityField.Name}${entityField.DisplayName && entityField.DisplayName.length > 0 ? '\n        * * Display Name: ' + entityField.DisplayName : ''}\n`;
    let jsonTypeAnnotation = '';
    if (entityField.JSONType && entityField.JSONType.trim().length > 0) {
        const prefix = entity ? `${entity.ClassName}Entity_` : '';
        const prefixedName = `${prefix}${entityField.JSONType.trim()}`;
        jsonTypeAnnotation = entityField.JSONTypeIsArray
            ? `\n        * * JSON Type: Array<${prefixedName}>`
            : `\n        * * JSON Type: ${prefixedName}`;
    }
    result += `        * * SQL Data Type: ${entityField.SQLFullType}${entityField.RelatedEntity ? '\n        * * Related Entity/Foreign Key: ' + entityField.RelatedEntity + ' (' + entityField.RelatedEntityBaseView + '.' + entityField.RelatedEntityFieldName + ')' : ''}${entityField.DefaultValue && entityField.DefaultValue.length > 0 ? '\n        * * Default Value: ' + entityField.DefaultValue : ''}${jsonTypeAnnotation}${valueList}${entityField.Description && entityField.Description.length > 0 ? '\n        * * Description: ' + EntitySubClassGeneratorBase.SanitizeDescription(entityField.Description) : ''}`;
    return result;
  }

}
