import { Component } from '@angular/core';
import { MJAIAgentChannelPolicyRuleEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: AI Agent Channel Policy Rules') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjaiagentchannelpolicyrule-form',
    templateUrl: './mjaiagentchannelpolicyrule.form.component.html'
})
export class MJAIAgentChannelPolicyRuleFormComponent extends BaseFormComponent {
    public record!: MJAIAgentChannelPolicyRuleEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

