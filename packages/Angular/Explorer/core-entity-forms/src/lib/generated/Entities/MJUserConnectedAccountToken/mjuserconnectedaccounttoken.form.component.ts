import { Component } from '@angular/core';
import { MJUserConnectedAccountTokenEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: User Connected Account Tokens') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjuserconnectedaccounttoken-form',
    templateUrl: './mjuserconnectedaccounttoken.form.component.html'
})
export class MJUserConnectedAccountTokenFormComponent extends BaseFormComponent {
    public record!: MJUserConnectedAccountTokenEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

