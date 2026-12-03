import { Component } from '@angular/core';
import { MJMessagingBotEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Messaging Bots') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjmessagingbot-form',
    templateUrl: './mjmessagingbot.form.component.html'
})
export class MJMessagingBotFormComponent extends BaseFormComponent {
    public record!: MJMessagingBotEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'botDetails', sectionName: 'Bot Details', isExpanded: true },
            { sectionKey: 'integrationCredentials', sectionName: 'Integration & Credentials', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false }
        ]);
    }
}

