import { describe, expect, it, beforeEach } from 'vitest';
import { TestBed, ComponentFixture } from '@angular/core/testing';
import type { MJRowLevelSecurityFilterEntity } from '@memberjunction/core-entities';
import { RLSEnforcementBadgePanel } from './rls-enforcement-badge-panel.component';

function renderPanel(record: Partial<MJRowLevelSecurityFilterEntity> | null): ComponentFixture<RLSEnforcementBadgePanel> {
    TestBed.configureTestingModule({
        declarations: [RLSEnforcementBadgePanel],
    });
    const fixture = TestBed.createComponent(RLSEnforcementBadgePanel);
    fixture.componentInstance.Record = record as MJRowLevelSecurityFilterEntity;
    fixture.detectChanges();
    return fixture;
}

describe('RLSEnforcementBadgePanel (DOM)', () => {
    beforeEach(() => {
        TestBed.resetTestingModule();
    });

    it('renders green Native badge with cross-platform hover tooltips and no warning banner', () => {
        const fixture = renderPanel({
            EnforcementLayer: 'Native',
            EnforcementAnalysis: JSON.stringify({
                ClassifierVersion: '1.0.0',
                Platforms: {
                    sqlserver: { Layer: 'Native', Reasons: [] },
                    postgresql: { Layer: 'Native', Reasons: [] },
                },
            }),
        });

        const badge = fixture.nativeElement.querySelector('[data-testid="rls-enforcement-badge"]') as HTMLElement;
        expect(badge).not.toBeNull();
        expect(badge.textContent).toContain('Native DB RLS');
        expect(badge.className).toContain('rls-badge--native');
        expect(fixture.nativeElement.querySelector('[data-testid="rls-application-warning"]')).toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="rls-view-note"]')).toBeNull();
    });

    it('renders View badge, surfaces deterministic reasons in hover title, and shows plain write-scope note', () => {
        const fixture = renderPanel({
            EnforcementLayer: 'View',
            EnforcementAnalysis: JSON.stringify({
                ClassifierVersion: '1.1.0',
                Platforms: {
                    sqlserver: { Layer: 'View', Reasons: ['Column RootParentID is a view-only field'] },
                    postgresql: { Layer: 'View', Reasons: ['Column RootParentID is a view-only field'] },
                },
            }),
        });

        const badge = fixture.nativeElement.querySelector('[data-testid="rls-enforcement-badge"]') as HTMLElement;
        expect(badge.textContent).toContain('Filtered View Wrapper');
        expect(badge.getAttribute('title')).toContain('RootParentID');
        expect(fixture.nativeElement.querySelector('[data-testid="rls-application-warning"]')).toBeNull();
        const viewNote = fixture.nativeElement.querySelector('[data-testid="rls-view-note"]') as HTMLElement;
        expect(viewNote).not.toBeNull();
        expect(viewNote.textContent).toContain('application-layer enforced');
    });

    it('renders Application-Only warning badge and role="alert" banner for Application layer', () => {
        const fixture = renderPanel({
            EnforcementLayer: 'Application',
            EnforcementAnalysis: JSON.stringify({
                ClassifierVersion: '1.0.0',
                Platforms: {
                    sqlserver: { Layer: 'Native', Reasons: [] },
                    postgresql: { Layer: 'Application', Reasons: ['Filter SQL could not be parsed cleanly for postgresql'] },
                },
            }),
        });

        const badge = fixture.nativeElement.querySelector('[data-testid="rls-enforcement-badge"]') as HTMLElement;
        expect(badge.textContent).toContain('Application-Only (Warning)');
        expect(badge.className).toContain('rls-badge--application');

        const alert = fixture.nativeElement.querySelector('[data-testid="rls-application-warning"]') as HTMLElement;
        expect(alert).not.toBeNull();
        expect(alert.getAttribute('role')).toBe('alert');
    });
});
