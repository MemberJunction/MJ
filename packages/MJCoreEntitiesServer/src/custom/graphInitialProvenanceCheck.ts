/**
 * @fileoverview Fail-closed initial-provenance endpoint check for newly created `Inferred` `Proposed`
 * concepts inside {@link GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION} (Slice 4.2).
 *
 * Allows a restricted non-Owner Content Pipeline caller with `Use` permission on a graph to attach
 * the very first `SourcedFrom` edge from a brand-new `Inferred` + `Proposed` concept to a chunk/item
 * the caller can read, while guaranteeing that NO existing hidden concept sourced from private
 * documents can ever be attached to or probed:
 * 1. Only active inside server-only `GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION` (masked at all
 *    client CRUD boundaries) bound to `user` and `'MJ: Graph Edges'`.
 * 2. Only applies to a brand-new (`!IsSaved`) `Inferred` + `Proposed` `SourcedFrom` edge whose
 *    source entity is `'MJ: Graph Concepts'`.
 * 3. Verifies via the system user that the source concept exists in `GraphID`, has
 *    `Origin === 'Inferred'` and `Status === 'Proposed'`, AND has **0** existing `SourcedFrom` edges.
 * 4. Never skips checking `TargetRecordID` (the chunk/item) strictly as `user`.
 *
 * @module @memberjunction/core-entities-server
 */

import {
    type IMetadataProvider,
    RunView,
    ServerOperationScopeManager,
    type UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
} from '@memberjunction/core';
import {
    GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION,
    type MJGraphConceptEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { UserCache } from '@memberjunction/sqlserver-dataprovider';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';

export interface InitialPipelineProvenanceInput {
    readonly IsSaved: boolean;
    readonly GraphID: string | null | undefined;
    readonly EdgeTypeName: string | null | undefined;
    readonly Origin: string | null | undefined;
    readonly Status: string | null | undefined;
    readonly SourceEntityID: string | null | undefined;
    readonly SourceRecordID: string | null | undefined;
}

/** True when this edge save is eligible for the narrow initial-provenance source concept check. */
export function IsInitialPipelineProvenanceEdge(
    input: InitialPipelineProvenanceInput,
    provider: IMetadataProvider,
    user: UserInfo | undefined,
): boolean {
    if (!user || input.IsSaved || input.Origin !== 'Inferred' || input.Status !== 'Proposed') {
        return false;
    }
    if (input.EdgeTypeName?.trim().toLowerCase() !== 'sourcedfrom') {
        return false;
    }
    if (!input.GraphID || !input.SourceEntityID || !input.SourceRecordID?.trim()) {
        return false;
    }
    const sourceEntity = provider.EntityByID(input.SourceEntityID);
    if (!sourceEntity || sourceEntity.Name !== GRAPH_CONCEPTS_ENTITY) {
        return false;
    }
    return ServerOperationScopeManager.Instance.IsOperationActive(
        [GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION],
        GRAPH_EDGES_ENTITY,
        user,
    );
}

/**
 * Verifies via the system user that the source concept is a brand-new sourceless `Inferred`
 * `Proposed` concept in `input.GraphID` (0 existing `SourcedFrom` edges). Fails closed on any
 * error or mismatch.
 */
export async function CheckInitialPipelineProvenanceSource(
    input: InitialPipelineProvenanceInput,
    provider: IMetadataProvider,
): Promise<ValidationErrorInfo[]> {
    const recordID = input.SourceRecordID?.trim() ?? '';
    const systemUser = UserCache.Instance.GetSystemUser();
    if (!systemUser || !input.GraphID || !input.SourceEntityID || !recordID) {
        return [refusal(recordID, `Endpoint record "${recordID}" in entity "${GRAPH_CONCEPTS_ENTITY}" could not be verified for initial provenance.`)];
    }

    const rv = RunView.FromMetadataProvider(provider);
    const conceptRes = await rv.RunView<Pick<MJGraphConceptEntity, 'ID' | 'GraphID' | 'Origin' | 'Status'>>(
        {
            EntityName: GRAPH_CONCEPTS_ENTITY,
            Fields: ['ID', 'GraphID', 'Origin', 'Status'],
            ExtraFilter: `[ID] = '${EscapeSQLString(recordID)}'`,
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        systemUser,
    );
    if (!conceptRes.Success || !conceptRes.Results?.[0]) {
        return [refusal(recordID, `Endpoint record "${recordID}" in entity "${GRAPH_CONCEPTS_ENTITY}" does not exist or is not readable by the caller.`)];
    }
    const concept = conceptRes.Results[0];
    if (!UUIDsEqual(concept.GraphID, input.GraphID) || concept.Origin !== 'Inferred' || concept.Status !== 'Proposed') {
        return [refusal(recordID, `Endpoint record "${recordID}" in entity "${GRAPH_CONCEPTS_ENTITY}" is not a newly proposed Inferred concept in this graph.`)];
    }

    const existingSourcesRes = await rv.RunView<{ ID: string }>(
        {
            EntityName: GRAPH_EDGES_ENTITY,
            Fields: ['ID'],
            ExtraFilter:
                `[SourceEntityID] = '${EscapeSQLString(input.SourceEntityID)}' ` +
                `AND [SourceRecordID] = '${EscapeSQLString(recordID)}' ` +
                `AND [EdgeType] = 'SourcedFrom'`,
            ResultType: 'count_only',
            BypassCache: true,
        },
        systemUser,
    );
    if (!existingSourcesRes.Success || existingSourcesRes.TotalRowCount > 0) {
        return [refusal(recordID, `Endpoint record "${recordID}" in entity "${GRAPH_CONCEPTS_ENTITY}" does not exist or is not readable by the caller.`)];
    }
    return [];
}

function refusal(recordID: string, message: string): ValidationErrorInfo {
    return new ValidationErrorInfo('SourceRecordID', message, recordID, ValidationErrorType.Failure);
}
