import { Component } from '@angular/core';
import { MJAIVendorAgreementCredentialEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: AI Vendor Agreement Credentials') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjaivendoragreementcredential-form',
    templateUrl: './mjaivendoragreementcredential.form.component.html'
})
export class MJAIVendorAgreementCredentialFormComponent extends BaseFormComponent {
    public record!: MJAIVendorAgreementCredentialEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

