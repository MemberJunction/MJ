import { Component } from '@angular/core';
import { MJNotetakerTypeEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Notetaker Types') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjnotetakertype-form',
    templateUrl: './mjnotetakertype.form.component.html'
})
export class MJNotetakerTypeFormComponent extends BaseFormComponent {
    public record!: MJNotetakerTypeEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'typeInformation', sectionName: 'Type Information', isExpanded: true },
            { sectionKey: 'configurationIntegrations', sectionName: 'Configuration & Integrations', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJNotetakerTemplates', sectionName: 'Notetaker Templates', isExpanded: false },
            { sectionKey: 'mJNotetakerSessions', sectionName: 'Notetaker Sessions', isExpanded: false }
        ]);
    }
}

