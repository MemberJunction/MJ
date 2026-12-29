import { Component } from '@angular/core';
import { MJInboxAgentExtensionEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Inbox Agent Extensions') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjinboxagentextension-form',
    templateUrl: './mjinboxagentextension.form.component.html'
})
export class MJInboxAgentExtensionFormComponent extends BaseFormComponent {
    public record!: MJInboxAgentExtensionEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

