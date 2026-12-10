import { Component } from '@angular/core';
import { MJGraphContradictionSweepVerdictEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Graph Contradiction Sweep Verdicts') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjgraphcontradictionsweepverdict-form',
    templateUrl: './mjgraphcontradictionsweepverdict.form.component.html'
})
export class MJGraphContradictionSweepVerdictFormComponent extends BaseFormComponent {
    public record!: MJGraphContradictionSweepVerdictEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

