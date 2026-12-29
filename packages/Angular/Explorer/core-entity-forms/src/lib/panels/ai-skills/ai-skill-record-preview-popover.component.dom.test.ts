import { describe, it, expect, beforeEach } from 'vitest';
import { CompositeKey, type IMetadataProvider } from '@memberjunction/core';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import {
    DETAILS_SECTION_KEY,
    MjRecordPreviewPopoverComponent,
    ResolveRecordPreviewPopoverType,
    type FormChromeContext,
    type FormChromeSpec,
} from '@memberjunction/ng-base-forms';
import { AISkillRecordPreviewPopoverComponent } from './ai-skill-record-preview-popover.component';
import { AISkillFormPolicy } from '../../custom/AISkills/ai-skill-form.component';

describe('AISkillRecordPreviewPopoverComponent & AISkillFormPolicy', () => {
    beforeEach(() => {
        MjRecordPreviewPopoverComponent.ClearCache();
    });

    it('registers AISkillRecordPreviewPopoverComponent for MJ: AI Skills in ClassFactory', () => {
        const resolved = ResolveRecordPreviewPopoverType('MJ: AI Skills', '__mj');
        expect(resolved).toBe(AISkillRecordPreviewPopoverComponent);
    });

    it('renders rich skill hovercard fields and leftmost primary Open Skill action', async () => {
        const mockProvider = {
            EntityByName: () => ({
                Name: 'MJ: AI Skills',
                DisplayNameOrName: 'AI Skills',
                Icon: 'fa-solid fa-wand-magic-sparkles',
                PrimaryKeys: [{ Name: 'ID' }],
                FirstPrimaryKey: { Name: 'ID' },
                Fields: [],
            }),
            RunViews: async () => [
                {
                    Success: true,
                    Results: [
                        {
                            ID: '11111111-1111-1111-1111-111111111111',
                            Name: 'Inbox Management',
                            Description: 'Triages inbox threads, drafts replies, and applies categorization rules.',
                            Status: 'Active',
                            Category: 'Productivity',
                            ActivationMode: 'Auto',
                            ActivationScope: 'Run',
                            SearchScopeAccess: 'None',
                            IconClass: 'fa-solid fa-inbox',
                            IsCanonical: true,
                        },
                    ],
                },
                { Success: true, Results: [], TotalRowCount: 4 },
                { Success: true, Results: [], TotalRowCount: 2 },
                { Success: true, Results: [], TotalRowCount: 1 },
            ],
        };

        const fixture = renderComponentFixture(AISkillRecordPreviewPopoverComponent, {
            declarations: [AISkillRecordPreviewPopoverComponent],
            inputs: {
                Provider: mockProvider as unknown as IMetadataProvider,
                EntityName: 'MJ: AI Skills',
                RecordID: '11111111-1111-1111-1111-111111111111',
                PrimaryKey: CompositeKey.FromID('11111111-1111-1111-1111-111111111111'),
                DisplayName: 'Inbox Management',
                AnchorRect: { top: 100, bottom: 120, left: 100, right: 220, width: 120, height: 20 },
                Visible: true,
            },
        });

        await new Promise((r) => setTimeout(r, 20));
        fixture.detectChanges();

        const hostText = fixture.nativeElement.textContent || '';
        expect(hostText).toContain('Inbox Management');
        expect(hostText).toContain('Auto Skill');
        expect(hostText).toContain('Canonical');
        expect(hostText).toContain('4 actions');
        expect(hostText).toContain('2 agents');
        expect(hostText).toContain('Open Skill');

        const openBtn = fixture.nativeElement.querySelector('[data-testid="skill-hovercard-open"]') as HTMLButtonElement | null;
        expect(openBtn).not.toBeNull();
        expect(openBtn?.classList.contains('mj-record-preview-btn--primary')).toBe(true);
    });

    it('configures AISkillFormPolicy with left-nav layout and Provenance & Settings details title', () => {
        const policy = new AISkillFormPolicy();
        const spec: FormChromeSpec = {
            Layout: 'accordion',
            Groups: [
                { Key: DETAILS_SECTION_KEY, Title: 'Details', Icon: 'fa-solid fa-list', SectionKeys: ['configuration'], IsMore: false },
            ],
            RelatedRoles: new Map(),
            MoreSectionKeys: [],
        };
        const decorated = policy.DecorateChrome(spec, {} as FormChromeContext);
        expect(decorated.Layout).toBe('left-nav');
        expect(decorated.Groups[0].Title).toBe('Provenance & Settings');
        expect(decorated.Groups[0].Icon).toBe('fa-solid fa-sliders');
    });
});
