import { Component } from '@angular/core';
import { MJProjectLinkTypeEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Project Link Types') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjprojectlinktype-form',
    templateUrl: './mjprojectlinktype.form.component.html'
})
export class MJProjectLinkTypeFormComponent extends BaseFormComponent {
    public record!: MJProjectLinkTypeEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJProjectRecordLinks', sectionName: 'Project Record Links', isExpanded: false }
        ]);
    }
}

