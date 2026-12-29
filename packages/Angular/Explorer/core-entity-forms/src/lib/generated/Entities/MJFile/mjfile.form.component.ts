import { Component } from '@angular/core';
import { MJFileEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Files') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjfile-form',
    templateUrl: './mjfile.form.component.html'
})
export class MJFileFormComponent extends BaseFormComponent {
    public record!: MJFileEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'fileBasics', sectionName: 'File Basics', isExpanded: true },
            { sectionKey: 'classificationStatus', sectionName: 'Classification & Status', isExpanded: true },
            { sectionKey: 'storageDetails', sectionName: 'Storage Details', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJFileEntityRecordLinks', sectionName: 'File Entity Record Links', isExpanded: false },
            { sectionKey: 'mJAIPromptRunMedias', sectionName: 'AI Prompt Run Medias', isExpanded: false },
            { sectionKey: 'mJConversationDetailAttachments', sectionName: 'Conversation Detail Attachments', isExpanded: false },
            { sectionKey: 'mJAIAgentRunMedias', sectionName: 'AI Agent Run Medias', isExpanded: false },
            { sectionKey: 'mJArtifactVersions', sectionName: 'Artifact Versions', isExpanded: false },
            { sectionKey: 'mJAIAgentSessions', sectionName: 'AI Agent Sessions', isExpanded: false },
            { sectionKey: 'mJConversations', sectionName: 'Conversations', isExpanded: false },
            { sectionKey: 'mJMLModels', sectionName: 'ML Models', isExpanded: false },
            { sectionKey: 'mJBrandKitAssets', sectionName: 'Brand Kit Assets', isExpanded: false },
            { sectionKey: 'mJContentItems', sectionName: 'Content Items', isExpanded: false },
            { sectionKey: 'mJDiagnosticBundles', sectionName: 'Diagnostic Bundles', isExpanded: false },
            { sectionKey: 'mJMLTrainingSnapshotsMatrixFileID', sectionName: 'ML Training Snapshots (Matrix File)', isExpanded: false },
            { sectionKey: 'mJMLTrainingSnapshotsRowManifestFileID', sectionName: 'ML Training Snapshots (Row Manifest File)', isExpanded: false },
            { sectionKey: 'mJMLTrainingSnapshotsProvenanceFileID', sectionName: 'ML Training Snapshots (Provenance File)', isExpanded: false },
            { sectionKey: 'mJNotetakerSessions', sectionName: 'Notetaker Sessions', isExpanded: false },
            { sectionKey: 'mJMeetings', sectionName: 'Meetings', isExpanded: false },
            { sectionKey: 'mJPageVersions', sectionName: 'Page Versions', isExpanded: false },
            { sectionKey: 'mJMeetingRecordingSegments', sectionName: 'Meeting Recording Segments', isExpanded: false },
            { sectionKey: 'mJArtifactRenditions', sectionName: 'Artifact Renditions', isExpanded: false }
        ]);
    }
}

