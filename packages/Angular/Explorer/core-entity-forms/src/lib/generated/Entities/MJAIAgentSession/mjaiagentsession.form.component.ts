import { Component } from '@angular/core';
import { MJAIAgentSessionEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: AI Agent Sessions') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjaiagentsession-form',
    templateUrl: './mjaiagentsession.form.component.html'
})
export class MJAIAgentSessionFormComponent extends BaseFormComponent {
    public record!: MJAIAgentSessionEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'sessionContext', sectionName: 'Session Context', isExpanded: true },
            { sectionKey: 'sessionStatus', sectionName: 'Session Status', isExpanded: true },
            { sectionKey: 'technicalConfiguration', sectionName: 'Technical Configuration', isExpanded: true },
            { sectionKey: 'sessionRecording', sectionName: 'Session Recording', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJAIAgentRuns', sectionName: 'AI Agent Runs', isExpanded: false },
            { sectionKey: 'mJAIAgentSessionChannels', sectionName: 'AI Agent Session Channels', isExpanded: false },
            { sectionKey: 'mJConversationDetails', sectionName: 'Conversation Details', isExpanded: false },
            { sectionKey: 'mJAIAgentSessions', sectionName: 'AI Agent Sessions', isExpanded: false },
            { sectionKey: 'mJAIAgentSessionBridges', sectionName: 'AI Agent Session Bridges', isExpanded: false },
            { sectionKey: 'mJInteractions', sectionName: 'Interactions', isExpanded: false },
            { sectionKey: 'mJAIAgentSessionRecordingShards', sectionName: 'AI Agent Session Recording Shards', isExpanded: false },
            { sectionKey: 'mJAIAgentContextItems', sectionName: 'AI Agent Context Items', isExpanded: false },
            { sectionKey: 'mJTourRuns', sectionName: 'Tour Runs', isExpanded: false },
            { sectionKey: 'mJNotetakerSessions', sectionName: 'Notetaker Sessions', isExpanded: false }
        ]);
    }
}

