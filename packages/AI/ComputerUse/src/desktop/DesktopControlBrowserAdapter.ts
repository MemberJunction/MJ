/**
 * @fileoverview Optional `DesktopControlBrowserAdapter` adapting an opt-in
 * {@link IDesktopControlBackend} to {@link BaseBrowserAdapter} so `ComputerUseEngine`
 * can operate on a user-approved OS desktop surface without altering browser-only adapters.
 */

import { SensitiveTargetGuard } from '@memberjunction/ai-control-security-core';
import { BaseBrowserAdapter } from '../browser/BaseBrowserAdapter.js';
import {
    AccessibilityNode,
    ActionExecutionResult,
    type BrowserAction,
    type BrowserConfig,
    type CookieEntry,
} from '../types/browser.js';
import type {
    DesktopControlAccessibilityTreeNode,
    DesktopControlBackendActionOutcome,
    IDesktopControlBackend,
} from './DesktopControlBackend.js';

const DEFAULT_DESKTOP_VIEWPORT_WIDTH = 1440; // Fallback logical desktop width before Launch()
const DEFAULT_DESKTOP_VIEWPORT_HEIGHT = 900; // Fallback logical desktop height before Launch()
const MAX_WAIT_DURATION_MS = 30_000; // Upper bound on single WaitAction sleep inside desktop adapter

/**
 * {@link BaseBrowserAdapter} implementation delegating perception and input to a lease-gated
 * {@link IDesktopControlBackend}. Fails closed whenever `Backend.IsControlActive()` is `false`.
 */
export class DesktopControlBrowserAdapter extends BaseBrowserAdapter {
    private readonly backend: IDesktopControlBackend;
    private readonly sensitiveGuard = new SensitiveTargetGuard();
    private isOpen = false;
    private viewportWidth = DEFAULT_DESKTOP_VIEWPORT_WIDTH;
    private viewportHeight = DEFAULT_DESKTOP_VIEWPORT_HEIGHT;

    public constructor(backend: IDesktopControlBackend) {
        super();
        this.backend = backend;
    }

    public async Launch(config: BrowserConfig): Promise<void> {
        const dims = this.backend.GetViewportDimensions();
        this.viewportWidth = dims.Width > 0 ? dims.Width : config.ViewportWidth || DEFAULT_DESKTOP_VIEWPORT_WIDTH;
        this.viewportHeight = dims.Height > 0 ? dims.Height : config.ViewportHeight || DEFAULT_DESKTOP_VIEWPORT_HEIGHT;
        this.isOpen = true;
    }

    public async Close(): Promise<void> {
        this.isOpen = false;
    }

    public async Navigate(_url: string): Promise<void> {
        // Desktop OS sessions do not perform browser-tab URL navigation directly.
    }

    public async CaptureScreenshot(): Promise<string> {
        if (!this.backend.IsControlActive()) {
            throw new Error('Desktop control lease is not active; screenshot capture refused.');
        }
        return this.backend.CaptureScreenshot();
    }

    public override async GetTitle(): Promise<string> {
        if (!this.backend.IsControlActive()) {
            return '';
        }
        return this.backend.GetActiveWindowTitle();
    }

    public override async GetAccessibilitySnapshot(): Promise<AccessibilityNode | null> {
        if (!this.backend.IsControlActive()) {
            return null;
        }
        const tree = await this.backend.GetAccessibilityTree();
        return tree ? mapToAccessibilityNode(tree, this.sensitiveGuard) : null;
    }

    public async ExecuteAction(action: BrowserAction): Promise<ActionExecutionResult> {
        const startedAt = Date.now();
        if (!this.backend.IsControlActive()) {
            return this.buildFailure(action, startedAt, 'Desktop control lease is not active; action refused.');
        }

        try {
            const outcome = await this.dispatchAction(action);
            if (!outcome.Allowed || !outcome.Executed) {
                return this.buildFailure(
                    action,
                    startedAt,
                    outcome.Reason ?? outcome.ErrorCode ?? 'Desktop control action blocked by security policy.'
                );
            }
            const res = new ActionExecutionResult(action);
            res.Success = true;
            res.DurationMs = Date.now() - startedAt;
            return res;
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Desktop control action failed.';
            return this.buildFailure(action, startedAt, msg);
        }
    }

    public async SetExtraHeaders(_domain: string, _headers: Record<string, string>): Promise<void> {
        // Browser HTTP headers do not apply to native OS desktop control.
    }

    public async SetCookies(_cookies: CookieEntry[]): Promise<void> {
        // Browser cookies do not apply to native OS desktop control.
    }

    public async SetLocalStorage(_domain: string, _entries: Record<string, string>): Promise<void> {
        // Browser localStorage does not apply to native OS desktop control.
    }

    public get CurrentUrl(): string {
        return 'desktop://os';
    }

    public get IsOpen(): boolean {
        return this.isOpen && this.backend.IsControlActive();
    }

    public get ViewportWidth(): number {
        return this.viewportWidth;
    }

    public get ViewportHeight(): number {
        return this.viewportHeight;
    }

    private async dispatchAction(action: BrowserAction): Promise<DesktopControlBackendActionOutcome> {
        switch (action.Type) {
            case 'Click':
                if (action.ClickCount >= 2) {
                    return this.backend.DoubleClick(action.X, action.Y, action.Button);
                }
                return this.backend.Click(action.X, action.Y, action.Button);
            case 'MouseMove':
                return this.backend.MoveMouse(action.X, action.Y);
            case 'Drag':
                return this.backend.Drag(action.StartX, action.StartY, action.EndX, action.EndY, 'left');
            case 'Scroll':
                return this.backend.Scroll(action.DeltaX, action.DeltaY, action.X, action.Y);
            case 'Type':
                return this.backend.TypeText(action.Text);
            case 'Keypress':
                return this.backend.KeyPress(action.Key, action.Modifiers);
            case 'Wait': {
                const waitMs = Math.min(MAX_WAIT_DURATION_MS, Math.max(0, action.DurationMs));
                if (waitMs > 0) {
                    await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
                }
                return { Allowed: true, Executed: true };
            }
            default:
                return {
                    Allowed: false,
                    Executed: false,
                    ErrorCode: 'unsupported_desktop_action',
                    Reason: `Action type "${action.Type}" is not supported by DesktopControlBrowserAdapter.`,
                };
        }
    }

    private buildFailure(action: BrowserAction, startedAt: number, error: string): ActionExecutionResult {
        const res = new ActionExecutionResult(action);
        res.Success = false;
        res.Error = error;
        res.DurationMs = Date.now() - startedAt;
        return res;
    }
}

function mapToAccessibilityNode(
    node: DesktopControlAccessibilityTreeNode,
    sensitiveGuard: SensitiveTargetGuard
): AccessibilityNode {
    const mapped = new AccessibilityNode();
    mapped.Role = node.Role;
    mapped.Name = node.Name ?? '';
    const isSensitive = sensitiveGuard.IsSensitiveFieldDescriptor({
        Role: node.Role,
        Subrole: node.Subrole,
        Name: node.Name,
        AriaLabel: node.Name,
        IsPasswordField: node.IsPasswordField,
    });
    if (node.Value !== undefined && !isSensitive) {
        mapped.Value = node.Value;
    }
    if (node.Children && node.Children.length > 0) {
        mapped.Children = node.Children.map((child) => mapToAccessibilityNode(child, sensitiveGuard));
    }
    return mapped;
}
