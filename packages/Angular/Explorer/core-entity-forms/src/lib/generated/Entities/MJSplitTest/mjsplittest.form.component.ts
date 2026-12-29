import { Component } from '@angular/core';
import { MJSplitTestEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Split Tests') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjsplittest-form',
    templateUrl: './mjsplittest.form.component.html'
})
export class MJSplitTestFormComponent extends BaseFormComponent {
    public record!: MJSplitTestEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJPages', sectionName: 'Pages', isExpanded: false },
            { sectionKey: 'mJSplitTestVariants', sectionName: 'Split Test Variants', isExpanded: false },
            { sectionKey: 'mJSplitTestGoals', sectionName: 'Split Test Goals', isExpanded: false },
            { sectionKey: 'mJSplitTestSnapshots', sectionName: 'Split Test Snapshots', isExpanded: false },
            { sectionKey: 'mJSplitTestAssignments', sectionName: 'Split Test Assignments', isExpanded: false },
            { sectionKey: 'mJEngagementEvents', sectionName: 'Engagement Events', isExpanded: false },
            { sectionKey: 'mJSplitTestRunObservations', sectionName: 'Split Test Run Observations', isExpanded: false }
        ]);
    }
}

