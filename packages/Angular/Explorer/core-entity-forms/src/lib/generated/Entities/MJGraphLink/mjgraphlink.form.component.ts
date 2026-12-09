import { Component } from '@angular/core';
import { MJGraphLinkEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Graph Links') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjgraphlink-form',
    templateUrl: './mjgraphlink.form.component.html'
})
export class MJGraphLinkFormComponent extends BaseFormComponent {
    public record!: MJGraphLinkEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

