import { Component } from '@angular/core';
import { MJRecordDigestTypeEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Record Digest Types') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjrecorddigesttype-form',
    templateUrl: './mjrecorddigesttype.form.component.html'
})
export class MJRecordDigestTypeFormComponent extends BaseFormComponent {
    public record!: MJRecordDigestTypeEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJRecordDigests', sectionName: 'Record Digests', isExpanded: false },
            { sectionKey: 'mJRecordDigestTypeSources', sectionName: 'Record Digest Type Sources', isExpanded: false },
            { sectionKey: 'mJRecordDigestDocuments', sectionName: 'Record Digest Documents', isExpanded: false }
        ]);
    }
}

