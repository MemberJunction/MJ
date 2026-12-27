import { Component } from '@angular/core';
import { MJConversationEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Conversations') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjconversation-form',
    templateUrl: './mjconversation.form.component.html'
})
export class MJConversationFormComponent extends BaseFormComponent {
    public record!: MJConversationEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'conversationCore', sectionName: 'Conversation Core', isExpanded: true },
            { sectionKey: 'participantsReferences', sectionName: 'Participants & References', isExpanded: true },
            { sectionKey: 'contextualScope', sectionName: 'Contextual Scope', isExpanded: true },
            { sectionKey: 'testRunDetails', sectionName: 'Test Run Details', isExpanded: true },
            { sectionKey: 'applicationIntegration', sectionName: 'Application Integration', isExpanded: true },
            { sectionKey: 'meetingMedia', sectionName: 'Meeting Media', isExpanded: true },
            { sectionKey: 'inlineCommentsAnchors', sectionName: 'Inline Comments & Anchors', isExpanded: true },
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJConversationDetails', sectionName: 'Conversation Details', isExpanded: false },
            { sectionKey: 'mJConversationArtifacts', sectionName: 'Conversation Artifacts', isExpanded: false },
            { sectionKey: 'mJAIAgentNotes', sectionName: 'AI Agent Notes', isExpanded: false },
            { sectionKey: 'mJAIAgentRuns', sectionName: 'AI Agent Runs', isExpanded: false },
            { sectionKey: 'mJAIAgentExamples', sectionName: 'AI Agent Examples', isExpanded: false },
            { sectionKey: 'mJAIAgentSessions', sectionName: 'AI Agent Sessions', isExpanded: false },
            { sectionKey: 'mJConversationsLastConversationID', sectionName: 'Conversations (Last Conversation ID)', isExpanded: false },
            { sectionKey: 'mJUserRoutines', sectionName: 'User Routines', isExpanded: false },
            { sectionKey: 'mJConversationSkills', sectionName: 'Conversation Skills', isExpanded: false },
            { sectionKey: 'mJMeetings', sectionName: 'Meetings', isExpanded: false },
            { sectionKey: 'mJConversationBranches', sectionName: 'Conversation Branches', isExpanded: false },
            { sectionKey: 'mJConversationsParentID', sectionName: 'Conversations (Parent ID)', isExpanded: false },
            { sectionKey: 'mJAIAgentUserPolicies', sectionName: 'AI Agent User Policies', isExpanded: false },
            { sectionKey: 'mJTourRuns', sectionName: 'Tour Runs', isExpanded: false },
            { sectionKey: 'mJSplitTestRunObservations', sectionName: 'Split Test Run Observations', isExpanded: false }
        ]);
    }
}

