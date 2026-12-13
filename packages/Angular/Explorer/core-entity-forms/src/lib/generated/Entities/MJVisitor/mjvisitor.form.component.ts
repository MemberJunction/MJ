import { Component } from '@angular/core';
import { MJVisitorEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Visitors') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjvisitor-form',
    templateUrl: './mjvisitor.form.component.html'
})
export class MJVisitorFormComponent extends BaseFormComponent {
    public record!: MJVisitorEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJSplitTestAssignmentsVisitorID', sectionName: 'Split Test Assignments (Visitor ID)', isExpanded: false },
            { sectionKey: 'mJSplitTestAssignmentsPromotedFromVisitorID', sectionName: 'Split Test Assignments (Promoted From Visitor ID)', isExpanded: false },
            { sectionKey: 'mJEngagementEvents', sectionName: 'Engagement Events', isExpanded: false },
            { sectionKey: 'mJVisitors', sectionName: 'Visitors', isExpanded: false }
        ]);
    }
}

