/**
 * @fileoverview Main entry point for the MemberJunction CodeGen Library.
 *
 * This package provides comprehensive code generation capabilities for the MemberJunction platform,
 * including:
 *
 * **Configuration Management:**
 * - Configuration file parsing and validation
 * - Database connection management
 *
 * **Database Operations:**
 * - Schema introspection and metadata management
 * - SQL script generation (views, procedures, indexes)
 * - Database schema JSON export
 *
 * **Code Generation:**
 * - TypeScript entity classes with Zod validation
 * - Angular components and forms
 * - GraphQL resolvers and schemas
 * - Action subclasses for business logic
 *
 * **Utilities:**
 * - Status logging and error handling
 * - Command execution
 * - System integrity checks
 *
 * @example
 * ```typescript
 * import { RunCodeGenBase, initializeConfig } from '@memberjunction/codegen-lib';
 *
 * // Initialize configuration
 * const config = initializeConfig(process.cwd());
 *
 * // Run code generation
 * const codeGen = new RunCodeGenBase();
 * await codeGen.Run();
 * ```
 */

// Configuration exports
export { InitializeConfig, initializeConfig } from './Config/config'
export * from './Config/config'
export * from './Config/db-connection'
export * from './Config/pg-connection'

// Database exports
export * from './Database/codeGenDatabaseProvider'
export * from './Database/providers/sqlserver/SQLServerCodeGenProvider'
export * from './Database/providers/sqlserver/SQLServerCodeGenConnection'
export * from './Database/providers/postgresql/PostgreSQLCodeGenProvider'
export * from './Database/providers/postgresql/PostgreSQLCodeGenConnection'
export * from './Database/dbSchema'
export * from './Database/manage-metadata'
export * from './Database/sql_codegen'
export { EntitiesNotInExcludedSchemas } from './Database/schema-filters'
export * from './Database/isa-validation'
export * from './Database/sqlPassFailures'
export * from './Database/sql'
export * from './Database/schema-scope'
export * from './Database/exclude-tables'
export * from './Database/reconcileRLSEnforcement'
export * from './Database/recordAccessTemplateCompiler'
export * from './Database/recordAccessTriggerCompiler'
export * from './Config/schema-output'
export * from './Misc/file-write'
export * from './Misc/emit-stats'
export * from './Misc/schema-emit'

// Code generation exports
export * from './Misc/entity_subclasses_codegen'
export * from './Misc/action_subclasses_codegen';
export * from './Misc/remote_operations_codegen';
export * from './Misc/typed_query_codegen';
export * from './Misc/graphql_server_codegen'

// Angular exports
export * from './Angular/angular-codegen'
export * from './Angular/related-entity-components';
export * from './Angular/entity-data-grid-related-entity-component';
export * from './Angular/join-grid-related-entity-component';
export * from './Angular/timeline-related-entity-component';

// Utility exports
export * from './Misc/status_logging'
export * from './Misc/system_integrity';
export * from './Misc/runCommand'
export * from './Misc/util'
export * from './Misc/codegen-reporter'

// Manifest generation
export * from './Manifest/GenerateClassRegistrationsManifest'

// Entity name scanning
export * from './EntityNameScanner/EntityNameScanner'
export * from './EntityNameScanner/MetadataNameScanner'
export * from './EntityNameScanner/HtmlEntityNameScanner'

// Main runner
export * from './runCodeGen'