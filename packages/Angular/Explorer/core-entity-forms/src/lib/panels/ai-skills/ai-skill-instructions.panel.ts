import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, inject } from '@angular/core';
import { MJAISkillEntity } from '@memberjunction/core-entities';
import { RegisterClassEx } from '@memberjunction/global';
import { BaseFormPanel } from '@memberjunction/ng-base-forms';
import {
    AI_SKILL_SECTION_KEYS,
    ComputeInstructionMetrics,
    FormatActivationModeLabel,
    FormatActivationScopeLabel,
    FormatSearchScopeAccessLabel,
    type SkillInstructionMetrics,
} from './ai-skill-form-helpers';

const COPY_CONFIRMATION_MS = 1800; // Brief confirmation window after copying instructions to clipboard

/**
 * Instructions & Triggers studio panel for `MJ: AI Skills` (`before-fields`, `sortKey: 200`, `inclusion: 'Primary'`).
 *
 * Surfaces:
 * - Activation & Trigger posture bar (`ActivationMode`, `ActivationScope`, `SearchScopeAccess`, `Category`, `IsCanonical`)
 *   with inline controls in `EditMode` bound directly to `Record`
 * - Formatted Markdown preview / Raw source toggle in Read Mode, plus one-click Copy
 * - Full code editor (`<mj-form-field FieldName="Instructions" Type="code">`) in `EditMode` with live word/line/token metrics
 */
@RegisterClassEx(BaseFormPanel, {
    key: 'ai-skills:instructions',
    skipNullKeyWarning: true,
    metadata: {
        entity: 'MJ: AI Skills',
        slot: 'before-fields',
        sortKey: 200,
        contributionKey: AI_SKILL_SECTION_KEYS.Instructions,
        sectionKey: AI_SKILL_SECTION_KEYS.Instructions,
        inclusion: 'Primary',
        count: false,
        detailEligible: false,
    },
})
@Component({
    standalone: false,
    selector: 'mj-ai-skill-instructions-panel',
    templateUrl: './ai-skill-instructions.panel.html',
    styleUrls: ['./ai-skill-instructions.panel.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AISkillInstructionsPanel extends BaseFormPanel<MJAISkillEntity> implements OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);

    public readonly SectionKey = AI_SKILL_SECTION_KEYS.Instructions;
    public readonly ActivationModeOptions: ReadonlyArray<MJAISkillEntity['ActivationMode']> = ['Auto', 'RequestedOnly'];
    public readonly ActivationScopeOptions: ReadonlyArray<MJAISkillEntity['ActivationScope']> = ['Run', 'Conversation'];
    public readonly SearchScopeAccessOptions: ReadonlyArray<NonNullable<MJAISkillEntity['SearchScopeAccess']>> = ['None', 'Assigned', 'All'];

    public ReadViewMode: 'rendered' | 'raw' = 'rendered';
    public CopiedInstructions = false;

    private copyTimer: ReturnType<typeof setTimeout> | null = null;

    public ngOnDestroy(): void {
        if (this.copyTimer) {
            clearTimeout(this.copyTimer);
            this.copyTimer = null;
        }
    }

    public get Metrics(): SkillInstructionMetrics {
        return ComputeInstructionMetrics(this.Record?.Instructions);
    }

    public get ActivationModeLabel(): string {
        return FormatActivationModeLabel(this.Record?.ActivationMode);
    }

    public get ActivationScopeLabel(): string {
        return FormatActivationScopeLabel(this.Record?.ActivationScope);
    }

    public get SearchScopeAccessLabel(): string {
        return FormatSearchScopeAccessLabel(this.Record?.SearchScopeAccess);
    }

    public SetReadViewMode(mode: 'rendered' | 'raw'): void {
        this.ReadViewMode = mode;
        this.cdr.markForCheck();
    }

    public async CopyInstructions(): Promise<void> {
        const text = this.Record?.Instructions ?? '';
        if (!text) return;
        try {
            await navigator.clipboard?.writeText(text);
            this.CopiedInstructions = true;
            this.cdr.markForCheck();
            if (this.copyTimer) clearTimeout(this.copyTimer);
            this.copyTimer = setTimeout(() => {
                this.CopiedInstructions = false;
                this.copyTimer = null;
                this.cdr.markForCheck();
            }, COPY_CONFIRMATION_MS);
        } catch {
            // Clipboard access may be blocked in restricted browser contexts
        }
    }
}
