import { Component } from '@angular/core';
import { MJTaskEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Tasks') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjtask-form',
    templateUrl: './mjtask.form.component.html'
})
export class MJTaskFormComponent extends BaseFormComponent {
    public record!: MJTaskEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'relationshipsOwnership', sectionName: 'Relationships & Ownership', isExpanded: true },
            { sectionKey: 'taskDetails', sectionName: 'Task Details', isExpanded: true },
            { sectionKey: 'timelineMilestones', sectionName: 'Timeline & Milestones', isExpanded: true },
            { sectionKey: 'taskExecutionData', sectionName: 'Task Execution Data', isExpanded: true },
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJTaskDependenciesTaskID', sectionName: 'Task Dependencies (Task)', isExpanded: false },
            { sectionKey: 'mJTaskDependenciesDependsOnTaskID', sectionName: 'Task Dependencies (Depends On Task ID)', isExpanded: false },
            { sectionKey: 'mJAIAgentRequests', sectionName: 'AI Agent Requests', isExpanded: false },
            { sectionKey: 'mJTasksCompensatesTaskID', sectionName: 'Tasks (Compensates Task ID)', isExpanded: false },
            { sectionKey: 'mJTasksParentID', sectionName: 'Tasks (Parent Task)', isExpanded: false },
            { sectionKey: 'mJWorkflowEnrollmentsRootTaskID', sectionName: 'Workflow Enrollments (Root Task ID)', isExpanded: false },
            { sectionKey: 'mJWorkflowEnrollmentsCurrentTaskID', sectionName: 'Workflow Enrollments (Current Task ID)', isExpanded: false }
        ]);
    }
}

