/**
 * @fileoverview Registers the `Pipeline Stage` work type and the built-in stages and extractors at server boot.
 * The stage and extractor classes register only as an import side effect, which a bundler may drop, so they
 * are loaded explicitly here.
 *
 * @module @memberjunction/content-pipeline
 */

import { IMetadataProvider, IStartupSink, LogStatusEx, RegisterForStartup, UserInfo } from '@memberjunction/core';
import { BaseSingleton } from '@memberjunction/global';
import { AutotagUpload } from '@memberjunction/content-autotagging';
import { CredentialAccessDriver } from './AccessResolver.js';
import { ManagedPromptClassifier } from './ManagedPromptClassifier.js';
import { ManagedPromptConceptSynthesizer } from './ManagedPromptConceptSynthesizer.js';
import { RegisterPipelineWorkType } from './PipelineStageRegistration.js';
import { ArtifactGraphIndexer } from './ArtifactGraphIndexer.js';
import { RegisterCanonSemanticConceptSearchProvider } from './graph/CanonSemanticConceptSearchProvider.js';
import { LoadContentPipelineStages } from './stages/index.js';
import { LoadContentPipelineExtractors } from './extractors/index.js';

@RegisterForStartup({
    description: 'Content pipeline: Pipeline Stage work type, built-in stages and extractors, artifact indexing',
})
export class ContentPipelineStartup extends BaseSingleton<ContentPipelineStartup> implements IStartupSink {
    public static get Instance(): ContentPipelineStartup {
        return super.getInstance<ContentPipelineStartup>();
    }

    /**
     * Registers the work type, forces the built-in classes into the bundle and starts the artifact
     * indexer. Idempotent (the registry is last-wins, the indexer subscribes once); needs no user
     * or provider.
     */
    public async HandleStartup(_contextUser?: UserInfo, _provider?: IMetadataProvider): Promise<void> {
        LoadContentPipelineStages();
        LoadContentPipelineExtractors();
        void CredentialAccessDriver;
        void ManagedPromptClassifier;
        void ManagedPromptConceptSynthesizer;
        void AutotagUpload;
        void RegisterCanonSemanticConceptSearchProvider;
        RegisterPipelineWorkType();
        // Do not unconditionally register the semantic search provider on unconfigured hosts:
        // per D64, a host that has not turned on Canon vector indexing sees no error on existing
        // name-based Get Graph Context lookups (CW7/L1_3). Hosts enabling Canon vector resolution
        // call RegisterCanonSemanticConceptSearchProvider(); GraphStage and ResolveConceptsSemantic
        // always enforce D64 fail-closed + admin notification when unconfigured.
        // Indexes saved artifacts into the Content Sources configured for them; does nothing when
        // no source sets Configuration.Artifacts.
        ArtifactGraphIndexer.Instance.Start();
        LogStatusEx({
            message: '[ContentPipelineStartup] Registered the Pipeline Stage work type and the built-in stages.',
            verboseOnly: true,
        });
    }
}
