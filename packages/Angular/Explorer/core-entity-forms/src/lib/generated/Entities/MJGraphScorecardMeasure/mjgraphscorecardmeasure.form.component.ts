import { Component } from '@angular/core';
import { MJGraphScorecardMeasureEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Graph Scorecard Measures') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjgraphscorecardmeasure-form',
    templateUrl: './mjgraphscorecardmeasure.form.component.html'
})
export class MJGraphScorecardMeasureFormComponent extends BaseFormComponent {
    public record!: MJGraphScorecardMeasureEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

