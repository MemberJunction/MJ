import { Component } from '@angular/core';
import { MJRedactionModeEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Redaction Modes') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjredactionmode-form',
    templateUrl: './mjredactionmode.form.component.html'
})
export class MJRedactionModeFormComponent extends BaseFormComponent {
    public record!: MJRedactionModeEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJAIConfigurations', sectionName: 'AI Configurations', isExpanded: false },
            { sectionKey: 'mJAIAgents', sectionName: 'AI Agents', isExpanded: false },
            { sectionKey: 'mJAIPrompts', sectionName: 'AI Prompts', isExpanded: false },
            { sectionKey: 'mJContentSources', sectionName: 'Content Sources', isExpanded: false },
            { sectionKey: 'mJContentTypes', sectionName: 'Content Types', isExpanded: false },
            { sectionKey: 'mJRecordProcesses', sectionName: 'Record Processes', isExpanded: false }
        ]);
    }
}

