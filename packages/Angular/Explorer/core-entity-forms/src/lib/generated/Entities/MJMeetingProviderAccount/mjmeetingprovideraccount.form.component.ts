import { Component } from '@angular/core';
import { MJMeetingProviderAccountEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Meeting Provider Accounts') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjmeetingprovideraccount-form',
    templateUrl: './mjmeetingprovideraccount.form.component.html'
})
export class MJMeetingProviderAccountFormComponent extends BaseFormComponent {
    public record!: MJMeetingProviderAccountEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

