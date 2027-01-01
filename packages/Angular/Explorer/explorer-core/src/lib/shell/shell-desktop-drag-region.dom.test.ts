import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { encapsulateStyle } from '@angular/compiler';

/**
 * Verifies Electron DesktopApp full-width titlebar dragging, interactive no-drag
 * scoping, modal/overlay safety, and text selection restoration in `shell.component.css`
 * under Angular's real emulated view encapsulation.
 *
 * Regression coverage:
 * 1. `mj-app-nav` owns `flex: 1 1 auto` across the middle of `.shell-header` on desktop
 *    viewports. Marking `mj-app-nav`, `.header-actions`, or `.nav-bar-apps` as `no-drag`
 *    collapses the draggable surface to the left corner padding. Those layout wrappers
 *    MUST stay draggable while only their interactive descendants opt out.
 * 2. Because `ShellComponent` uses `ViewEncapsulation.Emulated`, `no-drag` selectors MUST
 *    pierce into encapsulated child components (`mj-app-nav`, `mj-app-switcher`,
 *    `mj-records-hub-pill`, `mj-notetaker-recording-pill`, `mj-search-composite`, and
 *    custom `TopRegionType` headers) so clicks, typing, and hover never trigger window drag.
 * 3. When a real modal overlay / backdrop (`dialog[open]`, `.mj-dialog-backdrop`,
 *    `.slideout-backdrop`, `.omnibar-overlay`, `.mobile-nav-overlay`,
 *    `.cdk-overlay-backdrop-showing`, etc.) is open, header dragging MUST disable so
 *    clicking the dimmed top 60px dismisses the overlay instead of dragging the window;
 *    conversely, an always-mounted CSS-hidden `[role="dialog"][aria-modal="true"]`
 *    element MUST NOT disable header dragging. Floating non-modal overlays (`.toast`,
 *    `.mjt-dialog`, `mj-meet-floating-pip`) MUST also declare `no-drag`.
 * 4. Text selection (`user-select: text`) MUST be restored inside header popovers/drawers
 *    (`.activity-drawer`, `.user-context-menu`, `.tours-launcher-popover`, `.shell-search-bar`)
 *    and inputs.
 * 5. Standard web browsers (without `data-desktop-host="true"`) must match zero `app-region`
 *    rules so web UX is 100% unaffected.
 */

const SHELL_ID = 'shell';

interface ParsedCssRule {
  readonly Selector: string;
  readonly Body: string;
}

const UNPREFIXED_DRAG_RE = /(?:^|[\s;{])app-region\s*:\s*drag\b/m;
const WEBKIT_DRAG_RE = /-webkit-app-region\s*:\s*drag\b/;
const UNPREFIXED_NO_DRAG_RE = /(?:^|[\s;{])app-region\s*:\s*no-drag\b/m;
const WEBKIT_NO_DRAG_RE = /-webkit-app-region\s*:\s*no-drag\b/;
const USER_SELECT_TEXT_RE = /user-select\s*:\s*text\b/;

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** Extracts top-level style rules (selector + declaration block) matching a declaration regex. */
function extractMatchingRules(css: string, declarationPattern: RegExp): ParsedCssRule[] {
  const cleaned = stripCssComments(css);
  const rules: ParsedCssRule[] = [];
  const regex = /([^{}@]+)\{([^{}]+)\}/g;
  let match: RegExpExecArray | null = regex.exec(cleaned);
  while (match !== null) {
    const selector = match[1].trim();
    const body = match[2].trim();
    if (declarationPattern.test(body)) {
      rules.push({ Selector: selector, Body: body });
    }
    match = regex.exec(cleaned);
  }
  return rules;
}

function splitTopLevelSelectors(selectorList: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of selectorList) {
    if (ch === '(' || ch === '[') {
      depth += 1;
      current += ch;
    } else if (ch === ')' || ch === ']') {
      depth -= 1;
      current += ch;
    } else if (ch === ',' && depth === 0) {
      if (current.trim()) {
        parts.push(current.trim());
      }
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) {
    parts.push(current.trim());
  }
  return parts;
}

function matchesAnyRule(el: Element, rules: readonly ParsedCssRule[]): boolean {
  for (const rule of rules) {
    for (const selector of splitTopLevelSelectors(rule.Selector)) {
      if (selector.includes('::before') || selector.includes('::after')) {
        continue;
      }
      if (el.matches(selector)) {
        return true;
      }
    }
  }
  return false;
}

interface BuildDomOptions {
  readonly IsDesktopHost: boolean;
  readonly OpenLauncherDialog?: boolean;
  readonly OpenOmnibarOverlay?: boolean;
  readonly OpenMjDialogBackdrop?: boolean;
  readonly OpenSlideoutBackdrop?: boolean;
  readonly OpenCdkOverlayBackdrop?: boolean;
  readonly HiddenMountedModalDialog?: boolean;
}

function buildShellDom(options: BuildDomOptions): void {
  const desktopAttr = options.IsDesktopHost ? 'data-desktop-host="true" data-desktop-platform="darwin"' : '';
  const dialogOpenAttr = options.OpenLauncherDialog ? 'open' : '';
  const omnibarHtml = options.OpenOmnibarOverlay
    ? '<div _ngcontent-omnibar="" id="omnibar-overlay" class="omnibar-overlay"></div><div _ngcontent-omnibar="" id="omnibar-palette" class="omnibar-palette"></div>'
    : '';
  const mjDialogBackdropHtml = options.OpenMjDialogBackdrop
    ? '<div id="mj-dialog-backdrop" class="mj-dialog-backdrop"><div class="mj-dialog-container" role="dialog" aria-modal="true"></div></div>'
    : '';
  const slideoutBackdropHtml = options.OpenSlideoutBackdrop
    ? '<div id="slideout-backdrop" class="slideout-backdrop"></div>'
    : '';
  const cdkOverlayHtml = options.OpenCdkOverlayBackdrop
    ? '<div class="cdk-overlay-container"><div id="cdk-backdrop" class="cdk-overlay-backdrop cdk-overlay-backdrop-showing"></div></div>'
    : '';
  const hiddenMountedDialogHtml = options.HiddenMountedModalDialog
    ? '<aside id="hidden-slideout-panel" class="slideout-panel" role="dialog" aria-modal="true"></aside>'
    : '';

  document.body.innerHTML = `
    <mj-shell _nghost-${SHELL_ID}="">
      <div _ngcontent-${SHELL_ID}="" id="shell-root" class="shell-container" ${desktopAttr}>
        <header _ngcontent-${SHELL_ID}="" id="shell-header" class="shell-header">
          <button _ngcontent-${SHELL_ID}="" id="logo-btn" type="button" class="mj-logo"></button>
          <button _ngcontent-${SHELL_ID}="" id="hamburger-btn" class="hamburger-btn"></button>
          <div _ngcontent-${SHELL_ID}="" id="left-nav-apps" class="nav-bar-apps left-of-switcher">
            <button _ngcontent-${SHELL_ID}="" id="left-app-btn" class="nav-bar-app-btn"></button>
          </div>
          <mj-app-switcher _ngcontent-${SHELL_ID}="" _nghost-switcher="" id="app-switcher-host">
            <div _ngcontent-switcher="" id="app-switcher-container" class="app-switcher-container">
              <div _ngcontent-switcher="" id="app-switcher-btn" class="app-switcher-button" role="button" tabindex="0"></div>
              <dialog _ngcontent-switcher="" id="launcher-dialog" class="launcher-panel" role="dialog" ${dialogOpenAttr}></dialog>
            </div>
          </mj-app-switcher>
          <mj-app-nav _ngcontent-${SHELL_ID}="" _nghost-nav="" id="app-nav-host" class="desktop-nav">
            <nav _ngcontent-nav="" id="app-nav-list" class="nav-list">
              <div _ngcontent-nav="" id="nav-item-1" class="nav-item" role="link" tabindex="0">
                <span _ngcontent-nav="">Accounts</span>
                <button _ngcontent-nav="" id="nav-dismiss-btn" class="dismiss-btn"></button>
              </div>
              <div _ngcontent-nav="" id="nav-more-btn" class="nav-item nav-more-btn" role="button" tabindex="0">More</div>
              <span _ngcontent-nav="" id="nav-trailing" class="nav-trailing">
                <mj-records-hub-pill _ngcontent-${SHELL_ID}="" _nghost-pill="" id="records-pill-host">
                  <button _ngcontent-pill="" id="records-pill-btn" class="records-pill">Records</button>
                </mj-records-hub-pill>
              </span>
            </nav>
            <div _ngcontent-nav="" id="nav-more-dropdown" class="nav-more-dropdown"></div>
          </mj-app-nav>
          <div _ngcontent-${SHELL_ID}="" id="header-spacer" class="spacer"></div>
          <div _ngcontent-${SHELL_ID}="" id="header-actions" class="header-actions">
            <button _ngcontent-${SHELL_ID}="" id="update-pill" class="desktop-update-pill"></button>
            <mj-notetaker-recording-pill _ngcontent-${SHELL_ID}="" _nghost-rec="" id="notetaker-pill-host">
              <span _ngcontent-rec="" class="notetaker-recording-pill-host">
                <button _ngcontent-rec="" id="notetaker-pill-btn" type="button">Recording</button>
              </span>
            </mj-notetaker-recording-pill>
            <button _ngcontent-${SHELL_ID}="" id="search-btn" class="search-btn"></button>
            <div _ngcontent-${SHELL_ID}="" id="search-bar" class="shell-search-bar">
              <mj-search-composite _ngcontent-${SHELL_ID}="" _nghost-search="">
                <input _ngcontent-search="" id="search-input" type="text" />
              </mj-search-composite>
            </div>
            <div _ngcontent-${SHELL_ID}="" id="activity-wrap" class="activity-wrap">
              <button _ngcontent-${SHELL_ID}="" id="activity-btn" class="icon-btn activity-btn"></button>
              <div _ngcontent-${SHELL_ID}="" id="activity-drawer" class="activity-drawer"></div>
            </div>
            <div _ngcontent-${SHELL_ID}="" id="notification-wrap" class="notification-wrap">
              <button _ngcontent-${SHELL_ID}="" id="notification-btn" class="icon-btn notification-btn"></button>
            </div>
            <div _ngcontent-${SHELL_ID}="" id="right-nav-apps" class="nav-bar-apps left-of-user-menu">
              <button _ngcontent-${SHELL_ID}="" id="right-app-btn" class="nav-bar-app-btn"></button>
            </div>
            <div _ngcontent-${SHELL_ID}="" id="user-menu" class="user-menu">
              <button _ngcontent-${SHELL_ID}="" id="avatar-btn" class="avatar-btn"></button>
              <div _ngcontent-${SHELL_ID}="" id="user-context-menu" class="user-context-menu"></div>
              <div _ngcontent-${SHELL_ID}="" id="tours-popover" class="tours-launcher-popover" role="dialog"></div>
            </div>
          </div>
        </header>
        <div _ngcontent-${SHELL_ID}="" id="custom-top-region" class="shell-region shell-region-top">
          <custom-top-bar _nghost-custom="">
            <div _ngcontent-custom="" id="custom-open-space" class="custom-spacer"></div>
            <button _ngcontent-custom="" id="custom-btn" type="button">Home</button>
            <a _ngcontent-custom="" id="custom-link" href="#">Docs</a>
            <input _ngcontent-custom="" id="custom-input" type="text" />
            <div _ngcontent-custom="" id="custom-tab" role="tab">Tab 1</div>
          </custom-top-bar>
        </div>
        <mj-tab-container _ngcontent-${SHELL_ID}="">
          <div id="conversations-toast-container" class="toast-container">
            <div id="conversations-toast" class="toast">Saved</div>
          </div>
          ${slideoutBackdropHtml}
          ${hiddenMountedDialogHtml}
        </mj-tab-container>
      </div>
      <mj-omnibar-palette _ngcontent-${SHELL_ID}="" _nghost-omnibar="">
        ${omnibarHtml}
      </mj-omnibar-palette>
      <mj-tour-host _ngcontent-${SHELL_ID}="" _nghost-tour="">
        <div id="tour-popover" class="mjt-dialog mjt-dialog--popover"></div>
      </mj-tour-host>
      <mj-meet-floating-pip _ngcontent-${SHELL_ID}="" id="meet-pip"></mj-meet-floating-pip>
    </mj-shell>
    ${mjDialogBackdropHtml}
    ${cdkOverlayHtml}
  `;
}

describe('shell Electron full-width titlebar drag region', () => {
  let encapsulatedCss = '';
  let dragRules: ParsedCssRule[] = [];
  let noDragRules: ParsedCssRule[] = [];
  let textSelectRules: ParsedCssRule[] = [];

  beforeAll(() => {
    const shellCss = readFileSync(join(__dirname, 'shell.component.css'), 'utf8');
    encapsulatedCss = encapsulateStyle(shellCss, SHELL_ID);
    dragRules = extractMatchingRules(encapsulatedCss, /(?:-webkit-)?app-region\s*:\s*drag\b/);
    noDragRules = extractMatchingRules(encapsulatedCss, /(?:-webkit-)?app-region\s*:\s*no-drag\b/);
    textSelectRules = extractMatchingRules(encapsulatedCss, USER_SELECT_TEXT_RE);
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('declares both unprefixed app-region and -webkit-app-region for drag and no-drag', () => {
    expect(dragRules.some((r) => UNPREFIXED_DRAG_RE.test(r.Body) && WEBKIT_DRAG_RE.test(r.Body))).toBe(true);
    expect(noDragRules.some((r) => UNPREFIXED_NO_DRAG_RE.test(r.Body) && WEBKIT_NO_DRAG_RE.test(r.Body))).toBe(true);
  });

  it('keeps the full width of .shell-header and its layout containers draggable in Electron while opting out every interactive child and floating overlay', () => {
    buildShellDom({ IsDesktopHost: true });

    // Header and custom top region are drag surfaces when no modal is open
    expect(matchesAnyRule(document.getElementById('shell-header')!, dragRules)).toBe(true);
    expect(matchesAnyRule(document.getElementById('custom-top-region')!, dragRules)).toBe(true);

    // CRITICAL REGRESSION CHECK: layout containers spanning open header space must NOT be no-drag
    const draggableOpenSpaceIds = [
      'shell-header',
      'left-nav-apps',
      'app-switcher-host',
      'app-switcher-container',
      'app-nav-host',
      'app-nav-list',
      'nav-trailing',
      'records-pill-host',
      'header-spacer',
      'header-actions',
      'notetaker-pill-host',
      'activity-wrap',
      'notification-wrap',
      'right-nav-apps',
      'user-menu',
      'custom-top-region',
      'custom-open-space',
      'conversations-toast-container',
    ];
    for (const id of draggableOpenSpaceIds) {
      const el = document.getElementById(id)!;
      expect(matchesAnyRule(el, noDragRules), `expected #${id} to stay draggable (not no-drag)`).toBe(false);
    }

    // Every interactive control, input, tab, anchored popover, and floating overlay MUST be no-drag
    const interactiveNoDragIds = [
      'logo-btn',
      'hamburger-btn',
      'left-app-btn',
      'app-switcher-btn',
      'launcher-dialog',
      'nav-item-1',
      'nav-dismiss-btn',
      'nav-more-btn',
      'nav-more-dropdown',
      'records-pill-btn',
      'update-pill',
      'notetaker-pill-btn',
      'search-btn',
      'search-bar',
      'search-input',
      'activity-btn',
      'activity-drawer',
      'notification-btn',
      'right-app-btn',
      'avatar-btn',
      'user-context-menu',
      'tours-popover',
      'custom-btn',
      'custom-link',
      'custom-input',
      'custom-tab',
      'conversations-toast',
      'tour-popover',
      'meet-pip',
    ];
    for (const id of interactiveNoDragIds) {
      const el = document.getElementById(id)!;
      expect(matchesAnyRule(el, noDragRules), `expected #${id} to opt out with no-drag`).toBe(true);
    }

    // Text selection is restored inside header inputs and popovers/drawers
    for (const id of ['search-input', 'search-bar', 'activity-drawer', 'user-context-menu', 'tours-popover', 'custom-input']) {
      const el = document.getElementById(id)!;
      expect(matchesAnyRule(el, textSelectRules), `expected #${id} to restore user-select: text`).toBe(true);
    }
  });

  it('disables header dragging when a real open modal overlay or backdrop is present while ignoring always-mounted hidden role=dialog elements', () => {
    // 0. Always-mounted hidden [role="dialog"][aria-modal="true"] (e.g. a closed slide-out panel)
    //    MUST NOT disable header dragging
    buildShellDom({ IsDesktopHost: true, HiddenMountedModalDialog: true });
    expect(matchesAnyRule(document.getElementById('shell-header')!, dragRules)).toBe(true);
    expect(matchesAnyRule(document.getElementById('shell-header')!, noDragRules)).toBe(false);
    expect(matchesAnyRule(document.getElementById('custom-top-region')!, noDragRules)).toBe(false);

    // 1. App launcher native <dialog open>
    buildShellDom({ IsDesktopHost: true, OpenLauncherDialog: true });
    expect(matchesAnyRule(document.getElementById('shell-header')!, noDragRules)).toBe(true);
    expect(matchesAnyRule(document.getElementById('custom-top-region')!, noDragRules)).toBe(true);

    // 2. Omnibar overlay
    buildShellDom({ IsDesktopHost: true, OpenOmnibarOverlay: true });
    expect(matchesAnyRule(document.getElementById('shell-header')!, noDragRules)).toBe(true);
    expect(matchesAnyRule(document.getElementById('omnibar-overlay')!, noDragRules)).toBe(true);
    expect(matchesAnyRule(document.getElementById('omnibar-palette')!, noDragRules)).toBe(true);

    // 3. MJ Dialog / Confirm backdrop (.mj-dialog-backdrop)
    buildShellDom({ IsDesktopHost: true, OpenMjDialogBackdrop: true });
    expect(matchesAnyRule(document.getElementById('shell-header')!, noDragRules)).toBe(true);
    expect(matchesAnyRule(document.getElementById('custom-top-region')!, noDragRules)).toBe(true);

    // 4. Slide-out drawer backdrop (.slideout-backdrop)
    buildShellDom({ IsDesktopHost: true, OpenSlideoutBackdrop: true });
    expect(matchesAnyRule(document.getElementById('shell-header')!, noDragRules)).toBe(true);

    // 5. Angular CDK modal overlay backdrop (.cdk-overlay-backdrop-showing)
    buildShellDom({ IsDesktopHost: true, OpenCdkOverlayBackdrop: true });
    expect(matchesAnyRule(document.getElementById('shell-header')!, noDragRules)).toBe(true);
  });

  it('leaves non-Electron web browsers 100% unaffected (no drag or no-drag rules match without data-desktop-host)', () => {
    buildShellDom({ IsDesktopHost: false, OpenLauncherDialog: true, OpenOmnibarOverlay: true });

    const webCheckIds = [
      'shell-header',
      'custom-top-region',
      'logo-btn',
      'app-switcher-btn',
      'app-nav-host',
      'nav-item-1',
      'records-pill-btn',
      'search-btn',
      'search-input',
      'notification-btn',
      'avatar-btn',
      'custom-btn',
      'conversations-toast',
      'tour-popover',
      'omnibar-overlay',
    ];
    for (const id of webCheckIds) {
      const el = document.getElementById(id)!;
      expect(matchesAnyRule(el, dragRules), `expected #${id} not to match drag rule on web`).toBe(false);
      expect(matchesAnyRule(el, noDragRules), `expected #${id} not to match no-drag rule on web`).toBe(false);
    }
  });
});
