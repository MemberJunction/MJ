import { Component } from '@angular/core';
import { MJArtifactRenditionEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Artifact Renditions') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjartifactrendition-form',
    templateUrl: './mjartifactrendition.form.component.html'
})
export class MJArtifactRenditionFormComponent extends BaseFormComponent {
    public record!: MJArtifactRenditionEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

