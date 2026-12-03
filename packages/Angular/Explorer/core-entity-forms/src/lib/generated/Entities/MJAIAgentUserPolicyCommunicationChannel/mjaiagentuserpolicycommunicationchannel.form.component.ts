import { Component } from '@angular/core';
import { MJAIAgentUserPolicyCommunicationChannelEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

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
            { sectionKey: 'channelConfiguration', sectionName: 'Channel Configuration', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false }
        ]);
    }
}

