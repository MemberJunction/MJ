import { Component } from '@angular/core';
import { MJScopedNotificationTargetEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Scoped Notification Targets') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjscopednotificationtarget-form',
    templateUrl: './mjscopednotificationtarget.form.component.html'
})
export class MJScopedNotificationTargetFormComponent extends BaseFormComponent {
    public record!: MJScopedNotificationTargetEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'notificationRouting', sectionName: 'Notification Routing', isExpanded: true },
            { sectionKey: 'channelConfiguration', sectionName: 'Channel Configuration', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false }
        ]);
    }
}

