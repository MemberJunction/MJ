import { Component } from '@angular/core';
import { MJWorkActivityEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Work Activities') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjworkactivity-form',
    templateUrl: './mjworkactivity.form.component.html'
})
export class MJWorkActivityFormComponent extends BaseFormComponent {
    public record!: MJWorkActivityEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

