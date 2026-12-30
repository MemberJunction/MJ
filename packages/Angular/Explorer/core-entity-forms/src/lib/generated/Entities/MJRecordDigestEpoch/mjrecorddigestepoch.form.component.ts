import { Component } from '@angular/core';
import { MJRecordDigestEpochEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Record Digest Epoches') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjrecorddigestepoch-form',
    templateUrl: './mjrecorddigestepoch.form.component.html'
})
export class MJRecordDigestEpochFormComponent extends BaseFormComponent {
    public record!: MJRecordDigestEpochEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

