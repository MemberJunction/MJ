import { Component } from '@angular/core';
import { MJUserWorkSurfacePreferenceEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: User Work Surface Preferences') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjuserworksurfacepreference-form',
    templateUrl: './mjuserworksurfacepreference.form.component.html'
})
export class MJUserWorkSurfacePreferenceFormComponent extends BaseFormComponent {
    public record!: MJUserWorkSurfacePreferenceEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

