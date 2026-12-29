import { Component } from '@angular/core';
import { MJTranscriptEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Transcripts') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjtranscript-form',
    templateUrl: './mjtranscript.form.component.html'
})
export class MJTranscriptFormComponent extends BaseFormComponent {
    public record!: MJTranscriptEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'transcriptDetails', sectionName: 'Transcript Details', isExpanded: true },
            { sectionKey: 'ownershipAndVisibility', sectionName: 'Ownership and Visibility', isExpanded: true },
            { sectionKey: 'hostContext', sectionName: 'Host Context', isExpanded: true },
            { sectionKey: 'metricsAndContent', sectionName: 'Metrics and Content', isExpanded: true },
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJTranscriptionRuns', sectionName: 'Transcription Runs', isExpanded: false },
            { sectionKey: 'mJTranscriptSegments', sectionName: 'Transcript Segments', isExpanded: false },
            { sectionKey: 'mJNotetakerSessions', sectionName: 'Notetaker Sessions', isExpanded: false },
            { sectionKey: 'mJMeetings', sectionName: 'Meetings', isExpanded: false }
        ]);
    }
}

