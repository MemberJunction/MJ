import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it, expect } from 'vitest';
import { TestBed } from '@angular/core/testing';
import type { BraidedPageContextPayload } from '@memberjunction/browser-extension-core';
import { MJExtensionSidePanelComponent } from './extension-side-panel.component';
import { MJExtensionTrustBarComponent, type SupportPermissionChangeEvent } from './trust-perception-bar.component';
import { MJBraidedContextDrawerComponent } from './braided-context-drawer.component';
import { MJExtensionPlaybookStepperComponent } from './playbook-stepper.component';

describe('@memberjunction/ng-browser-extension DOM Components', () => {
    it('renders HeaderLogoUrl inside .mj-brand-mark and falls back to initials on image error', () => {
        const fixture = TestBed.createComponent(MJExtensionSidePanelComponent);
        const comp = fixture.componentInstance;
        comp.AssistantDisplayName = 'Acme Helper';
        comp.PlatformDisplayName = 'Acme Cloud';
        comp.PortalDisplayName = 'Acme Portal';
        comp.HeaderLogoUrl = 'https://cdn.acme.example.com/mark.svg';
        comp.Tagline = 'Enterprise Copilot';
        fixture.detectChanges();

        const root = fixture.nativeElement as HTMLElement;
        const img = root.querySelector('.mj-brand-mark .mj-brand-mark-img') as HTMLImageElement | null;
        expect(img).not.toBeNull();
        expect(img?.getAttribute('src')).toBe('https://cdn.acme.example.com/mark.svg');

        // Trigger image error -> falls back to uppercase 2-letter initials ("AC")
        img?.dispatchEvent(new Event('error'));
        fixture.detectChanges();
        expect(root.querySelector('.mj-brand-mark .mj-brand-mark-img')).toBeNull();
        expect(root.querySelector('.mj-brand-mark')?.textContent?.trim()).toBe('AC');
    });

    it('renders 5-tier SupportPermissionLadder pills, shows MDM badge, and disables/clamps above org ceiling', () => {
        const emitted: SupportPermissionChangeEvent[] = [];
        const fixture = TestBed.createComponent(MJExtensionTrustBarComponent);
        const comp = fixture.componentInstance;
        comp.CurrentHostname = 'portal.acme.example.com';
        comp.SupportPermissionLevel = 'SeeOnly';
        comp.SupportPermissionCeiling = 'CoBrowseHighlight';
        comp.Exposure = 'state';
        comp.ExposureCeiling = 'state';
        comp.ManagedPolicyActive = true;
        const sub = comp.SupportPermissionChanged.subscribe((ev) => emitted.push(ev));
        fixture.detectChanges();

        const root = fixture.nativeElement as HTMLElement;
        expect(root.querySelector('.mj-mdm-pill')?.textContent?.trim()).toBe('MDM Enforced');

        const permGroup = root.querySelector('[aria-label="Support Permission Ladder"]');
        expect(permGroup).not.toBeNull();
        const permButtons = Array.from(permGroup?.querySelectorAll('button.mj-pill-btn') ?? []) as HTMLButtonElement[];
        expect(permButtons.length).toBe(5);
        expect(permButtons[4].disabled).toBe(true); // Supervised exceeds CoBrowseHighlight ceiling

        const perceptionGroup = root.querySelector('[aria-label="Page Perception Exposure"]');
        const perceptionButtons = Array.from(
            perceptionGroup?.querySelectorAll('button.mj-pill-btn') ?? []
        ) as HTMLButtonElement[];
        expect(perceptionButtons.length).toBe(3);
        expect(perceptionButtons[2]?.disabled).toBe(true); // Pixels/Vision option exceeds 'state' ceiling

        // Selecting a higher tier blocked by org ceiling refuses to emit
        comp.OnSelectSupportPermission('ActSupervised');
        fixture.detectChanges();
        expect(emitted.length).toBe(0);

        // Selecting up to the org ceiling succeeds
        comp.OnSelectSupportPermission('CoBrowseHighlight');
        fixture.detectChanges();
        expect(emitted.length).toBe(1);
        expect(emitted[0].NewLevel).toBe('CoBrowseHighlight');
        sub.unsubscribe();
    });

    it('parameterizes PlatformDisplayName across braided context drawer and playbook stepper without hardcoded MemberJunction strings', () => {
        const drawerFixture = TestBed.createComponent(MJBraidedContextDrawerComponent);
        const drawerComp = drawerFixture.componentInstance;
        drawerComp.PlatformDisplayName = 'Acme Cloud';
        const contextPayload: BraidedPageContextPayload = {
            PageSnapshot: {
                Url: 'https://crm.acme.example.com/accounts/1',
                Title: 'Acme Corp',
                Hostname: 'crm.acme.example.com',
                ViewportWidth: 1280,
                ViewportHeight: 720,
                InteractiveElements: [],
                VisibleTextExcerpt: '',
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            },
            Matches: [],
            UnmatchedCandidates: [
                {
                    RuleName: 'Account Candidate',
                    TargetEntityName: 'Accounts',
                    ProposedFields: [],
                },
            ],
            ResolvedAtIso: new Date().toISOString(),
        };
        drawerComp.BraidedContext = contextPayload;
        drawerFixture.detectChanges();
        const drawerText = drawerFixture.nativeElement.textContent ?? '';
        expect(drawerText).toContain('Create Accounts in Acme Cloud');
        expect(drawerText).not.toContain('MemberJunction');

        const stepperFixture = TestBed.createComponent(MJExtensionPlaybookStepperComponent);
        const stepperComp = stepperFixture.componentInstance;
        stepperComp.PlatformDisplayName = 'Acme Cloud';
        stepperComp.HostLabel = 'acme.example.com';
        stepperFixture.detectChanges();
        expect(stepperFixture.nativeElement.textContent).not.toContain('MemberJunction');
    });

    it('uses --mj-* CSS tokens exclusively across all component stylesheets (zero raw hex/rgb/hsl literals)', () => {
        const componentFiles = [
            'extension-side-panel.component.ts',
            'trust-perception-bar.component.ts',
            'braided-context-drawer.component.ts',
            'playbook-stepper.component.ts',
        ];
        for (const file of componentFiles) {
            const src = fs.readFileSync(path.resolve(__dirname, file), 'utf8');
            const styleMatch = src.match(/styles:\s*\[\s*`([\s\S]*?)`[\s,]*\]/);
            const styleBlock = styleMatch?.[1] ?? '';
            expect(styleBlock.length).toBeGreaterThan(100);
            expect(styleBlock).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
            expect(styleBlock).not.toMatch(/\brgba?\s*\(/i);
            expect(styleBlock).not.toMatch(/\bhsla?\s*\(/i);
            expect(styleBlock).not.toContain('--mj-font-family-base');
            expect(styleBlock).toContain('--mj-font-family');
            expect(styleBlock).not.toContain('--mj-text-inverse');
            expect(styleBlock).toContain('--mj-brand-on-primary');
        }
    });
});
