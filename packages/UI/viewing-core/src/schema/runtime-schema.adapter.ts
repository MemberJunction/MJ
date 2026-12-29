/**
 * Canonical L2 schema adapter translating arbitrary runtime `Record<string, unknown>[]` arrays
 * (with optional field overrides and dataset hints) into {@link IMJDatasetSchema}.
 * Delegates pure inference directly to `@memberjunction/display-core`'s `InferDatasetSchema`.
 */

import {
  InferDatasetSchema,
  type IDatasetSchema,
  type IDatasetSchemaHints,
} from '@memberjunction/display-core';
import type { IMJDataFieldSchema, IMJDatasetSchema } from './mj-dataset-schema.js';
import { ToDisplayRecord } from './sql-type-mapping.util.js';

/** Options controlling {@link RuntimeSchemaAdapter.FromRecords}. */
export interface RuntimeSchemaAdapterOptions {
  /** Logical dataset name (default `'RuntimeDataset'`). */
  Name?: string;
  /** Human-readable display title for the dataset. */
  DisplayName?: string;
  /** Optional explicit primary-key field names. */
  KeyFields?: readonly string[];
  /** Optional explicit title/label field name. */
  TitleField?: string;
  /** Optional dataset-level hints guiding smart defaults and modality selection. */
  Hints?: IDatasetSchemaHints;
  /** Optional per-field schema overrides merged by case-insensitive `Name`. */
  FieldOverrides?: readonly Partial<IMJDataFieldSchema>[];
  /** Optional hint asserting that the runtime dataset exposes a parent-child hierarchy. */
  HasSelfReference?: boolean;
  /** Optional hint asserting that the runtime dataset exposes graph edge fields. */
  HasGraphEdges?: boolean;
  /** Optional list of field names treated as FLS-denied. */
  DeniedFieldNames?: readonly string[];
}

/**
 * Translates arbitrary runtime row collections or pure `IDatasetSchema` objects into {@link IMJDatasetSchema}.
 */
export class RuntimeSchemaAdapter {
  /**
   * Infers an {@link IMJDatasetSchema} from arbitrary `Record<string, unknown>[]` rows and optional hints.
   */
  public static FromRecords(
    records: readonly Record<string, unknown>[],
    options?: RuntimeSchemaAdapterOptions,
  ): IMJDatasetSchema {
    const name = options?.Name?.trim() || 'RuntimeDataset';
    const inferred = InferDatasetSchema(records.map(ToDisplayRecord), name);

    const overrideMap = new Map<string, Partial<IMJDataFieldSchema>>();
    for (const ov of options?.FieldOverrides ?? []) {
      if (ov.Name) {
        overrideMap.set(ov.Name.trim().toLowerCase(), ov);
      }
    }
    const deniedSet = new Set(
      (options?.DeniedFieldNames ?? []).map((n) => n.trim().toLowerCase()).filter(Boolean),
    );

    const fields: IMJDataFieldSchema[] = inferred.Fields.map((field) => {
      const ov = overrideMap.get(field.Name.trim().toLowerCase());
      const isDenied = deniedSet.has(field.Name.trim().toLowerCase()) || Boolean(ov?.MJ?.IsDeniedByFLS);
      return {
        ...field,
        ...(ov ?? {}),
        MJ: {
          ...(ov?.MJ ?? {}),
          IsDeniedByFLS: isDenied,
        },
        ...(isDenied ? { IsEditable: false, IsLinkable: false } : {}),
      };
    });

    const hasSelfReference =
      options?.HasSelfReference ??
      (inferred.HasSelfReference || fields.some((f) => f.SemanticRole === 'parent-key'));
    const hasGraphEdges =
      options?.HasGraphEdges ??
      (inferred.HasGraphEdges ||
        (fields.some((f) => f.SemanticRole === 'source-key') &&
          fields.some((f) => f.SemanticRole === 'target-key')));

    const titleField = options?.TitleField ?? inferred.TitleField;
    const keyFields = options?.KeyFields ?? inferred.KeyFields;
    const hints = options?.Hints ?? inferred.Hints;

    return {
      Name: name,
      DisplayName: options?.DisplayName ?? inferred.DisplayName ?? name,
      SourceKind: 'runtime',
      Fields: fields,
      ...(keyFields ? { KeyFields: keyFields } : {}),
      ...(titleField ? { TitleField: titleField } : {}),
      RowCount: records.length,
      HasSelfReference: hasSelfReference,
      HasGraphEdges: hasGraphEdges,
      ...(hints ? { Hints: hints } : {}),
      ...(options?.DeniedFieldNames && options.DeniedFieldNames.length > 0
        ? { DeniedFieldNames: [...options.DeniedFieldNames] }
        : {}),
      CanRead: true,
      CanCreate: false,
      CanUpdate: false,
      CanDelete: false,
    };
  }

  /**
   * Lifts a pure L0 {@link IDatasetSchema} into a runtime-sourced {@link IMJDatasetSchema}.
   */
  public static FromSchema(
    schema: IDatasetSchema,
    options?: Pick<RuntimeSchemaAdapterOptions, 'DeniedFieldNames' | 'Hints'>,
  ): IMJDatasetSchema {
    const deniedSet = new Set(
      (options?.DeniedFieldNames ?? []).map((n) => n.trim().toLowerCase()).filter(Boolean),
    );
    const fields: IMJDataFieldSchema[] = schema.Fields.map((field) => {
      const isDenied = deniedSet.has(field.Name.trim().toLowerCase());
      return {
        ...field,
        MJ: { IsDeniedByFLS: isDenied },
        ...(isDenied ? { IsEditable: false, IsLinkable: false } : {}),
      };
    });
    const hints = options?.Hints ?? schema.Hints;
    return {
      ...schema,
      SourceKind: 'runtime',
      Fields: fields,
      ...(hints ? { Hints: hints } : {}),
      ...(options?.DeniedFieldNames && options.DeniedFieldNames.length > 0
        ? { DeniedFieldNames: [...options.DeniedFieldNames] }
        : {}),
      CanRead: true,
      CanCreate: false,
      CanUpdate: false,
      CanDelete: false,
    };
  }
}
