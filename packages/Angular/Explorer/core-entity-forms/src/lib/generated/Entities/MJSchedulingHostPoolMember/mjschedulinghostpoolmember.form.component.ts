import { Component } from '@angular/core';
import { MJSchedulingHostPoolMemberEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Scheduling Host Pool Members') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjschedulinghostpoolmember-form',
    templateUrl: './mjschedulinghostpoolmember.form.component.html'
})
export class MJSchedulingHostPoolMemberFormComponent extends BaseFormComponent {
    public record!: MJSchedulingHostPoolMemberEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

