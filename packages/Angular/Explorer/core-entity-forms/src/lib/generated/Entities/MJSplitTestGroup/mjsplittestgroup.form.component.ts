import { Component } from '@angular/core';
import { MJSplitTestGroupEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Split Test Groups') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjsplittestgroup-form',
    templateUrl: './mjsplittestgroup.form.component.html'
})
export class MJSplitTestGroupFormComponent extends BaseFormComponent {
    public record!: MJSplitTestGroupEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJSplitTestAssignments', sectionName: 'Split Test Assignments', isExpanded: false },
            { sectionKey: 'mJSplitTests', sectionName: 'Split Tests', isExpanded: false }
        ]);
    }
}

