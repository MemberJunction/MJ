import { Component } from '@angular/core';
import { MJPageEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Pages') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjpage-form',
    templateUrl: './mjpage.form.component.html'
})
export class MJPageFormComponent extends BaseFormComponent {
    public record!: MJPageEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJPageVersions', sectionName: 'Page Versions', isExpanded: false },
            { sectionKey: 'mJPages', sectionName: 'Pages', isExpanded: false },
            { sectionKey: 'mJPageDomains', sectionName: 'Page Domains', isExpanded: false }
        ]);
    }
}

