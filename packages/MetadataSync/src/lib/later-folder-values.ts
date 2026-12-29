/**
 * @fileoverview The values a later folder of the same push sets again on an earlier folder's records.
 *
 * A folder's `overrides` names fields it sets to a different value than an earlier folder, such as a
 * folder that saves tours as Draft and a later one that sets them to Active. For a row that already
 * holds the later value, saving the earlier value first would write the row twice on every push and
 * leave it as it was. Push asks this index which values a later folder will set, so it can hold the
 * earlier value back.
 * @module later-folder-values
 */
import path from 'path';
import type { EntityConfig } from '../config';
import { IsMetadataKeyword } from '../constants/metadata-keywords';
import { RecordClaimKey } from './record-claim-key';
import type { RecordData } from './sync-engine';

/** A plain value a later folder's file states. References are not indexed: their value is not known yet. */
export type LaterFolderValue = string | number | boolean | null;

/** One folder of the push, in push order. */
export interface LaterFolderSource {
  Directory: string;
  Config: EntityConfig;
  /** The folder's top-level records. */
  Records: readonly RecordData[];
}

/** Values later folders set, by the earlier folder's path, record key and lowercased field name. */
export class LaterFolderValues {
  private readonly valuesByFolder = new Map<string, Map<string, Map<string, LaterFolderValue>>>();

  /**
   * Indexes the listed override fields of one folder. Call it in push order: when two folders set the
   * same field of a record, the last one wins, as it does in the database.
   *
   * @param earlierDirectories The folders this push runs before `source`
   */
  public Add(source: LaterFolderSource, earlierDirectories: ReadonlySet<string>): void {
    // Validation reports a malformed entry; a push that skips validation ignores it
    const overrides = Array.isArray(source.Config.overrides) ? source.Config.overrides : [];
    for (const override of overrides) {
      if (typeof override?.folder !== 'string' || !Array.isArray(override.fields)) {
        continue;
      }
      const earlier = path.resolve(path.dirname(source.Directory), override.folder);
      if (!earlierDirectories.has(earlier)) {
        continue;
      }
      const fieldNames = new Set(override.fields.map((field) => field.toLowerCase()));
      for (const record of source.Records) {
        this.addRecord(earlier, source.Config.entity, record, fieldNames);
      }
    }
  }

  /** The value a later folder sets for this field of this record, or undefined when none does. */
  public Get(
    directory: string,
    entityName: string,
    primaryKey: RecordData['primaryKey'],
    fieldName: string
  ): LaterFolderValue | undefined {
    if (!primaryKey) {
      return undefined;
    }
    return this.valuesByFolder.get(path.resolve(directory))?.get(RecordClaimKey(entityName, primaryKey))?.get(fieldName.toLowerCase());
  }

  private addRecord(earlier: string, entityName: string, record: RecordData, fieldNames: ReadonlySet<string>): void {
    if (!record?.primaryKey || !record.fields || record.deleteRecord) {
      return;
    }
    const records = this.valuesByFolder.get(earlier) ?? new Map<string, Map<string, LaterFolderValue>>();
    this.valuesByFolder.set(earlier, records);
    const key = RecordClaimKey(entityName, record.primaryKey);
    const values = records.get(key) ?? new Map<string, LaterFolderValue>();
    records.set(key, values);
    for (const [field, value] of Object.entries(record.fields)) {
      const name = field.toLowerCase();
      if (!fieldNames.has(name)) {
        continue;
      }
      if (isPlainValue(value)) {
        values.set(name, value);
      } else {
        values.delete(name); // an earlier plain value is not the final one any more
      }
    }
  }
}

function isPlainValue(value: unknown): value is LaterFolderValue {
  return value === null || typeof value === 'number' || typeof value === 'boolean' || (typeof value === 'string' && !IsMetadataKeyword(value));
}
