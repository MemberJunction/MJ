import { Component } from '@angular/core';
import { MJSplitTestRunObservationEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Split Test Run Observations') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjsplittestrunobservation-form',
    templateUrl: './mjsplittestrunobservation.form.component.html'
})
export class MJSplitTestRunObservationFormComponent extends BaseFormComponent {
    public record!: MJSplitTestRunObservationEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJSplitTestRunScores', sectionName: 'Split Test Run Scores', isExpanded: false }
        ]);
    }
}

