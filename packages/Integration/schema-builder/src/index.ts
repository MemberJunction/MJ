// Interfaces
export type {
    DatabasePlatform,
    SourceSchemaInfo,
    SourceObjectInfo,
    SourceFieldInfo,
    SourceRelationshipInfo,
    TargetTableConfig,
    TargetColumnConfig,
    SoftFKEntry,
    ExistingTableInfo,
    ExistingColumnInfo,
    SchemaDiff,
    SchemaDiffOptions,
    ColumnModification,
    TypeMappingEntry,
    EmittedFile,
    MigrationMetadata,
    SchemaBuilderInput,
    SchemaBuilderOutput,
    AccessControlResult,
} from './interfaces.js';

// NOTE: For RSU types (RSUPipelineInput, RSUPipelineResult, RSUPipelineStep), import directly from '@memberjunction/schema-engine'

// Classes & constants
export { TypeMapper } from './TypeMapper.js';
export {
    DDLGenerator,
    INSTANCE_CODE_COLUMN,
    OrderSoftPrimaryKeyIndexColumns,
    STANDARD_COLUMN_DESCRIPTIONS,
    ValidateIdentifier,
    type StandardIntegrationColumnName,
} from './DDLGenerator.js';
export { MigrationFileWriter } from './MigrationFileWriter.js';
export { SoftFKConfigEmitter } from './SoftFKConfigEmitter.js';
export { MetadataEmitter } from './MetadataEmitter.js';
export { SchemaEvolution } from './SchemaEvolution.js';
export { SchemaBuilder } from './SchemaBuilder.js';

// Functions
export { IsEntityBlocked, IsIntegrationWriteAllowed, GetBlockedEntities } from './AccessControl.js';
