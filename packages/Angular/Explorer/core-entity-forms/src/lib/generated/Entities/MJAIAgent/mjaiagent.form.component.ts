import { Component } from '@angular/core';
import { MJAIAgentEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: AI Agents') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjaiagent-form',
    templateUrl: './mjaiagent.form.component.html'
})
export class MJAIAgentFormComponent extends BaseFormComponent {
    public record!: MJAIAgentEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'agentIdentityPresentation', sectionName: 'Agent Identity & Presentation', isExpanded: true },
            { sectionKey: 'hierarchyInvocation', sectionName: 'Hierarchy & Invocation', isExpanded: true },
            { sectionKey: 'runtimeLimitsExecutionSettings', sectionName: 'Runtime Limits & Execution Settings', isExpanded: true },
            { sectionKey: 'attachmentStorage', sectionName: 'Attachment Storage', isExpanded: true },
            { sectionKey: 'contextCompression', sectionName: 'Context Compression', isExpanded: true },
            { sectionKey: 'payloadDataFlow', sectionName: 'Payload & Data Flow', isExpanded: true },
            { sectionKey: 'contextMemoryManagement', sectionName: 'Context & Memory Management', isExpanded: true },
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJAIAgentActions', sectionName: 'AIAgent Actions', isExpanded: false },
            { sectionKey: 'mJAIAgentArtifactTypes', sectionName: 'AI Agent Artifact Types', isExpanded: false },
            { sectionKey: 'mJAIAgentClientTools', sectionName: 'AI Agent Client Tools', isExpanded: false },
            { sectionKey: 'mJAIAgentDataSources', sectionName: 'AI Agent Data Sources', isExpanded: false },
            { sectionKey: 'mJAIAgentLearningCycles', sectionName: 'AIAgent Learning Cycles', isExpanded: false },
            { sectionKey: 'mJAIAgentModalities', sectionName: 'AI Agent Modalities', isExpanded: false },
            { sectionKey: 'mJAIAgentModels', sectionName: 'AIAgent Models', isExpanded: false },
            { sectionKey: 'mJAIAgentPermissions', sectionName: 'AI Agent Permissions', isExpanded: false },
            { sectionKey: 'mJAIAgentRelationshipsSubAgentID', sectionName: 'AI Agent Relationships (Sub Agent ID)', isExpanded: false },
            { sectionKey: 'mJAIAgentRequests', sectionName: 'AI Agent Requests', isExpanded: false },
            { sectionKey: 'mJAIAgentSearchScopes', sectionName: 'AI Agent Search Scopes', isExpanded: false },
            { sectionKey: 'mJAIAgentStepsSubAgentID', sectionName: 'AI Agent Steps (Sub Agent ID)', isExpanded: false },
            { sectionKey: 'mJSearchExecutionLogs', sectionName: 'Search Execution Logs', isExpanded: false },
            { sectionKey: 'mJAIAgentConfigurations', sectionName: 'AI Agent Configurations', isExpanded: false },
            { sectionKey: 'mJAIAgentExamples', sectionName: 'AI Agent Examples', isExpanded: false },
            { sectionKey: 'mJAIAgentNotes', sectionName: 'AIAgent Notes', isExpanded: false },
            { sectionKey: 'mJAIAgentPrompts', sectionName: 'AI Agent Prompts', isExpanded: false },
            { sectionKey: 'mJAIAgentRelationshipsAgentID', sectionName: 'AI Agent Relationships (Agent ID)', isExpanded: false },
            { sectionKey: 'mJAIAgentRuns', sectionName: 'AI Agent Runs', isExpanded: false },
            { sectionKey: 'mJAIAgentStepsAgentID', sectionName: 'AI Agent Steps (Agent ID)', isExpanded: false },
            { sectionKey: 'mJTasks', sectionName: 'Tasks', isExpanded: false },
            { sectionKey: 'mJAIPromptRuns', sectionName: 'AI Prompt Runs', isExpanded: false },
            { sectionKey: 'mJAIResultCache', sectionName: 'AI Result Cache', isExpanded: false },
            { sectionKey: 'mJConversationDetails', sectionName: 'Conversation Details', isExpanded: false },
            { sectionKey: 'mJAIAgentsParentID', sectionName: 'AI Agents', isExpanded: false },
            { sectionKey: 'mJActions', sectionName: 'Actions', isExpanded: false },
            { sectionKey: 'mJConversations', sectionName: 'Conversations', isExpanded: false },
            { sectionKey: 'mJAIAgentSessions', sectionName: 'AI Agent Sessions', isExpanded: false },
            { sectionKey: 'mJAIAgentsDefaultCoAgentID', sectionName: 'AI Agents (Default Co-Agent)', isExpanded: false },
            { sectionKey: 'mJAIAgentCoAgentsCoAgentID', sectionName: 'AI Agent Co Agents (Co-Agent)', isExpanded: false },
            { sectionKey: 'mJAIAgentCoAgentsTargetAgentID', sectionName: 'AI Agent Co Agents (Target Agent)', isExpanded: false },
            { sectionKey: 'mJAIBridgeAgentIdentities', sectionName: 'AI Bridge Agent Identities', isExpanded: false },
            { sectionKey: 'mJRecordProcesses', sectionName: 'Record Processes', isExpanded: false },
            { sectionKey: 'mJEntityDocuments', sectionName: 'Entity Documents', isExpanded: false },
            { sectionKey: 'mJAIAgentSkills', sectionName: 'AI Agent Skills', isExpanded: false },
            { sectionKey: 'mJConversationWidgetInstances', sectionName: 'Conversation Widget Instances', isExpanded: false },
            { sectionKey: 'mJAISkillSubAgents', sectionName: 'AI Skill Sub Agents', isExpanded: false },
            { sectionKey: 'mJAIAgentCredentials', sectionName: 'AI Agent Credentials', isExpanded: false },
            { sectionKey: 'mJAIAgentPersonas', sectionName: 'AI Agent Personas', isExpanded: false },
            { sectionKey: 'mJAIAgentRubrics', sectionName: 'AI Agent Rubrics', isExpanded: false },
            { sectionKey: 'mJInteractionEvents', sectionName: 'Interaction Events', isExpanded: false },
            { sectionKey: 'mJMeetingParticipants', sectionName: 'Meeting Participants', isExpanded: false },
            { sectionKey: 'mJInteractionOffers', sectionName: 'Interaction Offers', isExpanded: false },
            { sectionKey: 'mJAgentChannelParticipants', sectionName: 'Agent Channel Participants', isExpanded: false },
            { sectionKey: 'mJAIAgentRhythmTemplates', sectionName: 'AI Agent Rhythm Templates', isExpanded: false },
            { sectionKey: 'mJAIAgentUserPolicies', sectionName: 'AI Agent User Policies', isExpanded: false },
            { sectionKey: 'mJAIAgentSuggestions', sectionName: 'AI Agent Suggestions', isExpanded: false },
            { sectionKey: 'mJAIAgentsBaseAgentID', sectionName: 'AI Agents (Base Agent ID)', isExpanded: false },
            { sectionKey: 'mJAIAgentLearningCycleProposals', sectionName: 'AI Agent Learning Cycle Proposals', isExpanded: false },
            { sectionKey: 'mJTours', sectionName: 'Tours', isExpanded: false },
            { sectionKey: 'mJMeetingChatMessages', sectionName: 'Meeting Chat Messages', isExpanded: false },
            { sectionKey: 'mJWorkflowEnrollments', sectionName: 'Workflow Enrollments', isExpanded: false },
            { sectionKey: 'mJMessagingAppAgents', sectionName: 'Messaging App Agents', isExpanded: false },
            { sectionKey: 'mJInboxAgentExtensions', sectionName: 'Inbox Agent Extensions', isExpanded: false },
            { sectionKey: 'mJRecordDigestTypes', sectionName: 'Record Digest Types', isExpanded: false },
            { sectionKey: 'mJInboxAccounts', sectionName: 'Inbox Accounts', isExpanded: false },
            { sectionKey: 'mJAIAgentChannelRateLedgers', sectionName: 'AI Agent Channel Rate Ledgers', isExpanded: false },
            { sectionKey: 'mJUserNotifications', sectionName: 'User Notifications', isExpanded: false }
        ]);
    }
}

