import { Component } from '@angular/core';
import { MJMessagingAppAgentEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Messaging App Agents') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjmessagingappagent-form',
    templateUrl: './mjmessagingappagent.form.component.html'
})
export class MJMessagingAppAgentFormComponent extends BaseFormComponent {
    public record!: MJMessagingAppAgentEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'agentAssignment', sectionName: 'Agent Assignment', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false }
        ]);
    }
}

