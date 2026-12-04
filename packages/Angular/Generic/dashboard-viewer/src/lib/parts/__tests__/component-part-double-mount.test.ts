import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ChangeDetectorRef, ComponentRef, ViewContainerRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MJGlobal } from '@memberjunction/global';
import type { IMetadataProvider } from '@memberjunction/core';
import type { MJDashboardPartTypeEntity } from '@memberjunction/core-entities';
import type { WidgetHostProps } from '@memberjunction/interactive-component-types';
import type { DashboardPanel } from '../../models/dashboard-types';
import type { BaseDashboardPart } from '../base-dashboard-part';
import { ComponentPartComponent } from '../component-part.component';

class StubCompiledWidget {
    public Panel: DashboardPanel | null = null;
    public PartType: MJDashboardPartTypeEntity | null = null;
    public IsEditing = false;
    public Provider: IMetadataProvider | null = null;
    public PropertyContext: BaseDashboardPart['PropertyContext'] = null;
    public WiredEvents: BaseDashboardPart['WiredEvents'] = null;
    public WidgetHostProps: WidgetHostProps | null = null;
    public UserStateScope: string | null = null;
}

describe('ComponentPartComponent concurrent mount guard & mobile Card Grid CSS', () => {
    it('mounts only one compiled widget instance when loadContent() runs concurrently', async () => {
        const cdr: ChangeDetectorRef = {
            markForCheck: vi.fn(),
            detach: vi.fn(),
            detectChanges: vi.fn(),
            checkNoChanges: vi.fn(),
            reattach: vi.fn(),
        };
        TestBed.configureTestingModule({});
        const part = TestBed.runInInjectionContext(() => new ComponentPartComponent(cdr));
        part.Panel = {
            id: 'placement-concurrent-1',
            title: 'Quick Access',
            partTypeId: '',
            config: {
                type: 'Component',
                compiledWidgetClassName: 'StubConcurrentWidget',
            },
        };

        let createdCount = 0;
        let clearedCount = 0;
        let destroyedCount = 0;
        const fakeHost: Pick<ViewContainerRef, 'clear' | 'createComponent'> = {
            clear: vi.fn(() => {
                clearedCount++;
            }),
            createComponent: vi.fn(() => {
                createdCount++;
                const instance = new StubCompiledWidget();
                const stubRef: Pick<ComponentRef<StubCompiledWidget>, 'instance' | 'destroy' | 'changeDetectorRef'> = {
                    instance,
                    destroy: vi.fn(() => {
                        destroyedCount++;
                    }),
                    changeDetectorRef: cdr,
                };
                return stubRef as ComponentRef<StubCompiledWidget>;
            }) as ViewContainerRef['createComponent'],
        };
        part.CompiledWidgetHost = fakeHost as ViewContainerRef;

        const getRegSpy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'GetRegistration').mockReturnValue({
            SubClass: StubCompiledWidget,
            Metadata: {},
        } as ReturnType<typeof MJGlobal.Instance.ClassFactory.GetRegistration>);

        try {
            // Simulate Panel setter + ngAfterViewInit firing concurrently before first await settles
            await Promise.all([part.loadContent(), part.loadContent()]);
            expect(createdCount).toBe(1);
            expect(clearedCount).toBeGreaterThanOrEqual(2);
            expect(destroyedCount).toBe(0);
        } finally {
            getRegSpy.mockRestore();
        }
    });

    it('collapses Card Grid placements to a single column on narrow mobile viewports (<= 768px)', () => {
        const cssPath = resolve(__dirname, '../../dashboard-viewer/dashboard-viewer.component.css');
        const css = readFileSync(cssPath, 'utf8');
        expect(css).toContain('@media (max-width: 768px)');
        expect(css).toContain('grid-template-columns: minmax(0, 1fr)');
        expect(css).toContain('grid-column: 1 / -1');
    });
});
