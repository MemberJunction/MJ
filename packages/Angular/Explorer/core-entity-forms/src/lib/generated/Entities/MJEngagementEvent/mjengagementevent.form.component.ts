import { Component } from '@angular/core';
import { MJEngagementEventEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Engagement Events') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjengagementevent-form',
    templateUrl: './mjengagementevent.form.component.html'
})
export class MJEngagementEventFormComponent extends BaseFormComponent {
    public record!: MJEngagementEventEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

