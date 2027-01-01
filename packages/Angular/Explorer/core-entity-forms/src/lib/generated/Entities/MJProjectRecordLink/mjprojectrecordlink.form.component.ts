import { Component } from '@angular/core';
import { MJProjectRecordLinkEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Project Record Links') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjprojectrecordlink-form',
    templateUrl: './mjprojectrecordlink.form.component.html'
})
export class MJProjectRecordLinkFormComponent extends BaseFormComponent {
    public record!: MJProjectRecordLinkEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

