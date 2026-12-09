/**
 * @fileoverview Shared D43 interactive pre-delete sole-source warning helper for custom Content Item
 * and Content Source entity forms (Wave 5 Slice 5.4, Findings 599, 984, 1011, 1012, 1017).
 *
 * Never blocks deletion (D43): warns when Approved Canon concepts lose their last approved source,
 * and logs + visibly discloses to the user when the D43 check itself could not run (Finding 1012).
 */

import { IEntityDataProvider } from '@memberjunction/core';
import {
    CheckCanonDocumentSoleSourceWithLogging,
    type CanonSoleSourceWarningClientResult,
} from '@memberjunction/graphql-dataprovider';
import { MJConfirmService } from '@memberjunction/ng-ui-components';

/**
 * Runs the server D43 sole-source check via the single shared
 * {@link CheckCanonDocumentSoleSourceWithLogging} wrapper and, if approved concepts are affected
 * OR if the check fails, presents a non-blocking confirmation dialog (Findings 599, 984, 1012, 1085).
 * Returns `true` when deletion should proceed and `false` when the user cancels.
 */
export async function ConfirmCanonSoleSourceDeleteOnForm(params: {
    readonly EntityName: 'MJ: Content Items' | 'MJ: Content Sources';
    readonly ResourceTypeLabel: 'Document' | 'Content Source';
    readonly RecordID: string;
    readonly Provider: IEntityDataProvider | null | undefined;
    readonly ConfirmService: MJConfirmService;
    readonly CheckHandler?: ((entityName: string, recordId: string) => Promise<CanonSoleSourceWarningClientResult>) | null;
}): Promise<boolean> {
    const result = await CheckCanonDocumentSoleSourceWithLogging({
        EntityName: params.EntityName,
        RecordID: params.RecordID,
        Provider: params.Provider,
        CheckHandler: params.CheckHandler,
    });

    // Finding 1012: never silently swallow a failed D43 check — CheckCanonDocumentSoleSourceWithLogging
    // already logged it; visibly inform the user while permitting deletion.
    if (!result.Success) {
        const errorText = result.ErrorMessage || 'Unknown error running Canon sole-source check.';
        return params.ConfirmService.ConfirmDelete({
            title: 'Canon Provenance Check Unavailable (D43)',
            message:
                `Could not verify whether this ${params.ResourceTypeLabel.toLowerCase()} is the sole remaining source for any approved Canon concepts. ` +
                `Deletion is still allowed if you wish to proceed.`,
            detail: errorText,
            confirmText: `Delete ${params.ResourceTypeLabel} Anyway`,
        });
    }

    const unreadableCount = result.UnreadableAffectedConceptCount ?? 0;
    const totalAffected = result.AffectedConcepts.length + unreadableCount;
    if (!result.HasWarnings || totalAffected === 0) {
        return true;
    }

    const detailLines = result.AffectedConcepts.map((c) => `• ${c.ConceptName} (${c.GraphName})`);
    if (unreadableCount > 0) {
        detailLines.push(
            `• ${unreadableCount} additional approved ${unreadableCount === 1 ? 'concept is' : 'concepts are'} in graphs you do not have access to view.`,
        );
    }

    return params.ConfirmService.ConfirmDelete({
        title: 'Sole Source for Approved Canon Concepts (D43)',
        message:
            `This ${params.ResourceTypeLabel.toLowerCase()} is the only remaining approved SourcedFrom source for ${totalAffected} ` +
            `approved ${totalAffected === 1 ? 'concept' : 'concepts'}. ` +
            `Deleting is allowed — affected concepts will be kept and queued for steward review.`,
        detail: detailLines.join('\n'),
        confirmText: `Delete ${params.ResourceTypeLabel} Anyway`,
    });
}
