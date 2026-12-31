import { Component } from '@angular/core';
import { MJAIAgentUserPolicyCommunicationChannelEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: AI Agent User Policy Communication Channels') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjaiagentuserpolicycommunicationchannel-form',
    templateUrl: './mjaiagentuserpolicycommunicationchannel.form.component.html'
})
export class MJAIAgentUserPolicyCommunicationChannelFormComponent extends BaseFormComponent {
    public record!: MJAIAgentUserPolicyCommunicationChannelEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJAIAgentChannelPolicyRules', sectionName: 'AI Agent Channel Policy Rules', isExpanded: false }
        ]);
    }
}

