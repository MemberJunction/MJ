import { Component } from '@angular/core';
import { MJRecordDigestRequestEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Record Digest Requests') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjrecorddigestrequest-form',
    templateUrl: './mjrecorddigestrequest.form.component.html'
})
export class MJRecordDigestRequestFormComponent extends BaseFormComponent {
    public record!: MJRecordDigestRequestEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

