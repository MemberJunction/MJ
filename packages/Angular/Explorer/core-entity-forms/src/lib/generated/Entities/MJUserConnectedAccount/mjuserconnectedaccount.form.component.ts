import { Component } from '@angular/core';
import { MJUserConnectedAccountEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: User Connected Accounts') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjuserconnectedaccount-form',
    templateUrl: './mjuserconnectedaccount.form.component.html'
})
export class MJUserConnectedAccountFormComponent extends BaseFormComponent {
    public record!: MJUserConnectedAccountEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

