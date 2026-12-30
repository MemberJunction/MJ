import { Component } from '@angular/core';
import { MJRecordDigestEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Record Digests') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjrecorddigest-form',
    templateUrl: './mjrecorddigest.form.component.html'
})
export class MJRecordDigestFormComponent extends BaseFormComponent {
    public record!: MJRecordDigestEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJRecordDigestCitations', sectionName: 'Record Digest Citations', isExpanded: false },
            { sectionKey: 'mJRecordDigestRequests', sectionName: 'Record Digest Requests', isExpanded: false }
        ]);
    }
}

