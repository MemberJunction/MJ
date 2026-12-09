import { Component } from '@angular/core';
import { MJTranscriptSegmentEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Transcript Segments') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjtranscriptsegment-form',
    templateUrl: './mjtranscriptsegment.form.component.html'
})
export class MJTranscriptSegmentFormComponent extends BaseFormComponent {
    public record!: MJTranscriptSegmentEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'transcriptAndTiming', sectionName: 'Transcript and Timing', isExpanded: true },
            { sectionKey: 'speakerInformation', sectionName: 'Speaker Information', isExpanded: true },
            { sectionKey: 'contentAndMetrics', sectionName: 'Content and Metrics', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false }
        ]);
    }
}

