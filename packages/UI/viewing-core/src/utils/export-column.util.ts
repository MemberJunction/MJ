import { IsDateOnlySQLType } from '@memberjunction/core';

/**
 * Export column data type hint aligned with `@memberjunction/export-engine`'s `ColumnDataType`.
 */
export type ExportColumnDataType = 'string' | 'number' | 'date' | 'dateonly' | 'boolean' | 'currency';

/**
 * The export column type for a field's SQL type: how the export engine formats that column.
 *
 * Shared by the grid's export and every host's fallback export so a view exports the same column
 * the same way whichever view type is showing.
 *
 * @param sqlType The field's SQL type (`EntityFieldInfo.Type`); absent maps to `'string'`
 */
export function ExportColumnTypeForSQLType(sqlType?: string | null): ExportColumnDataType {
  if (!sqlType) return 'string';

  const type = sqlType.toLowerCase();
  if (type.includes('int') || type.includes('decimal') || type.includes('float') || type.includes('numeric')) {
    return 'number';
  }
  if (IsDateOnlySQLType(type)) {
    return 'dateonly';
  }
  if (type.includes('date') || type.includes('time')) {
    return 'date';
  }
  if (type.includes('bit') || type.includes('bool')) {
    return 'boolean';
  }
  if (type.includes('money') || type.includes('currency')) {
    return 'currency';
  }
  return 'string';
}
