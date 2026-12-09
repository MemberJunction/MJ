import { Component } from '@angular/core';
import { MJRecordHierarchyClosureEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Record Hierarchy Closures') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjrecordhierarchyclosure-form',
    templateUrl: './mjrecordhierarchyclosure.form.component.html'
})
export class MJRecordHierarchyClosureFormComponent extends BaseFormComponent {
    public record!: MJRecordHierarchyClosureEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

