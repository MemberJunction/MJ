/**
 * @fileoverview Shared D43 interactive pre-delete sole-source warning helper for Content Source
 * management UIs (`ClassifySourcesTabComponent`, `TagsResourceComponent`, Findings 599, 984, 1011, 1012, 1017).
 *
 * Never blocks deletion (D43): when the check returns affected concepts (readable or unreadable-count)
 * OR fails, instructs the caller to open `<app-kh-canon-delete-warning>` with the error/concepts
 * visibly displayed so the user can proceed with deletion or cancel.
 */

import { IMetadataProvider, LogError } from '@memberjunction/core';
import {
    GraphQLCanonStewardClient,
    GraphQLDataProvider,
    type CanonSoleSourceWarningClientResult,
} from '@memberjunction/graphql-dataprovider';
import type { CanonSoleSourceConceptItem } from '../../../../KnowledgeHub/components/visualize/semantic-graph/canon-review-queue.helpers';

export interface ContentSourceCanonWarningEvaluation {
    readonly ShouldShowWarningDialog: boolean;
    readonly AffectedConcepts: CanonSoleSourceConceptItem[];
    readonly UnreadableAffectedConceptCount: number;
    readonly CheckError: string | null;
}

export async function EvaluateContentSourceCanonDeleteWarning(params: {
    readonly SourceID: string;
    readonly Provider: IMetadataProvider | null | undefined;
    readonly CheckHandler?: ((entityName: string, recordId: string) => Promise<CanonSoleSourceWarningClientResult>) | null;
}): Promise<ContentSourceCanonWarningEvaluation> {
    let result: CanonSoleSourceWarningClientResult;
    try {
        if (params.CheckHandler) {
            result = await params.CheckHandler('MJ: Content Sources', params.SourceID);
        } else {
            const provider = params.Provider;
            if (!provider || typeof (provider as Partial<GraphQLDataProvider>).ExecuteGQL !== 'function') {
                result = {
                    Success: false,
                    ErrorMessage: 'GraphQL provider is unavailable to run the Canon sole-source provenance check.',
                    HasWarnings: false,
                    UnreadableAffectedConceptCount: 0,
                    SummaryMessage: null,
                    AffectedConcepts: [],
                };
            } else {
                const client = new GraphQLCanonStewardClient(provider as GraphQLDataProvider);
                result = await client.CheckDocumentSoleSourceApprovedConcepts('MJ: Content Sources', params.SourceID);
            }
        }
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        result = {
            Success: false,
            ErrorMessage: msg,
            HasWarnings: false,
            UnreadableAffectedConceptCount: 0,
            SummaryMessage: null,
            AffectedConcepts: [],
        };
    }

    // Finding 1012: log D43 check failure and disclose it visibly via CanonDeleteWarningComponent.CheckError.
    if (!result.Success) {
        const errorText = result.ErrorMessage || 'Unknown error running Canon sole-source check.';
        LogError(`D43 pre-delete check failed for MJ: Content Sources (${params.SourceID}): ${errorText}`);
        return {
            ShouldShowWarningDialog: true,
            AffectedConcepts: [],
            UnreadableAffectedConceptCount: 0,
            CheckError: errorText,
        };
    }

    const unreadableCount = result.UnreadableAffectedConceptCount ?? 0;
    const concepts: CanonSoleSourceConceptItem[] = result.AffectedConcepts.map((c) => ({
        ConceptID: c.ConceptID,
        ConceptName: c.ConceptName,
        GraphID: c.GraphID,
        GraphName: c.GraphName,
        ApprovalMode: c.ApprovalMode,
        WarningMessage: c.WarningMessage,
    }));
    const shouldShow = result.HasWarnings && (concepts.length > 0 || unreadableCount > 0);
    return {
        ShouldShowWarningDialog: shouldShow,
        AffectedConcepts: concepts,
        UnreadableAffectedConceptCount: unreadableCount,
        CheckError: null,
    };
}
