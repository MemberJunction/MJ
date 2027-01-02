import { afterEach, describe, expect, it, vi } from 'vitest';
import { Component } from '@angular/core';
import { of, Subject } from 'rxjs';
import { MJGlobal, ClassRegistration } from '@memberjunction/global';
import { ResourceData, UserInfoEngine } from '@memberjunction/core-entities';
import { BaseResourceComponent, NavigationService } from '@memberjunction/ng-shared';
import { MJButtonDirective, MJLeftNavComponent, MJLeftNavContentComponent } from '@memberjunction/ng-ui-components';
import { MJSurfaceComponent } from '@memberjunction/ui-primitives-core/angular';
import {
    CreateFakeProvider,
    query,
    queryAll,
    renderComponentFixture,
} from '@memberjunction/ng-test-utils';
import { AIOperateContainerComponent } from './ai-operate-container.component';
import { AIGovernanceContainerComponent } from './ai-governance-container.component';
import { AIInfraContainerComponent } from './ai-infra-container.component';
import { AIBuildContainerComponent } from './ai-build-container.component';
import { AIObserveContainerComponent } from './ai-observe-container.component';

@Component({
    standalone: false,
    selector: 'mj-test-child-resource',
    template: `<div class="stub-child-resource" [attr.data-section]="AppliedSection">{{ Title }}</div>`,
})
class StubChildResourceComponent extends BaseResourceComponent {
    public Title = 'Stub Child';
    public AppliedSection = '';
    public ApplyCalls: Record<string, unknown>[] = [];

    public ApplyNavigationConfig(config: Record<string, unknown>): void {
        this.ApplyCalls.push(config);
        if (typeof config['initialSection'] === 'string') {
            this.AppliedSection = config['initialSection'];
        }
    }

    async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return this.Title;
    }

    async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-cube';
    }
}

interface NavStubBundle {
    service: NavigationService;
    updateQueryParams: ReturnType<typeof vi.fn>;
    setAgentContext: ReturnType<typeof vi.fn>;
    setAgentClientTools: ReturnType<typeof vi.fn>;
}

function createNavStub(initialParams: Record<string, string> = {}): NavStubBundle {
    const updateQueryParams = vi.fn(() => true);
    const setAgentContext = vi.fn();
    const setAgentClientTools = vi.fn();
    const service: Partial<NavigationService> = {
        QueryParamChanged$: new Subject<never>(),
        ResourceReattached$: new Subject() as NavigationService['ResourceReattached$'],
        ObserveTabQueryParams: () => of(initialParams),
        UpdateTabQueryParams: updateQueryParams,
        SetAgentContext: setAgentContext,
        SetAgentClientTools: setAgentClientTools,
        OpenEntityRecord: vi.fn(() => 'tab-rec'),
        OpenNavItemByName: vi.fn(async () => 'tab-nav'),
    };
    return {
        service: service as NavigationService,
        updateQueryParams,
        setAgentContext,
        setAgentClientTools,
    };
}

describe('AI App v2 5-Group Workspace Containers (DOM)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    function stubClassFactory() {
        const reg = Object.assign(Object.create(ClassRegistration.prototype) as ClassRegistration, {
            SubClass: StubChildResourceComponent,
        });
        return vi.spyOn(MJGlobal.Instance.ClassFactory, 'GetRegistrationAsync').mockResolvedValue(reg);
    }

    function stubUserInfoEngine() {
        vi.spyOn(UserInfoEngine, 'GetProviderInstance').mockReturnValue(UserInfoEngine.Instance);
        vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
        return vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockReturnValue(undefined);
    }

    it('renders AIOperateContainerComponent with all 3 Operate sections, calls NotifyLoadComplete, and resolves aliases', async () => {
        stubClassFactory();
        stubUserInfoEngine();
        const nav = createNavStub({ section: 'requests' });
        const notifySpy = vi.fn();

        const fixture = renderComponentFixture(AIOperateContainerComponent, {
            imports: [MJLeftNavComponent, MJLeftNavContentComponent, MJSurfaceComponent, MJButtonDirective],
            declarations: [AIOperateContainerComponent, StubChildResourceComponent],
            providers: [{ provide: NavigationService, useValue: nav.service }],
            inputs: {
                Provider: CreateFakeProvider(),
                ParentTabId: 'tab-operate',
            },
            setup: (instance) => {
                instance.LoadCompleteEvent = notifySpy;
            },
        });
        await fixture.componentInstance.ngOnInit();
        fixture.detectChanges();

        expect(fixture.componentInstance.Sections.map((s) => s.Id)).toEqual([
            'overview',
            'agent-requests',
            'executions',
        ]);
        // Alias 'requests' resolves to canonical 'agent-requests'
        await fixture.componentInstance.NavigateToSection('requests');
        fixture.detectChanges();
        expect(fixture.componentInstance.ActiveSection).toBe('agent-requests');
        expect(fixture.componentInstance.LoadComplete).toBe(true);
        expect(notifySpy).toHaveBeenCalledTimes(1);
        expect(query(fixture, 'mj-left-nav')).not.toBeNull();
        expect(query(fixture, '.stub-child-resource')).not.toBeNull();
    });

    it('renders AIGovernanceContainerComponent with all 6 Govern sections, persists rail via UserInfoEngine, and registers SwitchAIWorkspaceSection tool', async () => {
        stubClassFactory();
        const setSettingSpy = stubUserInfoEngine();
        const nav = createNavStub();

        const fixture = renderComponentFixture(AIGovernanceContainerComponent, {
            imports: [MJLeftNavComponent, MJLeftNavContentComponent, MJSurfaceComponent, MJButtonDirective],
            declarations: [AIGovernanceContainerComponent, StubChildResourceComponent],
            providers: [{ provide: NavigationService, useValue: nav.service }],
            inputs: { Provider: CreateFakeProvider(), ParentTabId: 'tab-ai' },
        });

        await fixture.componentInstance.ngOnInit();
        fixture.componentInstance.ngAfterViewInit();
        fixture.detectChanges();

        expect(fixture.componentInstance.Sections.map((s) => s.Id)).toEqual([
            'agreements',
            'requirements',
            'credentials',
            'simulator',
            'redaction',
            'audit',
        ]);
        expect(fixture.componentInstance.ActiveSection).toBe('agreements');
        expect(nav.setAgentContext).toHaveBeenCalled();
        expect(nav.setAgentClientTools).toHaveBeenCalled();

        // Persist rail collapse and width through UserInfoEngine (never localStorage)
        fixture.componentInstance.OnRailCollapsedChange(true);
        fixture.componentInstance.OnRailWidthChangeEnd(280);
        expect(setSettingSpy).toHaveBeenCalledTimes(2);

        // Execute registered agent client tool to switch to simulator
        const registeredTools = nav.setAgentClientTools.mock.calls.at(-1)?.[1] as Array<{
            Name: string;
            Handler: (args: Record<string, unknown>) => Promise<{ Success: boolean }>;
        }>;
        const switchTool = registeredTools.find((t) => t.Name === 'SwitchAIWorkspaceSection');
        expect(switchTool).toBeDefined();
        const res = await switchTool!.Handler({ section: 'simulator' });
        expect(res.Success).toBe(true);
        expect(fixture.componentInstance.ActiveSection).toBe('simulator');
    });

    it('renders AIInfraContainerComponent with exact approved infrastructure subsections and aliases', async () => {
        stubClassFactory();
        stubUserInfoEngine();
        const navInfra = createNavStub();

        const infraFixture = renderComponentFixture(AIInfraContainerComponent, {
            imports: [MJLeftNavComponent, MJLeftNavContentComponent, MJSurfaceComponent, MJButtonDirective],
            declarations: [AIInfraContainerComponent, StubChildResourceComponent],
            providers: [{ provide: NavigationService, useValue: navInfra.service }],
            inputs: { Provider: CreateFakeProvider(), ParentTabId: 'tab-ai' },
        });
        await infraFixture.componentInstance.ngOnInit();
        expect(infraFixture.componentInstance.Sections.map((s) => s.Id)).toEqual([
            'models',
            'configurations',
            'realtime',
            'credentials',
        ]);
        expect(infraFixture.componentInstance.FindSection('configuration')?.Id).toBe('configurations');
    });

    it('renders AIBuildContainerComponent with Agents, Prompts, and MCP as dedicated peer subsections', async () => {
        stubClassFactory();
        stubUserInfoEngine();
        const navBuild = createNavStub();

        const buildFixture = renderComponentFixture(AIBuildContainerComponent, {
            imports: [MJLeftNavComponent, MJLeftNavContentComponent, MJSurfaceComponent, MJButtonDirective],
            declarations: [AIBuildContainerComponent, StubChildResourceComponent],
            providers: [{ provide: NavigationService, useValue: navBuild.service }],
            inputs: { Provider: CreateFakeProvider(), ParentTabId: 'tab-ai' },
        });
        await buildFixture.componentInstance.ngOnInit();
        expect(buildFixture.componentInstance.Sections.map((s) => s.Id)).toEqual([
            'agents',
            'prompts',
            'mcp',
        ]);
    });

    it('renders AIObserveContainerComponent with single unified rail and reuses one cached AIAnalyticsResource instance', async () => {
        const regSpy = stubClassFactory();
        stubUserInfoEngine();
        const nav = createNavStub();

        const fixture = renderComponentFixture(AIObserveContainerComponent, {
            imports: [MJLeftNavComponent, MJLeftNavContentComponent, MJSurfaceComponent, MJButtonDirective],
            declarations: [AIObserveContainerComponent, StubChildResourceComponent],
            providers: [{ provide: NavigationService, useValue: nav.service }],
            inputs: { Provider: CreateFakeProvider(), ParentTabId: 'tab-ai' },
        });

        await fixture.componentInstance.ngOnInit();
        fixture.detectChanges();

        expect(fixture.componentInstance.ActiveSection).toBe('executive-summary');
        expect(fixture.componentInstance.Sections.some((s) => s.Id === 'feedback')).toBe(true);
        expect(fixture.componentInstance.Sections.length).toBe(12);
        expect(regSpy).toHaveBeenCalledTimes(1);

        // Switching to another analytics section reuses the shared cached component rather than instantiating a second one
        await fixture.componentInstance.NavigateToSection('cost-budget');
        fixture.detectChanges();
        expect(fixture.componentInstance.ActiveSection).toBe('cost-budget');
        expect(regSpy).toHaveBeenCalledTimes(1);
        expect(queryAll(fixture, '.stub-child-resource').length).toBe(1);

        // Switching to feedback mounts ConversationFeedbackResource separately
        await fixture.componentInstance.NavigateToSection('feedback');
        fixture.detectChanges();
        expect(fixture.componentInstance.ActiveSection).toBe('feedback');
        expect(regSpy).toHaveBeenCalledTimes(2);
    });

    it('rewrites unknown ?section= query params to the fallback default section so URL and UI stay aligned', async () => {
        stubClassFactory();
        stubUserInfoEngine();
        const nav = createNavStub({ section: 'non-existent-section' });

        const fixture = renderComponentFixture(AIGovernanceContainerComponent, {
            imports: [MJLeftNavComponent, MJLeftNavContentComponent, MJSurfaceComponent, MJButtonDirective],
            declarations: [AIGovernanceContainerComponent, StubChildResourceComponent],
            providers: [{ provide: NavigationService, useValue: nav.service }],
            inputs: { Provider: CreateFakeProvider(), ParentTabId: 'tab-gov' },
        });
        await fixture.componentInstance.ngOnInit();
        fixture.detectChanges();

        expect(fixture.componentInstance.ActiveSection).toBe('agreements');
        expect(nav.updateQueryParams).toHaveBeenCalledWith('tab-gov', { section: 'agreements' }, expect.any(Object));
    });
});
