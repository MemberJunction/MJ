import { BaseEntity, RunView, UserInfo } from '@memberjunction/core';
import { SyncEngine, RecordData } from '../lib/sync-engine';
import { RelatedEntityConfig, EntityConfig } from '../config';
import { ExistingRecordIndex, UnsetPrimaryKeyVariableError } from './existing-record-index';
import { MetadataOverridePullError } from './metadata-override-pull-error';
import { ExtractPrimaryKeyValues } from './record-primary-key';

/**
 * Handles loading and processing of related entities for records
 */
export class RelatedEntityHandler {
  constructor(
    private syncEngine: SyncEngine,
    private contextUser: UserInfo
  ) {}

  /**
   * Load related entities for a record
   */
  async LoadRelatedEntities(
    parentRecord: BaseEntity,
    relationConfig: RelatedEntityConfig,
    parentEntityConfig: EntityConfig,
    existingRelatedEntities: RecordData[],
    processRecordData: (
      record: BaseEntity,
      primaryKey: Record<string, any>,
      targetDir: string,
      entityConfig: EntityConfig,
      verbose?: boolean,
      isNewRecord?: boolean,
      existingRecordData?: RecordData,
      currentDepth?: number,
      ancestryPath?: Set<string>,
      fieldOverrides?: Record<string, any>
    ) => Promise<RecordData>,
    currentDepth: number,
    ancestryPath: Set<string>,
    verbose?: boolean
  ): Promise<RecordData[]> {
    try {
      const parentPrimaryKey = this.getRecordPrimaryKey(parentRecord);
      if (!parentPrimaryKey) {
        this.logWarning('Unable to determine primary key for parent record', verbose);
        return [];
      }

      const relatedRecords = await this.queryRelatedEntities(
        parentPrimaryKey, 
        relationConfig, 
        verbose
      );

      if (!relatedRecords) {
        return [];
      }

      const relatedEntityConfig = this.createRelatedEntityConfig(relationConfig, parentEntityConfig);
      
      return await this.processRelatedRecords(
        relatedRecords,
        relationConfig,
        relatedEntityConfig,
        existingRelatedEntities,
        processRecordData,
        currentDepth,
        ancestryPath,
        verbose
      );
    } catch (error) {
      if (error instanceof UnsetPrimaryKeyVariableError || error instanceof MetadataOverridePullError) {
        throw error;
      }
      this.logError(`Error loading related entities for ${relationConfig.entity}`, error, verbose);
      return [];
    }
  }

  /** @deprecated Use {@link LoadRelatedEntities}. */
  async loadRelatedEntities(
    parentRecord: BaseEntity,
    relationConfig: RelatedEntityConfig,
    parentEntityConfig: EntityConfig,
    existingRelatedEntities: RecordData[],
    processRecordData: (
      record: BaseEntity,
      primaryKey: Record<string, any>,
      targetDir: string,
      entityConfig: EntityConfig,
      verbose?: boolean,
      isNewRecord?: boolean,
      existingRecordData?: RecordData,
      currentDepth?: number,
      ancestryPath?: Set<string>,
      fieldOverrides?: Record<string, any>
    ) => Promise<RecordData>,
    currentDepth: number,
    ancestryPath: Set<string>,
    verbose?: boolean
  ): Promise<RecordData[]> {
    return this.LoadRelatedEntities(parentRecord, relationConfig, parentEntityConfig, existingRelatedEntities, processRecordData, currentDepth, ancestryPath, verbose);
  }

  /**
   * Batch-load related entities for multiple parent records at once.
   * Uses a single IN query per chunk instead of N individual queries.
   */
  async BatchQueryRelatedEntities(
    parentPrimaryKeys: string[],
    relationConfig: RelatedEntityConfig,
    verbose?: boolean
  ): Promise<Map<string, BaseEntity[]>> {
    if (parentPrimaryKeys.length === 0) return new Map();

    const CHUNK_SIZE = 1000;
    const allResults = new Map<string, BaseEntity[]>();

    for (let i = 0; i < parentPrimaryKeys.length; i += CHUNK_SIZE) {
      const chunk = parentPrimaryKeys.slice(i, i + CHUNK_SIZE);
      const inClause = chunk.map(id => `'${id.replace(/'/g, "''")}'`).join(', ');
      let filter = `${relationConfig.foreignKey} IN (${inClause})`;
      if (relationConfig.filter) {
        filter += ` AND (${relationConfig.filter})`;
      }

      if (verbose) {
        console.log(`Batch loading related entities: ${relationConfig.entity} (${chunk.length} parents)`);
      }

      const rv = new RunView();
      const result = await rv.RunView({
        EntityName: relationConfig.entity,
        ExtraFilter: filter,
        ResultType: 'entity_object'
      }, this.contextUser);

      if (result.Success) {
        for (const record of result.Results) {
          const parentId = this.getFieldValue(record, relationConfig.foreignKey);
          if (parentId) {
            const parentKey = parentId.toString();
            if (!allResults.has(parentKey)) {
              allResults.set(parentKey, []);
            }
            allResults.get(parentKey)!.push(record);
          }
        }

        if (verbose) {
          console.log(`Batch loaded ${result.Results.length} related records for ${relationConfig.entity}`);
        }
      } else if (verbose) {
        console.warn(`Batch load failed for ${relationConfig.entity}: ${result.ErrorMessage}`);
      }
    }

    return allResults;
  }

  /** @deprecated Use {@link BatchQueryRelatedEntities}. */
  async batchQueryRelatedEntities(
    parentPrimaryKeys: string[],
    relationConfig: RelatedEntityConfig,
    verbose?: boolean
  ): Promise<Map<string, BaseEntity[]>> {
    return this.BatchQueryRelatedEntities(parentPrimaryKeys, relationConfig, verbose);
  }

  /**
   * Load related entities from pre-fetched batch data instead of querying per-parent.
   * Falls back gracefully when no batch data is available for a given parent.
   */
  async LoadRelatedEntitiesFromBatch(
    parentRecord: BaseEntity,
    relationConfig: RelatedEntityConfig,
    parentEntityConfig: EntityConfig,
    existingRelatedEntities: RecordData[],
    processRecordData: (
      record: BaseEntity,
      primaryKey: Record<string, any>,
      targetDir: string,
      entityConfig: EntityConfig,
      verbose?: boolean,
      isNewRecord?: boolean,
      existingRecordData?: RecordData,
      currentDepth?: number,
      ancestryPath?: Set<string>,
      fieldOverrides?: Record<string, any>
    ) => Promise<RecordData>,
    currentDepth: number,
    ancestryPath: Set<string>,
    batchedRelatedRecords: Map<string, BaseEntity[]>,
    verbose?: boolean
  ): Promise<RecordData[]> {
    try {
      const parentPrimaryKey = this.getRecordPrimaryKey(parentRecord);
      if (!parentPrimaryKey) {
        this.logWarning('Unable to determine primary key for parent record', verbose);
        return [];
      }

      const relatedRecords = batchedRelatedRecords.get(parentPrimaryKey) || [];

      if (verbose) {
        console.log(`Using batch data: ${relatedRecords.length} related ${relationConfig.entity} records for this parent`);
      }

      const relatedEntityConfig = this.createRelatedEntityConfig(relationConfig, parentEntityConfig);

      return await this.processRelatedRecords(
        relatedRecords,
        relationConfig,
        relatedEntityConfig,
        existingRelatedEntities,
        processRecordData,
        currentDepth,
        ancestryPath,
        verbose
      );
    } catch (error) {
      if (error instanceof UnsetPrimaryKeyVariableError || error instanceof MetadataOverridePullError) {
        throw error;
      }
      this.logError(`Error loading related entities from batch for ${relationConfig.entity}`, error, verbose);
      return [];
    }
  }

  /** @deprecated Use {@link LoadRelatedEntitiesFromBatch}. */
  async loadRelatedEntitiesFromBatch(
    parentRecord: BaseEntity,
    relationConfig: RelatedEntityConfig,
    parentEntityConfig: EntityConfig,
    existingRelatedEntities: RecordData[],
    processRecordData: (
      record: BaseEntity,
      primaryKey: Record<string, any>,
      targetDir: string,
      entityConfig: EntityConfig,
      verbose?: boolean,
      isNewRecord?: boolean,
      existingRecordData?: RecordData,
      currentDepth?: number,
      ancestryPath?: Set<string>,
      fieldOverrides?: Record<string, any>
    ) => Promise<RecordData>,
    currentDepth: number,
    ancestryPath: Set<string>,
    batchedRelatedRecords: Map<string, BaseEntity[]>,
    verbose?: boolean
  ): Promise<RecordData[]> {
    return this.LoadRelatedEntitiesFromBatch(parentRecord, relationConfig, parentEntityConfig, existingRelatedEntities, processRecordData, currentDepth, ancestryPath, batchedRelatedRecords, verbose);
  }

  /**
   * Queries the database for related entities
   */
  private async queryRelatedEntities(
    parentPrimaryKey: string,
    relationConfig: RelatedEntityConfig,
    verbose?: boolean
  ): Promise<BaseEntity[] | null> {
    const filter = this.buildRelatedEntityFilter(parentPrimaryKey, relationConfig);
    
    if (verbose) {
      console.log(`Loading related entities: ${relationConfig.entity} by ${relationConfig.foreignKey}${relationConfig.filter ? ` with filter: ${relationConfig.filter}` : ''}`);
    }

    const rv = new RunView();
    const result = await rv.RunView({
      EntityName: relationConfig.entity,
      ExtraFilter: filter,
      ResultType: 'entity_object'
    }, this.contextUser);

    if (!result.Success) {
      this.logWarning(`Failed to load related entities ${relationConfig.entity}: ${result.ErrorMessage}`, verbose);
      return null;
    }

    if (verbose) {
      console.log(`Found ${result.Results.length} related records for ${relationConfig.entity}`);
    }

    return result.Results;
  }

  /**
   * Builds the filter for querying related entities
   */
  private buildRelatedEntityFilter(parentPrimaryKey: string, relationConfig: RelatedEntityConfig): string {
    let filter = `${relationConfig.foreignKey} = '${parentPrimaryKey}'`;
    if (relationConfig.filter) {
      filter += ` AND (${relationConfig.filter})`;
    }
    return filter;
  }

  /**
   * Creates entity config for related entity processing
   */
  private createRelatedEntityConfig(
    relationConfig: RelatedEntityConfig, 
    parentEntityConfig: EntityConfig
  ): EntityConfig {
    return {
      entity: relationConfig.entity,
      pull: {
        excludeFields: relationConfig.excludeFields || [],
        lookupFields: relationConfig.lookupFields || {},
        externalizeFields: relationConfig.externalizeFields || [],
        relatedEntities: relationConfig.relatedEntities || {},
        ignoreVirtualFields: parentEntityConfig.pull?.ignoreVirtualFields || false,
        ignoreNullFields: parentEntityConfig.pull?.ignoreNullFields || false
      }
    };
  }

  /**
   * Processes all related records (both existing and new)
   */
  private async processRelatedRecords(
    dbRecords: BaseEntity[],
    relationConfig: RelatedEntityConfig,
    relatedEntityConfig: EntityConfig,
    existingRelatedEntities: RecordData[],
    processRecordData: Function,
    currentDepth: number,
    ancestryPath: Set<string>,
    verbose?: boolean
  ): Promise<RecordData[]> {
    const dbRecordMap = this.buildDatabaseRecordMap(dbRecords);
    const relatedRecords: RecordData[] = [];
    const processedIds = new Set<string>();

    // Process existing related entities first (preserving order)
    await this.processExistingRelatedEntities(
      existingRelatedEntities,
      dbRecords,
      dbRecordMap,
      relationConfig,
      relatedEntityConfig,
      processRecordData,
      currentDepth,
      ancestryPath,
      relatedRecords,
      processedIds,
      verbose
    );

    // Process new related entities (append to end)
    await this.processNewRelatedEntities(
      dbRecords,
      relationConfig,
      relatedEntityConfig,
      processRecordData,
      currentDepth,
      ancestryPath,
      relatedRecords,
      processedIds,
      verbose
    );

    return relatedRecords;
  }

  /**
   * Builds a map of database records by primary key for efficient lookup
   */
  private buildDatabaseRecordMap(dbRecords: BaseEntity[]): Map<string, BaseEntity> {
    const dbRecordMap = new Map<string, BaseEntity>();
    
    for (const relatedRecord of dbRecords) {
      const relatedPrimaryKey = this.getRecordPrimaryKey(relatedRecord);
      if (relatedPrimaryKey) {
        dbRecordMap.set(relatedPrimaryKey, relatedRecord);
      }
    }
    
    return dbRecordMap;
  }

  /**
   * Processes the existing related entities in file order. A child is matched to its database record
   * by the resolved primary key (`@env:` key values use their variable; UUID fields ignore case).
   * When the child entity is unknown, the child is matched by `primaryKey.ID` only.
   * @throws UnsetPrimaryKeyVariableError when a child key variable is not set
   */
  private async processExistingRelatedEntities(
    existingRelatedEntities: RecordData[],
    dbRecords: BaseEntity[],
    dbRecordMap: Map<string, BaseEntity>,
    relationConfig: RelatedEntityConfig,
    relatedEntityConfig: EntityConfig,
    processRecordData: Function,
    currentDepth: number,
    ancestryPath: Set<string>,
    relatedRecords: RecordData[],
    processedIds: Set<string>,
    verbose?: boolean
  ): Promise<void> {
    const childEntityInfo = this.syncEngine.getEntityInfo(relationConfig.entity);
    const existingIndex = ExistingRecordIndex.Build(
      existingRelatedEntities.map((existing) => ({ Record: existing })),
      childEntityInfo
    );
    existingIndex.ThrowIfUnsetKeyVariables(relationConfig.entity);

    const dbByKey = new Map<string, BaseEntity>();
    if (childEntityInfo) {
      for (const dbRecord of dbRecords) {
        try {
          dbByKey.set(existingIndex.MatchKey(ExtractPrimaryKeyValues(dbRecord, childEntityInfo)), dbRecord);
        } catch {
          // A database record without its key cannot be matched
        }
      }
    }

    for (const existingRelatedEntity of existingRelatedEntities) {
      const existingKey = existingRelatedEntity.primaryKey;
      if (!existingKey || Object.keys(existingKey).length === 0) {
        this.logWarning('Existing related entity missing primary key, skipping', verbose);
        continue;
      }

      let dbRecord: BaseEntity | undefined;
      if (childEntityInfo) {
        const matchKey = existingIndex.KeyOf(existingRelatedEntity);
        dbRecord = matchKey !== null ? dbByKey.get(matchKey) : undefined;
      } else if (existingKey.ID) {
        dbRecord = dbRecordMap.get(existingKey.ID);
      }

      if (!dbRecord) {
        if (verbose) {
          console.log(`Related entity ${JSON.stringify(existingKey)} no longer exists in database, removing from results`);
        }
        continue; // Skip deleted records
      }

      const dbId = this.getRecordPrimaryKey(dbRecord);
      if (dbId && processedIds.has(dbId)) {
        continue; // A repeated entry for a record already written
      }

      const recordData = await this.processExistingRelatedEntity(
        dbRecord,
        dbId ?? '',
        relationConfig,
        relatedEntityConfig,
        processRecordData,
        existingRelatedEntity,
        currentDepth,
        ancestryPath,
        verbose
      );

      if (recordData) {
        relatedRecords.push(recordData);
        if (dbId) {
          processedIds.add(dbId);
        }
      }
    }
  }

  /**
   * Processes a single existing related entity
   */
  private async processExistingRelatedEntity(
    dbRecord: BaseEntity,
    existingPrimaryKey: string,
    relationConfig: RelatedEntityConfig,
    relatedEntityConfig: EntityConfig,
    processRecordData: Function,
    existingRelatedEntity: RecordData,
    currentDepth: number,
    ancestryPath: Set<string>,
    verbose?: boolean
  ): Promise<RecordData | null> {
    const relatedRecordPrimaryKey = this.buildPrimaryKeyForRecord(
      existingPrimaryKey, 
      dbRecord, 
      relationConfig.entity
    );

    const fieldOverrides = this.createFieldOverrides(dbRecord, relationConfig);
    if (!fieldOverrides) {
      return null;
    }

    return await processRecordData(
      dbRecord,
      relatedRecordPrimaryKey,
      '', // targetDir not needed for related entities
      relatedEntityConfig,
      verbose,
      false, // isNewRecord = false for existing records
      existingRelatedEntity, // Pass existing data for change detection
      currentDepth + 1,
      ancestryPath,
      fieldOverrides // Pass the field override for @parent:ID
    );
  }

  /**
   * Processes new related entities
   */
  private async processNewRelatedEntities(
    dbRecords: BaseEntity[],
    relationConfig: RelatedEntityConfig,
    relatedEntityConfig: EntityConfig,
    processRecordData: Function,
    currentDepth: number,
    ancestryPath: Set<string>,
    relatedRecords: RecordData[],
    processedIds: Set<string>,
    verbose?: boolean
  ): Promise<void> {
    for (const relatedRecord of dbRecords) {
      const relatedPrimaryKey = this.getRecordPrimaryKey(relatedRecord);
      if (!relatedPrimaryKey || processedIds.has(relatedPrimaryKey)) {
        continue; // Skip already processed records
      }

      const recordData = await this.processNewRelatedEntity(
        relatedRecord,
        relatedPrimaryKey,
        relationConfig,
        relatedEntityConfig,
        processRecordData,
        currentDepth,
        ancestryPath,
        verbose
      );

      if (recordData) {
        relatedRecords.push(recordData);
        processedIds.add(relatedPrimaryKey);
      }
    }
  }

  /**
   * Processes a single new related entity
   */
  private async processNewRelatedEntity(
    relatedRecord: BaseEntity,
    relatedPrimaryKey: string,
    relationConfig: RelatedEntityConfig,
    relatedEntityConfig: EntityConfig,
    processRecordData: Function,
    currentDepth: number,
    ancestryPath: Set<string>,
    verbose?: boolean
  ): Promise<RecordData | null> {
    const relatedRecordPrimaryKey = this.buildPrimaryKeyForRecord(
      relatedPrimaryKey, 
      relatedRecord, 
      relationConfig.entity
    );

    const fieldOverrides = this.createFieldOverrides(relatedRecord, relationConfig);
    if (!fieldOverrides) {
      return null;
    }

    return await processRecordData(
      relatedRecord,
      relatedRecordPrimaryKey,
      '', // targetDir not needed for related entities
      relatedEntityConfig,
      verbose,
      true, // isNewRecord = true for new records
      undefined, // No existing data for new records
      currentDepth + 1,
      ancestryPath,
      fieldOverrides // Pass the field override for @parent:ID
    );
  }

  /**
   * Creates field overrides for @parent:ID replacement
   */
  private createFieldOverrides(record: BaseEntity, relationConfig: RelatedEntityConfig): Record<string, any> | null {
    if (typeof record.GetAll === 'function') {
      const data = record.GetAll();
      if (data[relationConfig.foreignKey] !== undefined) {
        return { [relationConfig.foreignKey]: '@parent:ID' };
      }
    } else {
      if ((record as any)[relationConfig.foreignKey] !== undefined) {
        return { [relationConfig.foreignKey]: '@parent:ID' };
      }
    }
    return null;
  }

  /**
   * Builds primary key for a record
   */
  private buildPrimaryKeyForRecord(
    primaryKeyValue: string, 
    record: BaseEntity, 
    entityName: string
  ): Record<string, any> {
    const relatedRecordPrimaryKey: Record<string, any> = {};
    const entityInfo = this.syncEngine.getEntityInfo(entityName);
    
    for (const pk of entityInfo?.PrimaryKeys || []) {
      if (pk.Name === 'ID') {
        relatedRecordPrimaryKey[pk.Name] = primaryKeyValue;
      } else {
        // For compound keys, get the value from the related record
        relatedRecordPrimaryKey[pk.Name] = this.getFieldValue(record, pk.Name);
      }
    }
    
    return relatedRecordPrimaryKey;
  }

  /**
   * Get the primary key value from a record
   */
  private getRecordPrimaryKey(record: BaseEntity): string | null {
    if (!record) return null;
    
    // Try to get ID directly
    if ((record as any).ID) return (record as any).ID;
    
    // Try to get from GetAll() method if it's an entity object
    if (typeof record.GetAll === 'function') {
      const data = record.GetAll();
      if (data.ID) return data.ID;
    }
    
    // Try common variations
    if ((record as any).id) return (record as any).id;
    if ((record as any).Id) return (record as any).Id;
    
    return null;
  }

  /**
   * Get a field value from a record, handling both entity objects and plain objects
   */
  private getFieldValue(record: BaseEntity, fieldName: string): any {
    if (!record) return null;
    
    // Try to get field directly using bracket notation with type assertion
    if ((record as any)[fieldName] !== undefined) return (record as any)[fieldName];
    
    // Try to get from GetAll() method if it's an entity object
    if (typeof record.GetAll === 'function') {
      const data = record.GetAll();
      if (data[fieldName] !== undefined) return data[fieldName];
    }
    
    return null;
  }

  /**
   * Log warning message if verbose mode is enabled
   */
  private logWarning(message: string, verbose?: boolean): void {
    if (verbose) {
      console.warn(message);
    }
  }

  /**
   * Log error message if verbose mode is enabled
   */
  private logError(message: string, error: any, verbose?: boolean): void {
    if (verbose) {
      console.error(`${message}: ${error}`);
    }
  }
}