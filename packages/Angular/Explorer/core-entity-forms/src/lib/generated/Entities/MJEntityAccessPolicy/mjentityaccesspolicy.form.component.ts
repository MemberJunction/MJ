import { Component } from '@angular/core';
import { MJEntityAccessPolicyEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Entity Access Policies') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjentityaccesspolicy-form',
    templateUrl: './mjentityaccesspolicy.form.component.html'
})
export class MJEntityAccessPolicyFormComponent extends BaseFormComponent {
    public record!: MJEntityAccessPolicyEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

