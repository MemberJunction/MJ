import { Component, OnDestroy } from '@angular/core';
import { Subject } from 'rxjs';
import { MJAISkillEntity } from '@memberjunction/core-entities';
import { RegisterClass, RegisterClassEx } from '@memberjunction/global';
import {
    BaseFormComponent,
    BaseFormPolicy,
    DETAILS_SECTION_KEY,
    type FormChromeContext,
    type FormChromeSpec,
} from '@memberjunction/ng-base-forms';
import { MJAISkillFormComponent } from '../../generated/Entities/MJAISkill/mjaiskill.form.component';

/**
 * Modern AI Skill entity form host (`MJ: AI Skills`).
 *
 * Renders directly through the CodeGen-generated template (`mjaiskill.form.component.html`),
 * inheriting the full MJ Forms Architecture: `<mj-record-form-container>`, left-nav rail
 * (`AISkillFormPolicy`), `<mj-form-panel-slot>` contributions, `<mj-form-contributions>`,
 * single-batch row-count prefetching, section search, and live `FormSectionIndicatorCoordinator`
 * dirty/error marks.
 *
 * Domain surfaces mount as modular `BaseFormPanel` contributions under
 * `packages/Angular/Explorer/core-entity-forms/src/lib/panels/ai-skills/` (Overview,
 * Instructions & Triggers, Linked Actions, Agents Using Skill) alongside the existing
 * `AISkillSharingPanel` (`Sharing & Portability`).
 */
@RegisterClass(BaseFormComponent, 'MJ: AI Skills')
@Component({
    standalone: false,
    selector: 'mj-ai-skill-form',
    templateUrl: '../../generated/Entities/MJAISkill/mjaiskill.form.component.html',
})
export class MJAISkillFormComponentExtended extends MJAISkillFormComponent implements OnDestroy {
    public override record!: MJAISkillEntity;

    /** Notifies mounted AI Skill panels when the record saves or reloads. */
    public readonly SkillSaved$ = new Subject<void>();

    /** Full-width default gives the Overview bento, Instructions editor, and capability cards room to breathe. */
    public override getDefaultFormWidthMode(): 'centered' | 'full-width' {
        return 'full-width';
    }

    public override ngOnDestroy(): void {
        this.SkillSaved$.complete();
        super.ngOnDestroy();
    }

    protected override async InternalSaveRecord(): Promise<boolean> {
        const saved = await super.InternalSaveRecord();
        if (saved) {
            this.SkillSaved$.next();
        }
        return saved;
    }
}

/**
 * Form chrome policy for `MJ: AI Skills`.
 * Always presents the structured MJ left-nav rail and titles the field-settings group
 * "Provenance & Settings" to complement Overview, Instructions & Triggers, Linked Actions,
 * and Agents Using Skill.
 */
@RegisterClassEx(BaseFormPolicy, { key: 'MJ: AI Skills', metadata: { entity: 'MJ: AI Skills' } })
export class AISkillFormPolicy extends BaseFormPolicy {
    public override DecorateChrome(spec: FormChromeSpec, _ctx: FormChromeContext): FormChromeSpec {
        const groups = spec.Groups.map((group) => {
            if (group.Key === DETAILS_SECTION_KEY) {
                return {
                    ...group,
                    Title: 'Provenance & Settings',
                    Icon: 'fa-solid fa-sliders',
                };
            }
            return group;
        });
        return {
            ...spec,
            Layout: 'left-nav',
            Groups: groups,
        };
    }
}

/** Tree-shake guard — keeps the extended form and chrome policy registered. */
export function LoadMJAISkillFormComponentExtended(): void {
    /* no-op marker */
}
