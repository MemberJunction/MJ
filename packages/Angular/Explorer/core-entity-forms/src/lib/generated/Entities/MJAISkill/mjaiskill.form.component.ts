import { Component } from '@angular/core';
import { MJAISkillEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: AI Skills') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjaiskill-form',
    templateUrl: './mjaiskill.form.component.html'
})
export class MJAISkillFormComponent extends BaseFormComponent {
    public record!: MJAISkillEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'skillDefinition', sectionName: 'Skill Definition', isExpanded: true },
            { sectionKey: 'configuration', sectionName: 'Configuration', isExpanded: true },
            { sectionKey: 'uICustomization', sectionName: 'UI Customization', isExpanded: true },
            { sectionKey: 'ownershipAndAudit', sectionName: 'Ownership and Audit', isExpanded: true },
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJAISkillSubAgents', sectionName: 'AI Skill Sub Agents', isExpanded: false },
            { sectionKey: 'mJAIAgentSkills', sectionName: 'AI Agent Skills', isExpanded: false },
            { sectionKey: 'mJAISkillActions', sectionName: 'AI Skill Actions', isExpanded: false },
            { sectionKey: 'mJAISkillPermissions', sectionName: 'AI Skill Permissions', isExpanded: false },
            { sectionKey: 'mJSearchExecutionLogs', sectionName: 'Search Execution Logs', isExpanded: false },
            { sectionKey: 'mJAISkillSearchScopes', sectionName: 'AI Skill Search Scopes', isExpanded: false },
            { sectionKey: 'mJConversationSkills', sectionName: 'Conversation Skills', isExpanded: false },
            { sectionKey: 'mJAIAgentRhythmTemplates', sectionName: 'AI Agent Rhythm Templates', isExpanded: false },
            { sectionKey: 'mJAIAgentLearningCycleProposals', sectionName: 'AI Agent Learning Cycle Proposals', isExpanded: false },
            { sectionKey: 'mJAIAgentContextItems', sectionName: 'AI Agent Context Items', isExpanded: false }
        ]);
    }
}

