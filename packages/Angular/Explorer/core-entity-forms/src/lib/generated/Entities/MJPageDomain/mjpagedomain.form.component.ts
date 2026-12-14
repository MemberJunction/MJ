import { Component } from '@angular/core';
import { MJPageDomainEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Page Domains') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjpagedomain-form',
    templateUrl: './mjpagedomain.form.component.html'
})
export class MJPageDomainFormComponent extends BaseFormComponent {
    public record!: MJPageDomainEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJPages', sectionName: 'Pages', isExpanded: false }
        ]);
    }
}

