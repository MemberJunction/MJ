import { Component } from '@angular/core';
import { MJUserConnectedAccountBindingEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: User Connected Account Bindings') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjuserconnectedaccountbinding-form',
    templateUrl: './mjuserconnectedaccountbinding.form.component.html'
})
export class MJUserConnectedAccountBindingFormComponent extends BaseFormComponent {
    public record!: MJUserConnectedAccountBindingEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

