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
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJTranscriptionRuns', sectionName: 'Transcription Runs', isExpanded: false },
            { sectionKey: 'mJNotetakerSessions', sectionName: 'Notetaker Sessions', isExpanded: false },
            { sectionKey: 'mJTranscriptSegments', sectionName: 'Transcript Segments', isExpanded: false }
        ]);
    }
}

