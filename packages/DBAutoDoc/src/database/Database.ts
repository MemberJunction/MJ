/**
 * Database connection and introspection classes
 * Primary interface for all database operations
 */

import { MJGlobal } from '@memberjunction/global';
import { BaseAutoDocDriver } from '../drivers/BaseAutoDocDriver.js';
import { AutoDocConnectionConfig } from '../types/driver.js';
import { SchemaDefinition, TableDefinition, ColumnDefinition, ForeignKeyReference } from '../types/state.js';
import { AttachIndexesToTables } from '../utils/index-hints.js';
import { SchemaFilterConfig, TableFilterConfig, AnalysisConfig } from '../types/config.js';
import '../drivers/SQLServerDriver.js'; // Import to ensure registration
import '../drivers/MySQLDriver.js'; // Import to ensure registration
import '../drivers/PostgreSQLDriver.js'; // Import to ensure registration

/**
 * Create a database driver instance
 */
export function CreateDriver(config: AutoDocConnectionConfig): BaseAutoDocDriver {
  const providerKey = config.provider === 'sqlserver' || !config.provider ? 'SQLServer' :
                      config.provider === 'mysql' ? 'MySQL' :
                      config.provider === 'postgresql' ? 'PostgreSQL' :
                      config.provider === 'oracle' ? 'Oracle' : 'SQLServer';

  const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAutoDocDriver>(
    BaseAutoDocDriver,
    providerKey,
    config
  );

  if (!driver) {
    throw new Error(`Database provider '${providerKey}' is not registered`);
  }

  return driver;
}

/** @deprecated Use {@link CreateDriver}. */
export function createDriver(config: AutoDocConnectionConfig): BaseAutoDocDriver {
  return CreateDriver(config);
}

/**
 * Database connection class
 * Provides connection management and query execution
 */
export class DatabaseConnection {
  private driver: BaseAutoDocDriver;

  constructor(dbConfig: AutoDocConnectionConfig) {
    this.driver = CreateDriver(dbConfig);
  }

  public async Connect(): Promise<void> {
    await this.driver.connect();
  }

  /** @deprecated Use {@link Connect}. */
  public async connect(): Promise<void> {
    return this.Connect();
  }

  public async Test(): Promise<{ success: boolean; message: string }> {
    return await this.driver.test();
  }

  /** @deprecated Use {@link Test}. */
  public async test(): Promise<{ success: boolean; message: string }> {
    return this.Test();
  }

  public async Query<T = any>(
    queryText: string,
    maxRetries: number = 3
  ): Promise<{ success: boolean; data?: T[]; errorMessage?: string }> {
    return await this.driver.executeQuery<T>(queryText, maxRetries);
  }

  /** @deprecated Use {@link Query}. */
  public async query<T = any>(
    queryText: string,
    maxRetries: number = 3
  ): Promise<{ success: boolean; data?: T[]; errorMessage?: string }> {
    return this.Query(queryText, maxRetries);
  }

  public async Close(): Promise<void> {
    await this.driver.close();
  }

  /** @deprecated Use {@link Close}. */
  public async close(): Promise<void> {
    return this.Close();
  }

  // Expose the underlying driver for advanced usage
  public GetDriver(): BaseAutoDocDriver {
    return this.driver;
  }

  /** @deprecated Use {@link GetDriver}. */
  public getDriver(): BaseAutoDocDriver {
    return this.GetDriver();
  }
}

/**
 * Database introspector
 * Retrieves schema and table information from the database
 */
export class Introspector {
  constructor(private driver: BaseAutoDocDriver) {}

  public async GetSchemas(
    schemaFilter: SchemaFilterConfig,
    tableFilter: TableFilterConfig
  ): Promise<SchemaDefinition[]> {
    const autoDocSchemas = await this.driver.getSchemas(schemaFilter, tableFilter);

    // Convert AutoDocSchema[] to SchemaDefinition[]
    const schemas: SchemaDefinition[] = [];
    for (const autoDocSchema of autoDocSchemas) {
      const tables: TableDefinition[] = [];

      for (const autoDocTable of autoDocSchema.tables) {
        // Convert foreign keys to dependsOn/dependents format
        const dependsOn: ForeignKeyReference[] = autoDocTable.foreignKeys.map(fk => ({
          schema: fk.referencedSchema,
          table: fk.referencedTable,
          column: fk.columnName,
          referencedColumn: fk.referencedColumn,
          constraintName: fk.constraintName,
          ...(fk.isTrusted !== undefined ? { isTrusted: fk.isTrusted } : {}),
          ...(fk.isDisabled !== undefined ? { isDisabled: fk.isDisabled } : {})
        }));

        // The target of each declared FK column, so the prompt can say what it references. Same
        // convention as the discovered keys: `column` and `referencedColumn` both name the target column.
        const declaredTargets = new Map<string, ForeignKeyReference>();
        for (const fk of autoDocTable.foreignKeys) {
          if (declaredTargets.has(fk.columnName)) continue;
          declaredTargets.set(fk.columnName, {
            schema: fk.referencedSchema,
            table: fk.referencedTable,
            column: fk.referencedColumn,
            referencedColumn: fk.referencedColumn,
            constraintName: fk.constraintName
          });
        }

        // Convert columns
        const columns: ColumnDefinition[] = autoDocTable.columns.map(col => ({
          name: col.name,
          dataType: col.dataType,
          isNullable: col.isNullable,
          isPrimaryKey: col.isPrimaryKey,
          isForeignKey: col.isForeignKey,
          isCatalogPrimaryKey: col.isPrimaryKey,
          isCatalogForeignKey: col.isForeignKey,
          ...(declaredTargets.has(col.name) ? { foreignKeyReferences: declaredTargets.get(col.name) } : {}),
          checkConstraint: col.checkConstraint,
          defaultValue: col.defaultValue,
          maxLength: col.maxLength,
          descriptionIterations: []
        }));

        tables.push({
          name: autoDocTable.tableName,
          rowCount: autoDocTable.rowCount,
          dependsOn,
          dependents: [], // Will be populated later
          columns,
          descriptionIterations: []
        });
      }

      schemas.push({
        name: autoDocSchema.name,
        tables,
        descriptionIterations: []
      });
    }

    // Populate dependents (reverse FKs)
    for (const schema of schemas) {
      for (const table of schema.tables) {
        for (const dep of table.dependsOn) {
          const parentSchema = schemas.find(s => s.name === dep.schema);
          if (parentSchema) {
            const parentTable = parentSchema.tables.find(t => t.name === dep.table);
            if (parentTable) {
              if (!parentTable.dependents.some(d => d.schema === schema.name && d.table === table.name)) {
                parentTable.dependents.push({
                  schema: schema.name,
                  table: table.name,
                  column: dep.referencedColumn,
                  referencedColumn: dep.column
                });
              }
            }
          }
        }
      }
    }

    return schemas;
  }

  /**
   * Reads each schema's indexes and stores them on its tables (`TableDefinition.indexes`).
   * A schema whose catalog read fails is left without indexes and reported in the result.
   */
  public async LoadIndexes(schemas: SchemaDefinition[]): Promise<{ SchemaName: string; Error: string }[]> {
    const failed: { SchemaName: string; Error: string }[] = [];
    for (const schema of schemas) {
      try {
        AttachIndexesToTables(schema.tables, await this.driver.GetIndexes(schema.name));
      } catch (err) {
        failed.push({ SchemaName: schema.name, Error: err instanceof Error ? err.message : String(err) });
      }
    }
    return failed;
  }

  /** @deprecated Use {@link GetSchemas}. */
  public async getSchemas(
    schemaFilter: SchemaFilterConfig,
    tableFilter: TableFilterConfig
  ): Promise<SchemaDefinition[]> {
    return this.GetSchemas(schemaFilter, tableFilter);
  }

  public async GetExistingDescriptions(
    schemaName: string,
    tableName: string
  ): Promise<Map<string, string>> {
    const descriptions = await this.driver.getExistingDescriptions(schemaName, tableName);
    const map = new Map<string, string>();

    for (const desc of descriptions) {
      const key = desc.target === 'table' ? '__TABLE__' : desc.targetName;
      map.set(key, desc.description);
    }

    return map;
  }

  /** @deprecated Use {@link GetExistingDescriptions}. */
  public async getExistingDescriptions(
    schemaName: string,
    tableName: string
  ): Promise<Map<string, string>> {
    return this.GetExistingDescriptions(schemaName, tableName);
  }
}

/**
 * Data sampler
 * Analyzes table data and gathers column statistics
 */
export class DataSampler {
  constructor(
    private driver: BaseAutoDocDriver,
    private config: AnalysisConfig
  ) {}

  public async AnalyzeTable(
    schemaName: string,
    tableName: string,
    columns: ColumnDefinition[]
  ): Promise<void> {
    let columnErrors = 0;

    for (const column of columns) {
      try {
        const stats = await this.driver.getColumnStatistics(
          schemaName,
          tableName,
          column.name,
          column.dataType,
          this.config.cardinalityThreshold,
          this.config.sampleSize
        );

        // Convert AutoDocColumnStatistics to ColumnStatistics
        column.statistics = {
          totalRows: stats.totalRows,
          distinctCount: stats.distinctCount,
          uniquenessRatio: stats.uniquenessRatio,
          nullCount: stats.nullCount,
          nullPercentage: stats.nullPercentage,
          sampleValues: stats.sampleValues,
          // Every distinct value of a low-cardinality column. The enum candidate gate reads it to know
          // which values a column holds; without it, the gate falls back to the 20-row random sample.
          valueDistribution: stats.valueDistribution?.map(v => ({ value: v.value, frequency: v.frequency })),
          min: stats.min,
          max: stats.max,
          avg: stats.avg,
          stdDev: stats.stdDev,
          avgLength: stats.avgLength,
          maxLength: stats.maxLength,
          minLength: stats.minLength
        };

        // Set possible values if low cardinality
        if (stats.valueDistribution && stats.valueDistribution.length > 0) {
          column.possibleValues = stats.valueDistribution.map(v => v.value);
        }
      } catch (error) {
        columnErrors++;
        console.error(
          `  Failed to get statistics for ${schemaName}.${tableName}.${column.name}: ${(error as Error).message}`
        );
        // Leave column without statistics - table analysis will continue
        // AI can still generate descriptions based on column name and type
      }
    }

    if (columnErrors > 0) {
      console.warn(
        `  Warning: ${columnErrors} column(s) in ${schemaName}.${tableName} failed statistics gathering`
      );
    }
  }

  /** @deprecated Use {@link AnalyzeTable}. */
  public async analyzeTable(
    schemaName: string,
    tableName: string,
    columns: ColumnDefinition[]
  ): Promise<void> {
    return this.AnalyzeTable(schemaName, tableName, columns);
  }
}
