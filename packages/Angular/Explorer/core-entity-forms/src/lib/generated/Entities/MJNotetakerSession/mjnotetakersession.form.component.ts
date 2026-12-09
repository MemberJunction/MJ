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
            { sectionKey: 'sessionOverview', sectionName: 'Session Overview', isExpanded: true },
            { sectionKey: 'associationsAndLinks', sectionName: 'Associations and Links', isExpanded: true },
            { sectionKey: 'captureAndContent', sectionName: 'Capture and Content', isExpanded: true },
            { sectionKey: 'disclosureAndCompliance', sectionName: 'Disclosure and Compliance', isExpanded: true },
            { sectionKey: 'retentionAndLifecycle', sectionName: 'Retention and Lifecycle', isExpanded: true },
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJNotetakerNotes', sectionName: 'Notetaker Notes', isExpanded: false },
            { sectionKey: 'mJNotetakerRecordingShards', sectionName: 'Notetaker Recording Shards', isExpanded: false },
            { sectionKey: 'mJNotetakerSessionParticipants', sectionName: 'Notetaker Session Participants', isExpanded: false }
        ]);
    }
}

