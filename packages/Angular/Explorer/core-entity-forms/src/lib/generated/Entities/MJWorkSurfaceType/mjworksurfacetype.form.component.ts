import { Component } from '@angular/core';
import { MJWorkSurfaceTypeEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Work Surface Types') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjworksurfacetype-form',
    templateUrl: './mjworksurfacetype.form.component.html'
})
export class MJWorkSurfaceTypeFormComponent extends BaseFormComponent {
    public record!: MJWorkSurfaceTypeEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJUserWorkSurfacePreferences', sectionName: 'User Work Surface Preferences', isExpanded: false },
            { sectionKey: 'mJWorkActivities', sectionName: 'Work Activities', isExpanded: false }
        ]);
    }
}

