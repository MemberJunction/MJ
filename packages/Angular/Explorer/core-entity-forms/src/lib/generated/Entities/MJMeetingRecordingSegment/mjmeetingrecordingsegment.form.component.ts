import { Component } from '@angular/core';
import { MJMeetingRecordingSegmentEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Meeting Recording Segments') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjmeetingrecordingsegment-form',
    templateUrl: './mjmeetingrecordingsegment.form.component.html'
})
export class MJMeetingRecordingSegmentFormComponent extends BaseFormComponent {
    public record!: MJMeetingRecordingSegmentEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

