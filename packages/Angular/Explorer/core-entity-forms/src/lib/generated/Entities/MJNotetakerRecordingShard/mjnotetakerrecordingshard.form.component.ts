import { Component } from '@angular/core';
import { MJNotetakerRecordingShardEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Notetaker Recording Shards') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjnotetakerrecordingshard-form',
    templateUrl: './mjnotetakerrecordingshard.form.component.html'
})
export class MJNotetakerRecordingShardFormComponent extends BaseFormComponent {
    public record!: MJNotetakerRecordingShardEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'audioStreamDetails', sectionName: 'Audio Stream Details', isExpanded: true },
            { sectionKey: 'audioPayload', sectionName: 'Audio Payload', isExpanded: true },
            { sectionKey: 'timingAndCapture', sectionName: 'Timing and Capture', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false }
        ]);
    }
}

