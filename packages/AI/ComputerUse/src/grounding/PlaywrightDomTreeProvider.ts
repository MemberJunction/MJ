/**
 * Cross-platform Playwright DOM implementation of {@link BaseUITreeProvider}.
 *
 * Wraps MemberJunction's existing {@link ExtractInteractiveElements} probe so
 * semantic grounding, self-healing, twin disambiguation, and veto-only safety
 * checks work identically across Chrome/Edge/Firefox on macOS, Windows, and Linux.
 */

import type { Page } from 'playwright';
import { ExtractInteractiveElements } from '../browser/element-extraction.js';
import { EvaluateInPage } from '../browser/page-perception.js';
import type { InteractiveElement } from '../types/browser.js';
import {
    BaseUITreeProvider,
    RegisterUITreeProvider,
    type UISafetyContext,
    type UITreeCaptureOptions,
    type UITreeProviderCapabilities,
    type UITreeSnapshot,
} from './BaseUITreeProvider.js';

/** Default Playwright probe timeout in milliseconds when callers omit `TimeoutMs`. */
const DEFAULT_PLAYWRIGHT_TREE_TIMEOUT_MS = 10_000; // Matches BrowserConfig.ActionTimeoutMs default

/** Default fallback viewport width when Playwright page has no explicit viewport size. */
const DEFAULT_VIEWPORT_WIDTH_PX = 1280; // Standard desktop browser viewport width fallback

/** Default fallback viewport height when Playwright page has no explicit viewport size. */
const DEFAULT_VIEWPORT_HEIGHT_PX = 720; // Standard desktop browser viewport height fallback

/** Maximum characters collected from visible modal/dialog elements for deterministic risk/injection scanning. */
const MAX_DIALOG_EXTRACT_CHARS = 8_000; // Covers long confirmation modals well past the 300-char local LLM prompt cap

/**
 * Browser-side function passed to `page.evaluate` / `adapter.EvaluateInPage` to
 * extract visible heading and body text from open dialogs/modals.
 */
export function ExtractVisibleDialogTextInPage(maxChars: number): string {
    const nodes = Array.from(
        document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open], .modal.show, .mj-dialog')
    );
    const visibleTexts: string[] = [];
    for (const node of nodes) {
        const style = window.getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        if (style.display === 'none' || style.visibility === 'hidden' || rect.width <= 0 || rect.height <= 0) {
            continue;
        }
        const inner = (node as HTMLElement).innerText?.replace(/\s+/g, ' ').trim();
        if (inner) {
            visibleTexts.push(inner);
        }
    }
    const joined = visibleTexts.join(' | ');
    return joined.length > maxChars ? joined.slice(0, maxChars) : joined;
}

/**
 * Cross-platform browser DOM tree provider registered under `'PlaywrightDOM'`.
 * Ready to sit alongside future `'WindowsUIA'`, `'LinuxATSPI'`, and `'MacOSAX'`
 * providers registered via {@link RegisterUITreeProvider}.
 */
export class PlaywrightDomTreeProvider extends BaseUITreeProvider {
    private page: Page | null;

    constructor(page?: Page | null) {
        super();
        this.page = page ?? null;
    }

    public get ProviderKey(): string {
        return 'PlaywrightDOM';
    }

    public get Capabilities(): UITreeProviderCapabilities {
        return {
            Platform: 'cross-platform',
            SupportsDialogContext: true,
            SupportsWholeTree: true,
            SupportsNormalizedBounds: true,
        };
    }

    /** Bind or swap the active Playwright {@link Page} instance. */
    public SetPage(page: Page | null): void {
        this.page = page;
    }

    /** Return the currently bound Playwright {@link Page}, if any. */
    public get Page(): Page | null {
        return this.page;
    }

    public async CaptureSnapshot(options: UITreeCaptureOptions = {}): Promise<UITreeSnapshot> {
        const timeoutMs = options.TimeoutMs ?? DEFAULT_PLAYWRIGHT_TREE_TIMEOUT_MS;
        const deadlineMs = performance.now() + timeoutMs;
        const wholeTree = options.WholeTree ?? false;
        const includeDialog = options.IncludeDialogContext ?? true;
        // Capture page reference once so a concurrent SetPage() never mixes data across two pages.
        const page = this.page;

        const elements = await ExtractInteractiveElements(page, timeoutMs, wholeTree);
        const viewport = page?.viewportSize();
        const surfaceWidth = viewport?.width ?? DEFAULT_VIEWPORT_WIDTH_PX;
        const surfaceHeight = viewport?.height ?? DEFAULT_VIEWPORT_HEIGHT_PX;
        const remainingMs = Math.max(0, deadlineMs - performance.now());
        const activeDialogText = includeDialog && remainingMs > 0
            ? await this.extractActiveDialogText(page, remainingMs)
            : undefined;

        return {
            ProviderKey: this.ProviderKey,
            Elements: elements,
            NormalizedBounds: this.BuildNormalizedBounds(elements, surfaceWidth, surfaceHeight),
            SurfaceWidth: surfaceWidth,
            SurfaceHeight: surfaceHeight,
            SurfaceIdentifier: this.safePageUrl(page),
            ActiveDialogText: activeDialogText,
            CapturedAtIso: new Date().toISOString(),
        };
    }

    public async CaptureSafetyContext(target?: InteractiveElement): Promise<UISafetyContext> {
        const page = this.page;
        const dialogText = await this.extractActiveDialogText(page, DEFAULT_PLAYWRIGHT_TREE_TIMEOUT_MS);
        return {
            TargetLabel: target?.Name,
            TargetRole: target?.Role,
            DialogOrNearbyText: dialogText,
            SurfaceIdentifier: this.safePageUrl(page),
        };
    }

    private safePageUrl(page: Page | null): string | undefined {
        if (!page) {
            return undefined;
        }
        try {
            return page.url() || undefined;
        } catch {
            return undefined;
        }
    }

    /** Extract visible text from any open ARIA dialog/alertdialog or HTML `<dialog open>` element, bounded by `timeoutMs`. */
    private async extractActiveDialogText(page: Page | null, timeoutMs: number): Promise<string | undefined> {
        if (!page || timeoutMs <= 0) {
            return undefined;
        }
        const text = await EvaluateInPage(page, ExtractVisibleDialogTextInPage, MAX_DIALOG_EXTRACT_CHARS, timeoutMs);
        return text ? text : undefined;
    }
}

RegisterUITreeProvider('PlaywrightDOM', (page?: unknown) => new PlaywrightDomTreeProvider((page as Page | null | undefined) ?? null));
