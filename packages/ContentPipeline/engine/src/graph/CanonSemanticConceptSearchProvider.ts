/**
 * @fileoverview Server-side {@link ISemanticConceptSearchProvider} registered onto
 * {@link CanonGraphEngine} during {@link ContentPipelineStartup}.
 *
 * Uses Canon's ONE configured embedding model and writable vector index ({@link CanonEmbeddingConfigResolver}):
 *   - If Canon embedding is unconfigured, fails closed (`Ok: false`, notifies administrators,
 *     reports why, zero fallback to word matching or local embedding — D64).
 *   - Embeds `QueryText` pinned to Canon's `ModelID` and `Dimensions`.
 *   - Queries Canon's shared index filtered by `EntityDocumentID = Canon Graph Concepts` and
 *     `GraphID` in `GraphIDs`, returning only hits `>= MinScore`.
 *
 * @module @memberjunction/content-pipeline
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    CanonGraphEngine,
    type ISemanticConceptSearchProvider,
    type SemanticConceptSearchHit,
    type SemanticConceptSearchResult,
} from '@memberjunction/core-entities';
import type { QueryResponse, ScoredRecord, SharedIndexFilterOptions } from '@memberjunction/ai-vectordb';
import { NormalizeUUID, UUIDMap, UUIDSet } from '@memberjunction/global';
import {
    CanonEmbeddingConfigResolver,
    IsCanonEmbeddingConfigResolved,
    LoadRejectedConceptIDs,
    NotifyAdminsCanonEmbeddingUnconfigured,
} from './CanonEmbeddingConfig.js';
import {
    EmbedSingleTextForCanon,
    ExtractRecordIDFromVectorMatch,
    ResolveCanonConceptsEntityDocument,
} from './CanonVectorStore.js';

export type RejectedConceptIDsLoader = (
    graphID: string,
    conceptIDs: readonly string[],
    provider: IMetadataProvider,
    contextUser: UserInfo,
) => Promise<UUIDSet>;

/**
 * Production semantic concept search provider backed by Canon's shared vector index.
 */
export class CanonSemanticConceptSearchProvider implements ISemanticConceptSearchProvider {
    private readonly loadRejectedConceptIDs: RejectedConceptIDsLoader;

    public constructor(loadRejectedConceptIDs: RejectedConceptIDsLoader = LoadRejectedConceptIDs) {
        this.loadRejectedConceptIDs = loadRejectedConceptIDs;
    }
    public async SearchConcepts(params: {
        QueryText: string;
        GraphIDs: readonly string[];
        TopK: number;
        MinScore: number;
        ContextUser: UserInfo;
        Provider: IMetadataProvider;
        QueryVector?: readonly number[];
    }): Promise<SemanticConceptSearchResult> {
        const queryText = params.QueryText?.trim();
        if (!queryText || params.GraphIDs.length === 0 || params.TopK <= 0) {
            return { Ok: true, Hits: [] };
        }

        const config = await CanonEmbeddingConfigResolver.Resolve(params.ContextUser, params.Provider);
        if (!IsCanonEmbeddingConfigResolved(config)) {
            await NotifyAdminsCanonEmbeddingUnconfigured({
                Failure: config,
                GraphID: params.GraphIDs.length === 1 ? params.GraphIDs[0] : null,
                ContextUser: params.ContextUser,
                Provider: params.Provider,
            });
            return {
                Ok: false,
                Hits: [],
                UnavailableReason: config.UserMessage,
            };
        }

        const canonDoc = await ResolveCanonConceptsEntityDocument(params.ContextUser, params.Provider);
        if (!canonDoc) {
            return {
                Ok: false,
                Hits: [],
                UnavailableReason: "Canon Graph Concepts Entity Document is not configured or inactive in 'MJ: Entity Documents'.",
            };
        }

        let queryVector: number[];
        if (params.QueryVector && params.QueryVector.length > 0) {
            queryVector = [...params.QueryVector];
        } else {
            try {
                const embedded = await EmbedSingleTextForCanon(queryText, config, params.ContextUser, params.Provider);
                queryVector = embedded.Vector;
            } catch (err) {
                return {
                    Ok: false,
                    Hits: [],
                    UnavailableReason: err instanceof Error ? err.message : String(err),
                };
            }
        }

        const normalizedGraphIDs = [...new Set(params.GraphIDs.map((id) => NormalizeUUID(id)))];
        const graphCondition =
            normalizedGraphIDs.length === 1
                ? { Field: 'GraphID', Operator: 'eq' as const, Value: normalizedGraphIDs[0] }
                : { Field: 'GraphID', Operator: 'in' as const, Value: normalizedGraphIDs };

        const filter: SharedIndexFilterOptions = {
            EntityDocumentIDs: [canonDoc.ID],
            ExtraConditions: [graphCondition],
        };

        const effectiveTopK = params.TopK > 0 ? params.TopK : config.Settings.SearchTopK;
        const effectiveMinScore =
            typeof params.MinScore === 'number' && Number.isFinite(params.MinScore)
                ? params.MinScore
                : config.Settings.SearchMinScore;

        const response = await config.VectorDB.MetadataFilteredQuery(
            {
                id: config.IndexName,
                vector: queryVector,
                topK: effectiveTopK,
                includeMetadata: true,
                includeValues: false,
                metadataFilter: filter,
                providerConfig: config.ProviderConfig,
            },
            params.ContextUser,
        );
        if (!response.success) {
            return {
                Ok: false,
                Hits: [],
                UnavailableReason: `Canon semantic concept query failed on index '${config.IndexName}': ${response.message || 'unknown error'}`,
            };
        }

        const allowedGraphs = new UUIDSet(params.GraphIDs);
        const matches = extractMatches(response.data);
        const hits: SemanticConceptSearchHit[] = [];
        for (const match of matches) {
            const score = typeof match.score === 'number' && Number.isFinite(match.score) ? match.score : 0;
            if (score < effectiveMinScore) {
                continue;
            }
            const conceptID = ExtractRecordIDFromVectorMatch(match);
            const rawGraphID = typeof match.metadata?.['GraphID'] === 'string'
                ? match.metadata['GraphID'].trim()
                : (params.GraphIDs.length === 1 ? params.GraphIDs[0] : '');
            if (!conceptID || !rawGraphID || !allowedGraphs.Has(rawGraphID)) {
                continue;
            }
            hits.push({ ConceptID: conceptID, GraphID: rawGraphID, Score: score });
        }

        if (hits.length === 0) {
            return { Ok: true, Hits: [], QueryVector: queryVector };
        }

        // D68: Exclude Rejected concepts via the single isolated check so rejected tombstones
        // (which retain their vectors for paraphrase blocking during extraction) are NEVER offered in search.
        const conceptIDsByGraph = new UUIDMap<string[]>();
        for (const hit of hits) {
            const existing = conceptIDsByGraph.Get(hit.GraphID);
            if (existing) {
                existing.push(hit.ConceptID);
            } else {
                conceptIDsByGraph.Set(hit.GraphID, [hit.ConceptID]);
            }
        }
        const rejectedIDs = new UUIDSet();
        try {
            for (const [graphID, conceptIDs] of conceptIDsByGraph) {
                const graphRejected = await this.loadRejectedConceptIDs(graphID, conceptIDs, params.Provider, params.ContextUser);
                for (const id of graphRejected) {
                    rejectedIDs.Add(id);
                }
            }
        } catch (err) {
            return {
                Ok: false,
                Hits: [],
                UnavailableReason: err instanceof Error ? err.message : String(err),
            };
        }

        return { Ok: true, Hits: hits.filter((h) => !rejectedIDs.Has(h.ConceptID)), QueryVector: queryVector };
    }
}

/** Registers {@link CanonSemanticConceptSearchProvider} onto {@link CanonGraphEngine}. */
export function RegisterCanonSemanticConceptSearchProvider(): void {
    CanonGraphEngine.Instance.RegisterSemanticSearchProvider(new CanonSemanticConceptSearchProvider());
}

function extractMatches(data: unknown): ScoredRecord[] {
    if (!data || typeof data !== 'object') {
        return [];
    }
    const resp = data as Partial<QueryResponse>;
    if (Array.isArray(resp.matches)) {
        return resp.matches;
    }
    return Array.isArray(data) ? (data as ScoredRecord[]) : [];
}
