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
import { RegisterClass } from '@memberjunction/global';

/**
 * Pure validation helper for `MJ: Content Source Types.Configuration` (Finding 155):
 * rejects malformed JSON, any `GraphOverlay.Enabled` flag (graph building may only be enabled on
 * individual Content Sources), and all legacy enablement keys.
 */
export function ValidateContentSourceTypeGraphOverlayConfig(
    configuration: string | null | undefined,
): ValidationErrorInfo[] {
    const shapeCheck = ValidateGraphOverlayConfigShape(configuration, { IsContentSourceType: true });
    if (shapeCheck.Valid) {
        return [];
    }
    return shapeCheck.Errors.map(
        (message) => new ValidationErrorInfo('Configuration', message, configuration ?? null, ValidationErrorType.Failure),
    );
}

/**
 * Server-side `MJ: Content Source Types` entity enforcing that graph building enablement flags
 * are never stored on a Content Source Type (Finding 155).
 */
@RegisterClass(BaseEntity, 'MJ: Content Source Types')
export class MJContentSourceTypeEntityServer extends MJContentSourceTypeEntity {
    public override Validate(): ValidationResult {
        const result = super.Validate();
        const graphErrors = ValidateContentSourceTypeGraphOverlayConfig(this.Configuration);
        if (graphErrors.length > 0) {
            result.Errors.push(...graphErrors);
            result.Success = false;
        }
        return result;
    }
}
