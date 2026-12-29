import { Component } from '@angular/core';
import { MJNotetakerTemplateEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Notetaker Templates') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjnotetakertemplate-form',
    templateUrl: './mjnotetakertemplate.form.component.html'
})
export class MJNotetakerTemplateFormComponent extends BaseFormComponent {
    public record!: MJNotetakerTemplateEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'templateDetails', sectionName: 'Template Details', isExpanded: true },
            { sectionKey: 'templateConfiguration', sectionName: 'Template Configuration', isExpanded: true },
            { sectionKey: 'ownershipAndAccess', sectionName: 'Ownership and Access', isExpanded: true },
            { sectionKey: 'templateStructureAndAI', sectionName: 'Template Structure and AI', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJNotetakerNotes', sectionName: 'Notetaker Notes', isExpanded: false },
            { sectionKey: 'mJNotetakerSessions', sectionName: 'Notetaker Sessions', isExpanded: false }
        ]);
    }
}

