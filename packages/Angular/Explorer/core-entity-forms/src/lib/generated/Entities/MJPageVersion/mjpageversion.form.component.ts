import { Component } from '@angular/core';
import { MJPageVersionEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Page Versions') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjpageversion-form',
    templateUrl: './mjpageversion.form.component.html'
})
export class MJPageVersionFormComponent extends BaseFormComponent {
    public record!: MJPageVersionEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJPages', sectionName: 'Pages', isExpanded: false }
        ]);
    }
}

