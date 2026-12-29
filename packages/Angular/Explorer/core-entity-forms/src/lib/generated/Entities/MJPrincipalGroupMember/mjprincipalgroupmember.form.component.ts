import { Component } from '@angular/core';
import { MJPrincipalGroupMemberEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Principal Group Members') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjprincipalgroupmember-form',
    templateUrl: './mjprincipalgroupmember.form.component.html'
})
export class MJPrincipalGroupMemberFormComponent extends BaseFormComponent {
    public record!: MJPrincipalGroupMemberEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

