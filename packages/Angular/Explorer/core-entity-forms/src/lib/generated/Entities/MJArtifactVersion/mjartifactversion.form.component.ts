import { Component } from '@angular/core';
import { MJArtifactVersionEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Artifact Versions') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjartifactversion-form',
    templateUrl: './mjartifactversion.form.component.html'
})
export class MJArtifactVersionFormComponent extends BaseFormComponent {
    public record!: MJArtifactVersionEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'versionIdentity', sectionName: 'Version Identity', isExpanded: true },
            { sectionKey: 'contentMetadata', sectionName: 'Content & Metadata', isExpanded: false },
            { sectionKey: 'ownershipAttribution', sectionName: 'Ownership & Attribution', isExpanded: true },
            { sectionKey: 'fileStorage', sectionName: 'File Storage', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJArtifactVersionAttributes', sectionName: 'Artifact Version Attributes', isExpanded: false },
            { sectionKey: 'mJCollectionArtifacts', sectionName: 'Collection Artifacts', isExpanded: false },
            { sectionKey: 'mJArtifactUses', sectionName: 'Artifact Uses', isExpanded: false },
            { sectionKey: 'mJConversationDetailArtifacts', sectionName: 'Conversation Detail Artifacts', isExpanded: false },
            { sectionKey: 'mJConversationDetailAttachments', sectionName: 'Conversation Detail Attachments', isExpanded: false },
            { sectionKey: 'mJSignatureRequestDocuments', sectionName: 'Signature Request Documents', isExpanded: false },
            { sectionKey: 'mJRecordArtifacts', sectionName: 'Record Artifacts', isExpanded: false },
            { sectionKey: 'mJArtifactRenditionsSourceArtifactVersionID', sectionName: 'Artifact Renditions (Source Artifact Version ID)', isExpanded: false },
            { sectionKey: 'mJArtifactRenditionsOutputArtifactVersionID', sectionName: 'Artifact Renditions (Output Artifact Version ID)', isExpanded: false },
            { sectionKey: 'mJRecordDigests', sectionName: 'Record Digests', isExpanded: false },
            { sectionKey: 'mJRecordDigestDocuments', sectionName: 'Record Digest Documents', isExpanded: false }
        ]);
    }
}

