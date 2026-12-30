import { Component } from '@angular/core';
import { MJRecordDigestTypeSourceEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Record Digest Type Sources') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjrecorddigesttypesource-form',
    templateUrl: './mjrecorddigesttypesource.form.component.html'
})
export class MJRecordDigestTypeSourceFormComponent extends BaseFormComponent {
    public record!: MJRecordDigestTypeSourceEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

