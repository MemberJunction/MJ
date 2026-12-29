import { Component, EventEmitter, Input, Output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ComponentFixture } from '@angular/core/testing';
import { EMPTY } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ResourceData } from '@memberjunction/core-entities';
import { NavigationService } from '@memberjunction/ng-shared';
import {
    MJAlertComponent,
    MJButtonDirective,
    MJPageBodyInteriorComponent,
    MJPageHeaderInteriorComponent,
    MJRefreshButtonComponent,
    MJTabNavComponent,
} from '@memberjunction/ng-ui-components';
import { MJBadgeComponent, MJStatTileComponent, MJSurfaceComponent } from '@memberjunction/ui-primitives-core/angular';
import { HasClass, Query, RenderComponentFixture, StubEmptyStateComponent, StubLoadingComponent, Text } from '@memberjunction/ng-test-utils';
import { APIKeysResourceComponent } from './api-keys-resource.component';

/**
 * DOM coverage for the API Keys overview health banner. The data load is replaced by one that sets
 * the key counts directly, so the banner renders from known statistics; the create dialog and edit
 * panel (always in the template) are inert stubs.
 */

@Component({ standalone: true, selector: 'mj-api-key-create-dialog', template: '' })
class CreateDialogStub {
    @Input() Visible = false;
    @Output() Created = new EventEmitter<void>();
    @Output() Closed = new EventEmitter<void>();
}

@Component({ standalone: true, selector: 'mj-api-key-edit-panel', template: '' })
class EditPanelStub {
    @Input() Visible = false;
    @Input() KeyId: string | null = null;
    @Output() Updated = new EventEmitter<void>();
    @Output() Revoked = new EventEmitter<void>();
    @Output() Closed = new EventEmitter<void>();
}

/** Key statistics a load produces. */
interface KeyCounts {
    TotalKeys: number;
    ActiveKeys: number;
    ExpiredKeys: number;
    ExpiringSoonCount: number;
    NeverUsedKeys: number;
}

const NO_KEYS: KeyCounts = { TotalKeys: 0, ActiveKeys: 0, ExpiredKeys: 0, ExpiringSoonCount: 0, NeverUsedKeys: 0 };

async function render(counts: KeyCounts) {
    vi.spyOn(APIKeysResourceComponent.prototype, 'loadData').mockImplementation(async function (this: APIKeysResourceComponent) {
        Object.assign(this, counts);
        this.IsLoading = false;
    });
    const setAgentContext = vi.fn((_caller: APIKeysResourceComponent, _context: Record<string, unknown>) => undefined);
    const fixture = RenderComponentFixture(APIKeysResourceComponent, {
        imports: [
            CommonModule,
            MJAlertComponent,
            MJBadgeComponent,
            MJButtonDirective,
            MJPageBodyInteriorComponent,
            MJPageHeaderInteriorComponent,
            MJRefreshButtonComponent,
            MJStatTileComponent,
            MJSurfaceComponent,
            MJTabNavComponent,
            StubEmptyStateComponent,
            StubLoadingComponent,
            CreateDialogStub,
            EditPanelStub,
        ],
        declarations: [APIKeysResourceComponent],
        providers: [{
            provide: NavigationService,
            useValue: {
                QueryParamChanged$: EMPTY,
                ResourceReattached$: EMPTY,
                ObserveTabQueryParams: () => EMPTY,
                IsTabShowingResource: vi.fn(() => true),
                UpdateTabQueryParams: vi.fn(),
                SetAgentContext: setAgentContext,
                SetAgentClientTools: vi.fn(),
            },
        }],
    });
    for (let i = 0; i < 3; i++) {
        await new Promise(resolve => setTimeout(resolve, 0));
    }
    fixture.detectChanges();
    return { fixture, setAgentContext };
}

describe('APIKeysResourceComponent health banner (DOM)', () => {
    let active: ComponentFixture<APIKeysResourceComponent> | null = null;
    afterEach(() => {
        active?.destroy();
        active = null;
    });

    it('shows a neutral no-keys state instead of a perfect score when there are no keys', async () => {
        const { fixture, setAgentContext } = await render(NO_KEYS);
        active = fixture;

        expect(Text(fixture, '.health-score-value')).toBe('—');
        expect(Text(fixture, '.health-label')).toBe('No API keys yet');
        expect(HasClass(fixture, '.health-banner', 'health-empty')).toBe(true);
        expect(Query(fixture, '.health-ok')).toBeNull();
        expect(Query(fixture, '.health-score-ring .circle')).toBeNull();
        expect(fixture.nativeElement.textContent).not.toContain('Excellent Security');
        expect(setAgentContext.mock.calls.at(-1)?.[1]['HealthScore']).toBeNull();
    });

    it('scores the keys once there are some', async () => {
        const { fixture, setAgentContext } = await render({ TotalKeys: 4, ActiveKeys: 3, ExpiredKeys: 1, ExpiringSoonCount: 0, NeverUsedKeys: 0 });
        active = fixture;

        expect(Text(fixture, '.health-score-value')).toBe('90');
        expect(Text(fixture, '.health-label')).toBe('Excellent Security');
        expect(HasClass(fixture, '.health-banner', 'health-empty')).toBe(false);
        expect(Query(fixture, '.health-score-ring .circle')).not.toBeNull();
        expect(setAgentContext.mock.calls.at(-1)?.[1]['HealthScore']).toBe(90);
    });

    it('delegates OnScopeClick to Admin navigateToSection when embedded in Admin so the rail does not get stuck', async () => {
        const { fixture } = await render(NO_KEYS);
        active = fixture;
        const navigateToSection = vi.fn();
        fixture.componentInstance.IsEmbeddedInAdmin = true;
        fixture.componentInstance.Data = new ResourceData({
            Configuration: { embeddedInAdmin: true, initialTab: 'keys', navigateToSection },
        });

        fixture.componentInstance.OnScopeClick({
            category: 'Entities',
            count: 6,
            percentage: 100,
            color: 'var(--mj-brand-primary)',
            iconClass: 'fa-solid fa-table',
        });
        expect(navigateToSection).toHaveBeenCalledWith('api-keys-scopes');
        expect(fixture.componentInstance.MainTab).toBe('keys');
    });
});
