import { Component } from '@angular/core';
import { MJGraphPermissionEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Graph Permissions') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjgraphpermission-form',
    templateUrl: './mjgraphpermission.form.component.html'
})
export class MJGraphPermissionFormComponent extends BaseFormComponent {
    public record!: MJGraphPermissionEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

