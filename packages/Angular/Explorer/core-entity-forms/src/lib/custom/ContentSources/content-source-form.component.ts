/**
 * @fileoverview Custom form extension for `MJ: Content Sources` adding the Canon D43 interactive
 * pre-delete sole-source warning (Wave 5 Slice 5.4, Findings 599, 1011, 1012, 1017).
 */

import { Component, Input, inject } from '@angular/core';
import { MJContentSourceEntity } from '@memberjunction/core-entities';
import type { CanonSoleSourceWarningClientResult } from '@memberjunction/graphql-dataprovider';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import { MJConfirmService } from '@memberjunction/ng-ui-components';
import { MJContentSourceFormComponent } from '../../generated/Entities/MJContentSource/mjcontentsource.form.component';
import { ConfirmCanonSoleSourceDeleteOnForm } from '../ContentItems/canon-delete-warning-form.helper';

@RegisterClass(BaseFormComponent, 'MJ: Content Sources', 100)
@Component({
    standalone: false,
    selector: 'mj-content-source-form-extended',
    templateUrl: '../../generated/Entities/MJContentSource/mjcontentsource.form.component.html',
})
export class MJContentSourceFormComponentExtended extends MJContentSourceFormComponent {
    private readonly confirmService = inject(MJConfirmService);
    public override record!: MJContentSourceEntity;
    /** Optional test/host override for the server D43 sole-source check. */
    @Input() CheckSoleSourceHandler:
        | ((entityName: string, recordId: string) => Promise<CanonSoleSourceWarningClientResult>)
        | null = null;

    public override async OnDeleteRequested(): Promise<void> {
        if (!this.record || !this.record.IsSaved) return;
        const proceed = await ConfirmCanonSoleSourceDeleteOnForm({
            EntityName: 'MJ: Content Sources',
            ResourceTypeLabel: 'Content Source',
            RecordID: this.record.ID,
            Provider: this.record.ProviderToUse,
            ConfirmService: this.confirmService,
            CheckHandler: this.CheckSoleSourceHandler,
        });
        if (!proceed) return;
        await super.OnDeleteRequested();
    }
}

export function LoadMJContentSourceFormComponentExtended(): void {
    // Prevents tree-shaking of the @RegisterClass decorator
}
