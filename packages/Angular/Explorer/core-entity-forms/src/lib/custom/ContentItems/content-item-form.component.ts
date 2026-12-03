/**
 * @fileoverview Custom form extension for `MJ: Content Items` adding the Canon D43 interactive
 * pre-delete sole-source warning (Wave 5 Slice 5.4, Finding 599).
 *
 * Before deleting a Content Item (document), queries the server via
 * `GraphQLCanonStewardClient.CheckDocumentSoleSourceApprovedConcepts('MJ: Content Items', id)`.
 * When the document (or any of its chunks) is the sole remaining `SourcedFrom` source for one or
 * more `Approved` Canon concepts, presents an interactive warning listing those concepts while
 * still permitting deletion (`Delete Document Anyway` vs `Cancel` — never blocking deletion per D43).
 */

import { Component, inject } from '@angular/core';
import { MJContentItemEntity } from '@memberjunction/core-entities';
import {
    GraphQLCanonStewardClient,
    GraphQLDataProvider,
    type CanonSoleSourceWarningClientResult,
} from '@memberjunction/graphql-dataprovider';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import { MJConfirmService } from '@memberjunction/ng-ui-components';
import { MJContentItemFormComponent } from '../../generated/Entities/MJContentItem/mjcontentitem.form.component';

@RegisterClass(BaseFormComponent, 'MJ: Content Items', 100)
@Component({
    standalone: false,
    selector: 'mj-content-item-form-extended',
    templateUrl: '../../generated/Entities/MJContentItem/mjcontentitem.form.component.html',
})
export class MJContentItemFormComponentExtended extends MJContentItemFormComponent {
    private readonly confirmService = inject(MJConfirmService);
    public override record!: MJContentItemEntity;

    public override async OnDeleteRequested(): Promise<void> {
        if (!this.record || !this.record.IsSaved) return;
        const warning = await this.checkCanonSoleSourceWarning(this.record.ID);
        if (warning && warning.Success && warning.HasWarnings && warning.AffectedConcepts.length > 0) {
            const conceptLines = warning.AffectedConcepts
                .map((c) => `• ${c.ConceptName} (${c.GraphName})`)
                .join('\n');
            const confirmed = await this.confirmService.ConfirmDelete({
                title: 'Sole Source for Approved Canon Concepts (D43)',
                message:
                    `This document is the only remaining SourcedFrom source for ${warning.AffectedConcepts.length} ` +
                    `approved ${warning.AffectedConcepts.length === 1 ? 'concept' : 'concepts'}. ` +
                    `Deleting is allowed — affected concepts will be kept and queued for steward review.`,
                detail: conceptLines,
                confirmText: 'Delete Document Anyway',
            });
            if (!confirmed) return;
        }
        await super.OnDeleteRequested();
    }

    private async checkCanonSoleSourceWarning(recordId: string): Promise<CanonSoleSourceWarningClientResult | null> {
        try {
            const provider = this.record.ProviderToUse;
            if (!provider || typeof (provider as Partial<GraphQLDataProvider>).ExecuteGQL !== 'function') {
                return null;
            }
            const client = new GraphQLCanonStewardClient(provider as GraphQLDataProvider);
            return await client.CheckDocumentSoleSourceApprovedConcepts('MJ: Content Items', recordId);
        } catch {
            return null;
        }
    }
}

export function LoadMJContentItemFormComponentExtended(): void {
    // Prevents tree-shaking of the @RegisterClass decorator
}
