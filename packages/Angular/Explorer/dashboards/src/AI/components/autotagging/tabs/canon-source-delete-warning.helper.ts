/**
 * @fileoverview Thin Content Source D43 warning evaluator for `ClassifySourcesTabComponent` and
 * `TagsResourceComponent` (Findings 599, 984, 1011, 1012, 1085).
 *
 * Delegates all server invocation, error normalization, and `LogError` logging to the single
 * canonical {@link CheckCanonDocumentSoleSourceWithLogging} in `@memberjunction/graphql-dataprovider`.
 */

import { IMetadataProvider } from '@memberjunction/core';
import {
    CheckCanonDocumentSoleSourceWithLogging,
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
    const result = await CheckCanonDocumentSoleSourceWithLogging({
        EntityName: 'MJ: Content Sources',
        RecordID: params.SourceID,
        Provider: params.Provider,
        CheckHandler: params.CheckHandler,
    });

    if (!result.Success) {
        return {
            ShouldShowWarningDialog: true,
            AffectedConcepts: [],
            UnreadableAffectedConceptCount: 0,
            CheckError: result.ErrorMessage || 'Unknown error running Canon sole-source check.',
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
