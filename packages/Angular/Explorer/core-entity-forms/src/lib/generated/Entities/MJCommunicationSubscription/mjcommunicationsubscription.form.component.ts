import { Component } from '@angular/core';
import { MJCommunicationSubscriptionEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Communication Subscriptions') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjcommunicationsubscription-form',
    templateUrl: './mjcommunicationsubscription.form.component.html'
})
export class MJCommunicationSubscriptionFormComponent extends BaseFormComponent {
    public record!: MJCommunicationSubscriptionEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJUserWorkSurfacePreferences', sectionName: 'User Work Surface Preferences', isExpanded: false }
        ]);
    }
}

