import { Component } from '@angular/core';
import { MJMeetingProviderEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Meeting Providers') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjmeetingprovider-form',
    templateUrl: './mjmeetingprovider.form.component.html'
})
export class MJMeetingProviderFormComponent extends BaseFormComponent {
    public record!: MJMeetingProviderEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJTranscripts', sectionName: 'Transcripts', isExpanded: false },
            { sectionKey: 'mJMeetingProviderAccounts', sectionName: 'Meeting Provider Accounts', isExpanded: false }
        ]);
    }
}

