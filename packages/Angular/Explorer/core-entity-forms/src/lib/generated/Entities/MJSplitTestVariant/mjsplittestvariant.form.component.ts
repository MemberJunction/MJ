import { Component } from '@angular/core';
import { MJSplitTestVariantEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Split Test Variants') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjsplittestvariant-form',
    templateUrl: './mjsplittestvariant.form.component.html'
})
export class MJSplitTestVariantFormComponent extends BaseFormComponent {
    public record!: MJSplitTestVariantEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJSplitTestSnapshots', sectionName: 'Split Test Snapshots', isExpanded: false },
            { sectionKey: 'mJSplitTestAssignments', sectionName: 'Split Test Assignments', isExpanded: false },
            { sectionKey: 'mJSplitTests', sectionName: 'Split Tests', isExpanded: false },
            { sectionKey: 'mJEngagementEvents', sectionName: 'Engagement Events', isExpanded: false },
            { sectionKey: 'mJSplitTestRunObservations', sectionName: 'Split Test Run Observations', isExpanded: false }
        ]);
    }
}

