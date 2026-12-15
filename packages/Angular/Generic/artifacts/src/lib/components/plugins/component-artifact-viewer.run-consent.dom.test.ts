import { describe, it, expect, vi, afterEach } from 'vitest';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MJArtifactVersionEntity } from '@memberjunction/core-entities';
import type { BaseEntity, IMetadataProvider } from '@memberjunction/core';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import { AngularAdapterService } from '@memberjunction/ng-react';
import { renderComponentFixture, query, text, StubLoadingComponent } from '@memberjunction/ng-test-utils';
import { IsArtifactVersionWrittenByUser } from '../../utils/component-run-consent.util';
import { ComponentArtifactViewerComponent } from './component-artifact-viewer.component';

/**
 * The viewer asks before it runs a component spec from a version that a different user wrote.
 */

@Component({ standalone: true, selector: 'mj-react-component', template: '<div class="stub-react-component"></div>' })
class ReactStub {
    @Input() component: unknown;
    @Input() componentProps: unknown;
    @Output() componentEvent = new EventEmitter<unknown>();
    @Output() openEntityRecord = new EventEmitter<unknown>();
    @Output() initialized = new EventEmitter<void>();
}
@Component({ standalone: true, selector: 'mj-interactive-form', template: '<div class="stub-interactive-form"></div>' })
class InteractiveFormStub { @Input() componentSpec: unknown; @Input() record: unknown; }
@Component({ standalone: true, selector: 'mj-component-feedback-panel', template: '' })
class FeedbackStub {
    @Input() ComponentSpec: unknown;
    @Input() ReactContainerElement: unknown;
    @Output() Closed = new EventEmitter<void>();
}

const CURRENT_USER_ID = 'B1A2C3D4-0000-0000-0000-000000000001';
const OTHER_USER_ID = 'B1A2C3D4-0000-0000-0000-000000000002';

type Author = { UserID: string | null; User: string | null };

function makeVersion(content: string, author: Author, id = 'ver-comp-1', versionNumber = 1): MJArtifactVersionEntity {
    const ver = Object.create(MJArtifactVersionEntity.prototype) as MJArtifactVersionEntity;
    Object.defineProperties(ver, {
        ID: { value: id, configurable: true, enumerable: true },
        ArtifactID: { value: '', configurable: true, enumerable: true },
        VersionNumber: { value: versionNumber, configurable: true, enumerable: true },
        Content: { value: content, configurable: true, enumerable: true },
        Configuration: { value: '{}', configurable: true, enumerable: true },
        UserID: { value: author.UserID, configurable: true, enumerable: true },
        User: { value: author.User, configurable: true, enumerable: true },
    });
    return ver;
}

function specFor(name: string): string {
    return JSON.stringify({ name, code: `function ${name}() { return null; }` });
}

function renderFor(author: Author) {
    const provider = { CurrentUser: { ID: CURRENT_USER_ID, Name: 'Viewer', Email: 'viewer@example.com' } } as unknown as IMetadataProvider;
    const fixture = renderComponentFixture(ComponentArtifactViewerComponent, {
        imports: [CommonModule, ReactStub, InteractiveFormStub, FeedbackStub, StubLoadingComponent],
        declarations: [ComponentArtifactViewerComponent],
        providers: [{ provide: AngularAdapterService, useValue: { initialize: vi.fn(async () => undefined), isInitialized: vi.fn(() => false) } }],
        inputs: { Provider: provider, artifactVersion: makeVersion(specFor('SharedWidget'), author) },
    });
    fixture.detectChanges();
    return fixture;
}

/** Redraws after state set outside an event, which zoneless change detection does not see by itself. */
function redraw(f: ReturnType<typeof renderFor>): void {
    f.componentRef.changeDetectorRef.markForCheck();
    f.detectChanges();
}

afterEach(() => vi.restoreAllMocks());

describe('ComponentArtifactViewerComponent (DOM) — a component written by a different user', () => {
    it('runs the component only after the viewer agrees, and names the author', () => {
        const fixture = renderFor({ UserID: OTHER_USER_ID, User: 'Alice Author' });

        expect(query(fixture, '.stub-react-component')).toBeNull();
        expect(text(fixture, '.run-consent')).toContain('Alice Author');

        (query(fixture, '.run-consent button') as HTMLButtonElement).click();
        redraw(fixture);

        expect(query(fixture, '.run-consent')).toBeNull();
        expect(query(fixture, '.stub-react-component')).not.toBeNull();
    });

    it('asks before running when the author is not known', () => {
        const fixture = renderFor({ UserID: null, User: null });

        expect(query(fixture, '.stub-react-component')).toBeNull();
        expect(query(fixture, '.run-consent')).not.toBeNull();
    });

    it('runs the component without asking when the viewer wrote it', () => {
        const fixture = renderFor({ UserID: CURRENT_USER_ID.toLowerCase(), User: 'Viewer' });

        expect(query(fixture, '.run-consent')).toBeNull();
    });

    it('asks again after switching to another version by a different user', () => {
        const fixture = renderFor({ UserID: OTHER_USER_ID, User: 'Alice Author' });
        (query(fixture, '.run-consent button') as HTMLButtonElement).click();
        redraw(fixture);
        expect(fixture.componentInstance.RunApproved).toBe(true);

        fixture.componentRef.setInput('artifactVersion', makeVersion(specFor('SharedWidgetV2'), { UserID: OTHER_USER_ID, User: 'Bob Author' }, 'ver-comp-2', 2));
        redraw(fixture);

        expect(fixture.componentInstance.RunApproved).toBe(false);
        expect(query(fixture, '.stub-react-component')).toBeNull();
        expect(text(fixture, '.run-consent')).toContain('Bob Author');
    });

    it('treats a missing version or user as not written by the viewer', () => {
        expect(IsArtifactVersionWrittenByUser(null, null)).toBe(false);
        expect(IsArtifactVersionWrittenByUser(undefined, undefined)).toBe(false);
    });
});

describe('ComponentArtifactViewerComponent (DOM) — a form spec written by a different user', () => {
    type LifecycleProto = { ngOnInit: () => Promise<void>; ngOnChanges: () => Promise<void> };

    it('shows the run prompt instead of the form until the viewer agrees', () => {
        vi.spyOn(ComponentArtifactViewerComponent.prototype as unknown as LifecycleProto, 'ngOnInit').mockResolvedValue(undefined);
        vi.spyOn(ComponentArtifactViewerComponent.prototype as unknown as LifecycleProto, 'ngOnChanges').mockResolvedValue(undefined);
        const provider = { CurrentUser: { ID: CURRENT_USER_ID, Name: 'Viewer', Email: 'viewer@example.com' } } as unknown as IMetadataProvider;
        const fixture = renderComponentFixture(ComponentArtifactViewerComponent, {
            imports: [CommonModule, ReactStub, InteractiveFormStub, FeedbackStub, StubLoadingComponent],
            declarations: [ComponentArtifactViewerComponent],
            providers: [{ provide: AngularAdapterService, useValue: { initialize: async () => undefined } }],
            inputs: { Provider: provider, artifactVersion: makeVersion('{}', { UserID: OTHER_USER_ID, User: 'Alice Author' }) },
            setup: (viewer) => {
                viewer.isFormArtifact = true;
                viewer.component = { name: 'SharedForm', componentRole: 'form', location: 'registry' } as unknown as ComponentSpec;
                viewer.formRecord = {} as BaseEntity;
            },
        });
        fixture.detectChanges();

        expect(query(fixture, '.stub-interactive-form')).toBeNull();
        expect(query(fixture, '.stub-react-component')).toBeNull();
        expect(text(fixture, '.run-consent')).toContain('Alice Author');
    });
});
