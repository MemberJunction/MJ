import { Component } from '@angular/core';
import { MJCommunicationSuppressionListEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Communication Suppression Lists') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjcommunicationsuppressionlist-form',
    templateUrl: './mjcommunicationsuppressionlist.form.component.html'
})
export class MJCommunicationSuppressionListFormComponent extends BaseFormComponent {
    public record!: MJCommunicationSuppressionListEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJCommunicationSuppressions', sectionName: 'Communication Suppressions', isExpanded: false }
        ]);
    }
}

