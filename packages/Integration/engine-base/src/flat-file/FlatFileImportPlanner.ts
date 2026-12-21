import { UUIDMap, UUIDsEqual } from '@memberjunction/global';
import {
    IsDateOnlyString,
    IsDateTimeString,
    IsEmailString,
    IsUuidString,
    NormalizeColumnName,
    ParseBooleanString,
    ParseNumericString,
} from './FlatFileParser.js';
import type {
    FlatFileAiMappingPromptPayload,
    FlatFileAiSourceSheetSummary,
    FlatFileAiTargetEntitySummary,
    FlatFileCellValue,
    FlatFileColumnDataType,
    FlatFileColumnProfile,
    FlatFileColumnSuggestion,
    FlatFileColumnSuggestionResult,
    FlatFileDryRunReport,
    FlatFileEntityDescriptor,
    FlatFileEntityFieldDescriptor,
    FlatFileEntityForeignKey,
    FlatFileEntityLoadLayer,
    FlatFileEntitySliceSpec,
    FlatFileExpandedRowsResult,
    FlatFileExpandedWorkingRow,
    FlatFileImportPlan,
    FlatFileLoadOrderResult,
    FlatFileMappingSpec,
    FlatFileParentReference,
    FlatFileParsedSheet,
    FlatFilePerEntityDryRunCount,
    FlatFilePlannedEntityRecord,
    FlatFileRow,
    FlatFileRowExpansionRule,
    FlatFileSavedLayout,
    FlatFileSuggestionMatchKind,
    FlatFileValidationIssue,
} from './types.js';

/** Default upper limit on expanded child records per source row when MaxExpansionPerRow is unset. */
const DEFAULT_MAX_EXPANSION_PER_ROW = 1000;

/** Minimum heuristic confidence score required to emit a column mapping suggestion. */
const MIN_SUGGESTION_CONFIDENCE = 0.5;

/** Maximum sample values included per column in AI mapping prompts to minimize PII exposure. */
const MAX_AI_PROMPT_SAMPLES_PER_COLUMN = 3;

/** Maximum character length of a sample value in AI mapping prompts to avoid leaking long payloads. */
const MAX_AI_SAMPLE_VALUE_LENGTH = 40;

/** Maximum character length for header/sheet/file metadata embedded in AI mapping prompts. */
const MAX_AI_METADATA_TEXT_LENGTH = 80;

/** Maximum length of CompanyIntegrationRecordMap.ExternalSystemRecordID (NVARCHAR(750)). */
const MAX_EXTERNAL_RECORD_ID_LENGTH = 750;

/** Maximum absolute values for SQL integer column bounds validation. */
const SQL_INT_BOUNDS: Readonly<Record<string, readonly [number, number]>> = {
    tinyint: [0, 255],
    smallint: [-32768, 32767],
    int: [-2147483648, 2147483647],
    integer: [-2147483648, 2147483647],
};

/**
 * Joins composite key parts with backslash-escaping so delimiters inside individual
 * values (e.g. `['a|b', 'c']` vs `['a', 'b|c']`) never collide.
 */
export function FormatEscapedCompositeKey(parts: readonly string[]): string {
    if (parts.length === 1 && !parts[0].includes('\\') && !parts[0].includes('|')) {
        return parts[0];
    }
    return parts.map(part => escapeCompositePart(part)).join('|');
}

/**
 * Builds an injective, collision-free lookup key combining a source file name and sheet name.
 */
export function BuildFlatFileSheetKey(fileName: string, sheetName: string): string {
    const fileLower = fileName.toLowerCase();
    const sheetLower = sheetName.toLowerCase();
    return `${fileLower.length}:${fileLower}|${sheetLower}`;
}

function escapeCompositePart(value: string): string {
    let out = '';
    for (let i = 0; i < value.length; i++) {
        const ch = value[i];
        if (ch === '\\' || ch === '|') {
            out += '\\';
        }
        out += ch;
    }
    return out;
}

/** Canonical synonym groups mapping common flat-file header aliases to normalized field tokens. */
const FIELD_SYNONYM_MAP: Readonly<Record<string, readonly string[]>> = {
    first_name: ['fname', 'given_name', 'first', 'forename'],
    last_name: ['lname', 'surname', 'family_name', 'last'],
    full_name: ['name', 'display_name', 'contact_name', 'customer_name'],
    email: ['email_address', 'e_mail', 'mail', 'contact_email', 'work_email'],
    phone: ['phone_number', 'tel', 'telephone', 'mobile', 'cell', 'contact_phone'],
    street_address: ['address', 'address_1', 'address1', 'street', 'addr', 'billing_address'],
    postal_code: ['zip', 'zip_code', 'zipcode', 'postcode', 'postal'],
    state: ['province', 'region', 'state_code', 'state_province'],
    country: ['country_code', 'nation'],
    description: ['desc', 'details', 'notes', 'memo', 'summary'],
    quantity: ['qty', 'count', 'units', 'num', 'item_count'],
    unit_price: ['price', 'rate', 'cost', 'unit_cost', 'item_price'],
    total_amount: ['amount', 'total', 'subtotal', 'line_total', 'grand_total', 'revenue', 'net_amount'],
    order_date: ['purchase_date', 'sale_date', 'transaction_date', 'ordered_at'],
    sku: ['item_code', 'product_code', 'part_number', 'catalog_code'],
    status: ['state', 'stage', 'order_status', 'record_status'],
    external_id: ['ext_id', 'source_id', 'ref_id', 'reference_id', 'code'],
};

/**
 * Computes deterministic topological load layers across target entities using Kahn's algorithm
 * over MJ metadata foreign-key relationships (`RelatedEntityID` / `RelatedEntityName`).
 *
 * Self-referencing foreign keys are recorded in `SelfReferencingEntities` and excluded from
 * cycle detection so hierarchical entities load cleanly in Layer 0.
 */
export function ComputeEntityLoadOrder(
    entities: readonly FlatFileEntityDescriptor[]
): FlatFileLoadOrderResult {
    return computeEntityLoadOrderWithReferences(entities, []);
}

interface ExtraReferenceEdge {
    EntityName: string;
    ParentEntityName: string;
    FieldName: string;
    IsRequired: boolean;
}

function computeEntityLoadOrderWithReferences(
    entities: readonly FlatFileEntityDescriptor[],
    extraEdges: readonly ExtraReferenceEdge[]
): FlatFileLoadOrderResult {
    const entityById = new UUIDMap<FlatFileEntityDescriptor>();
    const entityByNameLower = new Map<string, FlatFileEntityDescriptor>();
    for (const entity of entities) {
        if (entity.ID) {
            entityById.Set(entity.ID, entity);
        }
        entityByNameLower.set(entity.Name.toLowerCase(), entity);
    }

    const graph = buildDependencyGraph(entities, entityById, entityByNameLower, extraEdges);
    return runKahnTopologicalLayers(entities, graph);
}

/**
 * Formats a deterministic external ID for an expanded child row produced from a grouped source row.
 */
export function FormatExpandedExternalId(
    baseId: string,
    expansionIndex: number,
    suffixFormat: string = '#{n}'
): string {
    if (suffixFormat.includes('{n}')) {
        return `${baseId}${suffixFormat.replace('{n}', () => String(expansionIndex))}`;
    }
    return `${baseId}${suffixFormat}${expansionIndex}`;
}

/**
 * Expands grouped rows (e.g. a row with `Quantity = 3`) into N individual working rows
 * with cent-exact proportional splitting across `SplitAmountColumns` and validation of invalid quantities.
 */
export function ExpandGroupedRows(
    rows: ReadonlyArray<FlatFileRow>,
    rule: FlatFileRowExpansionRule,
    fileName: string = '',
    sheetName: string = '',
    hasHeaderRow: boolean = true,
    rowSourceNumbers?: readonly number[]
): FlatFileExpandedRowsResult {
    const maxExpansion = rule.MaxExpansionPerRow ?? DEFAULT_MAX_EXPANSION_PER_ROW;
    const outputRows: FlatFileExpandedWorkingRow[] = [];
    const issues: FlatFileValidationIssue[] = [];
    let expandedRecordCount = 0;
    const rowOffset = hasHeaderRow ? 2 : 1;

    for (let idx = 0; idx < rows.length; idx++) {
        const sourceRowNumber = rowSourceNumbers?.[idx] ?? (idx + rowOffset);
        const row = rows[idx];
        const qtyResult = parseExpansionQuantity(row[rule.QuantityColumn], maxExpansion);

        if (qtyResult.Valid === false) {
            issues.push({
                Severity: 'error',
                Code: qtyResult.Code,
                Message: qtyResult.Message,
                FileName: fileName,
                SheetName: sheetName,
                RowNumber: sourceRowNumber,
                ColumnName: rule.QuantityColumn,
            });
            continue;
        }

        const quantity = qtyResult.Quantity;
        const splitMap = computeProportionalSplits(
            row,
            rule.SplitAmountColumns ?? [],
            quantity,
            fileName,
            sheetName,
            sourceRowNumber,
            issues
        );

        if (quantity > 1) {
            expandedRecordCount += quantity - 1;
        }

        for (let seq = 1; seq <= quantity; seq++) {
            const values: FlatFileRow = { ...row };
            for (const [colName, perRowAmounts] of splitMap.entries()) {
                values[colName] = perRowAmounts[seq - 1];
            }
            if (rule.SequenceFieldName) {
                values[rule.SequenceFieldName] = seq;
            }
            outputRows.push({
                SourceRowNumber: sourceRowNumber,
                ExpansionIndex: seq,
                TotalExpanded: quantity,
                Values: values,
            });
        }
    }

    return {
        Rows: outputRows,
        ExpandedRecordCount: expandedRecordCount,
        Issues: issues,
    };
}

/**
 * Splits combined multi-entity sheets into per-entity planned records, links cross-file parent
 * references, applies within-file deduplication, orders layers topologically, and runs full
 * pre-flight validation.
 */
export function SplitAndLinkRows(
    sheets: readonly FlatFileParsedSheet[],
    mappingSpec: FlatFileMappingSpec,
    entities: readonly FlatFileEntityDescriptor[],
    existingParentKeysByEntity?: ReadonlyMap<string, ReadonlySet<string>>
): FlatFileImportPlan {
    const effectiveEntities = buildEffectiveEntityDescriptors(mappingSpec, entities);
    const extraEdges = collectExtraReferenceEdges(mappingSpec);
    const loadOrder = computeEntityLoadOrderWithReferences(effectiveEntities, extraEdges);
    const sheetIndex = indexSheets(sheets);
    const parentEntityNames = collectReferencedParentNames(mappingSpec);
    const sharedSheetKeys = findSharedSheetKeys(mappingSpec);

    const plannedByEntity = new Map<string, FlatFilePlannedEntityRecord[]>();
    const priorIssues: FlatFileValidationIssue[] = [];
    let totalInputRows = 0;
    let expandedRecordCount = 0;
    let deduplicatedCount = 0;
    const countedSheets = new Set<string>();

    const slicesByEntity = groupSlicesByEntity(mappingSpec.EntitySlices);

    for (const layerEntry of loadOrder.Layers) {
        const entitySlices = slicesByEntity.get(layerEntry.EntityName.toLowerCase()) ?? [];
        const entityRecords: FlatFilePlannedEntityRecord[] = [];
        const seenKeysForDedup = new Set<string>();

        for (const slice of entitySlices) {
            const sheet = findSheetForSlice(sheetIndex, sheets, slice);
            if (!sheet) {
                priorIssues.push({
                    Severity: 'error',
                    Code: 'MISSING_SOURCE_SHEET',
                    Message: `Source sheet '${slice.SourceSheetName}' in file '${slice.SourceFileName}' was not found for entity '${slice.TargetEntityName}'.`,
                    FileName: slice.SourceFileName,
                    SheetName: slice.SourceSheetName,
                    RowNumber: 0,
                    EntityName: slice.TargetEntityName,
                });
                continue;
            }

            const sheetCountKey = BuildFlatFileSheetKey(sheet.FileName, sheet.SheetName);
            if (!countedSheets.has(sheetCountKey)) {
                countedSheets.add(sheetCountKey);
                totalInputRows += sheet.RowCount;
            }

            const shouldDedup = resolveDeduplicateFlag(slice, parentEntityNames, sharedSheetKeys);
            const sliceOutcome = materializeSliceRecords(
                sheet,
                slice,
                layerEntry.EntityID,
                shouldDedup,
                seenKeysForDedup
            );
            entityRecords.push(...sliceOutcome.Records);
            expandedRecordCount += sliceOutcome.ExpandedRecordCount;
            deduplicatedCount += sliceOutcome.DeduplicatedCount;
            priorIssues.push(...sliceOutcome.Issues);
        }

        plannedByEntity.set(layerEntry.EntityName, entityRecords);
    }

    const dryRun = RunPreflightValidation(
        { MappingSpec: mappingSpec, LoadOrder: loadOrder, PlannedByEntity: plannedByEntity },
        effectiveEntities,
        existingParentKeysByEntity,
        priorIssues,
        {
            TotalInputRows: totalInputRows,
            ExpandedRecordCount: expandedRecordCount,
            DeduplicatedCount: deduplicatedCount,
        }
    );

    return {
        MappingSpec: mappingSpec,
        LoadOrder: loadOrder,
        PlannedByEntity: plannedByEntity,
        DryRun: dryRun,
    };
}

/**
 * Validates every planned entity record prior to database writes:
 * required fields, external key completeness, field type compatibility, string max lengths,
 * duplicate external keys on non-deduped entities, and dangling parent references.
 */
export function RunPreflightValidation(
    plan: Pick<FlatFileImportPlan, 'MappingSpec' | 'LoadOrder' | 'PlannedByEntity'>,
    entities: readonly FlatFileEntityDescriptor[],
    existingParentKeysByEntity?: ReadonlyMap<string, ReadonlySet<string>>,
    priorIssues: readonly FlatFileValidationIssue[] = [],
    metaCounts?: {
        TotalInputRows?: number;
        ExpandedRecordCount?: number;
        DeduplicatedCount?: number;
    }
): FlatFileDryRunReport {
    const issues: FlatFileValidationIssue[] = [...priorIssues];
    const entityByNameLower = new Map<string, FlatFileEntityDescriptor>();
    for (const entity of entities) {
        entityByNameLower.set(entity.Name.toLowerCase(), entity);
    }

    const availableParentKeys = seedAvailableParentKeys(existingParentKeysByEntity);
    const slicesByEntity = groupSlicesByEntity(plan.MappingSpec.EntitySlices);
    const perEntityCounts: FlatFilePerEntityDryRunCount[] = [];
    let totalPlannedRecords = 0;

    if (plan.LoadOrder.HasCycles) {
        issues.push({
            Severity: 'error',
            Code: 'ENTITY_DEPENDENCY_CYCLE',
            Message: `Dependency cycle detected among entities: ${plan.LoadOrder.CycleEntities.join(', ')}.`,
            FileName: '',
            SheetName: '',
            RowNumber: 0,
        });
    }

    const selfRefEntitiesLower = new Set(
        plan.LoadOrder.SelfReferencingEntities.map(name => name.toLowerCase())
    );

    for (const layerEntry of plan.LoadOrder.Layers) {
        const entityName = layerEntry.EntityName;
        const records = plan.PlannedByEntity.get(entityName) ?? [];
        totalPlannedRecords += records.length;

        const entityDesc = entityByNameLower.get(entityName.toLowerCase());
        const entitySlices = slicesByEntity.get(entityName.toLowerCase()) ?? [];
        const beforeIssueCount = issues.length;

        if (selfRefEntitiesLower.has(entityName.toLowerCase())) {
            registerEntityKeysAsAvailable(entityName, records, availableParentKeys);
        }

        validateEntityRecords(
            entityName,
            records,
            entityDesc,
            entitySlices,
            availableParentKeys,
            issues
        );

        registerEntityKeysAsAvailable(entityName, records, availableParentKeys);

        const entityErrorCount = countErrorsSince(issues, beforeIssueCount, entityName);
        perEntityCounts.push({
            EntityName: entityName,
            Layer: layerEntry.Layer,
            RecordCount: records.length,
            ErrorCount: entityErrorCount,
        });
    }

    const errorCount = issues.filter(i => i.Severity === 'error').length;
    const warningCount = issues.filter(i => i.Severity === 'warning').length;

    return {
        IsValid: errorCount === 0,
        TotalInputRows: metaCounts?.TotalInputRows ?? totalPlannedRecords,
        TotalPlannedRecords: totalPlannedRecords,
        ExpandedRecordCount: metaCounts?.ExpandedRecordCount ?? 0,
        DeduplicatedCount: metaCounts?.DeduplicatedCount ?? 0,
        ErrorCount: errorCount,
        WarningCount: warningCount,
        LoadOrder: plan.LoadOrder,
        PerEntityCounts: perEntityCounts,
        Issues: issues,
    };
}

/**
 * Matches parsed sheets against saved layouts by header fingerprint first, and falls back to
 * deterministic heuristic column-to-field matching when no saved layout matches.
 */
export function SuggestColumnMappings(
    sheets: readonly FlatFileParsedSheet[],
    entities: readonly FlatFileEntityDescriptor[],
    savedLayouts: readonly FlatFileSavedLayout[] = []
): FlatFileColumnSuggestionResult {
    const matchedLayout = findMatchingSavedLayout(sheets, savedLayouts);
    if (matchedLayout) {
        return {
            MatchedSavedLayout: matchedLayout,
            Suggestions: buildSuggestionsFromSavedLayout(matchedLayout, sheets),
        };
    }

    const suggestions: FlatFileColumnSuggestion[] = [];
    for (const sheet of sheets) {
        for (const column of sheet.Columns) {
            const best = findBestHeuristicSuggestion(sheet, column, entities);
            if (best) {
                suggestions.push(best);
            }
        }
    }

    return {
        MatchedSavedLayout: null,
        Suggestions: suggestions,
    };
}

/**
 * Builds a concise, PII-minimized prompt payload suitable for an MJ AI Prompt
 * to propose column-to-entity-field mappings.
 */
export function BuildAiColumnMappingPromptPayload(
    sheets: readonly FlatFileParsedSheet[],
    entities: readonly FlatFileEntityDescriptor[]
): FlatFileAiMappingPromptPayload {
    const targetEntities: FlatFileAiTargetEntitySummary[] = entities.map(entity => ({
        Name: entity.Name,
        DisplayName: entity.DisplayName,
        Fields: entity.Fields
            .filter(f => !f.IsReadOnly && !f.IsVirtual && !f.Name.toLowerCase().startsWith('__mj_'))
            .map(f => ({
                Name: f.Name,
                Type: f.Type,
                AllowsNull: f.AllowsNull,
                RelatedEntityName: f.RelatedEntityName ?? null,
                MaxLength: f.MaxLength ?? null,
            })),
    }));

    const sourceSheets: FlatFileAiSourceSheetSummary[] = sheets.map(sheet => ({
        FileName: sanitizeMetadataForAiPrompt(sheet.FileName),
        SheetName: sanitizeMetadataForAiPrompt(sheet.SheetName),
        Headers: sheet.Headers.map(h => sanitizeMetadataForAiPrompt(h)),
        Columns: sheet.Columns.map(col => ({
            Name: sanitizeMetadataForAiPrompt(col.Name),
            InferredType: col.InferredType,
            DistinctCount: col.DistinctCount,
            NullCount: col.NullCount,
            SampleValues: col.SampleValues
                .slice(0, MAX_AI_PROMPT_SAMPLES_PER_COLUMN)
                .map(val => sanitizeSampleForAiPrompt(val)),
        })),
    }));

    const expectedJsonSchema = JSON.stringify({
        type: 'object',
        required: ['Suggestions'],
        properties: {
            Suggestions: {
                type: 'array',
                items: {
                    type: 'object',
                    required: ['SourceColumn', 'SuggestedEntityName', 'SuggestedFieldName', 'Confidence', 'Rationale'],
                    properties: {
                        SourceColumn: { type: 'string' },
                        SourceFileName: { type: 'string' },
                        SourceSheetName: { type: 'string' },
                        SuggestedEntityName: { type: 'string' },
                        SuggestedFieldName: { type: 'string' },
                        Confidence: { type: 'number', minimum: 0, maximum: 1 },
                        Rationale: { type: 'string' },
                    },
                },
            },
        },
    });

    return {
        SystemGuidance:
            'Map each flat-file source column to an exact field on one of the provided TargetEntities. ' +
            'Only emit columns that exist verbatim in SourceSheets.Headers and fields that exist verbatim in TargetEntities.Fields. ' +
            'Return strict JSON matching ExpectedJsonSchema with no extra prose.',
        TargetEntities: targetEntities,
        SourceSheets: sourceSheets,
        ExpectedJsonSchema: expectedJsonSchema,
    };
}

/**
 * Parses and strictly validates AI-proposed column mapping suggestions against the actual
 * parsed sheet headers and target entity metadata, rejecting any hallucinated columns,
 * entities, or fields.
 */
export function ParseAiColumnMappingSuggestions(
    rawResponse: string | Record<string, unknown>,
    sheets: readonly FlatFileParsedSheet[],
    entities: readonly FlatFileEntityDescriptor[]
): FlatFileColumnSuggestion[] {
    const parsed = parseAiResponsePayload(rawResponse);
    if (!parsed) {
        return [];
    }

    const rawItems = extractSuggestionItems(parsed);
    if (rawItems.length === 0) {
        return [];
    }

    const validHeadersBySheet = buildValidHeaderLookup(sheets);
    const allValidHeaders = buildGlobalHeaderLookup(sheets);
    const entityFieldLookup = buildEntityFieldLookup(entities);

    const validated: FlatFileColumnSuggestion[] = [];
    for (const item of rawItems) {
        const suggestion = validateSingleAiSuggestion(
            item,
            validHeadersBySheet,
            allValidHeaders,
            entityFieldLookup
        );
        if (suggestion) {
            validated.push(suggestion);
        }
    }
    return validated;
}

// ─── Topological Ordering Helpers ────────────────────────────────────

interface DependencyGraph {
    dependsOnByName: Map<string, Set<string>>;
    dependentsByName: Map<string, Set<string>>;
    foreignKeysByName: Map<string, FlatFileEntityForeignKey[]>;
    selfReferencing: string[];
}

function buildDependencyGraph(
    entities: readonly FlatFileEntityDescriptor[],
    entityById: UUIDMap<FlatFileEntityDescriptor>,
    entityByNameLower: ReadonlyMap<string, FlatFileEntityDescriptor>,
    extraEdges: readonly ExtraReferenceEdge[]
): DependencyGraph {
    const dependsOnByName = new Map<string, Set<string>>();
    const dependentsByName = new Map<string, Set<string>>();
    const foreignKeysByName = new Map<string, FlatFileEntityForeignKey[]>();
    const selfReferencingSet = new Set<string>();

    for (const entity of entities) {
        dependsOnByName.set(entity.Name, new Set<string>());
        dependentsByName.set(entity.Name, new Set<string>());
        foreignKeysByName.set(entity.Name, []);
    }

    for (const entity of entities) {
        const fks = foreignKeysByName.get(entity.Name)!;
        for (const field of entity.Fields) {
            if (!field.RelatedEntityID && !field.RelatedEntityName) {
                continue;
            }
            const target = resolveRelatedEntity(field, entityById, entityByNameLower);
            const relatedName = target?.Name ?? field.RelatedEntityName ?? '';
            const relatedId = target?.ID ?? field.RelatedEntityID ?? '';

            fks.push({
                FieldName: field.Name,
                RelatedEntityName: relatedName,
                RelatedEntityID: relatedId,
                IsRequired: !field.AllowsNull,
            });

            if (!target) {
                continue;
            }
            const isSelfRef =
                (entity.ID && target.ID && UUIDsEqual(entity.ID, target.ID)) ||
                entity.Name.toLowerCase() === target.Name.toLowerCase();
            if (isSelfRef) {
                selfReferencingSet.add(entity.Name);
                continue;
            }
            dependsOnByName.get(entity.Name)!.add(target.Name);
            dependentsByName.get(target.Name)!.add(entity.Name);
        }
    }

    // Add topological edges for explicit ReferenceMappings even on entities whose metadata
    // fields are populated without a formal FK relationship (e.g. soft/unlinked foreign keys),
    // without synthesizing fake Field descriptors into validation schemas.
    for (const edge of extraEdges) {
        const source = entityByNameLower.get(edge.EntityName.toLowerCase());
        const target = entityByNameLower.get(edge.ParentEntityName.toLowerCase());
        if (!source || !target) {
            continue;
        }
        const fks = foreignKeysByName.get(source.Name)!;
        const alreadyListed = fks.some(
            fk =>
                fk.FieldName.toLowerCase() === edge.FieldName.toLowerCase() &&
                fk.RelatedEntityName.toLowerCase() === target.Name.toLowerCase()
        );
        if (!alreadyListed) {
            fks.push({
                FieldName: edge.FieldName,
                RelatedEntityName: target.Name,
                RelatedEntityID: target.ID,
                IsRequired: edge.IsRequired,
            });
        }
        const isSelfRef =
            (source.ID && target.ID && UUIDsEqual(source.ID, target.ID)) ||
            source.Name.toLowerCase() === target.Name.toLowerCase();
        if (isSelfRef) {
            selfReferencingSet.add(source.Name);
            continue;
        }
        dependsOnByName.get(source.Name)!.add(target.Name);
        dependentsByName.get(target.Name)!.add(source.Name);
    }

    return {
        dependsOnByName,
        dependentsByName,
        foreignKeysByName,
        selfReferencing: Array.from(selfReferencingSet).sort(),
    };
}

function collectExtraReferenceEdges(mappingSpec: FlatFileMappingSpec): ExtraReferenceEdge[] {
    const edges: ExtraReferenceEdge[] = [];
    for (const slice of mappingSpec.EntitySlices) {
        for (const ref of slice.ReferenceMappings ?? []) {
            if (ref.DestinationField.trim().length > 0 && ref.ParentEntityName.trim().length > 0) {
                edges.push({
                    EntityName: slice.TargetEntityName,
                    ParentEntityName: ref.ParentEntityName,
                    FieldName: ref.DestinationField,
                    IsRequired: ref.IsRequired,
                });
            }
        }
    }
    return edges;
}

function resolveRelatedEntity(
    field: FlatFileEntityFieldDescriptor,
    entityById: UUIDMap<FlatFileEntityDescriptor>,
    entityByNameLower: ReadonlyMap<string, FlatFileEntityDescriptor>
): FlatFileEntityDescriptor | undefined {
    if (field.RelatedEntityID) {
        const byId = entityById.Get(field.RelatedEntityID);
        if (byId) return byId;
    }
    if (field.RelatedEntityName) {
        return entityByNameLower.get(field.RelatedEntityName.toLowerCase());
    }
    return undefined;
}

function runKahnTopologicalLayers(
    entities: readonly FlatFileEntityDescriptor[],
    graph: DependencyGraph
): FlatFileLoadOrderResult {
    const entityByName = new Map<string, FlatFileEntityDescriptor>();
    const inDegree = new Map<string, number>();
    for (const entity of entities) {
        entityByName.set(entity.Name, entity);
        inDegree.set(entity.Name, graph.dependsOnByName.get(entity.Name)?.size ?? 0);
    }

    const layers: FlatFileEntityLoadLayer[] = [];
    let currentWave = Array.from(inDegree.entries())
        .filter(([_name, deg]) => deg === 0)
        .map(([name]) => name)
        .sort();

    let layerIndex = 0;
    const placed = new Set<string>();

    while (currentWave.length > 0) {
        const nextWaveSet = new Set<string>();
        for (const name of currentWave) {
            placed.add(name);
            const entity = entityByName.get(name)!;
            layers.push({
                EntityName: entity.Name,
                EntityID: entity.ID,
                Layer: layerIndex,
                DependsOnEntities: Array.from(graph.dependsOnByName.get(name) ?? []).sort(),
                ForeignKeys: graph.foreignKeysByName.get(name) ?? [],
            });

            for (const dependent of graph.dependentsByName.get(name) ?? []) {
                const remaining = (inDegree.get(dependent) ?? 1) - 1;
                inDegree.set(dependent, remaining);
                if (remaining === 0 && !placed.has(dependent)) {
                    nextWaveSet.add(dependent);
                }
            }
        }
        currentWave = Array.from(nextWaveSet).sort();
        layerIndex++;
    }

    const cycleEntities = entities
        .filter(e => !placed.has(e.Name))
        .map(e => e.Name)
        .sort();

    for (const name of cycleEntities) {
        const entity = entityByName.get(name)!;
        layers.push({
            EntityName: entity.Name,
            EntityID: entity.ID,
            Layer: layerIndex,
            DependsOnEntities: Array.from(graph.dependsOnByName.get(name) ?? []).sort(),
            ForeignKeys: graph.foreignKeysByName.get(name) ?? [],
        });
    }

    return {
        Layers: layers,
        OrderedEntityNames: layers.map(l => l.EntityName),
        HasCycles: cycleEntities.length > 0,
        CycleEntities: cycleEntities,
        SelfReferencingEntities: graph.selfReferencing,
    };
}

// ─── Row Expansion Helpers ───────────────────────────────────────────

type QuantityParseResult =
    | { Valid: true; Quantity: number }
    | { Valid: false; Code: string; Message: string };

function parseExpansionQuantity(raw: FlatFileCellValue | undefined, maxExpansion: number): QuantityParseResult {
    if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim().length === 0)) {
        return {
            Valid: false,
            Code: 'INVALID_EXPANSION_QUANTITY',
            Message: 'Row expansion quantity is missing or empty; expected an integer >= 1.',
        };
    }

    let num: number;
    if (typeof raw === 'number') {
        num = raw;
    } else if (typeof raw === 'string') {
        const parsed = ParseNumericString(raw);
        if (!parsed || parsed.IsCurrency) {
            return {
                Valid: false,
                Code: 'INVALID_EXPANSION_QUANTITY',
                Message: `Row expansion quantity '${raw}' is not a valid integer >= 1.`,
            };
        }
        num = parsed.Value;
    } else {
        return {
            Valid: false,
            Code: 'INVALID_EXPANSION_QUANTITY',
            Message: `Row expansion quantity '${String(raw)}' is not a valid integer >= 1.`,
        };
    }

    if (!Number.isFinite(num) || !Number.isInteger(num) || num <= 0) {
        return {
            Valid: false,
            Code: 'INVALID_EXPANSION_QUANTITY',
            Message: `Row expansion quantity '${String(raw)}' must be a positive integer >= 1.`,
        };
    }

    if (num > maxExpansion) {
        return {
            Valid: false,
            Code: 'EXPANSION_LIMIT_EXCEEDED',
            Message: `Row expansion quantity ${num} exceeds maximum allowed per row (${maxExpansion}).`,
        };
    }

    return { Valid: true, Quantity: num };
}

function computeProportionalSplits(
    row: FlatFileRow,
    splitColumns: readonly string[],
    quantity: number,
    fileName: string,
    sheetName: string,
    sourceRowNumber: number,
    issues: FlatFileValidationIssue[]
): Map<string, FlatFileCellValue[]> {
    const splits = new Map<string, FlatFileCellValue[]>();
    if (splitColumns.length === 0) {
        return splits;
    }

    for (const col of splitColumns) {
        const raw = row[col];
        if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim().length === 0)) {
            continue;
        }
        const numeric = typeof raw === 'number'
            ? raw
            : typeof raw === 'string'
                ? ParseNumericString(raw)?.Value ?? Number.NaN
                : Number.NaN;

        if (!Number.isFinite(numeric)) {
            issues.push({
                Severity: 'error',
                Code: 'INVALID_SPLIT_AMOUNT',
                Message: `Split amount column '${col}' value '${String(raw)}' is not numeric and cannot be split across ${quantity} rows.`,
                FileName: fileName,
                SheetName: sheetName,
                RowNumber: sourceRowNumber,
                ColumnName: col,
            });
            continue;
        }

        splits.set(col, splitCentsProportionally(numeric, quantity));
    }

    return splits;
}

function splitCentsProportionally(totalAmount: number, quantity: number): number[] {
    const sign = totalAmount < 0 ? -1 : 1;
    const totalCents = sign * Math.round(Number((Math.abs(totalAmount) * 100).toPrecision(12)));
    const baseCents = Math.trunc(totalCents / quantity);
    const remainder = totalCents - baseCents * quantity;
    const step = remainder >= 0 ? 1 : -1;
    const absRemainder = Math.abs(remainder);

    const out: number[] = [];
    for (let i = 0; i < quantity; i++) {
        const cents = baseCents + (i < absRemainder ? step : 0);
        out.push(cents / 100);
    }
    return out;
}

// ─── Split, Link & Deduplication Helpers ─────────────────────────────

function buildEffectiveEntityDescriptors(
    mappingSpec: FlatFileMappingSpec,
    entities: readonly FlatFileEntityDescriptor[]
): FlatFileEntityDescriptor[] {
    const byNameLower = new Map<string, FlatFileEntityDescriptor>();
    for (const entity of entities) {
        byNameLower.set(entity.Name.toLowerCase(), {
            ...entity,
            Fields: [...entity.Fields],
        });
    }

    const includedNames = new Set<string>();
    for (const slice of mappingSpec.EntitySlices) {
        const lower = slice.TargetEntityName.toLowerCase();
        includedNames.add(lower);
        if (!byNameLower.has(lower)) {
            byNameLower.set(lower, {
                ID: slice.TargetEntityID ?? '',
                Name: slice.TargetEntityName,
                Fields: [],
            });
        }
        const desc = byNameLower.get(lower)!;
        // Only synthesize FK field descriptors when no real schema fields were provided for this entity.
        if (desc.Fields.length === 0) {
            for (const ref of slice.ReferenceMappings ?? []) {
                const hasFieldFk = desc.Fields.some(
                    f =>
                        f.Name.toLowerCase() === ref.DestinationField.toLowerCase() &&
                        (f.RelatedEntityName?.toLowerCase() === ref.ParentEntityName.toLowerCase())
                );
                if (!hasFieldFk) {
                    const parentDesc = byNameLower.get(ref.ParentEntityName.toLowerCase());
                    desc.Fields.push({
                        Name: ref.DestinationField,
                        Type: 'uniqueidentifier',
                        AllowsNull: !ref.IsRequired,
                        HasDefault: false,
                        IsPrimaryKey: false,
                        RelatedEntityID: parentDesc?.ID ?? null,
                        RelatedEntityName: ref.ParentEntityName,
                    });
                }
            }
        }
    }

    const result: FlatFileEntityDescriptor[] = [];
    for (const lower of includedNames) {
        const desc = byNameLower.get(lower);
        if (desc) {
            result.push(desc);
        }
    }
    return result;
}

function indexSheets(sheets: readonly FlatFileParsedSheet[]): Map<string, FlatFileParsedSheet> {
    const map = new Map<string, FlatFileParsedSheet>();
    for (const sheet of sheets) {
        map.set(BuildFlatFileSheetKey(sheet.FileName, sheet.SheetName), sheet);
    }
    return map;
}

function findSheetForSlice(
    sheetIndex: ReadonlyMap<string, FlatFileParsedSheet>,
    sheets: readonly FlatFileParsedSheet[],
    slice: FlatFileEntitySliceSpec
): FlatFileParsedSheet | undefined {
    const exact = sheetIndex.get(BuildFlatFileSheetKey(slice.SourceFileName, slice.SourceSheetName));
    if (exact) {
        return exact;
    }
    if (sheets.length === 1 && !slice.SourceFileName && !slice.SourceSheetName) {
        return sheets[0];
    }
    // Only match loosely on the omitted side so a missing file/sheet never silently binds to an unrelated one.
    if (!slice.SourceFileName && slice.SourceSheetName) {
        const bySheet = sheets.filter(s => s.SheetName.toLowerCase() === slice.SourceSheetName.toLowerCase());
        if (bySheet.length === 1) {
            return bySheet[0];
        }
    }
    if (!slice.SourceSheetName && slice.SourceFileName) {
        const byFile = sheets.filter(s => s.FileName.toLowerCase() === slice.SourceFileName.toLowerCase());
        if (byFile.length === 1) {
            return byFile[0];
        }
    }
    return undefined;
}

function collectReferencedParentNames(mappingSpec: FlatFileMappingSpec): Set<string> {
    const parents = new Set<string>();
    for (const slice of mappingSpec.EntitySlices) {
        for (const ref of slice.ReferenceMappings ?? []) {
            parents.add(ref.ParentEntityName.toLowerCase());
        }
    }
    return parents;
}

function findSharedSheetKeys(mappingSpec: FlatFileMappingSpec): Set<string> {
    const counts = new Map<string, number>();
    for (const slice of mappingSpec.EntitySlices) {
        const key = BuildFlatFileSheetKey(slice.SourceFileName, slice.SourceSheetName);
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const shared = new Set<string>();
    for (const [key, count] of counts.entries()) {
        if (count > 1) {
            shared.add(key);
        }
    }
    return shared;
}

function resolveDeduplicateFlag(
    slice: FlatFileEntitySliceSpec,
    parentEntityNames: ReadonlySet<string>,
    sharedSheetKeys: ReadonlySet<string>
): boolean {
    if (slice.DeduplicateWithinFile !== undefined) {
        return slice.DeduplicateWithinFile;
    }
    const sheetKey = BuildFlatFileSheetKey(slice.SourceFileName, slice.SourceSheetName);
    return sharedSheetKeys.has(sheetKey) && parentEntityNames.has(slice.TargetEntityName.toLowerCase());
}

function groupSlicesByEntity(
    slices: readonly FlatFileEntitySliceSpec[]
): Map<string, FlatFileEntitySliceSpec[]> {
    const grouped = new Map<string, FlatFileEntitySliceSpec[]>();
    for (const slice of slices) {
        const key = slice.TargetEntityName.toLowerCase();
        const list = grouped.get(key) ?? [];
        list.push(slice);
        grouped.set(key, list);
    }
    return grouped;
}

function materializeSliceRecords(
    sheet: FlatFileParsedSheet,
    slice: FlatFileEntitySliceSpec,
    entityId: string,
    deduplicate: boolean,
    seenKeysForDedup: Set<string>
): {
    Records: FlatFilePlannedEntityRecord[];
    ExpandedRecordCount: number;
    DeduplicatedCount: number;
    Issues: FlatFileValidationIssue[];
} {
    const hasHeaderRow = sheet.HasHeaderRow !== false;
    const rowOffset = hasHeaderRow ? 2 : 1;
    const working: FlatFileExpandedRowsResult = slice.RowExpansion
        ? ExpandGroupedRows(sheet.Rows, slice.RowExpansion, sheet.FileName, sheet.SheetName, hasHeaderRow, sheet.RowSourceNumbers)
        : {
              Rows: sheet.Rows.map((values, idx): FlatFileExpandedWorkingRow => ({
                  SourceRowNumber: sheet.RowSourceNumbers?.[idx] ?? (idx + rowOffset),
                  Values: values,
              })),
              ExpandedRecordCount: 0,
              Issues: [],
          };

    const records: FlatFilePlannedEntityRecord[] = [];
    let deduplicatedCount = 0;

    for (const workingRow of working.Rows) {
        const externalId = composeExternalId(workingRow, slice);
        const dedupKey = externalId.toLowerCase();
        if (deduplicate && dedupKey.length > 0) {
            if (seenKeysForDedup.has(dedupKey)) {
                deduplicatedCount++;
                continue;
            }
            seenKeysForDedup.add(dedupKey);
        }

        const fields = extractPlannedFields(workingRow, slice);
        const parentRefs = extractParentReferences(workingRow, slice, fields);

        records.push({
            EntityName: slice.TargetEntityName,
            EntityID: slice.TargetEntityID ?? (entityId || undefined),
            SliceID: slice.SliceID,
            ExternalID: externalId,
            SourceFileName: sheet.FileName,
            SourceSheetName: sheet.SheetName,
            SourceRowNumber: workingRow.SourceRowNumber,
            ExpansionIndex: workingRow.ExpansionIndex,
            Fields: fields,
            RawSourceFields: workingRow.Values,
            ParentReferences: parentRefs,
        });
    }

    return {
        Records: records,
        ExpandedRecordCount: working.ExpandedRecordCount,
        DeduplicatedCount: deduplicatedCount,
        Issues: working.Issues,
    };
}

function composeExternalId(
    workingRow: FlatFileExpandedWorkingRow,
    slice: FlatFileEntitySliceSpec
): string {
    if (slice.ExternalKeyColumns.length === 0) {
        return '';
    }
    const parts: string[] = [];
    for (const keyCol of slice.ExternalKeyColumns) {
        const raw = workingRow.Values[keyCol];
        if (raw === null || raw === undefined) {
            return '';
        }
        const trimmed = String(raw).trim();
        if (trimmed.length === 0) {
            return '';
        }
        parts.push(trimmed);
    }

    const baseId = FormatEscapedCompositeKey(parts);
    if (workingRow.TotalExpanded && workingRow.TotalExpanded > 1 && workingRow.ExpansionIndex !== undefined) {
        return FormatExpandedExternalId(
            baseId,
            workingRow.ExpansionIndex,
            slice.RowExpansion?.ExternalIdSuffixFormat
        );
    }
    return baseId;
}

function extractPlannedFields(
    workingRow: FlatFileExpandedWorkingRow,
    slice: FlatFileEntitySliceSpec
): Record<string, unknown> {
    const fields: Record<string, unknown> = {};
    for (const fm of slice.FieldMappings) {
        const raw = workingRow.Values[fm.SourceColumn];
        const hasValue = raw !== null && raw !== undefined && !(typeof raw === 'string' && raw.trim().length === 0);
        if (hasValue) {
            fields[fm.DestinationField] = raw;
        } else if (fm.DefaultValue !== undefined && fm.DefaultValue !== null) {
            fields[fm.DestinationField] = fm.DefaultValue;
        } else {
            fields[fm.DestinationField] = null;
        }
    }

    const seqField = slice.RowExpansion?.SequenceFieldName;
    if (seqField && workingRow.ExpansionIndex !== undefined && fields[seqField] === undefined) {
        fields[seqField] = workingRow.ExpansionIndex;
    }

    return fields;
}

function extractParentReferences(
    workingRow: FlatFileExpandedWorkingRow,
    slice: FlatFileEntitySliceSpec,
    fields: Record<string, unknown>
): Record<string, FlatFileParentReference> {
    const parentRefs: Record<string, FlatFileParentReference> = {};
    for (const ref of slice.ReferenceMappings ?? []) {
        const raw = workingRow.Values[ref.SourceParentKeyColumn];
        const trimmed = raw === null || raw === undefined ? '' : String(raw).trim();
        if (trimmed.length > 0) {
            parentRefs[ref.DestinationField] = {
                ParentEntityName: ref.ParentEntityName,
                ParentExternalID: trimmed,
                IsRequired: ref.IsRequired,
                ColumnName: ref.SourceParentKeyColumn,
            };
            if (fields[ref.DestinationField] === undefined || fields[ref.DestinationField] === null) {
                fields[ref.DestinationField] = trimmed;
            }
        }
    }
    return parentRefs;
}

// ─── Pre-Flight Validation Helpers ───────────────────────────────────

function seedAvailableParentKeys(
    existingParentKeysByEntity?: ReadonlyMap<string, ReadonlySet<string>>
): Map<string, Set<string>> {
    const map = new Map<string, Set<string>>();
    if (!existingParentKeysByEntity) {
        return map;
    }
    for (const [entityName, keys] of existingParentKeysByEntity.entries()) {
        const normalizedSet = new Set<string>();
        for (const key of keys) {
            const trimmed = key.trim().toLowerCase();
            if (trimmed.length > 0) {
                normalizedSet.add(trimmed);
            }
        }
        map.set(entityName.toLowerCase(), normalizedSet);
    }
    return map;
}

function registerEntityKeysAsAvailable(
    entityName: string,
    records: readonly FlatFilePlannedEntityRecord[],
    availableParentKeys: Map<string, Set<string>>
): void {
    const lowerEntity = entityName.toLowerCase();
    let set = availableParentKeys.get(lowerEntity);
    if (!set) {
        set = new Set<string>();
        availableParentKeys.set(lowerEntity, set);
    }
    for (const rec of records) {
        const key = rec.ExternalID.trim().toLowerCase();
        if (key.length > 0) {
            set.add(key);
        }
    }
}

function validateEntityRecords(
    entityName: string,
    records: readonly FlatFilePlannedEntityRecord[],
    entityDesc: FlatFileEntityDescriptor | undefined,
    entitySlices: readonly FlatFileEntitySliceSpec[],
    availableParentKeys: ReadonlyMap<string, ReadonlySet<string>>,
    issues: FlatFileValidationIssue[]
): void {
    const fieldByNameLower = new Map<string, FlatFileEntityFieldDescriptor>();
    const requiredFields: FlatFileEntityFieldDescriptor[] = [];

    if (entityDesc) {
        for (const field of entityDesc.Fields) {
            fieldByNameLower.set(field.Name.toLowerCase(), field);
            if (isRequiredImportField(field)) {
                requiredFields.push(field);
            }
        }
    }

    const sliceById = new Map<string, FlatFileEntitySliceSpec>();
    for (const slice of entitySlices) {
        sliceById.set(slice.SliceID, slice);
    }

    const seenExternalIds = new Set<string>();
    const hasSchemaFields = fieldByNameLower.size > 0;
    const flaggedUnknownSliceFields = new Set<string>();

    if (hasSchemaFields) {
        for (const slice of entitySlices) {
            for (const fm of slice.FieldMappings) {
                const destLower = fm.DestinationField.toLowerCase();
                if (!fieldByNameLower.has(destLower) && !flaggedUnknownSliceFields.has(`fm:${slice.SliceID}:${destLower}`)) {
                    flaggedUnknownSliceFields.add(`fm:${slice.SliceID}:${destLower}`);
                    issues.push({
                        Severity: 'error',
                        Code: 'UNKNOWN_DESTINATION_FIELD',
                        Message: `Mapped field '${entityName}.${fm.DestinationField}' does not exist on entity '${entityName}'.`,
                        FileName: slice.SourceFileName,
                        SheetName: slice.SourceSheetName,
                        RowNumber: 0,
                        ColumnName: fm.SourceColumn,
                        EntityName: entityName,
                        FieldName: fm.DestinationField,
                    });
                } else {
                    const matchedField = fieldByNameLower.get(destLower);
                    if (matchedField && (matchedField.IsReadOnly || matchedField.IsVirtual) && !flaggedUnknownSliceFields.has(`ro:${slice.SliceID}:${destLower}`)) {
                        flaggedUnknownSliceFields.add(`ro:${slice.SliceID}:${destLower}`);
                        issues.push({
                            Severity: 'error',
                            Code: 'READ_ONLY_DESTINATION_FIELD',
                            Message: `Mapped field '${entityName}.${matchedField.Name}' is read-only or virtual and cannot be written.`,
                            FileName: slice.SourceFileName,
                            SheetName: slice.SourceSheetName,
                            RowNumber: 0,
                            ColumnName: fm.SourceColumn,
                            EntityName: entityName,
                            FieldName: matchedField.Name,
                        });
                    }
                }
            }
            for (const ref of slice.ReferenceMappings ?? []) {
                const destLower = ref.DestinationField.toLowerCase();
                if (!fieldByNameLower.has(destLower) && !flaggedUnknownSliceFields.has(`ref:${slice.SliceID}:${destLower}`)) {
                    flaggedUnknownSliceFields.add(`ref:${slice.SliceID}:${destLower}`);
                    issues.push({
                        Severity: 'error',
                        Code: 'UNKNOWN_DESTINATION_FIELD',
                        Message: `Parent reference field '${entityName}.${ref.DestinationField}' does not exist on entity '${entityName}'.`,
                        FileName: slice.SourceFileName,
                        SheetName: slice.SourceSheetName,
                        RowNumber: 0,
                        ColumnName: ref.SourceParentKeyColumn,
                        EntityName: entityName,
                        FieldName: ref.DestinationField,
                    });
                }
            }
        }
    }

    for (const record of records) {
        const slice = record.SliceID ? sliceById.get(record.SliceID) : entitySlices[0];
        const parentRefNamesLower = new Set(Object.keys(record.ParentReferences).map(k => k.toLowerCase()));
        validateExternalKeyOnRecord(record, slice, seenExternalIds, issues);
        validateRequiredFieldsOnRecord(record, requiredFields, parentRefNamesLower, issues);
        validateFieldValuesOnRecord(record, fieldByNameLower, parentRefNamesLower, issues);
        validateParentReferencesOnRecord(record, slice, availableParentKeys, issues);
    }
}

function isRequiredImportField(field: FlatFileEntityFieldDescriptor): boolean {
    if (field.AllowsNull || field.HasDefault || field.IsReadOnly || field.IsVirtual) {
        return false;
    }
    const lowerName = field.Name.toLowerCase();
    if (lowerName.startsWith('__mj_')) {
        return false;
    }
    if (field.IsPrimaryKey) {
        const lowerType = field.Type.toLowerCase();
        const isAutoGenPk = Boolean(field.AutoIncrement) || lowerType === 'uniqueidentifier' || lowerType === 'uuid';
        if (isAutoGenPk) {
            return false;
        }
    }
    return true;
}

function validateExternalKeyOnRecord(
    record: FlatFilePlannedEntityRecord,
    slice: FlatFileEntitySliceSpec | undefined,
    seenExternalIds: Set<string>,
    issues: FlatFileValidationIssue[]
): void {
    const key = record.ExternalID.trim();
    if (key.length === 0) {
        issues.push({
            Severity: 'error',
            Code: 'MISSING_EXTERNAL_KEY',
            Message: `Entity '${record.EntityName}' row ${record.SourceRowNumber} is missing external key value (${slice?.ExternalKeyColumns.join(', ') ?? 'key'}).`,
            FileName: record.SourceFileName,
            SheetName: record.SourceSheetName,
            RowNumber: record.SourceRowNumber,
            ColumnName: slice?.ExternalKeyColumns[0],
            EntityName: record.EntityName,
        });
        return;
    }

    if (key.length > MAX_EXTERNAL_RECORD_ID_LENGTH) {
        issues.push({
            Severity: 'error',
            Code: 'EXTERNAL_KEY_TOO_LONG',
            Message: `External key for entity '${record.EntityName}' at row ${record.SourceRowNumber} has length ${key.length}, exceeding the maximum record-map key length (${MAX_EXTERNAL_RECORD_ID_LENGTH}).`,
            FileName: record.SourceFileName,
            SheetName: record.SourceSheetName,
            RowNumber: record.SourceRowNumber,
            ColumnName: slice?.ExternalKeyColumns[0],
            EntityName: record.EntityName,
        });
        return;
    }

    const keyLower = key.toLowerCase();
    if (seenExternalIds.has(keyLower)) {
        issues.push({
            Severity: 'error',
            Code: 'DUPLICATE_EXTERNAL_KEY',
            Message: `Duplicate external key '${key}' for entity '${record.EntityName}' at row ${record.SourceRowNumber}.`,
            FileName: record.SourceFileName,
            SheetName: record.SourceSheetName,
            RowNumber: record.SourceRowNumber,
            ColumnName: slice?.ExternalKeyColumns[0],
            EntityName: record.EntityName,
        });
        return;
    }
    seenExternalIds.add(keyLower);
}

function validateRequiredFieldsOnRecord(
    record: FlatFilePlannedEntityRecord,
    requiredFields: readonly FlatFileEntityFieldDescriptor[],
    parentRefNamesLower: ReadonlySet<string>,
    issues: FlatFileValidationIssue[]
): void {
    for (const field of requiredFields) {
        if (parentRefNamesLower.has(field.Name.toLowerCase())) {
            continue;
        }
        const value = getRecordFieldCaseInsensitive(record.Fields, field.Name);
        const missing =
            value === undefined ||
            value === null ||
            (typeof value === 'string' && value.trim().length === 0);
        if (missing) {
            issues.push({
                Severity: 'error',
                Code: 'MISSING_REQUIRED_FIELD',
                Message: `Required field '${record.EntityName}.${field.Name}' is missing at row ${record.SourceRowNumber}.`,
                FileName: record.SourceFileName,
                SheetName: record.SourceSheetName,
                RowNumber: record.SourceRowNumber,
                EntityName: record.EntityName,
                FieldName: field.Name,
            });
        }
    }
}

function getRecordFieldCaseInsensitive(fields: Record<string, unknown>, name: string): unknown {
    if (Object.prototype.hasOwnProperty.call(fields, name)) {
        return fields[name];
    }
    const lower = name.toLowerCase();
    for (const [key, value] of Object.entries(fields)) {
        if (key.toLowerCase() === lower) {
            return value;
        }
    }
    return undefined;
}

function validateFieldValuesOnRecord(
    record: FlatFilePlannedEntityRecord,
    fieldByNameLower: ReadonlyMap<string, FlatFileEntityFieldDescriptor>,
    parentRefNamesLower: ReadonlySet<string>,
    issues: FlatFileValidationIssue[]
): void {
    for (const [fieldName, value] of Object.entries(record.Fields)) {
        if (value === undefined || value === null || (typeof value === 'string' && value.trim().length === 0)) {
            continue;
        }
        // Parent FK columns carry parent external keys until resolution during execution
        if (parentRefNamesLower.has(fieldName.toLowerCase())) {
            continue;
        }
        const fieldDesc = fieldByNameLower.get(fieldName.toLowerCase());
        if (!fieldDesc) {
            continue;
        }

        const typeIssue = checkValueMatchesFieldType(value, fieldDesc);
        if (typeIssue) {
            issues.push({
                Severity: 'error',
                Code: 'INVALID_FIELD_TYPE',
                Message: `${record.EntityName}.${fieldDesc.Name} at row ${record.SourceRowNumber}: ${typeIssue}`,
                FileName: record.SourceFileName,
                SheetName: record.SourceSheetName,
                RowNumber: record.SourceRowNumber,
                EntityName: record.EntityName,
                FieldName: fieldDesc.Name,
            });
        }

        if (isStringSqlType(fieldDesc.Type) && fieldDesc.MaxLength && fieldDesc.MaxLength > 0) {
            const text = String(value);
            if (text.length > fieldDesc.MaxLength) {
                issues.push({
                    Severity: 'error',
                    Code: 'MAX_LENGTH_EXCEEDED',
                    Message: `${record.EntityName}.${fieldDesc.Name} at row ${record.SourceRowNumber} has length ${text.length}, exceeding max length ${fieldDesc.MaxLength}.`,
                    FileName: record.SourceFileName,
                    SheetName: record.SourceSheetName,
                    RowNumber: record.SourceRowNumber,
                    EntityName: record.EntityName,
                    FieldName: fieldDesc.Name,
                });
            }
        }
    }
}

function validateParentReferencesOnRecord(
    record: FlatFilePlannedEntityRecord,
    slice: FlatFileEntitySliceSpec | undefined,
    availableParentKeys: ReadonlyMap<string, ReadonlySet<string>>,
    issues: FlatFileValidationIssue[]
): void {
    for (const ref of slice?.ReferenceMappings ?? []) {
        const presentRef = record.ParentReferences[ref.DestinationField];
        if (!presentRef) {
            if (ref.IsRequired) {
                issues.push({
                    Severity: 'error',
                    Code: 'MISSING_REQUIRED_REFERENCE',
                    Message: `Required parent reference '${record.EntityName}.${ref.DestinationField}' (${ref.ParentEntityName}) is empty at row ${record.SourceRowNumber}.`,
                    FileName: record.SourceFileName,
                    SheetName: record.SourceSheetName,
                    RowNumber: record.SourceRowNumber,
                    ColumnName: ref.SourceParentKeyColumn,
                    EntityName: record.EntityName,
                    FieldName: ref.DestinationField,
                });
            }
            continue;
        }

        const parentSet = availableParentKeys.get(presentRef.ParentEntityName.toLowerCase());
        if (!parentSet || !parentSet.has(presentRef.ParentExternalID.toLowerCase())) {
            issues.push({
                Severity: 'error',
                Code: 'DANGLING_PARENT_REFERENCE',
                Message: `Dangling parent reference on '${record.EntityName}.${ref.DestinationField}' at row ${record.SourceRowNumber}: parent '${presentRef.ParentEntityName}' key '${presentRef.ParentExternalID}' was not found in this batch or existing record maps.`,
                FileName: record.SourceFileName,
                SheetName: record.SourceSheetName,
                RowNumber: record.SourceRowNumber,
                ColumnName: presentRef.ColumnName,
                EntityName: record.EntityName,
                FieldName: ref.DestinationField,
            });
        }
    }
}

/**
 * Coerces a flat-file string value (e.g. `'$1,234.50'`, `'(45.00)'`, `'1,000'`, `'yes'`, `'no'`)
 * into a typed JS number or boolean matching the target SQL column type, aligned with
 * pre-flight validation rules. Leaves already-typed values and unrecognized strings untouched.
 */
export function CoerceFlatFileValueForSqlType(value: unknown, sqlType: string): unknown {
    if (value === null || value === undefined || typeof value !== 'string') {
        return value;
    }
    const trimmed = value.trim();
    if (trimmed.length === 0) {
        return value;
    }
    const typeLower = sqlType.toLowerCase();
    if (isIntegerSqlType(typeLower)) {
        const parsed = ParseNumericString(trimmed);
        if (parsed && parsed.IsInteger) {
            return parsed.Value;
        }
        return value;
    }
    if (isNumericSqlType(typeLower)) {
        const parsed = ParseNumericString(trimmed);
        if (parsed) {
            return parsed.Value;
        }
        return value;
    }
    if (isBooleanSqlType(typeLower)) {
        const boolVal = ParseBooleanString(trimmed);
        if (boolVal !== null) {
            return boolVal;
        }
        if (trimmed === '1') return true;
        if (trimmed === '0') return false;
        return value;
    }
    return value;
}

function checkValueMatchesFieldType(
    value: unknown,
    field: FlatFileEntityFieldDescriptor
): string | null {
    const typeLower = field.Type.toLowerCase();

    if (isIntegerSqlType(typeLower)) {
        let intVal: number;
        if (typeof value === 'number') {
            if (!Number.isInteger(value)) {
                return `value '${value}' is not a valid integer.`;
            }
            intVal = value;
        } else {
            const parsed = ParseNumericString(String(value));
            if (!parsed || !parsed.IsInteger) {
                return `value '${String(value)}' is not a valid integer.`;
            }
            intVal = parsed.Value;
        }
        const bounds = SQL_INT_BOUNDS[typeLower];
        if (bounds && (intVal < bounds[0] || intVal > bounds[1])) {
            return `value '${intVal}' is out of range for ${field.Type} (${bounds[0]}..${bounds[1]}).`;
        }
        return null;
    }

    if (isNumericSqlType(typeLower)) {
        if (typeof value === 'number') {
            return Number.isFinite(value) ? null : `value '${value}' is not a finite number.`;
        }
        const parsed = ParseNumericString(String(value));
        if (!parsed) {
            return `value '${String(value)}' is not a valid number.`;
        }
        return null;
    }

    if (isBooleanSqlType(typeLower)) {
        if (typeof value === 'boolean') return null;
        const lower = String(value).trim().toLowerCase();
        if (ParseBooleanString(lower) !== null || lower === '0' || lower === '1') {
            return null;
        }
        return `value '${String(value)}' is not a valid boolean.`;
    }

    if (typeLower === 'uniqueidentifier' || typeLower === 'uuid') {
        return IsUuidString(String(value).trim())
            ? null
            : `value '${String(value)}' is not a valid UUID.`;
    }

    if (isDateSqlType(typeLower)) {
        if (value instanceof Date) {
            return Number.isNaN(value.getTime()) ? 'invalid Date value.' : null;
        }
        const text = String(value).trim();
        if (IsDateOnlyString(text) || IsDateTimeString(text)) {
            return null;
        }
        return `value '${text}' is not a valid date/datetime.`;
    }

    return null;
}

function isIntegerSqlType(typeLower: string): boolean {
    return (
        typeLower === 'int' ||
        typeLower === 'integer' ||
        typeLower === 'bigint' ||
        typeLower === 'smallint' ||
        typeLower === 'tinyint'
    );
}

function isNumericSqlType(typeLower: string): boolean {
    return (
        typeLower === 'decimal' ||
        typeLower === 'numeric' ||
        typeLower === 'money' ||
        typeLower === 'smallmoney' ||
        typeLower === 'float' ||
        typeLower === 'real' ||
        typeLower === 'double' ||
        typeLower === 'number'
    );
}

function isBooleanSqlType(typeLower: string): boolean {
    return typeLower === 'bit' || typeLower === 'boolean' || typeLower === 'bool';
}

function isDateSqlType(typeLower: string): boolean {
    return (
        typeLower === 'date' ||
        typeLower === 'datetime' ||
        typeLower === 'datetime2' ||
        typeLower === 'smalldatetime' ||
        typeLower === 'datetimeoffset' ||
        typeLower === 'timestamp' ||
        typeLower === 'timestamptz'
    );
}

function isStringSqlType(typeName: string): boolean {
    const lower = typeName.toLowerCase();
    return (
        lower.includes('char') ||
        lower === 'text' ||
        lower === 'ntext' ||
        lower === 'string'
    );
}

function countErrorsSince(
    issues: readonly FlatFileValidationIssue[],
    startIdx: number,
    entityName: string
): number {
    let count = 0;
    const targetLower = entityName.toLowerCase();
    for (let i = startIdx; i < issues.length; i++) {
        const issue = issues[i];
        if (issue.Severity === 'error' && (!issue.EntityName || issue.EntityName.toLowerCase() === targetLower)) {
            count++;
        }
    }
    return count;
}

// ─── Column Suggestion Helpers ───────────────────────────────────────

/**
 * Computes an injective assignment mapping each distinct saved-layout source sheet key
 * (`BuildFlatFileSheetKey(slice.SourceFileName, slice.SourceSheetName)`) to a distinct
 * uploaded {@link FlatFileParsedSheet}, supporting renamed/dated multi-file uploads
 * (e.g. `jan_customers.csv` + `jan_orders.csv` -> `feb_customers.csv` + `feb_orders.csv`).
 * Returns `null` when the uploaded sheets cannot uniquely cover every sheet in the layout.
 */
export function ResolveSavedLayoutSheetAssignments(
    layout: FlatFileSavedLayout,
    sheets: readonly FlatFileParsedSheet[]
): Map<string, FlatFileParsedSheet> | null {
    if (sheets.length === 0) {
        return null;
    }

    const slicesBySheet = new Map<string, { SheetKey: string; SheetNameLower: string; RequiredCols: Set<string> }>();
    for (const slice of layout.MappingSpec.EntitySlices) {
        const key = BuildFlatFileSheetKey(slice.SourceFileName, slice.SourceSheetName);
        const entry = slicesBySheet.get(key) ?? {
            SheetKey: key,
            SheetNameLower: slice.SourceSheetName.toLowerCase(),
            RequiredCols: new Set<string>(),
        };
        for (const fm of slice.FieldMappings) {
            entry.RequiredCols.add(NormalizeColumnName(fm.SourceColumn));
        }
        slicesBySheet.set(key, entry);
    }

    const requirements = Array.from(slicesBySheet.values());
    if (requirements.length === 0) {
        return new Map();
    }
    if (sheets.length < requirements.length) {
        return null;
    }

    const uploadedMeta = sheets.map(s => ({
        Sheet: s,
        SheetKey: BuildFlatFileSheetKey(s.FileName, s.SheetName),
        SheetNameLower: s.SheetName.toLowerCase(),
        Headers: new Set(s.Fingerprint.NormalizedHeaders),
    }));

    const candidatesPerReq = requirements.map(req => {
        const exactKeyMatches: number[] = [];
        const sameNameCoverMatches: number[] = [];
        const headerCoverMatches: number[] = [];

        for (let i = 0; i < uploadedMeta.length; i++) {
            const up = uploadedMeta[i];
            if (req.RequiredCols.size === 0) {
                if (up.SheetKey === req.SheetKey) {
                    exactKeyMatches.push(i);
                } else if (requirements.length === 1 && sheets.length === 1) {
                    headerCoverMatches.push(i);
                } else if (requirements.length === 1 && up.Sheet.Fingerprint.Hash === layout.FingerprintHash) {
                    headerCoverMatches.push(i);
                }
                continue;
            }
            let coversAll = true;
            for (const col of req.RequiredCols) {
                if (!up.Headers.has(col)) {
                    coversAll = false;
                    break;
                }
            }
            if (!coversAll) {
                continue;
            }
            if (up.SheetKey === req.SheetKey) {
                exactKeyMatches.push(i);
            } else if (req.SheetNameLower && up.SheetNameLower === req.SheetNameLower) {
                sameNameCoverMatches.push(i);
            } else {
                headerCoverMatches.push(i);
            }
        }
        return [...exactKeyMatches, ...sameNameCoverMatches, ...headerCoverMatches];
    });

    const assignedReqBySheet = new Array<number>(uploadedMeta.length).fill(-1);
    const tryAssign = (reqIdx: number, visited: boolean[]): boolean => {
        for (const sheetIdx of candidatesPerReq[reqIdx]) {
            if (visited[sheetIdx]) continue;
            visited[sheetIdx] = true;
            if (
                assignedReqBySheet[sheetIdx] === -1 ||
                tryAssign(assignedReqBySheet[sheetIdx], visited)
            ) {
                assignedReqBySheet[sheetIdx] = reqIdx;
                return true;
            }
        }
        return false;
    };

    for (let reqIdx = 0; reqIdx < requirements.length; reqIdx++) {
        if (!tryAssign(reqIdx, new Array<boolean>(uploadedMeta.length).fill(false))) {
            return null;
        }
    }

    const assignment = new Map<string, FlatFileParsedSheet>();
    for (let sheetIdx = 0; sheetIdx < assignedReqBySheet.length; sheetIdx++) {
        const reqIdx = assignedReqBySheet[sheetIdx];
        if (reqIdx >= 0) {
            assignment.set(requirements[reqIdx].SheetKey, uploadedMeta[sheetIdx].Sheet);
        }
    }
    return assignment;
}

function findMatchingSavedLayout(
    sheets: readonly FlatFileParsedSheet[],
    savedLayouts: readonly FlatFileSavedLayout[]
): FlatFileSavedLayout | null {
    if (savedLayouts.length === 0 || sheets.length === 0) {
        return null;
    }
    const sheetHashes = new Set(sheets.map(s => s.Fingerprint.Hash));
    const candidates = savedLayouts.filter(layout => {
        if (!layout.FingerprintHash || !sheetHashes.has(layout.FingerprintHash)) {
            return false;
        }
        return ResolveSavedLayoutSheetAssignments(layout, sheets) !== null;
    });
    if (candidates.length === 0) {
        return null;
    }
    candidates.sort((a, b) => {
        if (b.UsageCount !== a.UsageCount) return b.UsageCount - a.UsageCount;
        return b.UpdatedAt.localeCompare(a.UpdatedAt);
    });
    return candidates[0];
}

function buildSuggestionsFromSavedLayout(
    layout: FlatFileSavedLayout,
    sheets: readonly FlatFileParsedSheet[]
): FlatFileColumnSuggestion[] {
    const assignments = ResolveSavedLayoutSheetAssignments(layout, sheets);
    const matchedSheet = sheets.find(s => s.Fingerprint.Hash === layout.FingerprintHash);
    const sheetByKey = new Map(sheets.map(s => [BuildFlatFileSheetKey(s.FileName, s.SheetName), s]));
    const suggestions: FlatFileColumnSuggestion[] = [];
    for (const slice of layout.MappingSpec.EntitySlices) {
        const savedKey = BuildFlatFileSheetKey(slice.SourceFileName, slice.SourceSheetName);
        const currentSheet =
            assignments?.get(savedKey) ??
            sheetByKey.get(savedKey) ??
            (sheets.length === 1 ? sheets[0] : matchedSheet);
        for (const fm of slice.FieldMappings) {
            suggestions.push({
                SourceColumn: fm.SourceColumn,
                SourceFileName: currentSheet?.FileName ?? slice.SourceFileName,
                SourceSheetName: currentSheet?.SheetName ?? slice.SourceSheetName,
                SuggestedEntityName: slice.TargetEntityName,
                SuggestedFieldName: fm.DestinationField,
                Confidence: 1.0,
                Rationale: `Matched saved layout '${layout.Name}' by header fingerprint.`,
                MatchedBy: 'saved-layout',
            });
        }
    }
    return suggestions;
}

function findBestHeuristicSuggestion(
    sheet: FlatFileParsedSheet,
    column: FlatFileColumnProfile,
    entities: readonly FlatFileEntityDescriptor[]
): FlatFileColumnSuggestion | null {
    let best: FlatFileColumnSuggestion | null = null;
    const normalizedSheet = NormalizeColumnName(sheet.SheetName);

    for (const entity of entities) {
        const normalizedEntity = NormalizeColumnName(entity.Name);
        const singularEntity = toSingularToken(normalizedEntity);
        const sheetMatchesEntity =
            normalizedSheet === normalizedEntity ||
            normalizedSheet === singularEntity ||
            normalizedSheet.includes(singularEntity);

        for (const field of entity.Fields) {
            if (field.IsReadOnly || field.IsVirtual || field.Name.startsWith('__mj_')) {
                continue;
            }
            const scored = scoreColumnToField(column, entity, field, singularEntity, sheetMatchesEntity);
            if (!scored || scored.Confidence < MIN_SUGGESTION_CONFIDENCE) {
                continue;
            }
            if (!best || scored.Confidence > best.Confidence) {
                best = {
                    SourceColumn: column.Name,
                    SourceFileName: sheet.FileName,
                    SourceSheetName: sheet.SheetName,
                    SuggestedEntityName: entity.Name,
                    SuggestedFieldName: field.Name,
                    Confidence: roundConfidence(scored.Confidence),
                    Rationale: scored.Rationale,
                    MatchedBy: scored.MatchedBy,
                };
            }
        }
    }
    return best;
}

function scoreColumnToField(
    column: FlatFileColumnProfile,
    entity: FlatFileEntityDescriptor,
    field: FlatFileEntityFieldDescriptor,
    singularEntity: string,
    sheetMatchesEntity: boolean
): { Confidence: number; MatchedBy: FlatFileSuggestionMatchKind; Rationale: string } | null {
    const colNorm = column.NormalizedName;
    const fieldNorm = NormalizeColumnName(field.Name);
    const displayNorm = field.DisplayName ? NormalizeColumnName(field.DisplayName) : fieldNorm;

    let baseScore = 0;
    let matchedBy: FlatFileSuggestionMatchKind = 'token';
    let rationale = '';

    if (column.Name.trim().toLowerCase() === field.Name.toLowerCase()) {
        baseScore = 0.96;
        matchedBy = 'exact';
        rationale = `Exact column name match to ${entity.Name}.${field.Name}.`;
    } else if (colNorm === fieldNorm || colNorm === displayNorm) {
        baseScore = 0.91;
        matchedBy = 'normalized';
        rationale = `Normalized header '${colNorm}' matches ${entity.Name}.${field.Name}.`;
    } else if (colNorm === `${singularEntity}_${fieldNorm}`) {
        baseScore = 0.9;
        matchedBy = 'normalized';
        rationale = `Entity-prefixed header '${column.Name}' matches ${entity.Name}.${field.Name}.`;
    } else if (matchesSynonym(colNorm, fieldNorm, singularEntity)) {
        baseScore = 0.82;
        matchedBy = 'synonym';
        rationale = `Column '${column.Name}' matched common synonym for ${entity.Name}.${field.Name}.`;
    } else {
        const overlap = computeTokenOverlap(colNorm, fieldNorm, singularEntity);
        if (overlap >= 0.5) {
            baseScore = 0.52 + overlap * 0.24;
            matchedBy = 'token';
            rationale = `Token overlap (${Math.round(overlap * 100)}%) between '${column.Name}' and ${entity.Name}.${field.Name}.`;
        } else if (column.InferredType === 'email' && fieldNorm.includes('email')) {
            baseScore = 0.65;
            matchedBy = 'type-hint';
            rationale = `Email data profile matched ${entity.Name}.${field.Name}.`;
        } else {
            return null;
        }
    }

    const typeDelta = computeTypeCompatibilityAdjustment(column.InferredType, field.Type);
    const entityBoost = sheetMatchesEntity ? 0.03 : 0;
    const finalScore = Math.max(0, Math.min(0.99, baseScore + typeDelta + entityBoost));

    return {
        Confidence: finalScore,
        MatchedBy: matchedBy,
        Rationale: rationale,
    };
}

function matchesSynonym(colNorm: string, fieldNorm: string, singularEntity: string): boolean {
    const strippedCol = colNorm.startsWith(`${singularEntity}_`)
        ? colNorm.slice(singularEntity.length + 1)
        : colNorm;
    const aliases = FIELD_SYNONYM_MAP[fieldNorm];
    if (!aliases) {
        return false;
    }
    return aliases.includes(colNorm) || aliases.includes(strippedCol);
}

function computeTokenOverlap(colNorm: string, fieldNorm: string, singularEntity: string): number {
    const colTokens = colNorm.split('_').filter(t => t.length > 0 && t !== singularEntity);
    const fieldTokens = fieldNorm.split('_').filter(t => t.length > 0);
    if (colTokens.length === 0 || fieldTokens.length === 0) {
        return 0;
    }
    const fieldSet = new Set(fieldTokens);
    let shared = 0;
    for (const token of colTokens) {
        if (fieldSet.has(token)) {
            shared++;
        }
    }
    const unionSize = new Set([...colTokens, ...fieldTokens]).size;
    return unionSize === 0 ? 0 : shared / unionSize;
}

function computeTypeCompatibilityAdjustment(
    inferred: FlatFileColumnDataType,
    sqlType: string
): number {
    const lower = sqlType.toLowerCase();
    if (isIntegerSqlType(lower)) {
        if (inferred === 'integer') return 0.03;
        if (inferred === 'number' || inferred === 'currency') return -0.05;
        return -0.25;
    }
    if (isNumericSqlType(lower)) {
        if (inferred === 'number' || inferred === 'integer' || inferred === 'currency') return 0.03;
        return -0.25;
    }
    if (isBooleanSqlType(lower)) {
        return inferred === 'boolean' ? 0.03 : -0.25;
    }
    if (isDateSqlType(lower)) {
        return inferred === 'date' || inferred === 'datetime' ? 0.03 : -0.25;
    }
    if (lower === 'uniqueidentifier' || lower === 'uuid') {
        return inferred === 'uuid' ? 0.03 : -0.15;
    }
    return 0;
}

function toSingularToken(normalized: string): string {
    if (normalized.endsWith('ies') && normalized.length > 4) {
        return `${normalized.slice(0, -3)}y`;
    }
    if (normalized.endsWith('s') && !normalized.endsWith('ss') && normalized.length > 2) {
        return normalized.slice(0, -1);
    }
    return normalized;
}

function roundConfidence(value: number): number {
    return Math.round(value * 1000) / 1000;
}

// ─── AI Prompt & Response Validation Helpers ─────────────────────────

function sanitizeMetadataForAiPrompt(raw: string): string {
    const cleaned = stripControlCharsAndCollapseWhitespace(raw);
    const truncated = cleaned.length > MAX_AI_METADATA_TEXT_LENGTH
        ? `${cleaned.slice(0, MAX_AI_METADATA_TEXT_LENGTH)}...`
        : cleaned;
    return neutralizeAngleBrackets(truncated);
}

function sanitizeSampleForAiPrompt(raw: string): string {
    const trimmed = stripControlCharsAndCollapseWhitespace(raw);
    if (trimmed.length === 0) {
        return '';
    }
    if (IsEmailString(trimmed)) {
        const atIdx = trimmed.indexOf('@');
        const firstChar = trimmed[0] ?? 'x';
        return neutralizeAngleBrackets(`${firstChar}***${trimmed.slice(atIdx)}`);
    }
    if (looksLikeSecretToken(trimmed)) {
        return '[redacted]';
    }
    if (looksLikeSsn(trimmed)) {
        return '[ssn]';
    }
    if (looksLikeCardOrAccountNumber(trimmed)) {
        return '[number]';
    }
    if (looksLikePhoneNumber(trimmed)) {
        return '[phone]';
    }
    const maskedEmails = maskEmbeddedEmails(trimmed);
    const truncated = maskedEmails.length > MAX_AI_SAMPLE_VALUE_LENGTH
        ? `${maskedEmails.slice(0, MAX_AI_SAMPLE_VALUE_LENGTH)}...`
        : maskedEmails;
    return neutralizeAngleBrackets(truncated);
}

function neutralizeAngleBrackets(raw: string): string {
    if (!raw.includes('<') && !raw.includes('>')) {
        return raw;
    }
    let out = '';
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (ch === '<') out += '&lt;';
        else if (ch === '>') out += '&gt;';
        else out += ch;
    }
    return out;
}

function stripControlCharsAndCollapseWhitespace(raw: string): string {
    let out = '';
    let lastWasSpace = true;
    for (let i = 0; i < raw.length; i++) {
        const code = raw.charCodeAt(i);
        if (code < 32 || code === 127) {
            if (!lastWasSpace) {
                out += ' ';
                lastWasSpace = true;
            }
        } else if (code === 32) {
            if (!lastWasSpace) {
                out += ' ';
                lastWasSpace = true;
            }
        } else {
            out += raw[i];
            lastWasSpace = false;
        }
    }
    return out.trim();
}

function looksLikeSecretToken(value: string): boolean {
    const lower = value.toLowerCase();
    if (
        lower.startsWith('bearer ') ||
        lower.startsWith('sk-') ||
        lower.startsWith('ghp_') ||
        lower.startsWith('gho_') ||
        lower.startsWith('akia') ||
        lower.startsWith('xoxb-') ||
        lower.startsWith('eyj')
    ) {
        return true;
    }
    return false;
}

function looksLikeSsn(value: string): boolean {
    if (value.length !== 11 || value[3] !== '-' || value[6] !== '-') {
        return false;
    }
    for (let i = 0; i < 11; i++) {
        if (i === 3 || i === 6) continue;
        const code = value.charCodeAt(i);
        if (code < 48 || code > 57) return false;
    }
    return true;
}

function looksLikeCardOrAccountNumber(value: string): boolean {
    let digits = 0;
    for (let i = 0; i < value.length; i++) {
        const ch = value[i];
        const code = ch.charCodeAt(0);
        if (code >= 48 && code <= 57) {
            digits++;
        } else if (ch !== ' ' && ch !== '-') {
            return false;
        }
    }
    return digits >= 13 && digits <= 19;
}

function looksLikePhoneNumber(value: string): boolean {
    let digits = 0;
    let hasSeparator = false;
    for (let i = 0; i < value.length; i++) {
        const ch = value[i];
        const code = ch.charCodeAt(0);
        if (code >= 48 && code <= 57) {
            digits++;
        } else if (ch === '-' || ch === '.' || ch === ' ' || ch === '(' || ch === ')' || ch === '+') {
            hasSeparator = true;
        } else {
            return false;
        }
    }
    return (hasSeparator && digits >= 10 && digits <= 15) || (!hasSeparator && digits === 10);
}

const EMAIL_BOUNDARY_CHARS = new Set([' ', ',', ';', ':', '(', ')', '[', ']', '{', '}', '<', '>', '"', "'"]);

function maskEmbeddedEmails(value: string): string {
    if (!value.includes('@')) {
        return value;
    }
    let out = '';
    let start = 0;
    for (let i = 0; i <= value.length; i++) {
        const isEnd = i === value.length;
        const ch = isEnd ? '' : value[i];
        if (isEnd || EMAIL_BOUNDARY_CHARS.has(ch)) {
            if (i > start) {
                const token = value.slice(start, i);
                if (IsEmailString(token)) {
                    const atIdx = token.indexOf('@');
                    out += `${token[0] ?? 'x'}***${token.slice(atIdx)}`;
                } else {
                    out += token;
                }
            }
            if (!isEnd) {
                out += ch;
            }
            start = i + 1;
        }
    }
    return out;
}

function parseAiResponsePayload(
    rawResponse: string | Record<string, unknown>
): Record<string, unknown> | null {
    if (typeof rawResponse !== 'string') {
        return rawResponse;
    }
    const stripped = stripMarkdownCodeFence(rawResponse.trim());
    if (stripped.length === 0) {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(stripped);
        if (Array.isArray(parsed)) {
            return { Suggestions: parsed };
        }
        if (parsed && typeof parsed === 'object') {
            return parsed as Record<string, unknown>;
        }
        return null;
    } catch {
        return null;
    }
}

function stripMarkdownCodeFence(text: string): string {
    if (!text.startsWith('```')) {
        return text;
    }
    const firstNewline = text.indexOf('\n');
    if (firstNewline < 0) {
        return text;
    }
    const closingFence = text.lastIndexOf('```');
    if (closingFence <= firstNewline) {
        return text.slice(firstNewline + 1).trim();
    }
    return text.slice(firstNewline + 1, closingFence).trim();
}

function extractSuggestionItems(parsed: Record<string, unknown>): Record<string, unknown>[] {
    const candidate = parsed['Suggestions'] ?? parsed['suggestions'] ?? parsed['mappings'];
    if (!Array.isArray(candidate)) {
        return [];
    }
    const items: Record<string, unknown>[] = [];
    for (const entry of candidate) {
        if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
            items.push(entry as Record<string, unknown>);
        }
    }
    return items;
}

function buildValidHeaderLookup(
    sheets: readonly FlatFileParsedSheet[]
): {
    ByFileAndSheet: Map<string, Map<string, { Header: string; FileName: string; SheetName: string }>>;
    ByUniqueSheet: Map<string, Map<string, { Header: string; FileName: string; SheetName: string }>>;
} {
    const byFileAndSheet = new Map<string, Map<string, { Header: string; FileName: string; SheetName: string }>>();
    const sheetCounts = new Map<string, number>();
    for (const sheet of sheets) {
        const lower = sheet.SheetName.toLowerCase();
        sheetCounts.set(lower, (sheetCounts.get(lower) ?? 0) + 1);
    }

    const byUniqueSheet = new Map<string, Map<string, { Header: string; FileName: string; SheetName: string }>>();
    for (const sheet of sheets) {
        const headerMap = new Map<string, { Header: string; FileName: string; SheetName: string }>();
        for (const header of sheet.Headers) {
            headerMap.set(header.toLowerCase(), {
                Header: header,
                FileName: sheet.FileName,
                SheetName: sheet.SheetName,
            });
        }
        byFileAndSheet.set(BuildFlatFileSheetKey(sheet.FileName, sheet.SheetName), headerMap);
        const sheetLower = sheet.SheetName.toLowerCase();
        if ((sheetCounts.get(sheetLower) ?? 0) === 1) {
            byUniqueSheet.set(sheetLower, headerMap);
        }
    }
    return { ByFileAndSheet: byFileAndSheet, ByUniqueSheet: byUniqueSheet };
}

function buildGlobalHeaderLookup(
    sheets: readonly FlatFileParsedSheet[]
): Map<string, { Header: string; FileName: string; SheetName: string }> {
    const all = new Map<string, { Header: string; FileName: string; SheetName: string }>();
    for (const sheet of sheets) {
        for (const header of sheet.Headers) {
            const lower = header.toLowerCase();
            if (!all.has(lower)) {
                all.set(lower, {
                    Header: header,
                    FileName: sheet.FileName,
                    SheetName: sheet.SheetName,
                });
            }
        }
    }
    return all;
}

function buildEntityFieldLookup(
    entities: readonly FlatFileEntityDescriptor[]
): Map<string, { EntityName: string; FieldsByLower: Map<string, string> }> {
    const lookup = new Map<string, { EntityName: string; FieldsByLower: Map<string, string> }>();
    for (const entity of entities) {
        const fieldsByLower = new Map<string, string>();
        for (const field of entity.Fields) {
            if (!field.IsReadOnly && !field.IsVirtual && !field.Name.toLowerCase().startsWith('__mj_')) {
                fieldsByLower.set(field.Name.toLowerCase(), field.Name);
            }
        }
        lookup.set(entity.Name.toLowerCase(), {
            EntityName: entity.Name,
            FieldsByLower: fieldsByLower,
        });
    }
    return lookup;
}

function validateSingleAiSuggestion(
    item: Record<string, unknown>,
    validHeadersBySheet: {
        ByFileAndSheet: ReadonlyMap<string, ReadonlyMap<string, { Header: string; FileName: string; SheetName: string }>>;
        ByUniqueSheet: ReadonlyMap<string, ReadonlyMap<string, { Header: string; FileName: string; SheetName: string }>>;
    },
    allValidHeaders: ReadonlyMap<string, { Header: string; FileName: string; SheetName: string }>,
    entityFieldLookup: ReadonlyMap<string, { EntityName: string; FieldsByLower: ReadonlyMap<string, string> }>
): FlatFileColumnSuggestion | null {
    const sourceColumnRaw = typeof item['SourceColumn'] === 'string' ? item['SourceColumn'].trim() : '';
    const entityRaw = typeof item['SuggestedEntityName'] === 'string' ? item['SuggestedEntityName'].trim() : '';
    const fieldRaw = typeof item['SuggestedFieldName'] === 'string' ? item['SuggestedFieldName'].trim() : '';
    const fileRaw = typeof item['SourceFileName'] === 'string' ? item['SourceFileName'].trim() : '';
    const sheetRaw = typeof item['SourceSheetName'] === 'string' ? item['SourceSheetName'].trim() : '';

    if (!sourceColumnRaw || !entityRaw || !fieldRaw) {
        return null;
    }

    const colLower = sourceColumnRaw.toLowerCase();
    let headerMatch: { Header: string; FileName: string; SheetName: string } | undefined;
    if (fileRaw && sheetRaw) {
        headerMatch = validHeadersBySheet.ByFileAndSheet.get(BuildFlatFileSheetKey(fileRaw, sheetRaw))?.get(colLower);
    } else if (sheetRaw) {
        headerMatch = validHeadersBySheet.ByUniqueSheet.get(sheetRaw.toLowerCase())?.get(colLower);
    } else {
        headerMatch = allValidHeaders.get(colLower);
    }
    if (!headerMatch) {
        return null;
    }

    const entityMatch = entityFieldLookup.get(entityRaw.toLowerCase());
    if (!entityMatch) {
        return null;
    }
    const canonicalField = entityMatch.FieldsByLower.get(fieldRaw.toLowerCase());
    if (!canonicalField) {
        return null;
    }

    const rawConfidence = typeof item['Confidence'] === 'number' && Number.isFinite(item['Confidence'])
        ? item['Confidence']
        : 0.75;
    const confidence = roundConfidence(Math.max(0, Math.min(1, rawConfidence)));
    const rationale = typeof item['Rationale'] === 'string' && item['Rationale'].trim().length > 0
        ? item['Rationale'].trim()
        : `AI-suggested mapping to ${entityMatch.EntityName}.${canonicalField}.`;

    return {
        SourceColumn: headerMatch.Header,
        SourceFileName: headerMatch.FileName,
        SourceSheetName: headerMatch.SheetName,
        SuggestedEntityName: entityMatch.EntityName,
        SuggestedFieldName: canonicalField,
        Confidence: confidence,
        Rationale: rationale,
        MatchedBy: 'ai',
    };
}
