import { Component } from '@angular/core';
import { MJRubricCriterionExampleEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Rubric Criterion Examples') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjrubriccriterionexample-form',
    templateUrl: './mjrubriccriterionexample.form.component.html'
})
export class MJRubricCriterionExampleFormComponent extends BaseFormComponent {
    public record!: MJRubricCriterionExampleEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'relationshipsAndScoring', sectionName: 'Relationships and Scoring', isExpanded: true },
            { sectionKey: 'exampleDetails', sectionName: 'Example Details', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false }
        ]);
    }
}

