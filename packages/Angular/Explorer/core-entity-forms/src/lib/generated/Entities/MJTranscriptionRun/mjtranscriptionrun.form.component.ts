import { Component } from '@angular/core';
import { MJTranscriptionRunEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Transcription Runs') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjtranscriptionrun-form',
    templateUrl: './mjtranscriptionrun.form.component.html'
})
export class MJTranscriptionRunFormComponent extends BaseFormComponent {
    public record!: MJTranscriptionRunEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJTranscripts', sectionName: 'Transcripts', isExpanded: false },
            { sectionKey: 'mJTranscriptSegments', sectionName: 'Transcript Segments', isExpanded: false }
        ]);
    }
}

