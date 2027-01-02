import { Component } from '@angular/core';
import { MJAIPrivacyRequirementEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: AI Privacy Requirements') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjaiprivacyrequirement-form',
    templateUrl: './mjaiprivacyrequirement.form.component.html'
})
export class MJAIPrivacyRequirementFormComponent extends BaseFormComponent {
    public record!: MJAIPrivacyRequirementEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJAIConfigurations', sectionName: 'AI Configurations', isExpanded: false },
            { sectionKey: 'mJAIAgents', sectionName: 'AI Agents', isExpanded: false },
            { sectionKey: 'mJAIPrompts', sectionName: 'AI Prompts', isExpanded: false },
            { sectionKey: 'mJAIPromptRuns', sectionName: 'AI Prompt Runs', isExpanded: false }
        ]);
    }
}

