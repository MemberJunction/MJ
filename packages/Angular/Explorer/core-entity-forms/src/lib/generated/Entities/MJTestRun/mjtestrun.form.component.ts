import { Component } from '@angular/core';
import { MJTestRunEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Test Runs') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjtestrun-form',
    templateUrl: './mjtestrun.form.component.html'
})
export class MJTestRunFormComponent extends BaseFormComponent {
    public record!: MJTestRunEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'testTargetInfo', sectionName: 'Test & Target Info', isExpanded: true },
            { sectionKey: 'runMetadata', sectionName: 'Run Metadata', isExpanded: false },
            { sectionKey: 'inputExpectedOutput', sectionName: 'Input & Expected Output', isExpanded: true },
            { sectionKey: 'resultAnalysis', sectionName: 'Result Analysis', isExpanded: true },
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJTestRunOutputs', sectionName: 'Test Run Outputs', isExpanded: false },
            { sectionKey: 'mJTestRunFeedbacks', sectionName: 'Test Run Feedbacks', isExpanded: false },
            { sectionKey: 'mJAIPromptRuns', sectionName: 'AI Prompt Runs', isExpanded: false },
            { sectionKey: 'mJAIAgentRuns', sectionName: 'AI Agent Runs', isExpanded: false },
            { sectionKey: 'mJConversations', sectionName: 'Conversations', isExpanded: false },
            { sectionKey: 'mJFeaturePipelineVersions', sectionName: 'Feature Pipeline Versions', isExpanded: false },
            { sectionKey: 'mJConversationDetails', sectionName: 'Conversation Details', isExpanded: false }
        ]);
    }
}

