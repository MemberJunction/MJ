/**
 * @fileoverview Custom form extension for `MJ: Content Items` adding the Canon D43 interactive
 * pre-delete sole-source warning in `OnDeleteRequested()` (Wave 5 Slice 5.4, Findings 599, 1011, 1012, 1084, 1086).
 *
 * Note on dialog order (Finding 1084 / 1017): `FormToolbarComponent` presents its generic delete
 * confirmation before emitting `DeleteRequested` to `OnDeleteRequested()`. Reordering the D43
 * warning ahead of the generic confirm requires a pre-delete hook in `@memberjunction/ng-base-forms`.
 */

import { Component, inject } from '@angular/core';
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
    /** Protected seam for subclass/unit-test verification (not a public @Input, Finding 1086). */
    protected checkSoleSourceHandler:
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
            CheckHandler: this.checkSoleSourceHandler,
        });
        if (!proceed) return;
        await super.OnDeleteRequested();
    }
}

export function LoadMJContentItemFormComponentExtended(): void {
    // Prevents tree-shaking of the @RegisterClass decorator
}
