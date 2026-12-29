/**
 * Shared database platform resolution for dialect-specific DBAutoDoc exports.
 */

import type { SQLGeneratorProvider } from '../generators/SQLGenerator.js';
import type { AutoDocExporterOptions } from '../plugins/types.js';
import type { DBAutoDocConfig } from '../types/config.js';
import type { DatabaseDocumentation } from '../types/state.js';

export type ExportProvider = AutoDocExporterOptions['Provider'];

/**
 * Resolves the database platform for dialect-specific export outputs.
 * Precedence: explicit override > `state.database.provider` > `config.database.provider` > `'sqlserver'`.
 */
export function ResolveExportProvider(
  explicitProvider: ExportProvider | undefined,
  stateProvider: DatabaseDocumentation['database']['provider'],
  configProvider?: DBAutoDocConfig['database']['provider']
): ExportProvider {
  const candidate = explicitProvider ?? stateProvider ?? configProvider;
  if (candidate === 'postgresql' || candidate === 'mysql' || candidate === 'sqlserver') {
    return candidate;
  }
  return 'sqlserver';
}

/**
 * Maps an export provider to the SQL dialect supported by SQLGenerator.
 */
export function ResolveSQLGeneratorProvider(provider: ExportProvider): SQLGeneratorProvider {
  return provider === 'postgresql' ? 'postgresql' : 'sqlserver';
}
