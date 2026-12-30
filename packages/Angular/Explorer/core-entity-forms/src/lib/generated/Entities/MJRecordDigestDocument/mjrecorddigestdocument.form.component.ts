import { Component } from '@angular/core';
import { MJRecordDigestDocumentEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Record Digest Documents') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjrecorddigestdocument-form',
    templateUrl: './mjrecorddigestdocument.form.component.html'
})
export class MJRecordDigestDocumentFormComponent extends BaseFormComponent {
    public record!: MJRecordDigestDocumentEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJRecordDigests', sectionName: 'Record Digests', isExpanded: false },
            { sectionKey: 'mJRecordDigestRequests', sectionName: 'Record Digest Requests', isExpanded: false }
        ]);
    }
}

