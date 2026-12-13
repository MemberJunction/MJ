/**
 * @fileoverview Registers the `Pipeline Stage` work type and the built-in stages and extractors at server boot.
 * The stage and extractor classes register only as an import side effect, which a bundler may drop, so they
 * are loaded explicitly here.
 *
 * @module @memberjunction/content-pipeline
 */

import { IMetadataProvider, IStartupSink, LogStatus, LogStatusEx, RegisterForStartup, UserInfo } from '@memberjunction/core';
import { BaseSingleton, GetGlobalObjectStore, NormalizeUUID } from '@memberjunction/global';
import { AutotagUpload } from '@memberjunction/content-autotagging';
import { CredentialAccessDriver } from './AccessResolver.js';
import { DecisionTaxonomyClassifier } from './DecisionTaxonomyClassifier.js';
import { ManagedPromptClassifier } from './ManagedPromptClassifier.js';
import { ManagedPromptConceptSynthesizer } from './ManagedPromptConceptSynthesizer.js';
import { RegisterPipelineWorkType } from './PipelineStageRegistration.js';
import { ArtifactGraphIndexer } from './ArtifactGraphIndexer.js';
import { RegisterCanonSemanticConceptSearchProvider } from './graph/CanonSemanticConceptSearchProvider.js';
import {
    RegisterCanonGraphConceptVectorSyncHook,
    RegisterPostSaveConceptVectorSyncSpendReporter,
} from './graph/CanonVectorSyncService.js';
import {
    CreateGraphExtractionCostTracker,
    type GraphExtractionCostTracker,
} from './stages/GraphExtractionCostTracker.js';
import { LoadContentPipelineStages } from './stages/index.js';
import { LoadContentPipelineExtractors } from './extractors/index.js';

const POST_SAVE_CONCEPT_VECTOR_SPEND_TRACKER_KEY = '___CANON_POST_SAVE_CONCEPT_VECTOR_SPEND_TRACKER__';

/**
 * Returns the shared process-wide {@link GraphExtractionCostTracker} ledger recording post-save
 * concept vector sync embedding spend registered during {@link ContentPipelineStartup} (Finding 142).
 */
export function GetPostSaveConceptVectorSyncCostTracker(): GraphExtractionCostTracker {
    const g = GetGlobalObjectStore();
    if (!g[POST_SAVE_CONCEPT_VECTOR_SPEND_TRACKER_KEY]) {
        g[POST_SAVE_CONCEPT_VECTOR_SPEND_TRACKER_KEY] = CreateGraphExtractionCostTracker();
    }
    return g[POST_SAVE_CONCEPT_VECTOR_SPEND_TRACKER_KEY] as GraphExtractionCostTracker;
}

@RegisterForStartup({
    description: 'Content pipeline: Pipeline Stage work type, built-in stages and extractors, artifact indexing',
})
export class ContentPipelineStartup extends BaseSingleton<ContentPipelineStartup> implements IStartupSink {
    public static get Instance(): ContentPipelineStartup {
        return super.getInstance<ContentPipelineStartup>();
    }

    /**
     * Registers the work type, forces the built-in classes into the bundle, wires the post-save
     * concept vector sync spend ledger (Finding 142), and starts the artifact indexer. Idempotent
     * (the registry is last-wins, the indexer subscribes once); needs no user or provider.
     */
    public async HandleStartup(_contextUser?: UserInfo, _provider?: IMetadataProvider): Promise<void> {
        LoadContentPipelineStages();
        LoadContentPipelineExtractors();
        void CredentialAccessDriver;
        void DecisionTaxonomyClassifier;
        void ManagedPromptClassifier;
        void ManagedPromptConceptSynthesizer;
        void AutotagUpload;
        void RegisterCanonSemanticConceptSearchProvider;
        RegisterPipelineWorkType();
        RegisterCanonGraphConceptVectorSyncHook();
        // Finding 142: wire production spend ledger for post-save concept vector syncs so out-of-band
        // concept edits record cumulative per-graph USD spend & unknown-cost state into telemetry.
        const postSaveCostTracker = GetPostSaveConceptVectorSyncCostTracker();
        RegisterPostSaveConceptVectorSyncSpendReporter((concept, result) => {
            const graphKey = NormalizeUUID(concept.GraphID);
            if (result.CostUnknown) {
                postSaveCostTracker.MarkCostUnknown?.(graphKey);
            } else if (result.CostUSD > 0) {
                postSaveCostTracker.AddSpend(graphKey, result.CostUSD);
            }
            const cumulativeUSD = postSaveCostTracker.GetSpend(graphKey);
            LogStatus(
                `[CanonPostSaveVectorSpend] graphId=${graphKey} conceptId=${concept.ID} ` +
                    `deltaUSD=${result.CostUnknown ? 'unknown' : result.CostUSD.toFixed(6)} ` +
                    `cumulativeGraphUSD=${cumulativeUSD.toFixed(6)} costUnknown=${String(result.CostUnknown)}`,
            );
        });
        // Slice 4.3 owns question-term semantic resolution on Get Graph Context (D44, D63).
        // Keep RegisterCanonSemanticConceptSearchProvider exported for configured hosts and Wave 4.3;
        // do not register it at startup in Wave 1b so existing Get Graph Context paths remain intact.
        // Indexes saved artifacts into the Content Sources configured for them; does nothing when
        // no source sets Configuration.Artifacts.
        ArtifactGraphIndexer.Instance.Start();
        LogStatusEx({
            message: '[ContentPipelineStartup] Registered the Pipeline Stage work type and the built-in stages.',
            verboseOnly: true,
        });
    }
}
