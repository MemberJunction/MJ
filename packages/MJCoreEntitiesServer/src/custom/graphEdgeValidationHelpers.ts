/**
 * @fileoverview Pure write-time invariant and batched endpoint-existence checks for
 * `MJ: Graph Edges`, extracted from `MJGraphEdgeEntityServer.server.ts` to keep every source
 * module strictly under 1000 lines.
 *
 * @module @memberjunction/core-entities-server
 */

import { createHash } from 'node:crypto';
import {
    IMetadataProvider,
    LogError,
    LogWarning,
    RunView,
    RunViewParams,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, NormalizeUUID, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import {
    BuildCanonicalContradictionConceptPayload,
    GraphEngine,
    MJGraphEdgeTypeEntity,
    type ContradictionConceptJudgeFields,
} from '@memberjunction/core-entities';

/** Maximum character length permitted for `SourceRecordID` and `TargetRecordID`. */
export const MAX_GRAPH_EDGE_RECORD_ID_LENGTH = 400;

/** Input snapshot of a `MJ: Graph Edges` row evaluated by {@link ValidateGraphEdgeInvariants}. */
export interface GraphEdgeValidationInput {
    readonly GraphID: string | null | undefined;
    readonly EdgeTypeID: string | null | undefined;
    readonly SourceEntityID: string | null | undefined;
    readonly SourceRecordID: string | null | undefined;
    readonly TargetEntityID: string | null | undefined;
    readonly TargetRecordID: string | null | undefined;
}

/**
 * Pure invariant check for a `MJ: Graph Edges` record (Phase G1.3):
 * 1. No self-loop (`SourceEntityID === TargetEntityID` and `SourceRecordID === TargetRecordID`).
 * 2. `SourceRecordID` and `TargetRecordID` are non-empty and at most 400 characters.
 * 3. `EdgeTypeID` resolves to an edge type with `AllowStored === true` (refuses provider-only types)
 *    that belongs to the edge's `GraphID` or is global (`GraphID === null`).
 * 4. `SourceEntityID` and `TargetEntityID` satisfy `GraphEngine.ValidateEdgeEndpoint` constraints.
 */
export function ValidateGraphEdgeInvariants(
    input: GraphEdgeValidationInput,
    edgeType: Pick<MJGraphEdgeTypeEntity, 'ID' | 'Name' | 'GraphID' | 'IsDirected' | 'AllowStored'> | undefined,
    validateEndpoint: (edgeTypeId: string, side: 'Source' | 'Target', entityId: string) => boolean = (
        edgeTypeId,
        side,
        entityId,
    ) => GraphEngine.Instance.ValidateEdgeEndpoint(edgeTypeId, side, entityId),
): ValidationErrorInfo[] {
    const errors: ValidationErrorInfo[] = [];

    const srcRec = input.SourceRecordID ?? '';
    const tgtRec = input.TargetRecordID ?? '';

    if (srcRec.trim().length === 0) {
        errors.push(new ValidationErrorInfo('SourceRecordID', 'SourceRecordID cannot be empty.', input.SourceRecordID, ValidationErrorType.Failure));
    } else if (srcRec.length > MAX_GRAPH_EDGE_RECORD_ID_LENGTH) {
        errors.push(
            new ValidationErrorInfo(
                'SourceRecordID',
                `SourceRecordID cannot exceed ${MAX_GRAPH_EDGE_RECORD_ID_LENGTH} characters (got ${srcRec.length}).`,
                input.SourceRecordID,
                ValidationErrorType.Failure,
            ),
        );
    }

    if (tgtRec.trim().length === 0) {
        errors.push(new ValidationErrorInfo('TargetRecordID', 'TargetRecordID cannot be empty.', input.TargetRecordID, ValidationErrorType.Failure));
    } else if (tgtRec.length > MAX_GRAPH_EDGE_RECORD_ID_LENGTH) {
        errors.push(
            new ValidationErrorInfo(
                'TargetRecordID',
                `TargetRecordID cannot exceed ${MAX_GRAPH_EDGE_RECORD_ID_LENGTH} characters (got ${tgtRec.length}).`,
                input.TargetRecordID,
                ValidationErrorType.Failure,
            ),
        );
    }

    if (
        input.SourceEntityID &&
        input.TargetEntityID &&
        srcRec.trim().length > 0 &&
        UUIDsEqual(input.SourceEntityID, input.TargetEntityID) &&
        srcRec.trim().toLowerCase() === tgtRec.trim().toLowerCase()
    ) {
        errors.push(
            new ValidationErrorInfo(
                'SourceRecordID',
                'Graph edge cannot connect a node to itself (self-loop is not allowed).',
                input.SourceRecordID,
                ValidationErrorType.Failure,
            ),
        );
    }

    if (edgeType) {
        if (!edgeType.AllowStored) {
            errors.push(
                new ValidationErrorInfo(
                    'EdgeTypeID',
                    `Edge type "${edgeType.Name}" is provider-only (AllowStored = false) and cannot be persisted in MJ: Graph Edges.`,
                    input.EdgeTypeID,
                    ValidationErrorType.Failure,
                ),
            );
        }
        if (edgeType.GraphID != null && input.GraphID != null && !UUIDsEqual(edgeType.GraphID, input.GraphID)) {
            errors.push(
                new ValidationErrorInfo(
                    'EdgeTypeID',
                    `Edge type "${edgeType.Name}" is scoped to a different graph and cannot be used in graph "${input.GraphID}".`,
                    input.EdgeTypeID,
                    ValidationErrorType.Failure,
                ),
            );
        }
    }

    if (input.EdgeTypeID && input.SourceEntityID) {
        if (!validateEndpoint(input.EdgeTypeID, 'Source', input.SourceEntityID)) {
            errors.push(
                new ValidationErrorInfo(
                    'SourceEntityID',
                    `Entity "${input.SourceEntityID}" is not permitted as a Source endpoint for edge type "${edgeType?.Name ?? input.EdgeTypeID}".`,
                    input.SourceEntityID,
                    ValidationErrorType.Failure,
                ),
            );
        }
    }

    if (input.EdgeTypeID && input.TargetEntityID) {
        if (!validateEndpoint(input.EdgeTypeID, 'Target', input.TargetEntityID)) {
            errors.push(
                new ValidationErrorInfo(
                    'TargetEntityID',
                    `Entity "${input.TargetEntityID}" is not permitted as a Target endpoint for edge type "${edgeType?.Name ?? input.EdgeTypeID}".`,
                    input.TargetEntityID,
                    ValidationErrorType.Failure,
                ),
            );
        }
    }

    return errors;
}

type EndpointField = 'SourceRecordID' | 'TargetRecordID';

function endpointError(field: string, message: string, value: unknown): ValidationErrorInfo {
    return new ValidationErrorInfo(field, message, value, ValidationErrorType.Failure);
}

/**
 * Batched `RunViews` (`ResultType: 'count_only'`) existence check for `Source` and `Target` endpoint
 * records, run as `user` so an endpoint the caller cannot read (entity permission or row-level
 * security) is refused exactly like one that does not exist. Fails closed on any error.
 */
export async function CheckGraphEdgeEndpointsExist(
    input: {
        readonly SourceEntityID: string | null | undefined;
        readonly SourceRecordID: string | null | undefined;
        readonly TargetEntityID: string | null | undefined;
        readonly TargetRecordID: string | null | undefined;
    },
    provider: IMetadataProvider,
    user: UserInfo | undefined,
): Promise<ValidationErrorInfo[]> {
    if (!user) {
        return [endpointError('SourceRecordID', 'Graph edge endpoints can only be checked for an authenticated caller.', input.SourceRecordID)];
    }

    const errors: ValidationErrorInfo[] = [];
    const checks: Array<{ Field: EndpointField; EntityName: string; RecordID: string; Param: RunViewParams }> = [];
    const addCheck = (field: EndpointField, entityId: string | null | undefined, recordId: string | null | undefined): void => {
        const trimmedId = recordId?.trim();
        if (!entityId || !trimmedId) return;
        const entityInfo = provider.EntityByID(entityId);
        const pkName = entityInfo?.FirstPrimaryKey?.Name; // first-pk-ok: Graph edge endpoint record existence check uses FirstPrimaryKey
        if (!entityInfo || !pkName) {
            errors.push(endpointError(field, `Endpoint entity "${entityId}" is not a known entity.`, entityId));
            return;
        }
        checks.push({
            Field: field,
            EntityName: entityInfo.Name,
            RecordID: trimmedId,
            Param: {
                EntityName: entityInfo.Name,
                ExtraFilter: `[${pkName}] = '${EscapeSQLString(trimmedId)}'`,
                ResultType: 'count_only',
            },
        });
    };

    addCheck('SourceRecordID', input.SourceEntityID, input.SourceRecordID);
    addCheck('TargetRecordID', input.TargetEntityID, input.TargetRecordID);
    if (checks.length === 0) return errors;

    try {
        const results = await RunView.FromMetadataProvider(provider).RunViews(
            checks.map((c) => c.Param),
            user,
        );
        for (let i = 0; i < checks.length; i++) {
            const check = checks[i];
            const res = results[i];
            if (!res?.Success) {
                errors.push(
                    endpointError(
                        check.Field,
                        `Could not verify endpoint record "${check.RecordID}" in entity "${check.EntityName}": ${res?.ErrorMessage ?? 'no result'}.`,
                        check.RecordID,
                    ),
                );
            } else if (res.TotalRowCount === 0) {
                errors.push(
                    endpointError(
                        check.Field,
                        `Endpoint record "${check.RecordID}" in entity "${check.EntityName}" does not exist or is not readable by the caller.`,
                        check.RecordID,
                    ),
                );
            }
        }
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(endpointError('SourceRecordID', `Could not verify graph edge endpoints: ${msg}`, input.SourceRecordID));
    }
    return errors;
}

interface ConceptFingerprintQueryRow extends ContradictionConceptJudgeFields {
    readonly ID: string;
}

/** Discriminated result returned by {@link ComputeRejectedContradictionEdgeAttributesAsync} (Finding 1239). */
export type RejectedContradictionFingerprintStampResult =
    | { readonly Status: 'Stamped'; readonly Attributes: string }
    | { readonly Status: 'Skipped'; readonly Reason: string }
    | { readonly Status: 'Failed'; readonly ErrorMessage: string };

/**
 * Stamps `conceptContentFingerprints` onto a `Contradicts` edge's `Attributes` JSON when the edge
 * enters `Rejected` status (Decision A67 / Findings 1230, 1239 & 1246), regardless of whether the
 * edge was proposed by extraction, contradiction sweep, or manual entry, and capturing any edits
 * made between proposal and rejection.
 *
 * Fails closed (`Status: 'Failed'`) when the concept read fails, throws, or returns missing
 * endpoint concept rows so a rejected `Contradicts` edge is never silently saved without
 * fingerprints; logs every skip or failure path with `EdgeID` (Finding 1239).
 */
export async function ComputeRejectedContradictionEdgeAttributesAsync(
    input: {
        readonly EdgeID?: string | null;
        readonly SourceEntityID: string | null | undefined;
        readonly SourceRecordID: string | null | undefined;
        readonly TargetEntityID: string | null | undefined;
        readonly TargetRecordID: string | null | undefined;
        readonly ExistingAttributes: string | null | undefined;
    },
    provider: IMetadataProvider,
    fallbackUser: UserInfo | undefined,
): Promise<RejectedContradictionFingerprintStampResult> {
    const edgeLabel = input.EdgeID?.trim() ? `edge '${input.EdgeID.trim()}'` : 'unsaved Contradicts edge';
    const conceptsEntity = provider.EntityByName?.('MJ: Graph Concepts');
    if (
        !conceptsEntity?.ID ||
        !input.SourceEntityID ||
        !input.TargetEntityID ||
        !input.SourceRecordID?.trim() ||
        !input.TargetRecordID?.trim() ||
        !UUIDsEqual(input.SourceEntityID, conceptsEntity.ID) ||
        !UUIDsEqual(input.TargetEntityID, conceptsEntity.ID)
    ) {
        const reason = `ComputeRejectedContradictionEdgeAttributesAsync: skipping fingerprint stamp for ${edgeLabel} because endpoints are not both MJ: Graph Concepts.`;
        LogWarning(reason);
        return { Status: 'Skipped', Reason: reason };
    }

    const sourceId = input.SourceRecordID.trim();
    const targetId = input.TargetRecordID.trim();
    const readUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? fallbackUser;
    if (!readUser) {
        const msg = `Cannot reject ${edgeLabel}: no system or caller user available to load endpoint concepts (${sourceId}, ${targetId}) for A67 fingerprint stamping.`;
        LogError(`ComputeRejectedContradictionEdgeAttributesAsync: ${msg}`);
        return { Status: 'Failed', ErrorMessage: msg };
    }

    try {
        const res = await RunView.FromMetadataProvider(provider).RunView<ConceptFingerprintQueryRow>(
            {
                EntityName: 'MJ: Graph Concepts',
                Fields: [
                    'ID',
                    'Name',
                    'ConceptType',
                    'Synonyms',
                    'Description',
                    'Specification',
                    'AuthorityTier',
                ],
                ExtraFilter: `[ID] IN ('${EscapeSQLString(sourceId)}', '${EscapeSQLString(targetId)}')`,
                ResultType: 'simple',
                IgnoreMaxRows: true,
                SkipTotalRowCount: true,
            },
            readUser,
        );
        if (!res.Success) {
            const msg = `Cannot reject ${edgeLabel}: failed reading endpoint concepts (${sourceId}, ${targetId}) to stamp A67 fingerprints: ${res.ErrorMessage || 'unknown error'}.`;
            LogError(`ComputeRejectedContradictionEdgeAttributesAsync: ${msg}`);
            return { Status: 'Failed', ErrorMessage: msg };
        }
        const rows = res.Results ?? [];
        const byNormId = new Map<string, ConceptFingerprintQueryRow>();
        for (const row of rows) {
            if (row.ID) {
                byNormId.set(NormalizeUUID(row.ID), row);
            }
        }
        const sourceRow = byNormId.get(NormalizeUUID(sourceId));
        const targetRow = byNormId.get(NormalizeUUID(targetId));
        if (!sourceRow || !targetRow) {
            const missing = [!sourceRow ? sourceId : null, !targetRow ? targetId : null].filter(Boolean).join(', ');
            const msg = `Cannot reject ${edgeLabel}: endpoint concept(s) [${missing}] could not be loaded to stamp A67 fingerprints.`;
            LogError(`ComputeRejectedContradictionEdgeAttributesAsync: ${msg}`);
            return { Status: 'Failed', ErrorMessage: msg };
        }
        const fpSource = createHash('sha256')
            .update(BuildCanonicalContradictionConceptPayload(sourceRow))
            .digest('hex');
        const fpTarget = createHash('sha256')
            .update(BuildCanonicalContradictionConceptPayload(targetRow))
            .digest('hex');

        const parsedExisting =
            input.ExistingAttributes && input.ExistingAttributes.trim().length > 0
                ? SafeJSONParse<Record<string, unknown>>(input.ExistingAttributes)
                : null;
        const attrsObj: Record<string, unknown> =
            parsedExisting && typeof parsedExisting === 'object' && !Array.isArray(parsedExisting)
                ? { ...parsedExisting }
                : {};
        attrsObj['conceptContentFingerprints'] = {
            [NormalizeUUID(sourceRow.ID)]: fpSource,
            [NormalizeUUID(targetRow.ID)]: fpTarget,
        };
        return { Status: 'Stamped', Attributes: JSON.stringify(attrsObj) };
    } catch (err: unknown) {
        const msg = `Cannot reject ${edgeLabel}: exception while stamping A67 fingerprints for (${sourceId}, ${targetId}): ${err instanceof Error ? err.message : String(err)}`;
        LogError(`ComputeRejectedContradictionEdgeAttributesAsync: ${msg}`);
        return { Status: 'Failed', ErrorMessage: msg };
    }
}
