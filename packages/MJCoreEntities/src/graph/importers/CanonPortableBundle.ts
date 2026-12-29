/**
 * @fileoverview Portable Canon Bundles — export a caller-visible Canon graph into a portable
 * versioned JSON bundle and import it into another MJ instance strictly as `Proposed` rows
 * through the one proposal ledger (Wave 8 Slice 8.1 / MJ#6811).
 *
 * Security & Governance Guarantees:
 * - **Visibility (MJ#6811 Rule 3)**: Export enforces graph `Read` permission AND caller-scoped
 *   visibility (`FilterNodesForUser`). Hidden concepts and edges touching hidden concepts are
 *   omitted completely. Provenance exports ONLY pointers (`EntityName`, `RecordID`,
 *   `AuthorityTierName`), never raw source document text.
 * - **One Proposal Ledger (MJ#6811 Rule 2/5 & Frozen Test #8)**: Import implements
 *   {@link ICanonTaxonomyImporter} and executes through {@link RunCanonTaxonomyImport} — dry run
 *   by default, validated against `MJ: Graph Edge Type Endpoints`, and writes ONLY `Proposed`
 *   ledger rows (`Origin = 'Inferred'`). A graph exported from one database imports into another
 *   as proposals and nothing else.
 *
 * @module @memberjunction/core-entities
 */

import { z } from 'zod';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString, UUIDMap, UUIDSet } from '@memberjunction/global';
import type { MJGraphConceptEntity, MJGraphEdgeEntity } from '../../generated/entities/__mj';
import type { GraphNodeRef } from '../BaseGraphEdgeProvider';
import { GraphEngine } from '../GraphEngine';
import {
    NormalizeCanonConceptType,
    type CanonImportConceptItem,
    type CanonImportEdgeItem,
    type CanonImportValidationError,
    type CanonParsedImportModel,
    type ICanonTaxonomyImporter,
} from './CanonTaxonomyImporter';

export const CANON_BUNDLE_FORMAT = 'MJ-Canon-Bundle';
export const CANON_BUNDLE_SCHEMA_VERSION = '1.0.0';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const AUTHORITY_TIERS_ENTITY = 'MJ: Graph Authority Tiers';

/** Provenance pointer exported in a portable bundle (pointers only, never raw source text). */
export interface CanonBundleProvenancePointer {
    readonly EntityName: string;
    readonly RecordID: string;
    readonly EdgeTypeName: string;
}

/** One concept exported into a portable Canon bundle. */
export interface CanonBundleConcept {
    readonly Name: string;
    readonly ConceptType: MJGraphConceptEntity['ConceptType'];
    readonly Description: string | null;
    readonly Specification: string | null;
    readonly Synonyms: readonly string[];
    readonly AuthorityTierName: string | null;
    readonly ProvenancePointers: readonly CanonBundleProvenancePointer[];
}

/** One typed edge between two exported concepts (or metadata records) in a portable Canon bundle. */
export interface CanonBundleEdge {
    readonly EdgeTypeName: string;
    readonly SourceConceptName: string;
    readonly TargetConceptName: string;
    readonly Description: string | null;
    readonly Weight: number | null;
}

/** Authority tier metadata snapshot included in a portable Canon bundle. */
export interface CanonBundleAuthorityTier {
    readonly Name: string;
    readonly Rank: number;
    readonly Description: string | null;
}

/** Portable Canon bundle JSON envelope (MJ#6811). */
export interface CanonPortableBundle {
    readonly BundleFormat: typeof CANON_BUNDLE_FORMAT;
    readonly SchemaVersion: typeof CANON_BUNDLE_SCHEMA_VERSION;
    readonly ExportedAt: string;
    readonly SourceGraphName: string;
    readonly SourceGraphDescription: string | null;
    readonly AuthorityTiers: readonly CanonBundleAuthorityTier[];
    readonly Concepts: readonly CanonBundleConcept[];
    readonly Edges: readonly CanonBundleEdge[];
}

/** Options for {@link ExportCanonGraphBundle}. */
export interface ExportCanonGraphBundleOptions {
    /** Include `Provisional` concepts alongside `Approved` (default `false`: Approved only). */
    readonly IncludeProvisional?: boolean;
}

/** Result of {@link ExportCanonGraphBundle}. */
export interface ExportCanonGraphBundleResult {
    readonly Success: boolean;
    readonly Bundle: CanonPortableBundle | null;
    readonly RedactedOrHiddenCount: number;
    readonly ErrorMessage?: string;
}

function parseSynonymsJson(raw: string | null | undefined): string[] {
    if (!raw || !raw.trim()) {
        return [];
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) {
            return parsed.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map((s) => s.trim());
        }
    } catch {
        // Fallback: comma-separated legacy string
    }
    return raw
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
}

/**
 * Export a caller-readable Canon graph into a portable {@link CanonPortableBundle}.
 * Enforces graph `Read` permission + caller visibility (`FilterNodesForUser`); omits hidden
 * concepts, redacts nothing into the bundle (excludes redacted/hidden concepts completely so
 * private sources never leak across instances), and exports provenance as pointers only.
 */
export async function ExportCanonGraphBundle(
    graphNameOrId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options: ExportCanonGraphBundleOptions = {},
): Promise<ExportCanonGraphBundleResult> {
    const trimmedRef = graphNameOrId?.trim() ?? '';
    if (!trimmedRef) {
        return { Success: false, Bundle: null, RedactedOrHiddenCount: 0, ErrorMessage: 'Graph name or ID is required.' };
    }

    await GraphEngine.Instance.Config(false, contextUser, provider);
    const graph = await GraphEngine.Instance.GetGraphForUser(trimmedRef, contextUser, undefined, provider, 'Read');
    if (!graph) {
        return {
            Success: false,
            Bundle: null,
            RedactedOrHiddenCount: 0,
            ErrorMessage: `Access denied or graph not found: caller must hold Read permission on active graph '${trimmedRef}'.`,
        };
    }

    const rv = RunView.FromMetadataProvider(provider);
    const allowedStatuses = options.IncludeProvisional === true
        ? `('Approved', 'Provisional')`
        : `('Approved')`;

    const [conceptsRes, edgesRes, tiersRes] = await Promise.all([
        rv.RunView<{
            ID: string;
            Name: string;
            ConceptType: MJGraphConceptEntity['ConceptType'];
            Description: string | null;
            Specification: string | null;
            Synonyms: string | null;
            AuthorityTierID: string | null;
            Status: MJGraphConceptEntity['Status'];
        }>(
            {
                EntityName: GRAPH_CONCEPTS_ENTITY,
                ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}' AND [Status] IN ${allowedStatuses}`,
                Fields: ['ID', 'Name', 'ConceptType', 'Description', 'Specification', 'Synonyms', 'AuthorityTierID', 'Status'],
                OrderBy: '[Name] ASC',
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
            contextUser,
        ),
        rv.RunView<{
            ID: string;
            EdgeTypeID: string;
            SourceEntityID: string;
            SourceRecordID: string;
            TargetEntityID: string;
            TargetRecordID: string;
            Description: string | null;
            Weight: number | null;
            Status: MJGraphEdgeEntity['Status'];
        }>(
            {
                EntityName: GRAPH_EDGES_ENTITY,
                ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}' AND [Status] IN ${allowedStatuses}`,
                Fields: [
                    'ID',
                    'EdgeTypeID',
                    'SourceEntityID',
                    'SourceRecordID',
                    'TargetEntityID',
                    'TargetRecordID',
                    'Description',
                    'Weight',
                    'Status',
                ],
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
            contextUser,
        ),
        provider.EntityByName(AUTHORITY_TIERS_ENTITY)
            ? rv.RunView<{
                  ID: string;
                  Name: string;
                  Rank: number;
                  Description: string | null;
              }>(
                  {
                      EntityName: AUTHORITY_TIERS_ENTITY,
                      Fields: ['ID', 'Name', 'Rank', 'Description'],
                      OrderBy: '[Rank] ASC',
                      ResultType: 'simple',
                      IgnoreMaxRows: true,
                  },
                  contextUser,
              )
            : Promise.resolve({ Success: true, Results: [] }),
    ]);

    if (!conceptsRes.Success) {
        return {
            Success: false,
            Bundle: null,
            RedactedOrHiddenCount: 0,
            ErrorMessage: `Failed loading concepts for export: ${conceptsRes.ErrorMessage ?? 'unknown error'}`,
        };
    }

    const rawConcepts = conceptsRes.Results ?? [];
    const nodeRefs: GraphNodeRef[] = rawConcepts.map((c) => ({
        EntityName: GRAPH_CONCEPTS_ENTITY,
        RecordID: c.ID,
    }));

    const visibleMap = await GraphEngine.Instance.FilterNodesForUser(nodeRefs, contextUser, undefined, {
        Provider: provider,
        Graph: graph,
        IncludeProposed: false,
    });

    const tierById = new UUIDMap<{ Name: string; Rank: number; Description: string | null }>();
    const exportedTiers: CanonBundleAuthorityTier[] = [];
    for (const t of tiersRes.Results ?? []) {
        tierById.Set(t.ID, { Name: t.Name, Rank: t.Rank, Description: t.Description ?? null });
        exportedTiers.push({ Name: t.Name, Rank: t.Rank, Description: t.Description ?? null });
    }

    const visibleConceptById = new UUIDMap<{ Name: string }>();
    const visibleConceptIds = new UUIDSet();
    let hiddenCount = 0;

    for (const c of rawConcepts) {
        const key = GraphEngine.Instance.GetNodeKey({ EntityName: GRAPH_CONCEPTS_ENTITY, RecordID: c.ID });
        const view = visibleMap.get(key);
        if (!view || view.IsRedacted) {
            hiddenCount += 1;
            continue;
        }
        visibleConceptIds.Add(c.ID);
        visibleConceptById.Set(c.ID, { Name: c.Name });
    }

    const conceptsEntityId = provider.EntityByName(GRAPH_CONCEPTS_ENTITY)?.ID ?? '';
    const provenanceCandidates: Array<{
        readonly SourceConceptID: string;
        readonly EntityName: string;
        readonly RecordID: string;
        readonly EdgeTypeName: string;
    }> = [];
    const exportedEdges: CanonBundleEdge[] = [];

    for (const e of edgesRes.Results ?? []) {
        const edgeType = GraphEngine.Instance.EdgeTypes.find((et) => et.ID.toLowerCase() === e.EdgeTypeID.toLowerCase());
        if (!edgeType) {
            continue;
        }
        const srcIsConcept = conceptsEntityId && e.SourceEntityID.toLowerCase() === conceptsEntityId.toLowerCase();
        const tgtIsConcept = conceptsEntityId && e.TargetEntityID.toLowerCase() === conceptsEntityId.toLowerCase();

        if (srcIsConcept && tgtIsConcept) {
            const srcConcept = visibleConceptById.Get(e.SourceRecordID);
            const tgtConcept = visibleConceptById.Get(e.TargetRecordID);
            if (!srcConcept || !tgtConcept) {
                continue;
            }
            exportedEdges.push({
                EdgeTypeName: edgeType.Name,
                SourceConceptName: srcConcept.Name,
                TargetConceptName: tgtConcept.Name,
                Description: e.Description ?? null,
                Weight: e.Weight ?? null,
            });
        } else if (edgeType.Name === 'SourcedFrom' && srcIsConcept && visibleConceptIds.Has(e.SourceRecordID)) {
            const targetEntity = provider.EntityByID(e.TargetEntityID);
            if (!targetEntity) {
                continue;
            }
            provenanceCandidates.push({
                SourceConceptID: e.SourceRecordID,
                EntityName: targetEntity.Name,
                RecordID: e.TargetRecordID,
                EdgeTypeName: edgeType.Name,
            });
        }
    }

    // ADV-12: Filter provenance target records through FilterNodesForUser so hidden/redacted sources never leak even as pointers.
    const provenanceByConceptId = new UUIDMap<CanonBundleProvenancePointer[]>();
    if (provenanceCandidates.length > 0) {
        const provenanceRefs: GraphNodeRef[] = provenanceCandidates.map((p) => ({
            EntityName: p.EntityName,
            RecordID: p.RecordID,
        }));
        const visibleProvMap = await GraphEngine.Instance.FilterNodesForUser(provenanceRefs, contextUser, undefined, {
            Provider: provider,
            Graph: graph,
            IncludeProposed: false,
        });
        for (const p of provenanceCandidates) {
            const provKey = GraphEngine.Instance.GetNodeKey({ EntityName: p.EntityName, RecordID: p.RecordID });
            const provView = visibleProvMap.get(provKey);
            if (!provView || provView.IsRedacted) {
                hiddenCount += 1;
                continue;
            }
            const list = provenanceByConceptId.Get(p.SourceConceptID) ?? [];
            list.push({
                EntityName: p.EntityName,
                RecordID: p.RecordID,
                EdgeTypeName: p.EdgeTypeName,
            });
            provenanceByConceptId.Set(p.SourceConceptID, list);
        }
    }

    const exportedConcepts: CanonBundleConcept[] = [];
    for (const c of rawConcepts) {
        if (!visibleConceptIds.Has(c.ID)) {
            continue;
        }
        const tier = c.AuthorityTierID ? tierById.Get(c.AuthorityTierID) : undefined;
        exportedConcepts.push({
            Name: c.Name,
            ConceptType: c.ConceptType,
            Description: c.Description ?? null,
            Specification: c.Specification ?? null,
            Synonyms: parseSynonymsJson(c.Synonyms),
            AuthorityTierName: tier?.Name ?? null,
            ProvenancePointers: provenanceByConceptId.Get(c.ID) ?? [],
        });
    }

    return {
        Success: true,
        Bundle: {
            BundleFormat: CANON_BUNDLE_FORMAT,
            SchemaVersion: CANON_BUNDLE_SCHEMA_VERSION,
            ExportedAt: new Date().toISOString(),
            SourceGraphName: graph.Name,
            SourceGraphDescription: graph.Description ?? null,
            AuthorityTiers: exportedTiers,
            Concepts: exportedConcepts,
            Edges: exportedEdges,
        },
        RedactedOrHiddenCount: hiddenCount,
    };
}

const CanonBundleProvenancePointerSchema = z.object({
    EntityName: z.string().min(1),
    RecordID: z.string().min(1),
    EdgeTypeName: z.string().min(1),
});

const CanonBundleConceptSchema = z.object({
    Name: z.string().min(1),
    ConceptType: z.string().min(1),
    Description: z.string().nullable().optional(),
    Specification: z.string().nullable().optional(),
    Synonyms: z.array(z.string()).optional().default([]),
    AuthorityTierName: z.string().nullable().optional(),
    ProvenancePointers: z.array(CanonBundleProvenancePointerSchema).optional().default([]),
});

const CanonBundleEdgeSchema = z.object({
    EdgeTypeName: z.string().min(1),
    SourceConceptName: z.string().min(1),
    TargetConceptName: z.string().min(1),
    Description: z.string().nullable().optional(),
    Weight: z.number().nullable().optional(),
});

const CanonPortableBundleSchema = z.object({
    BundleFormat: z.literal(CANON_BUNDLE_FORMAT),
    SchemaVersion: z.literal(CANON_BUNDLE_SCHEMA_VERSION),
    ExportedAt: z.string().min(1),
    SourceGraphName: z.string().min(1),
    SourceGraphDescription: z.string().nullable().optional(),
    AuthorityTiers: z
        .array(
            z.object({
                Name: z.string().min(1),
                Rank: z.number(),
                Description: z.string().nullable().optional(),
            }),
        )
        .optional()
        .default([]),
    Concepts: z.array(CanonBundleConceptSchema),
    Edges: z.array(CanonBundleEdgeSchema).optional().default([]),
});

/** Portable Canon Bundle implementation of {@link ICanonTaxonomyImporter} (MJ#6811). */
export class CanonBundleImporter implements ICanonTaxonomyImporter {
    public readonly Format = CANON_BUNDLE_FORMAT;
    public readonly SpecVersion = CANON_BUNDLE_SCHEMA_VERSION;
    public readonly DefaultTrustCeiling = 'Provisional User' as const;

    public ParseAndValidate(rawInput: string | Record<string, unknown>): CanonParsedImportModel {
        let parsedObj: unknown;
        if (typeof rawInput === 'string') {
            try {
                parsedObj = JSON.parse(rawInput);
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
                            Message: `Invalid MJ-Canon-Bundle JSON: ${err instanceof Error ? err.message : String(err)}`,
                        },
                    ],
                };
            }
        } else {
            parsedObj = rawInput;
        }

        const result = CanonPortableBundleSchema.safeParse(parsedObj);
        if (!result.success) {
            const errors: CanonImportValidationError[] = result.error.issues.map((issue) => ({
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

        const bundle = result.data;
        const concepts: CanonImportConceptItem[] = bundle.Concepts.map((c) => ({
            Name: c.Name,
            ConceptType: NormalizeCanonConceptType(c.ConceptType, 'Term'),
            Description: c.Description ?? null,
            Specification: c.Specification ?? null,
            Synonyms: c.Synonyms,
            SourceAuthorityTierName: c.AuthorityTierName ?? null,
            Metadata: {
                sourceGraphName: bundle.SourceGraphName,
                provenancePointers: c.ProvenancePointers.map((p) => ({
                    entityName: p.EntityName,
                    recordId: p.RecordID,
                    edgeTypeName: p.EdgeTypeName,
                })),
            },
        }));

        const edges: CanonImportEdgeItem[] = bundle.Edges.map((e) => ({
            EdgeTypeName: e.EdgeTypeName,
            Source: { Kind: 'Concept', ConceptName: e.SourceConceptName },
            Target: { Kind: 'Concept', ConceptName: e.TargetConceptName },
            Description: e.Description ?? null,
            Weight: e.Weight ?? null,
        }));

        return {
            Format: this.Format,
            SpecVersion: this.SpecVersion,
            Title: bundle.SourceGraphName,
            Concepts: concepts,
            Edges: edges,
            Warnings: [],
            ValidationErrors: [],
        };
    }
}
