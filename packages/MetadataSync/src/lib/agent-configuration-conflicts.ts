import * as fs from 'fs';
import * as path from 'path';
import {
  BuildAgentConfigurationFromLegacyFields,
  LEGACY_AI_AGENT_CONFIG_SQL_DEFAULTS,
  ParseAgentConfiguration,
  type LegacyAIAgentConfigColumns,
} from '@memberjunction/ai-core-plus';
import { UUIDsEqual } from '@memberjunction/global';
import { IsMetadataKeyword, METADATA_KEYWORDS } from '../constants/metadata-keywords';
import { ParseMetadataReference } from './reference-parser';

/** The entity whose settings live both in columns and in the `Configuration` JSON. */
const AGENT_ENTITY_NAME = 'mj: ai agents';

/** A setting that a record file states twice, with two values. */
export interface AgentConfigurationConflict {
  /** The column, spelled as the file spells it. */
  Column: string;
  ColumnValue: unknown;
  /** The matching key in `Configuration`, such as `memory.allowMemoryWrite`. */
  ConfigurationKey: string;
  ConfigurationValue: unknown;
}

/**
 * The settings that an `MJ: AI Agents` record sets to one value in a column and to another in
 * `Configuration`. The agent's save keeps the two in step, so a push can store only one of them.
 * A value that contains a reference is not compared: its final value is known only during a push.
 *
 * @param entityName The record's entity; every other entity has no conflicts.
 * @param fields The record's `fields`, as the file states them.
 * @param filePath The record file, which an `@file:` reference is relative to.
 * @param valuesEqual Deep equality of two parsed JSON values.
 */
export function FindAgentConfigurationConflicts(
  entityName: string,
  fields: Record<string, unknown>,
  filePath: string,
  valuesEqual: (left: unknown, right: unknown) => boolean,
): AgentConfigurationConflict[] {
  if (entityName.trim().toLowerCase() !== AGENT_ENTITY_NAME) {
    return [];
  }
  const stated = Object.entries(fields);
  const configuration = readConfiguration(stated.find(([name]) => name.toLowerCase() === 'configuration')?.[1], filePath);
  if (!configuration) {
    return [];
  }

  const conflicts: AgentConfigurationConflict[] = [];
  for (const [name, value] of stated) {
    const column = LEGACY_COLUMNS.get(name.toLowerCase());
    if (!column || containsReference(value)) {
      continue;
    }
    for (const [key, columnValue] of configurationValues(column, value)) {
      const configurationValue = valueAt(configuration, key);
      if (configurationValue === undefined || containsReference(configurationValue)) {
        continue;
      }
      if (!valuesEqual(columnValue, configurationValue) && !isSameId(column, columnValue, configurationValue)) {
        conflicts.push({ Column: name, ColumnValue: value, ConfigurationKey: key.join('.'), ConfigurationValue: configurationValue });
      }
    }
  }
  return conflicts;
}

/** The columns that `Configuration` mirrors, by lowercase name. */
const LEGACY_COLUMNS = new Map(
  (Object.keys(LEGACY_AI_AGENT_CONFIG_SQL_DEFAULTS) as Array<keyof LegacyAIAgentConfigColumns>).map((column) => [column.toLowerCase(), column]),
);

/** `Configuration` as an object, from inline JSON, a JSON string or an `@file:`; null when it cannot be read. */
function readConfiguration(value: unknown, filePath: string): object | null {
  if (typeof value !== 'string') {
    return ParseAgentConfiguration(JSON.stringify(value));
  }
  const reference = ParseMetadataReference(value);
  if (!reference) {
    return ParseAgentConfiguration(value);
  }
  if (reference.type !== METADATA_KEYWORDS.FILE) {
    return null;
  }
  try {
    return ParseAgentConfiguration(fs.readFileSync(path.resolve(path.dirname(filePath), reference.value), 'utf-8'));
  } catch {
    return null; // The reference check reports a missing file
  }
}

/** Where the agent's save puts a column's value in `Configuration`: the path of each key, and its value. */
function configurationValues(column: keyof LegacyAIAgentConfigColumns, value: unknown): Array<[[string, string], unknown]> {
  // Push stores an object or array in a text column as JSON
  const stored = typeof value === 'object' && value !== null ? JSON.stringify(value) : value;
  if (column.endsWith('Paths') && stored !== null && typeof stored !== 'string') {
    return []; // Not a list of paths
  }
  const mapped = BuildAgentConfigurationFromLegacyFields({ [column]: stored });
  return Object.entries(mapped).flatMap(([section, keys]) =>
    Object.entries(keys ?? {}).map(([key, keyValue]): [[string, string], unknown] => [[section, key], keyValue]),
  );
}

function valueAt(configuration: object, key: readonly string[]): unknown {
  return key.reduce<unknown>(
    (value, name) => (typeof value === 'object' && value !== null ? new Map(Object.entries(value)).get(name) : undefined),
    configuration,
  );
}

/** IDs match without regard to case. */
function isSameId(column: string, left: unknown, right: unknown): boolean {
  return column.endsWith('ID') && typeof left === 'string' && typeof right === 'string' && UUIDsEqual(left, right);
}

function containsReference(value: unknown): boolean {
  if (typeof value === 'string') {
    return IsMetadataKeyword(value);
  }
  return typeof value === 'object' && value !== null && Object.values(value).some(containsReference);
}
