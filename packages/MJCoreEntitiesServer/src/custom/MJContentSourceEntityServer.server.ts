/**
 * @fileoverview Server-side `MJ: Content Sources` entity enforcing the single canonical
 * `Configuration.GraphOverlay` shape and target-graph requirement on every save (Finding 155).
 *
 * @module @memberjunction/core-entities-server
 */

import {
    BaseEntity,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/core';
import {
    IsGraphBuildingEnabled,
    MJContentSourceEntity,
    ResolveGraphOverlayTargetGraphIDs,
    ValidateGraphOverlayConfigShape,
} from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';

/** Required canonical `ContentSource.Configuration` shape included in validation messages (Finding 155). */
export const CANONICAL_CONTENT_SOURCE_GRAPH_OVERLAY_SHAPE =
    '{ "GraphOverlay": { "Enabled": true, "GraphID": "<graph-uuid>" } }';

/**
 * Pure validation helper for `MJ: Content Sources` graph-overlay configuration (Finding 155):
 *   1. Enforces {@link ValidateGraphOverlayConfigShape} (rejecting malformed JSON, string `"Enabled": "true"`,
 *      legacy `EnableGraphOverlay`, `Options.GraphOverlay`, or malformed `TargetGraphs`).
 *   2. Rejects `GraphOverlay.Enabled: true` when no target graph ID is configured on either
 *      `ContentSource.GraphID`, `Configuration.GraphOverlay.GraphID`, or `Configuration.GraphOverlay.TargetGraphs`.
 */
export function ValidateContentSourceGraphOverlayConfig(
    graphID: string | null | undefined,
    configuration: string | null | undefined,
): ValidationErrorInfo[] {
    const errors: ValidationErrorInfo[] = [];
    const shapeCheck = ValidateGraphOverlayConfigShape(configuration);
    if (!shapeCheck.Valid) {
        for (const message of shapeCheck.Errors) {
            errors.push(
                new ValidationErrorInfo(
                    'Configuration',
                    `${message} Expected canonical shape: ${CANONICAL_CONTENT_SOURCE_GRAPH_OVERLAY_SHAPE}.`,
                    configuration ?? null,
                    ValidationErrorType.Failure,
                ),
            );
        }
        return errors;
    }

    if (IsGraphBuildingEnabled(configuration)) {
        const targetGraphIDs = ResolveGraphOverlayTargetGraphIDs(graphID, configuration);
        if (targetGraphIDs.length === 0) {
            errors.push(
                new ValidationErrorInfo(
                    'GraphID',
                    `Graph building is enabled ('GraphOverlay.Enabled: true'), but no target GraphID is configured on ContentSource.GraphID or Configuration.GraphOverlay.TargetGraphs. Expected canonical shape: ${CANONICAL_CONTENT_SOURCE_GRAPH_OVERLAY_SHAPE}.`,
                    graphID ?? null,
                    ValidationErrorType.Failure,
                ),
            );
        }
    }

    return errors;
}

/**
 * Server-side `MJ: Content Sources` entity validating `Configuration.GraphOverlay` on every save
 * (API, sync, action, or form) so only the single canonical shape exists in the database (Finding 155).
 */
@RegisterClass(BaseEntity, 'MJ: Content Sources')
export class MJContentSourceEntityServer extends MJContentSourceEntity {
    public override Validate(): ValidationResult {
        const result = super.Validate();
        const graphErrors = ValidateContentSourceGraphOverlayConfig(this.GraphID, this.Configuration);
        if (graphErrors.length > 0) {
            result.Errors.push(...graphErrors);
            result.Success = false;
        }
        return result;
    }
}
