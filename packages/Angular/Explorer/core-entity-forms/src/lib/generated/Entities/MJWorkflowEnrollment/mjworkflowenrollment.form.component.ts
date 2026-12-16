import { Component } from '@angular/core';
import { MJWorkflowEnrollmentEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Workflow Enrollments') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjworkflowenrollment-form',
    templateUrl: './mjworkflowenrollment.form.component.html'
})
export class MJWorkflowEnrollmentFormComponent extends BaseFormComponent {
    public record!: MJWorkflowEnrollmentEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

