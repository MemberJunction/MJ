import { Component } from '@angular/core';
import { MJAIAgentUserPolicyProjectEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: AI Agent User Policy Projects') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjaiagentuserpolicyproject-form',
    templateUrl: './mjaiagentuserpolicyproject.form.component.html'
})
export class MJAIAgentUserPolicyProjectFormComponent extends BaseFormComponent {
    public record!: MJAIAgentUserPolicyProjectEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

