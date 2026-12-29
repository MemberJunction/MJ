import { Component } from '@angular/core';
import { MJInboxGovernancePolicyEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Inbox Governance Policies') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjinboxgovernancepolicy-form',
    templateUrl: './mjinboxgovernancepolicy.form.component.html'
})
export class MJInboxGovernancePolicyFormComponent extends BaseFormComponent {
    public record!: MJInboxGovernancePolicyEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

