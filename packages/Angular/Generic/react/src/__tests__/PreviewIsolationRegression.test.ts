import { CommonModule } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { ComponentSpec } from '@memberjunction/interactive-component-types';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { ComponentRegistry } from '@memberjunction/react-runtime';
import { describe, expect, it } from 'vitest';
import { MJReactComponent, type SandboxMode } from '../lib/components/mj-react-component.component.js';
import { ResolveComponentExecutionMode } from '../lib/sandbox/component-execution-policy.js';
import { ComponentFrameHost } from '../lib/sandbox/component-frame-host.js';
import { AngularAdapterService } from '../lib/services/angular-adapter.service.js';
import { ReactBridgeService } from '../lib/services/react-bridge.service.js';

const approval = { Approved: true, AllowInRealm: true };

function previewFixture() {
    const registry = new ComponentRegistry();
    TestBed.configureTestingModule({
        imports: [CommonModule],
        declarations: [MJReactComponent, ComponentFrameHost],
        providers: [
            { provide: ReactBridgeService, useValue: {} },
            { provide: AngularAdapterService, useValue: { getRegistry: () => registry, isInitialized: () => false } },
            { provide: MJNotificationService, useValue: {} },
        ],
    });
    return TestBed.createComponent(MJReactComponent);
}

function preview() {
    return previewFixture().componentInstance;
}

function specification() {
    return Object.assign(new ComponentSpec(), { name: 'Preview', version: '1.0.0', code: '() => null' });
}

describe('Preview isolation', () => {
    it('defaults to in-realm until the iframe runtime ships and mounts an opaque frame when opted in', () => {
        const fixture = previewFixture();
        const host = fixture.componentInstance;
        expect(host.SandboxMode).toBe('in-realm');
        host.Component = specification();
        host.SandboxMode = 'iframe-opaque';
        fixture.detectChanges();
        const frame = host.FrameHost?.GetFrameElement();
        expect(frame?.getAttribute('sandbox')).toBe('allow-scripts');
    });

    it.each([
        undefined,
        { Approved: false, AllowInRealm: false },
        { Approved: false, AllowInRealm: true },
        { Approved: true, AllowInRealm: false },
    ])('keeps approval-gated content isolated with host decision %j', decision => {
        const host = preview();
        host.Component = Object.assign(specification(), { generatedByAI: true, ExecutionApproval: approval });
        host.ExecutionApproval = decision;
        host.SandboxMode = 'in-realm';
        expect(ResolveComponentExecutionMode('in-realm', decision)).toBe('iframe-opaque');
        expect(host.SandboxMode).toBe('iframe-opaque');
    });

    it.each(['', 'IN-REALM', 'in-realm ', 'iframe-opaque', undefined])(
        'requires an exact mode request even after approval (%j)', request => {
            const host = preview();
            host.Component = specification();
            host.ExecutionApproval = approval;
            host.SandboxMode = 'in-realm';
            expect(host.SandboxMode).toBe('in-realm');
            // Serialized input can fall outside the compile-time union.
            const mode = request as SandboxMode | undefined;
            host.SandboxMode = mode;
            expect(ResolveComponentExecutionMode(mode, approval)).toBe('iframe-opaque');
            expect(host.SandboxMode).toBe('iframe-opaque');
        });

    it.each([{ name: 'Replacement' }, { version: '1.0.1' }, { code: '() => 1' }])(
        'expires host approval after a specification change %j', change => {
            const host = preview();
            host.ExecutionApproval = undefined;
            host.SandboxMode = 'in-realm';
            host.Component = specification();
            expect(host.SandboxMode).toBe('iframe-opaque');
            host.ExecutionApproval = approval;
            expect(ResolveComponentExecutionMode('in-realm', approval)).toBe('in-realm');
            expect(host.SandboxMode).toBe('in-realm');
            host.Component = Object.assign(specification(), change);
            expect(host.SandboxMode).toBe('iframe-opaque');
            host.Component = specification();
            expect(host.SandboxMode).toBe('iframe-opaque');
            host.ExecutionApproval = approval;
            expect(host.SandboxMode).toBe('in-realm');
            host.ExecutionApproval = undefined;
            expect(host.SandboxMode).toBe('iframe-opaque');
        });

    it('checks the reviewed snapshot when the host resubmits the same object', () => {
        const host = preview();
        const spec = specification();
        host.ExecutionApproval = approval;
        host.SandboxMode = 'in-realm';
        host.Component = spec;
        expect(host.SandboxMode).toBe('in-realm');
        spec.code = '() => 2';
        host.Component = spec;
        expect(host.SandboxMode).toBe('iframe-opaque');
    });
});
