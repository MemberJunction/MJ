import { Component } from '@angular/core';
import { MJInboxEntityResolverEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Inbox Entity Resolvers') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjinboxentityresolver-form',
    templateUrl: './mjinboxentityresolver.form.component.html'
})
export class MJInboxEntityResolverFormComponent extends BaseFormComponent {
    public record!: MJInboxEntityResolverEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJInboxEntityLinks', sectionName: 'Inbox Entity Links', isExpanded: false }
        ]);
    }
}

