import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ChangeDetectorRef, Component } from '@angular/core';
import { RunView } from '@memberjunction/core';
import type { IMetadataProvider } from '@memberjunction/core';
import { MJGlobal, RegisterClass } from '@memberjunction/global';
import { CreateFakeProvider, RenderComponentFixture, StubLoadingComponent } from '@memberjunction/ng-test-utils';
import { ComponentConfigPanelComponent } from './component-config-panel.component';
import { BaseDashboardPart } from '../parts/base-dashboard-part';

@RegisterClass(BaseDashboardPart, 'ConfigPanelTestCompiledWidget')
@Component({
    standalone: true,
    selector: 'mj-config-panel-test-compiled',
    template: '',
})
class ConfigPanelTestCompiledWidget extends BaseDashboardPart {
    constructor(cdr: ChangeDetectorRef) {
        super(cdr);
    }
    public async loadContent(): Promise<void> {
        // Test widget
    }
}

async function settle(): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, 0));
}

describe('ComponentConfigPanelComponent (DOM)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('supports selecting BOTH Compiled Angular Parts (driverClass/compiledWidgetClassName) and Runtime ComponentSpec Parts while preserving props', async () => {
        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [
                {
                    Name: 'HomePinnedShortcutsWidget',
                    Title: 'Pinned Shortcuts',
                    Namespace: 'Home',
                    Version: '1.0.0',
                    ExecutionMode: 'Compiled',
                    DriverClass: 'ConfigPanelTestCompiledWidget',
                    Application: 'Home',
                },
                {
                    Name: 'RevenuePulse',
                    Title: 'Revenue Pulse',
                    Namespace: 'CRM/Widgets',
                    Version: '2.1.0',
                    ExecutionMode: 'Runtime',
                    DriverClass: null,
                    Application: 'CRM',
                },
            ],
            RowCount: 2,
            TotalRowCount: 2,
            ExecutionTime: 1,
            ErrorMessage: '',
            UserViewRunID: '',
        });

        const provider = CreateFakeProvider({ currentUser: { ID: 'user-cfg-1' } }) as unknown as IMetadataProvider;

        const fixture = RenderComponentFixture(ComponentConfigPanelComponent, {
            imports: [CommonModule, FormsModule, StubLoadingComponent],
            declarations: [ComponentConfigPanelComponent],
            autoDetect: true,
            inputs: {
                Provider: provider,
                config: {
                    type: 'Component',
                    compiledWidgetClassName: 'ConfigPanelTestCompiledWidget',
                    props: { maxItems: 8 },
                },
            },
        });

        await settle();
        await fixture.whenStable();

        const panel = fixture.componentInstance;

        // 1. Pre-selected compiled Angular widget from config.compiledWidgetClassName
        expect(panel.IsCompiledSelection).toBe(true);
        expect(panel.CompiledWidgetClassName).toBe('ConfigPanelTestCompiledWidget');
        // Version dropdown hidden for compiled Angular parts
        expect(fixture.nativeElement.querySelector('#componentVersion')).toBeNull();

        // 2. buildConfig() emits compiledWidgetClassName + driverClass and preserves props
        const compiledCfg = panel.buildConfig();
        expect(compiledCfg).toEqual({
            type: 'Component',
            compiledWidgetClassName: 'ConfigPanelTestCompiledWidget',
            driverClass: 'ConfigPanelTestCompiledWidget',
            props: { maxItems: 8 },
        });
        expect(panel.validate().valid).toBe(true);

        // 3. Switching to a Runtime ComponentSpec part shows version dropdown and emits componentName/Namespace/Version
        const runtimeBtn = Array.from(
            fixture.nativeElement.querySelectorAll('.component-picker__item') as NodeListOf<HTMLButtonElement>,
        ).find(btn => btn.textContent?.includes('Revenue Pulse'));
        expect(runtimeBtn).toBeDefined();
        runtimeBtn?.click();
        await settle();
        await fixture.whenStable();

        expect(panel.IsCompiledSelection).toBe(false);
        const versionSelect = fixture.nativeElement.querySelector('#componentVersion') as HTMLSelectElement | null;
        expect(versionSelect).not.toBeNull();
        panel.ComponentVersion = '2.1.0';
        const runtimeCfg = panel.buildConfig();
        expect(runtimeCfg).toEqual({
            type: 'Component',
            componentName: 'RevenuePulse',
            componentNamespace: 'CRM/Widgets',
            componentVersion: '2.1.0',
            props: { maxItems: 8 },
        });
        expect(MJGlobal.Instance.ClassFactory.GetRegistration(BaseDashboardPart, 'ConfigPanelTestCompiledWidget')).toBeDefined();
    });

    it('loads components on init when adding a new part with config === null', async () => {
        const runViewSpy = vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [
                {
                    Name: 'WebStudioPagesWidget',
                    Title: 'Web Studio Pages',
                    Namespace: 'MJ/WebStudio',
                    Version: '1.0.0',
                    ExecutionMode: 'Compiled',
                    DriverClass: 'WebStudioPagesWidget',
                    Application: 'Web Studio',
                },
                {
                    Name: 'WebStudioSplitTestsWidget',
                    Title: 'Split Tests',
                    Namespace: 'MJ/WebStudio',
                    Version: '1.0.0',
                    ExecutionMode: 'Compiled',
                    DriverClass: 'WebStudioSplitTestsWidget',
                    Application: 'Web Studio',
                },
            ],
            RowCount: 2,
            TotalRowCount: 2,
            ExecutionTime: 1,
            ErrorMessage: '',
            UserViewRunID: '',
        });

        const provider = CreateFakeProvider({ currentUser: { ID: 'user-cfg-new' } }) as unknown as IMetadataProvider;

        const fixture = RenderComponentFixture(ComponentConfigPanelComponent, {
            imports: [CommonModule, FormsModule, StubLoadingComponent],
            declarations: [ComponentConfigPanelComponent],
            autoDetect: true,
            inputs: {
                Provider: provider,
                config: null,
            },
        });

        await settle();
        await fixture.whenStable();

        const panel = fixture.componentInstance;
        expect(runViewSpy).toHaveBeenCalledTimes(1);
        expect(panel.Matches.some(item => item.DriverClass === 'WebStudioPagesWidget')).toBe(true);
        expect(panel.Matches.some(item => item.DriverClass === 'WebStudioSplitTestsWidget')).toBe(true);
        expect(fixture.nativeElement.textContent).toContain('Web Studio Pages');
        expect(fixture.nativeElement.textContent).not.toContain('No components match');

        // Selecting a loaded item produces a valid compiled config
        const pagesBtn = Array.from(
            fixture.nativeElement.querySelectorAll('.component-picker__item') as NodeListOf<HTMLButtonElement>,
        ).find(btn => btn.textContent?.includes('Web Studio Pages'));
        expect(pagesBtn).toBeDefined();
        pagesBtn?.click();
        await settle();
        await fixture.whenStable();

        expect(panel.validate().valid).toBe(true);
        expect(panel.buildConfig()).toEqual({
            type: 'Component',
            compiledWidgetClassName: 'WebStudioPagesWidget',
            driverClass: 'WebStudioPagesWidget',
        });
    });
});
