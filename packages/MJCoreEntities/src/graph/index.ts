export * from './BaseGraphEdgeProvider';
export * from './PersonalGraphHelpers';
export * from './GraphContributors';
export * from './GraphRelatedContextOperations';
export * from './GraphProvenanceHelpers';
export * from './EffectiveDateFilter';
export * from './CanonClarifiedTerms';
export * from './CanonAsOfDateParser';
export * from './GraphEdgeSanitizer';
export * from './WeightedPathFinder';
export * from './canon-members';
export * from './GraphExpansion';
export * from './GraphEngine';
export * from './CanonDocumentRenderer';
export * from './CanonCitationShare';
export * from './CanonSemanticSearch';
export * from './ConceptAuthorityResolver';
export * from './ContradictionConceptFingerprint';
export * from './DomainClustering';
export * from './DomainProposalWriter';
export * from './CanonProposalLedger';
export * from './CanonProposalScorer';
export * from './CanonProposalSourceFactsResolver';
export * from './CanonProposalScoringInputsResolver';
export {
    GetActiveCanonExtractionReadMemo,
    GetExtractionMemoProviderPrefix,
    RegisterCanonExtractionReadMemoContextStore,
    RunWithCanonExtractionReadMemo,
    type CanonExtractionReadMemo,
    type CanonExtractionReadMemoContextStore,
} from './canonProposalInternalScopes';
export * from './CanonKnowledgeHubSettings';
export * from './CanonAutonomySuggestionAdvisor';
export * from './CanonAgreementStats';
export * from './CanonProposalOverrule';
export * from './CanonProvisionalExtensions';
export * from './CanonProvisionalExpiry';
export * from './CanonPromotionRouter';
export * from './CanonTaxonomyRatificationGuard';
export * from './LearningCycleProposalMaterializer';
export * from './AgentConstraintConflictDetector';
export * from './AgentConstraintConflictRequests';
export * from './GraphAccessPolicy';
export * from './RecordRelations';
export * from './policies/AIAccessHelpers';
export * from './policies/CoreVisibilityRules';
export * from './policies/ProvenanceAccessPolicies';
export * from './providers/ForeignKeyEdgeProvider';
export * from './providers/JoinEntityEdgeProvider';
export * from './providers/QueryEdgeProvider';
export * from './providers/RecordLinkEdgeProvider';
export * from './providers/InboxEntityLinkEdgeProvider';
export * from './providers/EntityMetadataEdgeProvider';
export * from './providers/QueryMetadataEdgeProvider';
export * from './providers/AlternateBaseViewEdgeProvider';
export * from './providers/SharedConceptEdgeProvider';
export * from './providers/u2Providers';
export * from './providers/LineageEdgeProviders';
export * from './importers';
export * from './GraphMetricTriggerOperations';

import { LoadForeignKeyEdgeProvider } from './providers/ForeignKeyEdgeProvider';
import { LoadJoinEntityEdgeProvider } from './providers/JoinEntityEdgeProvider';
import { LoadQueryEdgeProvider } from './providers/QueryEdgeProvider';
import { LoadRecordLinkEdgeProvider } from './providers/RecordLinkEdgeProvider';
import { LoadInboxEntityLinkEdgeProvider } from './providers/InboxEntityLinkEdgeProvider';
import { LoadEntityMetadataEdgeProvider } from './providers/EntityMetadataEdgeProvider';
import { LoadQueryMetadataEdgeProvider } from './providers/QueryMetadataEdgeProvider';
import { LoadAlternateBaseViewEdgeProvider } from './providers/AlternateBaseViewEdgeProvider';
import { LoadSharedConceptEdgeProvider } from './providers/SharedConceptEdgeProvider';
import { LoadU2GraphEdgeProviders } from './providers/u2Providers';
import { LoadLineageGraphEdgeProviders } from './providers/LineageEdgeProviders';
import { LoadProvenanceAccessPolicies } from './policies/ProvenanceAccessPolicies';
import { LoadCoreVisibilityRules } from './policies/CoreVisibilityRules';
import { LoadCoreCanonMemberAdapters } from './canon-members';

/**
 * Tree-shaking anchor registering the built-in {@link BaseGraphEdgeProvider} subclasses,
 * {@link BaseCanonMemberAdapter} implementations, and graph access policies.
 */
export function LoadGraphEdgeProviders(): void {
    LoadCoreCanonMemberAdapters();
    LoadCoreVisibilityRules();
    LoadForeignKeyEdgeProvider();
    LoadJoinEntityEdgeProvider();
    LoadQueryEdgeProvider();
    LoadRecordLinkEdgeProvider();
    LoadInboxEntityLinkEdgeProvider();
    LoadEntityMetadataEdgeProvider();
    LoadQueryMetadataEdgeProvider();
    LoadAlternateBaseViewEdgeProvider();
    LoadSharedConceptEdgeProvider();
    LoadU2GraphEdgeProviders();
    LoadLineageGraphEdgeProviders();
    LoadProvenanceAccessPolicies();
}
