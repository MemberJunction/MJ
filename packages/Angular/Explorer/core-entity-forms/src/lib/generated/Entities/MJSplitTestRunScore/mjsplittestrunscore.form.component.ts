import { Component } from '@angular/core';
import { MJSplitTestRunScoreEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Split Test Run Scores') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjsplittestrunscore-form',
    templateUrl: './mjsplittestrunscore.form.component.html'
})
export class MJSplitTestRunScoreFormComponent extends BaseFormComponent {
    public record!: MJSplitTestRunScoreEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

