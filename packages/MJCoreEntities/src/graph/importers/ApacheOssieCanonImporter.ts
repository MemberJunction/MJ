/**
 * @fileoverview Apache Ossie (incubating, formerly Open Semantic Interchange / OSI) importer —
 * second implementation of {@link ICanonTaxonomyImporter} pinned to spec `0.1.1`
 * (Wave 8 Slice 8.4 & Decision D48).
 *
 * Guarantees per Decision D48 & Slice 8.4:
 * - **Import only, NO export** (export is deferred to post-run MJ#7034).
 * - **Pinned to Apache Ossie spec `0.1.1`**: validates every input against the strict
 *   {@link ApacheOssieModelV011Schema} and refuses any file that fails schema validation or
 *   carries an unsupported spec version, returning explicit path + reason errors.
 * - **Datasets, fields, relationships, and metrics** become proposed Canon concepts and edges
 *   through the one proposal ledger (`RunCanonTaxonomyImport`), checked against
 *   `MJ: Graph Edge Type Endpoints`.
 * - **Dry run by default** (`DryRun: true`): writes nothing unless explicitly requested.
 *
 * @module @memberjunction/core-entities
 */

import { z } from 'zod';
import {
    type CanonImportConceptItem,
    type CanonImportEdgeItem,
    type CanonImportValidationError,
    type CanonParsedImportModel,
    type ICanonTaxonomyImporter,
} from './CanonTaxonomyImporter';

export const APACHE_OSSIE_FORMAT = 'Apache-Ossie';
export const APACHE_OSSIE_PINNED_SPEC_VERSION = '0.1.1';

const OssieDialectItemSchema = z
    .object({
        dialect: z.string().min(1),
        expression: z.string().min(1),
    })
    .strict();

const OssieDialectExpressionSchema = z
    .object({
        dialects: z.array(OssieDialectItemSchema).min(1),
    })
    .strict();

const OssieFieldSchema = z
    .object({
        name: z.string().min(1, 'Field name is required.'),
        expression: z.union([z.string().min(1), OssieDialectExpressionSchema]).optional(),
        description: z.string().optional(),
        label: z.string().optional(),
        synonyms: z.array(z.string().min(1)).optional(),
        dimension: z
            .object({
                is_time: z.boolean().optional(),
            })
            .strict()
            .optional(),
    })
    .strict();

const OssieDatasetSchema = z
    .object({
        name: z.string().min(1, 'Dataset name is required.'),
        source: z.string().min(1, 'Dataset source is required.'),
        description: z.string().optional(),
        primary_key: z.array(z.string().min(1)).optional(),
        unique_keys: z.array(z.array(z.string().min(1)).min(1)).optional(),
        fields: z.array(OssieFieldSchema).optional().default([]),
    })
    .strict();

const OssieRelationshipSchema = z
    .object({
        name: z.string().min(1, 'Relationship name is required.'),
        from: z.string().min(1, 'Relationship `from` dataset is required.'),
        to: z.string().min(1, 'Relationship `to` dataset is required.'),
        from_columns: z.array(z.string().min(1)).min(1, 'Relationship `from_columns` must have at least one column.'),
        to_columns: z.array(z.string().min(1)).min(1, 'Relationship `to_columns` must have at least one column.'),
        description: z.string().optional(),
    })
    .strict();

const OssieMetricSchema = z
    .object({
        name: z.string().min(1, 'Metric name is required.'),
        expression: z.union([z.string().min(1, 'Metric expression is required.'), OssieDialectExpressionSchema]),
        description: z.string().optional(),
        dataset: z.string().min(1).optional(),
        synonyms: z.array(z.string().min(1)).optional(),
    })
    .strict();

interface OssieDialectExpression {
    readonly dialects?: ReadonlyArray<{ readonly dialect?: string; readonly expression?: string }>;
}

interface OssieFieldDef {
    readonly name: string;
    readonly expression?: string | OssieDialectExpression;
    readonly description?: string;
    readonly label?: string;
    readonly synonyms?: readonly string[];
    readonly dimension?: { readonly is_time?: boolean };
}

interface OssieDatasetDef {
    readonly name: string;
    readonly source: string;
    readonly description?: string;
    readonly primary_key?: readonly string[];
    readonly unique_keys?: ReadonlyArray<readonly string[]>;
    readonly fields: readonly OssieFieldDef[];
}

interface OssieRelationshipDef {
    readonly name: string;
    readonly from: string;
    readonly to: string;
    readonly from_columns: readonly string[];
    readonly to_columns: readonly string[];
    readonly description?: string;
}

interface OssieMetricDef {
    readonly name: string;
    readonly expression: string | OssieDialectExpression;
    readonly description?: string;
    readonly dataset?: string;
    readonly synonyms?: readonly string[];
}

interface OssieSemanticModelBody {
    readonly name: string;
    readonly description?: string;
    readonly datasets: readonly OssieDatasetDef[];
    readonly relationships: readonly OssieRelationshipDef[];
    readonly metrics: readonly OssieMetricDef[];
}

const OssieSemanticModelBodySchema = z
    .object({
        name: z.string().min(1, 'Semantic model name is required.'),
        description: z.string().optional(),
        datasets: z.array(OssieDatasetSchema).min(1, 'Ossie 0.1.1 model must define at least one dataset.'),
        relationships: z.array(OssieRelationshipSchema).optional().default([]),
        metrics: z.array(OssieMetricSchema).optional().default([]),
    })
    .strict();

/**
 * Strict Zod schema pinned to Apache Ossie / OSI specification `0.1.1`.
 * Accepts JSON representations of:
 * - `{ version: '0.1.1', semantic_model: [ { name, datasets, ... } ] }` (OSI 0.1.1 multi-model array)
 * - `{ version: '0.1.1', semantic_model: { name, datasets, ... } }` (single semantic_model object)
 * - `{ version: '0.1.1', name, datasets, relationships?, metrics? }` (single top-level model)
 */
export const ApacheOssieModelV011Schema = z.union([
    z
        .object({
            version: z.literal(APACHE_OSSIE_PINNED_SPEC_VERSION),
            semantic_model: z.union([
                OssieSemanticModelBodySchema,
                z.array(OssieSemanticModelBodySchema).min(1, 'Ossie 0.1.1 semantic_model array must not be empty.'),
            ]),
        })
        .strict(),
    z
        .object({
            version: z.literal(APACHE_OSSIE_PINNED_SPEC_VERSION),
            name: z.string().min(1, 'Semantic model name is required.'),
            description: z.string().optional(),
            datasets: z.array(OssieDatasetSchema).min(1, 'Ossie 0.1.1 model must define at least one dataset.'),
            relationships: z.array(OssieRelationshipSchema).optional().default([]),
            metrics: z.array(OssieMetricSchema).optional().default([]),
        })
        .strict(),
]);

function formatOssieExpression(expr: string | OssieDialectExpression | undefined): string | null {
    if (!expr) {
        return null;
    }
    if (typeof expr === 'string') {
        return expr.trim();
    }
    return (expr.dialects ?? [])
        .filter((d): d is { dialect: string; expression: string } => Boolean(d.dialect && d.expression))
        .map((d) => `[${d.dialect}] ${d.expression.trim()}`)
        .join('\n');
}

/** Apache Ossie 0.1.1 implementation of {@link ICanonTaxonomyImporter} (import only, no export). */
export class ApacheOssieCanonImporter implements ICanonTaxonomyImporter {
    public readonly Format = APACHE_OSSIE_FORMAT;
    public readonly SpecVersion = APACHE_OSSIE_PINNED_SPEC_VERSION;
    public readonly DefaultTrustCeiling = 'Untrusted External' as const;

    public ParseAndValidate(rawInput: string | Record<string, unknown>): CanonParsedImportModel {
        let parsedObj: unknown;
        if (typeof rawInput === 'string') {
            const trimmed = rawInput.trim();
            if (!trimmed) {
                return {
                    Format: this.Format,
                    SpecVersion: this.SpecVersion,
                    Concepts: [],
                    Edges: [],
                    Warnings: [],
                    ValidationErrors: [{ Path: 'root', Message: 'Apache Ossie input payload is empty.' }],
                };
            }
            try {
                parsedObj = JSON.parse(trimmed);
            } catch (err: unknown) {
                return {
                    Format: this.Format,
                    SpecVersion: this.SpecVersion,
                    Concepts: [],
                    Edges: [],
                    Warnings: [],
                    ValidationErrors: [
                        {
                            Path: 'root',
                            Message: `Invalid Apache Ossie 0.1.1 JSON payload: ${err instanceof Error ? err.message : String(err)}`,
                        },
                    ],
                };
            }
        } else {
            parsedObj = rawInput;
        }

        if (!parsedObj || typeof parsedObj !== 'object' || Array.isArray(parsedObj)) {
            return {
                Format: this.Format,
                SpecVersion: this.SpecVersion,
                Concepts: [],
                Edges: [],
                Warnings: [],
                ValidationErrors: [{ Path: 'root', Message: 'Apache Ossie 0.1.1 payload must be a JSON object.' }],
            };
        }

        const versionRaw = (parsedObj as Record<string, unknown>).version;
        if (versionRaw !== APACHE_OSSIE_PINNED_SPEC_VERSION) {
            return {
                Format: this.Format,
                SpecVersion: this.SpecVersion,
                Concepts: [],
                Edges: [],
                Warnings: [],
                ValidationErrors: [
                    {
                        Path: 'version',
                        Message: `Unsupported Apache Ossie version '${String(versionRaw ?? '(missing)')}': importer is pinned strictly to spec '${APACHE_OSSIE_PINNED_SPEC_VERSION}' (Decision D48).`,
                    },
                ],
            };
        }

        const validated = ApacheOssieModelV011Schema.safeParse(parsedObj);
        if (!validated.success) {
            const errors: CanonImportValidationError[] = validated.error.issues.map((issue) => ({
                Path: issue.path.length > 0 ? issue.path.join('.') : 'root',
                Message: issue.message,
            }));
            return {
                Format: this.Format,
                SpecVersion: this.SpecVersion,
                Concepts: [],
                Edges: [],
                Warnings: [],
                ValidationErrors: errors,
            };
        }

        const rawData = validated.data as {
            semantic_model?: OssieSemanticModelBody | readonly OssieSemanticModelBody[];
        } & Partial<OssieSemanticModelBody>;
        const models: readonly OssieSemanticModelBody[] = Array.isArray(rawData.semantic_model)
            ? rawData.semantic_model
            : rawData.semantic_model
              ? [rawData.semantic_model]
              : [
                    {
                        name: rawData.name ?? '',
                        description: rawData.description,
                        datasets: rawData.datasets ?? [],
                        relationships: rawData.relationships ?? [],
                        metrics: rawData.metrics ?? [],
                    },
                ];
        const modelTitle = models.map((m) => m.name).join(', ');
        const errors: CanonImportValidationError[] = [];
        const concepts: CanonImportConceptItem[] = [];
        const edges: CanonImportEdgeItem[] = [];

        for (let mIdx = 0; mIdx < models.length; mIdx += 1) {
            const model = models[mIdx];
            const pathPrefix = models.length > 1 ? `semantic_model[${mIdx}].` : '';
            const datasetNames = new Set<string>();
            for (const ds of model.datasets) {
                datasetNames.add(ds.name);
            }

            for (let i = 0; i < model.relationships.length; i += 1) {
                const rel = model.relationships[i];
                if (!datasetNames.has(rel.from)) {
                    errors.push({
                        Path: `${pathPrefix}relationships[${i}].from`,
                        Message: `Relationship '${rel.name}' references unknown dataset '${rel.from}'.`,
                    });
                }
                if (!datasetNames.has(rel.to)) {
                    errors.push({
                        Path: `${pathPrefix}relationships[${i}].to`,
                        Message: `Relationship '${rel.name}' references unknown dataset '${rel.to}'.`,
                    });
                }
                if (rel.from_columns.length !== rel.to_columns.length) {
                    errors.push({
                        Path: `${pathPrefix}relationships[${i}]`,
                        Message: `Relationship '${rel.name}' column count mismatch: from_columns (${rel.from_columns.length}) != to_columns (${rel.to_columns.length}).`,
                    });
                }
            }

            for (let i = 0; i < model.metrics.length; i += 1) {
                const metric = model.metrics[i];
                if (metric.dataset && !datasetNames.has(metric.dataset)) {
                    errors.push({
                        Path: `${pathPrefix}metrics[${i}].dataset`,
                        Message: `Metric '${metric.name}' references unknown dataset '${metric.dataset}'.`,
                    });
                }
            }
        }

        if (errors.length > 0) {
            return {
                Format: this.Format,
                SpecVersion: this.SpecVersion,
                Title: modelTitle,
                Concepts: [],
                Edges: [],
                Warnings: [],
                ValidationErrors: errors,
            };
        }

        for (const model of models) {
            for (const ds of model.datasets) {
                const dsSpecParts = [`Apache Ossie 0.1.1 dataset`, `Source: ${ds.source}`];
                if (ds.primary_key && ds.primary_key.length > 0) {
                    dsSpecParts.push(`Primary key: ${ds.primary_key.join(', ')}`);
                }
                concepts.push({
                    Name: ds.name,
                    ConceptType: 'Domain',
                    Description: ds.description ?? `Apache Ossie dataset backed by ${ds.source}.`,
                    Specification: dsSpecParts.join('\n'),
                    Metadata: {
                        ossieKind: 'dataset',
                        ossieSource: ds.source,
                        ossieModelName: model.name,
                    },
                });

                for (const field of ds.fields) {
                    const fieldConceptName = `${ds.name}.${field.name}`;
                    const expr = formatOssieExpression(field.expression);
                    const specParts = [`Apache Ossie 0.1.1 field on dataset '${ds.name}'`];
                    if (expr) {
                        specParts.push(`Expression: ${expr}`);
                    }
                    if (field.dimension?.is_time) {
                        specParts.push('Time dimension: true');
                    }
                    concepts.push({
                        Name: fieldConceptName,
                        ConceptType: 'Term',
                        Description: field.description ?? field.label ?? `Field '${field.name}' of dataset '${ds.name}'.`,
                        Specification: specParts.join('\n'),
                        Synonyms: field.synonyms ?? (field.label ? [field.label] : []),
                        Metadata: {
                            ossieKind: 'field',
                            ossieDataset: ds.name,
                            ossieFieldName: field.name,
                        },
                    });
                    edges.push({
                        EdgeTypeName: 'BroaderThan',
                        Source: { Kind: 'Concept', ConceptName: ds.name },
                        Target: { Kind: 'Concept', ConceptName: fieldConceptName },
                        Description: `Ossie dataset '${ds.name}' contains field '${field.name}'.`,
                    });
                }
            }

            for (const rel of model.relationships) {
                edges.push({
                    EdgeTypeName: 'RelatedTo',
                    Source: { Kind: 'Concept', ConceptName: rel.from },
                    Target: { Kind: 'Concept', ConceptName: rel.to },
                    Description:
                        rel.description ??
                        `Ossie relationship '${rel.name}' (${rel.from_columns.join(', ')} -> ${rel.to_columns.join(', ')}).`,
                    Attributes: {
                        ossieRelationshipName: rel.name,
                        fromColumns: [...rel.from_columns],
                        toColumns: [...rel.to_columns],
                    },
                });
            }

            for (const metric of model.metrics) {
                const expr = formatOssieExpression(metric.expression);
                concepts.push({
                    Name: metric.name,
                    ConceptType: 'Metric',
                    Description: metric.description ?? `Apache Ossie 0.1.1 metric '${metric.name}'.`,
                    Specification: expr ? `Expression:\n${expr}` : null,
                    Synonyms: metric.synonyms ?? [],
                    Metadata: {
                        ossieKind: 'metric',
                        ossieDataset: metric.dataset ?? null,
                        ossieModelName: model.name,
                    },
                });
                if (metric.dataset) {
                    edges.push({
                        EdgeTypeName: 'RelatedTo',
                        Source: { Kind: 'Concept', ConceptName: metric.name },
                        Target: { Kind: 'Concept', ConceptName: metric.dataset },
                        Description: `Ossie metric '${metric.name}' computed over dataset '${metric.dataset}'.`,
                    });
                }
            }
        }

        return {
            Format: this.Format,
            SpecVersion: this.SpecVersion,
            Title: modelTitle,
            Concepts: concepts,
            Edges: edges,
            Warnings: [],
            ValidationErrors: [],
        };
    }
}
