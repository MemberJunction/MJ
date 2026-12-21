/**
 * @fileoverview Concrete {@link IDesktopControlBackend} adapter bridging
 * {@link DesktopControlHostManager} into `@memberjunction/computer-use`'s
 * `DesktopControlBrowserAdapter` for supervised OS desktop sessions.
 */

import type {
    DesktopControlAccessibilityTreeNode,
    DesktopControlBackendActionOutcome,
    IDesktopControlBackend,
} from '@memberjunction/computer-use';
import type { ElectronScreenHost } from '../contracts/electron-host.js';
import type {
    DesktopAccessibilityNode,
    DesktopControlActionResult,
    DesktopMouseButton,
} from './desktop-control-contracts.js';
import type { DesktopControlHostManager } from './desktop-control-host-manager.js';

/** Configuration constructing {@link DesktopHostControlBackend}. */
export interface DesktopHostControlBackendConfig {
    readonly ControlManager: DesktopControlHostManager;
    readonly ScreenHost: ElectronScreenHost;
    /** Optional per-action approval flag forwarded when the active lease is in `ActWithApproval` mode. */
    readonly DefaultApprovedByUser?: boolean;
}

/**
 * Production {@link IDesktopControlBackend} implementation delegating every perception and
 * input call through {@link DesktopControlHostManager.ExecuteAction} so all ADR-6 lease,
 * permission-ladder, Sensitive-App Guard, mouse-takeover, and audit invariants apply.
 */
export class DesktopHostControlBackend implements IDesktopControlBackend {
    private readonly controlManager: DesktopControlHostManager;
    private readonly screenHost: ElectronScreenHost;
    private readonly defaultApprovedByUser: boolean;

    public constructor(config: DesktopHostControlBackendConfig) {
        this.controlManager = config.ControlManager;
        this.screenHost = config.ScreenHost;
        // G8: caller/backend default approval booleans carry zero authority; host-owned approval is required.
        this.defaultApprovedByUser = false;
    }

    public IsControlActive(): boolean {
        return this.controlManager.GetStateSnapshot().ActiveLease?.Status === 'active';
    }

    public GetViewportDimensions(): { readonly Width: number; readonly Height: number } {
        const shared = this.controlManager.GetStateSnapshot().SharedDisplayBounds;
        const bounds = shared && shared.Width > 0 && shared.Height > 0
            ? shared
            : this.screenHost.GetPrimaryDisplay().Bounds;
        return {
            Width: bounds.Width,
            Height: bounds.Height,
        };
    }

    public async CaptureScreenshot(): Promise<string> {
        const res = await this.controlManager.ExecuteAction({
            Kind: 'snapshot',
            ApprovedByUser: this.defaultApprovedByUser,
        });
        if (!res.Allowed || !res.Executed || !res.ScreenshotBase64) {
            throw new Error(res.Reason ?? res.ErrorCode ?? 'Desktop screenshot capture refused.');
        }
        return res.ScreenshotBase64;
    }

    public async GetActiveWindowTitle(): Promise<string> {
        const res = await this.controlManager.ExecuteAction({
            Kind: 'getActiveWindowInfo',
            ApprovedByUser: this.defaultApprovedByUser,
        });
        if (!res.Allowed || !res.Executed || !res.ActiveWindow) {
            return '';
        }
        return res.ActiveWindow.WindowTitle;
    }

    public async GetAccessibilityTree(maxDepth?: number): Promise<DesktopControlAccessibilityTreeNode | null> {
        const res = await this.controlManager.ExecuteAction({
            Kind: 'getAccessibilityTree',
            ...(maxDepth !== undefined ? { MaxDepth: maxDepth } : {}),
            ApprovedByUser: this.defaultApprovedByUser,
        });
        if (!res.Allowed || !res.Executed || !res.AccessibilityTree) {
            return null;
        }
        return mapDesktopAccessibilityNode(res.AccessibilityTree);
    }

    public async MoveMouse(x: number, y: number): Promise<DesktopControlBackendActionOutcome> {
        const res = await this.controlManager.ExecuteAction({
            Kind: 'moveMouse',
            X: x,
            Y: y,
            ApprovedByUser: this.defaultApprovedByUser,
        });
        return mapActionOutcome(res);
    }

    public async Click(
        x: number,
        y: number,
        button?: DesktopMouseButton
    ): Promise<DesktopControlBackendActionOutcome> {
        const res = await this.controlManager.ExecuteAction({
            Kind: 'click',
            X: x,
            Y: y,
            ...(button ? { Button: button } : {}),
            ApprovedByUser: this.defaultApprovedByUser,
        });
        return mapActionOutcome(res);
    }

    public async DoubleClick(
        x: number,
        y: number,
        button?: DesktopMouseButton
    ): Promise<DesktopControlBackendActionOutcome> {
        const res = await this.controlManager.ExecuteAction({
            Kind: 'doubleClick',
            X: x,
            Y: y,
            ...(button ? { Button: button } : {}),
            ApprovedByUser: this.defaultApprovedByUser,
        });
        return mapActionOutcome(res);
    }

    public async Drag(
        fromX: number,
        fromY: number,
        toX: number,
        toY: number,
        button?: DesktopMouseButton
    ): Promise<DesktopControlBackendActionOutcome> {
        const res = await this.controlManager.ExecuteAction({
            Kind: 'drag',
            FromX: fromX,
            FromY: fromY,
            ToX: toX,
            ToY: toY,
            ...(button ? { Button: button } : {}),
            ApprovedByUser: this.defaultApprovedByUser,
        });
        return mapActionOutcome(res);
    }

    public async Scroll(
        deltaX: number,
        deltaY: number,
        x?: number,
        y?: number
    ): Promise<DesktopControlBackendActionOutcome> {
        const res = await this.controlManager.ExecuteAction({
            Kind: 'scroll',
            DeltaX: deltaX,
            DeltaY: deltaY,
            ...(x !== undefined ? { X: x } : {}),
            ...(y !== undefined ? { Y: y } : {}),
            ApprovedByUser: this.defaultApprovedByUser,
        });
        return mapActionOutcome(res);
    }

    public async TypeText(text: string): Promise<DesktopControlBackendActionOutcome> {
        const res = await this.controlManager.ExecuteAction({
            Kind: 'typeText',
            Text: text,
            ApprovedByUser: this.defaultApprovedByUser,
        });
        return mapActionOutcome(res);
    }

    public async KeyPress(key: string, modifiers?: readonly string[]): Promise<DesktopControlBackendActionOutcome> {
        const res = await this.controlManager.ExecuteAction({
            Kind: 'keyPress',
            Key: key,
            ...(modifiers ? { Modifiers: modifiers } : {}),
            ApprovedByUser: this.defaultApprovedByUser,
        });
        return mapActionOutcome(res);
    }
}

function mapActionOutcome(res: DesktopControlActionResult): DesktopControlBackendActionOutcome {
    return {
        Allowed: res.Allowed,
        Executed: res.Executed,
        ...(res.ErrorCode ? { ErrorCode: res.ErrorCode } : {}),
        ...(res.Reason ? { Reason: res.Reason } : {}),
    };
}

function mapDesktopAccessibilityNode(node: DesktopAccessibilityNode): DesktopControlAccessibilityTreeNode {
    return {
        Role: node.Role,
        ...(node.Subrole !== undefined ? { Subrole: node.Subrole } : {}),
        ...(node.Name !== undefined ? { Name: node.Name } : {}),
        ...(node.Value !== undefined ? { Value: node.Value } : {}),
        ...(node.IsPasswordField !== undefined ? { IsPasswordField: node.IsPasswordField } : {}),
        ...(node.Children && node.Children.length > 0
            ? { Children: node.Children.map(mapDesktopAccessibilityNode) }
            : {}),
    };
}
