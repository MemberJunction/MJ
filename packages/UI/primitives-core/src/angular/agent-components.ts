import {
    assertInInjectionContext, DestroyRef, ElementRef, inject, Injectable, InjectionToken, NgZone,
} from '@angular/core'; // mj-ui-layers-allow: Angular injection and lifecycle belong only to the optional ./angular binding. The registry in ./core is pure TypeScript.
import { AgentComponentRegistry } from '../core/agent-component-registry.js';
import type {
    AgentComponentDefinition, AgentComponentHandle, AgentComponentPolicy, AgentComponentRequest,
} from '../core/agent-component.js';

/** A renderer may impose additional restrictions, or authorize an individual change after confirmation. */
export const AGENT_COMPONENT_POLICY = new InjectionToken<AgentComponentPolicy>('MJ Agent Component Policy');

const excluded = '[inert],[hidden],[aria-hidden="true" i],[aria-disabled="true" i],[data-mj-sensitive],[data-mj-agent-exclude],[data-mj-tab-control-exclude]';
const modal = 'dialog[open],[aria-modal="true"],[role="alertdialog"]';

function visible(element: HTMLElement): boolean {
    if (!element.isConnected || element.closest('[hidden],[inert],[aria-hidden="true" i]')) return false;
    const view = element.ownerDocument.defaultView;
    if (!view) return false;
    // A display:contents wrapper has no box but its descendants can still be interactive.
    if (view.getComputedStyle(element).display === 'contents') {
        return Array.from(element.children).some(child => child instanceof HTMLElement && visible(child));
    }
    if (element.checkVisibility) {
        return element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true });
    }
    for (let node: HTMLElement | null = element; node; node = node.parentElement) {
        const style = view.getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    }
    return true;
}

/** Closed dialogs may leave zero-size Angular hosts mounted or slide their panel off screen.
 * Only a rendered dialog can block the underlying workspace. In a non-layout DOM the visibility
 * predicates above still apply, but there is no viewport rectangle to intersect. */
function modalBlocks(dialog: HTMLElement, host: HTMLElement): boolean {
    if (dialog.contains(host) || !visible(dialog)) return false;
    const viewport = dialog.ownerDocument.documentElement;
    if (!viewport.clientWidth || !viewport.clientHeight) return true;
    const rect = dialog.getBoundingClientRect();
    if (!rect.width || !rect.height) {
        // display:contents modal hosts can own a visible panel even without a box of their own.
        return Array.from(dialog.children).some(child => child instanceof HTMLElement && modalBlocks(child, host));
    }
    return rect.right > 0 && rect.bottom > 0 && rect.left < viewport.clientWidth && rect.top < viewport.clientHeight;
}

/** One directory per Angular application. No process-global component or selection state. */
@Injectable({ providedIn: 'root' })
export class AgentComponentDirectory {
    private readonly zone = inject(NgZone);
    private readonly handles = new WeakMap<HTMLElement, AgentComponentHandle>();
    private readonly registry = new AgentComponentRegistry(
        // The prefix distinguishes a fresh application from stale tool calls after a reload.
        Math.random().toString(36).slice(2, 10), inject(AGENT_COMPONENT_POLICY, { optional: true }) ?? {},
    );
    private allowed: (host: HTMLElement) => boolean = () => true;

    public RestrictTo(predicate: (host: HTMLElement) => boolean): void {
        this.allowed = predicate;
        this.Invalidate();
    }

    public Invalidate(): void {
        this.registry.Invalidate();
    }

    public Dispatch(request: AgentComponentRequest, readOnly = false) {
        return this.zone.run(() => this.registry.Dispatch(request, readOnly));
    }

    public Register(host: HTMLElement, definition: AgentComponentDefinition): AgentComponentHandle {
        const handle = this.registry.Register(definition, {
            Active: () => this.isActive(host),
            Parent: () => this.parent(host),
        });
        this.handles.set(host, handle);
        return {
            get ID() { return handle.ID; },
            Dispose: () => {
                if (this.handles.get(host) === handle) this.handles.delete(host);
                handle.Dispose();
            },
        };
    }

    private parent(host: HTMLElement): AgentComponentHandle | undefined {
        for (let node = host.parentElement; node; node = node.parentElement) {
            const owner = this.handles.get(node);
            if (owner) return owner;
        }
        return;
    }

    private isActive(host: HTMLElement): boolean {
        if (!this.allowed(host) || host.closest(excluded) || !visible(host)) return false;
        // If several unrelated modal roots remain visible, fail closed rather than guess which is on top.
        return !Array.from(host.ownerDocument.querySelectorAll<HTMLElement>(modal))
            .some(dialog => modalBlocks(dialog, host));
    }
}

/**
 * Call from a widget field initializer. Rendering, identity and permitted actions are read lazily.
 * Non-Angular consumers (including plain class tests) can bind the definition directly to the L0 registry.
 */
export function RegisterAgentComponent(definition: AgentComponentDefinition): AgentComponentHandle | undefined {
    try {
        assertInInjectionContext(RegisterAgentComponent);
    } catch {
        return;
    }
    const element = inject(ElementRef<HTMLElement>, { optional: true });
    if (!element?.nativeElement) return;
    const handle = inject(AgentComponentDirectory).Register(element.nativeElement, definition);
    inject(DestroyRef).onDestroy(() => handle.Dispose());
    return handle;
}
