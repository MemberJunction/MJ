import { DOCUMENT } from '@angular/common';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type {
    UpdateHostAdapter,
    UpdateStateListener,
    UpdateStateSnapshot,
} from '@memberjunction/interactive-component-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SHELL_DEEP_LINK_HOST_ADAPTER, ShellDeepLinkHostAdapter } from '../lib/shell-host-adapters';
import { UPDATE_HOST_ADAPTER } from '../lib/update-host-adapter.tokens';
import { UpdateNotificationComponent } from '../lib/update-notification.component';
import { UpdateNotificationService } from '../lib/update-notification.service';

function collectPackageTsFiles(dir: string, includeTests = false): string[] {
    const entries = readdirSync(dir, { withFileTypes: true });
    const files: string[] = [];
    for (const entry of entries) {
        if ((!includeTests && entry.name === '__tests__') || entry.name === 'node_modules' || entry.name === 'dist') {
            continue;
        }
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
            files.push(...collectPackageTsFiles(fullPath, includeTests));
        } else if (entry.name.endsWith('.ts')) {
            files.push(fullPath);
        }
    }
    return files;
}

function setupComponentTest(): {
    fixture: ComponentFixture<UpdateNotificationComponent>;
    service: UpdateNotificationService;
    emit: (snapshot: UpdateStateSnapshot) => void;
    applySpy: ReturnType<typeof vi.fn>;
    openExternalSpy: ReturnType<typeof vi.fn>;
} {
    const listeners = new Set<UpdateStateListener>();
    const applySpy = vi.fn().mockResolvedValue(undefined);
    const openExternalSpy = vi.fn().mockResolvedValue(true);

    const adapter: UpdateHostAdapter = {
        platform: 'desktop',
        checkForUpdates: vi.fn().mockResolvedValue({
            status: 'idle',
            currentVersion: '6.3.0',
            platform: 'desktop',
        }),
        applyUpdate: applySpy,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };

    const deepLinkHost: ShellDeepLinkHostAdapter = {
        Platform: 'desktop',
        OpenExternalUrl: openExternalSpy,
        GetCurrentUrl: () => 'https://explorer.memberjunction.org/',
    };

    TestBed.configureTestingModule({
        imports: [UpdateNotificationComponent],
        providers: [
            UpdateNotificationService,
            { provide: UPDATE_HOST_ADAPTER, useValue: adapter },
            { provide: SHELL_DEEP_LINK_HOST_ADAPTER, useValue: deepLinkHost },
            { provide: DOCUMENT, useValue: document },
        ],
    });

    const service = TestBed.inject(UpdateNotificationService);
    const fixture = TestBed.createComponent(UpdateNotificationComponent);
    fixture.detectChanges();

    return {
        fixture,
        service,
        emit: (snapshot: UpdateStateSnapshot) => {
            for (const listener of Array.from(listeners)) {
                listener(snapshot);
            }
            fixture.detectChanges();
        },
        applySpy,
        openExternalSpy,
    };
}

describe('UpdateNotificationComponent', () => {
    afterEach(() => {
        TestBed.resetTestingModule();
        vi.restoreAllMocks();
    });

    it('renders nothing when status is idle, checking, or downloading', () => {
        const { fixture, emit } = setupComponentTest();
        expect(fixture.nativeElement.querySelector('.mj-sw-update-toast')).toBeNull();

        emit({ status: 'checking', currentVersion: '6.3.0', platform: 'desktop' });
        expect(fixture.nativeElement.querySelector('.mj-sw-update-toast')).toBeNull();

        emit({
            status: 'downloading',
            currentVersion: '6.3.0',
            targetVersion: '6.3.1',
            downloadProgress: 45,
            platform: 'desktop',
        });
        expect(fixture.nativeElement.querySelector('.mj-sw-update-toast')).toBeNull();
    });

    it('renders ready-to-apply toast with Reload now + Later + Dismiss controls and wires actions', () => {
        const { fixture, emit, applySpy } = setupComponentTest();

        emit({
            status: 'ready-to-apply',
            currentVersion: '6.3.0',
            targetVersion: '6.3.1',
            downloadProgress: 100,
            platform: 'desktop',
        });

        const toast = fixture.nativeElement.querySelector('mj-surface.mj-sw-update-toast') as HTMLElement | null;
        expect(toast).not.toBeNull();
        expect(toast?.getAttribute('role')).toBe('status');
        expect(toast?.textContent).toContain('Update available');
        expect(toast?.textContent).toContain('6.3.1');
        expect(toast?.textContent).not.toContain('test build #7');
        const versionBadge = toast?.querySelector('mj-badge') as HTMLElement | null;
        expect(versionBadge).not.toBeNull();
        expect(versionBadge?.textContent?.trim()).toBe('v6.3.1');

        const dismissBtn = fixture.nativeElement.querySelector('.mj-sw-update-toast__close') as HTMLButtonElement | null;
        const secondaryBtn = fixture.nativeElement.querySelector(
            '.mj-sw-update-toast__btn--secondary'
        ) as HTMLButtonElement | null;
        expect(dismissBtn).not.toBeNull();
        expect(secondaryBtn?.textContent?.trim()).toBe('Later');

        secondaryBtn?.click();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.mj-sw-update-toast')).toBeNull();

        // Re-emit newer version -> visible again, click Reload now
        emit({
            status: 'ready-to-apply',
            currentVersion: '6.3.0',
            targetVersion: '6.3.2',
            downloadProgress: 100,
            platform: 'desktop',
        });
        const primaryBtn = fixture.nativeElement.querySelector(
            '.mj-sw-update-toast__btn--primary'
        ) as HTMLButtonElement | null;
        primaryBtn?.click();
        fixture.detectChanges();
        expect(applySpy).toHaveBeenCalledTimes(1);
    });

    it('renders non-dismissible store-upgrade-required UI and delegates upgrade CTA to ShellDeepLinkHostAdapter', () => {
        const { fixture, emit, service, openExternalSpy } = setupComponentTest();

        emit({
            status: 'store-upgrade-required',
            currentVersion: '6.2.0',
            minSupportedClientVersion: '6.4.0',
            releaseNotesUrl: 'https://releases.memberjunction.org/v6.4.0',
            platform: 'desktop',
        });

        const toast = fixture.nativeElement.querySelector('mj-surface.mj-sw-update-toast--required') as HTMLElement | null;
        expect(toast).not.toBeNull();
        expect(toast?.getAttribute('role')).toBe('alert');
        expect(toast?.getAttribute('aria-live')).toBe('assertive');
        expect(toast?.textContent).toContain('Update required');
        expect(toast?.textContent).toContain('6.2.0');
        expect(toast?.textContent).toContain('6.4.0');
        const requiredBadge = toast?.querySelector('mj-badge') as HTMLElement | null;
        expect(requiredBadge).not.toBeNull();
        expect(requiredBadge?.textContent?.trim()).toBe('6.4.0');

        // Non-dismissible: no Later or close button
        expect(fixture.nativeElement.querySelector('.mj-sw-update-toast__close')).toBeNull();
        expect(fixture.nativeElement.querySelector('.mj-sw-update-toast__btn--secondary')).toBeNull();

        // Even calling OnDismiss() directly does not hide store-upgrade-required
        fixture.componentInstance.OnDismiss();
        fixture.detectChanges();
        expect(service.IsUpdateAvailable).toBe(true);
        expect(fixture.nativeElement.querySelector('.mj-sw-update-toast--required')).not.toBeNull();

        const upgradeBtn = fixture.nativeElement.querySelector(
            '.mj-sw-update-toast__btn--primary'
        ) as HTMLButtonElement | null;
        upgradeBtn?.click();
        expect(openExternalSpy).toHaveBeenCalledWith('https://releases.memberjunction.org/v6.4.0');
    });

    it('applies -webkit-app-region: no-drag on interactive controls and complies with strict standards across src/', () => {
        const componentSource = readFileSync(
            resolve(__dirname, '../lib/update-notification.component.ts'),
            'utf8'
        );
        expect(componentSource).toContain('-webkit-app-region: no-drag');
        expect(componentSource).toContain('@if (');
        expect(componentSource).not.toContain('*ngIf');

        // Zero raw color literals in component styles
        expect(componentSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(componentSource).not.toMatch(/\brgba?\s*\(/i);
        expect(componentSource).not.toMatch(/\bhsla?\s*\(/i);

        // Zero any, lazy unknown casts, localStorage/sessionStorage, cross-package re-exports, or trademarked terms across src/
        const srcRoot = resolve(__dirname, '..');
        const publicApi = readFileSync(resolve(srcRoot, 'public-api.ts'), 'utf8');
        expect(publicApi).not.toMatch(/from\s+['"]@memberjunction\/interactive-component-types['"]/);

        const anyPattern = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b|<' + 'any>');
        const unknownPattern = new RegExp(':\\s*' + 'unknown\\b|\\bas\\s+' + 'unknown\\b|<' + 'unknown>|,\\s*' + 'unknown\\b');

        for (const filePath of collectPackageTsFiles(srcRoot)) {
            const content = readFileSync(filePath, 'utf8');
            expect(content, `${filePath} must not use any`).not.toMatch(anyPattern);
            expect(content, `${filePath} must not use unknown types`).not.toMatch(unknownPattern);
            expect(content, `${filePath} must not use browser web storage`).not.toMatch(
                /\b(localStorage|sessionStorage)\b/
            );
            expect(content, `${filePath} must not use bare global document/window`).not.toMatch(
                /typeof\s+(document|window)\s*!==\s*['"]undefined['"]/
            );
            expect(content, `${filePath} must not reference legacy trademarked terms`).not.toMatch(
                /\bopen[- ]?canvas\b/i
            );
        }

        for (const testFilePath of collectPackageTsFiles(resolve(srcRoot, '__tests__'), true)) {
            const testContent = readFileSync(testFilePath, 'utf8');
            expect(testContent, `${testFilePath} must not use any`).not.toMatch(anyPattern);
            expect(testContent, `${testFilePath} must not use unknown types`).not.toMatch(unknownPattern);
        }
    });
});
