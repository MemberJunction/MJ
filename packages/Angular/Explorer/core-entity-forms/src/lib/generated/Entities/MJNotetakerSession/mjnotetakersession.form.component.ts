import { Component } from '@angular/core';
import { MJNotetakerSessionEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Notetaker Sessions') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjnotetakersession-form',
    templateUrl: './mjnotetakersession.form.component.html'
})
export class MJNotetakerSessionFormComponent extends BaseFormComponent {
    public record!: MJNotetakerSessionEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJNotetakerRecordingShards', sectionName: 'Notetaker Recording Shards', isExpanded: false },
            { sectionKey: 'mJNotetakerSessionParticipants', sectionName: 'Notetaker Session Participants', isExpanded: false },
            { sectionKey: 'mJNotetakerNotes', sectionName: 'Notetaker Notes', isExpanded: false }
        ]);
    }
}

