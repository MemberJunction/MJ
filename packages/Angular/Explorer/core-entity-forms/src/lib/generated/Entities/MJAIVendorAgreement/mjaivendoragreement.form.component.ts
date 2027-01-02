import { Component } from '@angular/core';
import { MJAIVendorAgreementEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: AI Vendor Agreements') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjaivendoragreement-form',
    templateUrl: './mjaivendoragreement.form.component.html'
})
export class MJAIVendorAgreementFormComponent extends BaseFormComponent {
    public record!: MJAIVendorAgreementEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJAIVendorAgreementTerms', sectionName: 'AI Vendor Agreement Terms', isExpanded: false },
            { sectionKey: 'mJAIVendorAgreementCredentials', sectionName: 'AI Vendor Agreement Credentials', isExpanded: false }
        ]);
    }
}

