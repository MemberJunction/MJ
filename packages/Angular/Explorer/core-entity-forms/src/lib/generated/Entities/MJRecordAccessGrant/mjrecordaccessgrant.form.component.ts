import { Component } from '@angular/core';
import { MJRecordAccessGrantEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Record Access Grants') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjrecordaccessgrant-form',
    templateUrl: './mjrecordaccessgrant.form.component.html'
})
export class MJRecordAccessGrantFormComponent extends BaseFormComponent {
    public record!: MJRecordAccessGrantEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

