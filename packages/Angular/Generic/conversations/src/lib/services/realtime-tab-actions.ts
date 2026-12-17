/** Trusted host selectors for navigation widgets that do not use native navigation semantics. */
export interface RealtimeTabNavigationPolicy {
  NavigationSelector: string;
  CardSelector: string;
  CardTitleSelector: string;
}

interface TabControl {
  target: string;
  role: 'link' | 'tab' | 'button' | 'searchbox' | 'region';
  label: string;
}

interface TabActionResult {
  Success: boolean;
  Data?: { Controls: TabControl[]; Total: number; NextOffset: number | null };
  ErrorMessage?: string;
}

interface Candidate {
  element: HTMLElement;
  role: TabControl['role'];
  label: string;
  destination?: string;
}

// Inspect returns one page at a time. NextOffset lets the model continue through dense dashboards.
const PAGE_SIZE = 25;
// Keep visible captions to 3,000 characters per page so a composite control cannot send a whole record as its label.
const MAX_LABEL_LENGTH = 120;
const EXCLUDED = [
  '[data-mj-tab-control-exclude]', '[data-mj-sensitive]', '[hidden]', '[inert]', '[aria-hidden="true" i]',
  '[aria-disabled="true" i]', ':disabled', '[contenteditable]', 'dialog', '[role="dialog"]',
  '[role="alertdialog"]', '[aria-modal="true"]', '[popover]', 'iframe', 'object', 'embed',
  'mj-chat-agents-overlay', 'mj-conversation-workspace', 'mj-conversation-chat-area',
  'mj-conversation-sidebar', 'mj-message-input', 'mj-realtime-session', 'mj-realtime-session-overlay',
  'mj-notetaker-call-agent-tab', '.chat-overlay-live-call', '.chat-overlay', '.share-preview-bar',
  'mj-conversation-list', 'mj-conversation-navigation', 'mj-conversation-message-list', 'mj-conversation-message-item',
  'script', 'style', 'template', 'noscript', 'form', '[onclick]', '[oninput]', '[onchange]',
  '[command]', '[commandfor]', '[popovertarget]', '[aria-haspopup="dialog"]'
].join(',');
const INTERACTIVE = 'a,button,input,textarea,select,label,summary,[role="button"],[role="link"],[role="tab"],[role="option"],[role="menuitem"]';
const SENSITIVE = /password|passcode|secret|token|authenticat|credential|one[ _-]?time|private[ _-]?key|api[ _-]?key|credit[ _-]?card|card[ _-]?(number|holder)|billing|payment|security[ _-]?code|\b(otp|pin|ssn|cvc|cvv|iban|cc|bank)\b/i;
const UNSAFE = /\b(erase|purge|drop|trash|delete|remove|destroy|discard|reset|clear|disable|revoke|archive|cancel|save|create|edit|update|submit|send|post|publish|upload|download|export|import|share|invite|approve|accept|reject|grant|commit|confirm|execute|run|deploy|buy|purchase|charge|pay|payroll|financial|finance|donate|bid|sell|trade|withdraw|deposit|transfer|refund|invoice|checkout|order|subscribe|chat|conversations?|calls?|microphone|camera|recording|sign[ -]?(in|out)|log[ -]?(in|out))\b/i;

function failure(ErrorMessage: string): TabActionResult {
  return { Success: false, ErrorMessage };
}

/**
 * A single consent interval owns one instance. The caller checks consent and
 * capture before every Execute. No selector, URL or coordinate comes from the agent.
 */
export class RealtimeTabActions {
  private readonly handles = new Map<string, Candidate>();

  private readonly navigation: string;
  private readonly candidates: string;

  constructor(private readonly root: HTMLElement, private readonly policy: RealtimeTabNavigationPolicy) {
    this.navigation = [policy.NavigationSelector, policy.CardSelector].filter(Boolean).join(',') || ':not(*)';
    this.candidates = [this.navigation, INTERACTIVE].join(',');
  }

  public Execute(params: Record<string, unknown>): TabActionResult {
    const { operation, target } = params;
    const prior = typeof target === 'string' ? this.handles.get(target) : undefined;
    this.handles.clear();
    if (!this.root.isConnected) return failure('This workspace is no longer available.');
    if (operation === 'inspect') return this.inspect(params.offset ?? 0);
    if (!prior) return failure('Inspect first and use a target from the latest page.');
    const current = this.describe(prior.element, prior.role === 'region');
    if (!current || prior.role !== current.role || prior.label !== current.label || prior.destination !== current.destination) {
      return failure('The target changed, is covered or is no longer available. Inspect again.');
    }

    if (operation === 'scroll' && current.role === 'region') return this.scroll(current.element, params.direction);
    if (operation === 'type' && current.role === 'searchbox' && current.element instanceof HTMLInputElement) {
      return this.typeQuery(current.element, params.text);
    }
    if (operation === 'click' && current.role !== 'searchbox' && current.role !== 'region') {
      current.element.click();
      return { Success: true };
    }
    return failure('Use click for navigation, type for search boxes or scroll for regions. Inspect again.');
  }

  private inspect(offset: unknown): TabActionResult {
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
      return failure('Use a nonnegative integer offset.');
    }
    const Controls: TabControl[] = [];
    let Total = 0;
    const add = (item: Candidate | null) => {
      if (!item) return;
      Total++;
      if (Total <= offset || Controls.length >= PAGE_SIZE) return;
      const target = crypto.randomUUID();
      this.handles.set(target, item);
      Controls.push({ target, role: item.role, label: item.label });
    };
    add(this.describe(this.root, true));
    for (const element of Array.from(this.root.querySelectorAll('*'))) {
      if (!(element instanceof HTMLElement)) continue;
      if (element.matches(this.candidates)) add(this.describe(element, false));
      if (element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth) {
        add(this.describe(element, true));
      }
    }
    const next = offset + Controls.length;
    return { Success: true, Data: { Controls, Total, NextOffset: next < Total ? next : null } };
  }

  private describe(element: HTMLElement, region: boolean): Candidate | null {
    if (!this.root.contains(element) || element.closest(EXCLUDED) || !this.visible(element)) return null;
    if (region) {
      if (element.matches('input,textarea,select,button,a') || !this.hittable(element, true)) return null;
      const axes = this.scrollAxes(element);
      if (!axes) return null;
      const label = element.getAttribute('aria-label')?.trim() || 'Scroll area';
      return SENSITIVE.test(label) ? null : { element, role: 'region', label: label.slice(0, MAX_LABEL_LENGTH), destination: axes };
    }
    if (!this.hittable(element, false) || element.parentElement?.closest(INTERACTIVE)) return null;
    const label = this.label(element);
    const description = [label, element.title, element.id, element.getAttribute('name'), element.getAttribute('placeholder'),
      element.matches('button,[role="button"],[role="tab"],a') ? this.caption(element) : '']
      .join(' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
    if (!label || label.length > MAX_LABEL_LENGTH || SENSITIVE.test(description) || UNSAFE.test(description)) return null;
    if (element instanceof HTMLInputElement) return this.searchBox(element, label);
    if (element.matches('button[type="submit" i],button[type="reset" i]') ||
        element.hasAttribute('form') || element.hasAttribute('formaction')) return null;
    if (element instanceof HTMLAnchorElement) return this.link(element, label);
    if (element.matches('[href],[download],[aria-haspopup="dialog"],[popovertarget],label,select,textarea')) return null;
    if (element.matches('[role="tab"]')) return { element, role: 'tab', label };
    if (element.matches(this.navigation)) return { element, role: 'link', label };
    if (element.matches('button,[role="button"]') && element.matches('[aria-expanded="true"],[aria-expanded="false"]')) {
      return { element, role: 'button', label, destination: element.getAttribute('aria-expanded') ?? '' };
    }
    return null;
  }

  private searchBox(element: HTMLInputElement, label: string): Candidate | null {
    if (!['search', 'text'].includes(element.type) || element.readOnly || element.list ||
        element.form || element.hasAttribute('form') || element.hasAttribute('list') ||
        element.hasAttribute('formcontrolname') || element.getAttribute('aria-readonly') === 'true' ||
        (element.autocomplete && element.autocomplete !== 'off')) return null;
    if (element.type !== 'search' && !element.matches('[role="searchbox"]') && !/^(search|filter)\b/i.test(label)) return null;
    return { element, label, role: 'searchbox', destination: element.type };
  }

  private link(element: HTMLAnchorElement, label: string): Candidate | null {
    const doc = element.ownerDocument;
    if (!element.getAttribute('href') || element.hasAttribute('download') || element.hasAttribute('ping') ||
        (element.target && element.target !== '_self') || doc.querySelector('base[target]')) return null;
    try {
      const url = new URL(element.href);
      if (url.origin !== doc.location.origin || !/^https?:$/.test(url.protocol) || url.username || url.password ||
          url.search || url.hash || !/^\/app(?:\/|$)/i.test(url.pathname) ||
          /%(?:2f|5c|25)/i.test(url.pathname) || SENSITIVE.test(decodeURIComponent(url.href)) || UNSAFE.test(decodeURIComponent(url.href))) return null;
      return { element, role: 'link', label, destination: url.href };
    } catch {
      return null;
    }
  }

  private label(element: HTMLElement): string {
    const title = this.policy.CardSelector && element.matches(this.policy.CardSelector)
      ? element.querySelector<HTMLElement>(this.policy.CardTitleSelector || ':not(*)') : element;
    if (!title || title.closest(EXCLUDED) || !this.visible(title)) return '';
    if (title instanceof HTMLInputElement) return (title.getAttribute('aria-label') || title.placeholder || '').trim();
    const explicit = title.getAttribute('aria-label') || title.title;
    if (explicit) return explicit.trim();
    return this.caption(title);
  }

  private caption(title: HTMLElement): string {
    // Read only visible caption nodes. Never read input values, hidden descriptions or nested actions.
    const parts: string[] = [];
    const walk = (node: HTMLElement) => {
      for (const child of Array.from(node.childNodes)) {
        if (child.nodeType === Node.TEXT_NODE) parts.push(child.textContent ?? '');
        else if (child instanceof HTMLElement && !child.matches(EXCLUDED + ',' + INTERACTIVE) && this.visible(child)) walk(child);
      }
    };
    walk(title);
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  private visible(element: HTMLElement): boolean {
    for (let node: HTMLElement | null = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' ||
          style.opacity === '0' || style.contentVisibility === 'hidden' || style.pointerEvents === 'none') return false;
    }
    return true;
  }

  private hittable(element: HTMLElement, region: boolean): boolean {
    const bounds = element.getBoundingClientRect();
    const doc = element.ownerDocument;
    const left = Math.max(0, bounds.left);
    const top = Math.max(0, bounds.top);
    const right = Math.min(bounds.right, doc.defaultView?.innerWidth ?? 0);
    const bottom = Math.min(bounds.bottom, doc.defaultView?.innerHeight ?? 0);
    if (left >= right || top >= bottom) return false;
    const hit = doc.elementFromPoint?.((left + right) / 2, (top + bottom) / 2);
    if (!hit || !element.contains(hit)) return false;
    for (let node: Element | null = hit; node && node !== element; node = node.parentElement) {
      if (node.matches('[data-mj-sensitive],[data-mj-tab-control-exclude],iframe,object,embed') || (!region && node.matches(INTERACTIVE))) return false;
    }
    return true;
  }

  private typeQuery(element: HTMLInputElement, text: unknown): TabActionResult {
    if (typeof text !== 'string' || /[\r\n]/.test(text) ||
        (element.maxLength >= 0 && text.length > element.maxLength)) {
      return failure('Use a short single-line search term within the field limit.');
    }
    element.value = text;
    element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: text }));
    return { Success: true };
  }

  private scrollAxes(element: HTMLElement): string {
    const style = getComputedStyle(element);
    const canScroll = (overflow: string) => /^(auto|scroll)$/.test(overflow || style.overflow);
    const x = canScroll(style.overflowX) && element.scrollWidth > element.clientWidth;
    const y = canScroll(style.overflowY) && element.scrollHeight > element.clientHeight;
    return (x ? 'x' : '') + (y ? 'y' : '');
  }

  private scroll(element: HTMLElement, direction: unknown): TabActionResult {
    // Leave some overlap so the user can track content between steps.
    const fraction = 0.75;
    const axes = this.scrollAxes(element);
    if ((direction === 'up' || direction === 'down') && axes.includes('y')) {
      element.scrollTop += element.clientHeight * fraction * (direction === 'up' ? -1 : 1);
    } else if ((direction === 'left' || direction === 'right') && axes.includes('x')) {
      element.scrollLeft += element.clientWidth * fraction * (direction === 'left' ? -1 : 1);
    } else return failure('Choose an available scroll direction after inspecting again.');
    return { Success: true };
  }
}
