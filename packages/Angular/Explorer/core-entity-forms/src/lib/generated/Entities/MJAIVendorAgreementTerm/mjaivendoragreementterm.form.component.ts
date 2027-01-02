import { Component } from '@angular/core';
import { MJAIVendorAgreementTermEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: AI Vendor Agreement Terms') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjaivendoragreementterm-form',
    templateUrl: './mjaivendoragreementterm.form.component.html'
})
export class MJAIVendorAgreementTermFormComponent extends BaseFormComponent {
    public record!: MJAIVendorAgreementTermEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJAIPromptRunsVendorAgreementTermID', sectionName: 'AI Prompt Runs (Vendor Agreement Term ID)', isExpanded: false },
            { sectionKey: 'mJAIPromptRunsDeveloperAgreementTermID', sectionName: 'AI Prompt Runs (Developer Agreement Term ID)', isExpanded: false }
        ]);
    }
}

