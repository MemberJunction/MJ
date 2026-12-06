/**
 * @fileoverview Server-side `MJ: Content Source Types` entity rejecting any `GraphOverlay.Enabled`
 * or legacy enablement flag at the content-source-type level on every save (Finding 155).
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
    MJContentSourceTypeEntity,
    ValidateGraphOverlayConfigShape,
} from '@memberjunction/core-entities';
import { RegisterClass, SafeJSONParse } from '@memberjunction/global';

/** Clear migration message when `GraphOverlay` is placed on `MJ: Content Source Types` (Finding 155). */
export const CONTENT_SOURCE_TYPE_GRAPH_OVERLAY_ERROR =
    'GraphOverlay settings on MJ: Content Source Types are not read by Canon and belong on MJ: Content Sources; remove GraphOverlay from Content Source Type configuration.';

/**
 * Pure validation helper for `MJ: Content Source Types.Configuration` (Finding 155):
 * rejects malformed JSON, any `GraphOverlay` settings (even `Enabled: false`), and all legacy
 * enablement keys (`EnableGraphOverlay`, `Options.GraphOverlay`).
 */
export function ValidateContentSourceTypeGraphOverlayConfig(
    configuration: string | null | undefined,
): ValidationErrorInfo[] {
    if (configuration == null || configuration.trim().length === 0) {
        return [];
    }
    const parsed = SafeJSONParse<Record<string, unknown>>(configuration.trim());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return [
            new ValidationErrorInfo(
                'Configuration',
                'Configuration must be a valid JSON object.',
                configuration,
                ValidationErrorType.Failure,
            ),
        ];
    }

    const errors: ValidationErrorInfo[] = [];
    const hasGraphOverlay = 'GraphOverlay' in parsed && parsed['GraphOverlay'] !== undefined;
    if (hasGraphOverlay) {
        errors.push(
            new ValidationErrorInfo(
                'Configuration',
                CONTENT_SOURCE_TYPE_GRAPH_OVERLAY_ERROR,
                configuration,
                ValidationErrorType.Failure,
            ),
        );
    }

    // Check remaining legacy keys (e.g., top-level EnableGraphOverlay or Options.GraphOverlay) without
    // duplicating or emitting misleading "cannot be enabled" errors for GraphOverlay itself.
    const rest: Record<string, unknown> = { ...parsed };
    delete rest['GraphOverlay'];
    const shapeCheck = ValidateGraphOverlayConfigShape(rest, { IsContentSourceType: true });
    if (!shapeCheck.Valid) {
        for (const message of shapeCheck.Errors) {
            errors.push(
                new ValidationErrorInfo(
                    'Configuration',
                    `${message} Legacy GraphOverlay shapes on MJ: Content Source Types are not read by Canon.`,
                    configuration,
                    ValidationErrorType.Failure,
                ),
            );
        }
    }

    return errors;
}

/**
 * Server-side `MJ: Content Source Types` entity enforcing that graph building enablement flags
 * are never written to a Content Source Type while allowing unrelated edits on existing rows with
 * untouched legacy `Configuration` values (Finding 155).
 */
@RegisterClass(BaseEntity, 'MJ: Content Source Types')
export class MJContentSourceTypeEntityServer extends MJContentSourceTypeEntity {
    public override Validate(): ValidationResult {
        const result = super.Validate();
        const shouldValidateConfiguration =
            !this.IsSaved || this.GetFieldByName('Configuration')?.Dirty === true;
        if (shouldValidateConfiguration) {
            const graphErrors = ValidateContentSourceTypeGraphOverlayConfig(this.Configuration);
            if (graphErrors.length > 0) {
                result.Errors.push(...graphErrors);
                result.Success = false;
            }
        }
        return result;
    }
}
