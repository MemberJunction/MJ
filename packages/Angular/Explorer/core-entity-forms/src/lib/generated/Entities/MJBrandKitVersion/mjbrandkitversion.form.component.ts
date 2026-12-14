import { Component } from '@angular/core';
import { MJBrandKitVersionEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Brand Kit Versions') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjbrandkitversion-form',
    templateUrl: './mjbrandkitversion.form.component.html'
})
export class MJBrandKitVersionFormComponent extends BaseFormComponent {
    public record!: MJBrandKitVersionEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJBrandKits', sectionName: 'Brand Kits', isExpanded: false },
            { sectionKey: 'mJPageVersions', sectionName: 'Page Versions', isExpanded: false }
        ]);
    }
}

