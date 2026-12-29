import { Component } from '@angular/core';
import { MJMetadataOverrideEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Metadata Overrides') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjmetadataoverride-form',
    templateUrl: './mjmetadataoverride.form.component.html'
})
export class MJMetadataOverrideFormComponent extends BaseFormComponent {
    public record!: MJMetadataOverrideEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJMetadataOverrides', sectionName: 'Metadata Overrides', isExpanded: false }
        ]);
    }
}

