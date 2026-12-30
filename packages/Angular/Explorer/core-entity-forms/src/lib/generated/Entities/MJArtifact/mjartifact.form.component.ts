import { Component } from '@angular/core';
import { MJArtifactEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Artifacts') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjartifact-form',
    templateUrl: './mjartifact.form.component.html'
})
export class MJArtifactFormComponent extends BaseFormComponent {
    public record!: MJArtifactEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'ownershipContext', sectionName: 'Ownership & Context', isExpanded: true },
            { sectionKey: 'artifactCore', sectionName: 'Artifact Core', isExpanded: true },
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJArtifactVersions', sectionName: 'Artifact Versions', isExpanded: false },
            { sectionKey: 'mJArtifactPermissions', sectionName: 'Artifact Permissions', isExpanded: false },
            { sectionKey: 'mJSignatureRequestDocuments', sectionName: 'Signature Request Documents', isExpanded: false },
            { sectionKey: 'mJRecordArtifacts', sectionName: 'Record Artifacts', isExpanded: false },
            { sectionKey: 'mJNotetakerNotes', sectionName: 'Notetaker Notes', isExpanded: false },
            { sectionKey: 'mJRecordDigestDocuments', sectionName: 'Record Digest Documents', isExpanded: false }
        ]);
    }
}

