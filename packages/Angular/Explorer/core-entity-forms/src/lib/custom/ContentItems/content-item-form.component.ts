/**
 * @fileoverview Custom form extension for `MJ: Content Items` adding the Canon D43 interactive
 * pre-delete sole-source warning (Wave 5 Slice 5.4, Findings 599, 1011, 1012, 1017).
 */

import { Component, Input, inject } from '@angular/core';
import { MJContentItemEntity } from '@memberjunction/core-entities';
import type { CanonSoleSourceWarningClientResult } from '@memberjunction/graphql-dataprovider';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import { MJConfirmService } from '@memberjunction/ng-ui-components';
import { MJContentItemFormComponent } from '../../generated/Entities/MJContentItem/mjcontentitem.form.component';
import { ConfirmCanonSoleSourceDeleteOnForm } from './canon-delete-warning-form.helper';

@RegisterClass(BaseFormComponent, 'MJ: Content Items', 100)
@Component({
    standalone: false,
    selector: 'mj-content-item-form-extended',
    templateUrl: '../../generated/Entities/MJContentItem/mjcontentitem.form.component.html',
})
export class MJContentItemFormComponentExtended extends MJContentItemFormComponent {
    private readonly confirmService = inject(MJConfirmService);
    public override record!: MJContentItemEntity;
    /** Optional test/host override for the server D43 sole-source check. */
    @Input() CheckSoleSourceHandler:
        | ((entityName: string, recordId: string) => Promise<CanonSoleSourceWarningClientResult>)
        | null = null;

    public override async OnDeleteRequested(): Promise<void> {
        if (!this.record || !this.record.IsSaved) return;
        const proceed = await ConfirmCanonSoleSourceDeleteOnForm({
            EntityName: 'MJ: Content Items',
            ResourceTypeLabel: 'Document',
            RecordID: this.record.ID,
            Provider: this.record.ProviderToUse,
            ConfirmService: this.confirmService,
            CheckHandler: this.CheckSoleSourceHandler,
        });
        if (!proceed) return;
        await super.OnDeleteRequested();
    }
}

export function LoadMJContentItemFormComponentExtended(): void {
    // Prevents tree-shaking of the @RegisterClass decorator
}
