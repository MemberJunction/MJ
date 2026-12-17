import { Component } from '@angular/core';
import { MJNotetakerSessionParticipantEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Notetaker Session Participants') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjnotetakersessionparticipant-form',
    templateUrl: './mjnotetakersessionparticipant.form.component.html'
})
export class MJNotetakerSessionParticipantFormComponent extends BaseFormComponent {
    public record!: MJNotetakerSessionParticipantEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'sessionAndAccessConfiguration', sectionName: 'Session and Access Configuration', isExpanded: true },
            { sectionKey: 'participantDetails', sectionName: 'Participant Details', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false }
        ]);
    }
}

