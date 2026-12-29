import { Component } from '@angular/core';
import { MJInboxRuleEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Inbox Rules') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjinboxrule-form',
    templateUrl: './mjinboxrule.form.component.html'
})
export class MJInboxRuleFormComponent extends BaseFormComponent {
    public record!: MJInboxRuleEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

