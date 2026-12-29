import { Component } from '@angular/core';
import { MJSplitTestAssignmentEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Split Test Assignments') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjsplittestassignment-form',
    templateUrl: './mjsplittestassignment.form.component.html'
})
export class MJSplitTestAssignmentFormComponent extends BaseFormComponent {
    public record!: MJSplitTestAssignmentEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJSplitTestRunObservations', sectionName: 'Split Test Run Observations', isExpanded: false }
        ]);
    }
}

