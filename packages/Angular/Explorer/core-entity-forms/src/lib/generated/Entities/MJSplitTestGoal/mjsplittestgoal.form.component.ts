import { Component } from '@angular/core';
import { MJSplitTestGoalEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Split Test Goals') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjsplittestgoal-form',
    templateUrl: './mjsplittestgoal.form.component.html'
})
export class MJSplitTestGoalFormComponent extends BaseFormComponent {
    public record!: MJSplitTestGoalEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJSplitTestSnapshots', sectionName: 'Split Test Snapshots', isExpanded: false },
            { sectionKey: 'mJSplitTestRunScores', sectionName: 'Split Test Run Scores', isExpanded: false }
        ]);
    }
}

