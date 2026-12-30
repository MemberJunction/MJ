import { Component } from '@angular/core';
import { MJInboxEntityLinkEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Inbox Entity Links') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjinboxentitylink-form',
    templateUrl: './mjinboxentitylink.form.component.html'
})
export class MJInboxEntityLinkFormComponent extends BaseFormComponent {
    public record!: MJInboxEntityLinkEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

