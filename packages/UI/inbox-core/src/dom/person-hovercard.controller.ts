/**
 * L1 Vanilla DOM Controller: `MJInboxPersonHovercardController`.
 * Outlook/Teams-grade floating Person Hover Card for Unified Inbox senders, participants,
 * and reusable `<mj-person-hover-card>` triggers.
 *
 * Features:
 * - ~280ms hover open intent delay & ~200ms close grace period (moving cursor onto card keeps it open)
 * - Keyboard focus open, Enter/Space/ArrowDown focus entry into card, click-to-pin, outside-click & Escape dismiss
 * - Instant frame-0 display from message-header seed + shimmer skeleton while provider profile loads
 * - Preserves focus and active green checkmark "Copied" state across async profile hydration
 * - Viewport-aware positioning with live scroll/resize tracking (flips top/bottom & aligns left/right)
 * - 1-click clipboard copy on email, phones, and office location without focus-stealing fallback bugs
 * - Quick Actions strip (Compose Email, Copy Email) & MemberJunction Records navigation
 *
 * Zero framework dependencies; 100% semantic `--mj-*` / `--mj-inbox-*` design tokens.
 */

import { ValidateSafeHttpsUrl } from '../engines/attachment-preview.engine.js';
import {
  BuildPersonHovercardViewModel,
  ComputePersonHovercardPosition,
  HasActionablePersonIdentity,
  NormalizePersonLookupKey,
  type InboxPersonCopyableField,
  type InboxPersonIdentitySeed,
  type InboxPersonLinkedRecord,
  type InboxPersonProfileModel,
  type PersonHovercardViewModel,
} from '../engines/person-hovercard.engine.js';
import { RecordOpenRequestedEventArgs } from '../events/inbox-events.js';
import {
  AttachLazyAvatarPhoto,
  ClearEl,
  CreateEl,
  InboxDomListenerBag,
  ResolveAvatarToneIndex,
} from './dom-helpers.js';

/** Default hover intent open delay (ms) preventing accidental flicker when sweeping across senders. */
export const DEFAULT_PERSON_HOVER_OPEN_DELAY_MS = 280; // Outlook/Teams hover-card open cadence preventing flicker

/** Default close grace period (ms) allowing pointer travel from a trigger onto the floating card. */
export const DEFAULT_PERSON_HOVER_CLOSE_DELAY_MS = 200; // generous pointer transit grace window onto the floating card

/** Duration (ms) that the green checkmark "Copied" micro-feedback remains visible after clicking Copy. */
export const PERSON_COPY_FEEDBACK_DURATION_MS = 1800; // clear, non-intrusive visual confirmation duration

/** Local controller cache TTL (ms) matching server/engine freshness window. */
const PERSON_CARD_LOCAL_CACHE_TTL_MS = 10 * 60 * 1000; // aligns local hover-card cache lifetime with server/engine 10m TTL

/** Maximum local controller cache entries retained for a mounted detail view. */
const PERSON_CARD_LOCAL_CACHE_MAX_ENTRIES = 100; // bounds in-memory entries for long-lived tabs

/** Fallback viewport width (px) when window dimensions are unavailable (e.g. headless DOM). */
const FALLBACK_VIEWPORT_WIDTH_PX = 1024; // standard desktop fallback viewport width for positioning

/** Fallback viewport height (px) when window dimensions are unavailable (e.g. headless DOM). */
const FALLBACK_VIEWPORT_HEIGHT_PX = 768; // standard desktop fallback viewport height for positioning

/** Strict safe data-URI image prefix allowlist for inline avatar images. */
const SAFE_AVATAR_DATA_URL_RE = /^data:image\/(jpeg|jpg|png|gif|webp|avif);base64,[A-Za-z0-9+/=\s]+$/i;

/** Strict safe Font Awesome icon class allowlist preventing malformed class injection. */
const SAFE_ICON_CLASS_RE = /^[a-z0-9\s-]+$/i;

/** Configuration passed into {@link MJInboxPersonHovercardController}. */
export interface InboxPersonHovercardOptions {
  /** Async resolver returning provider-enriched profile + MJ linked records for a person seed. */
  ResolvePersonProfile?: (seed: InboxPersonIdentitySeed) => Promise<InboxPersonProfileModel | null>;
  /** Optional lazy participant avatar resolver (`accountID, userIdentifier -> dataUrl | null`). */
  ResolveParticipantAvatar?: (accountID: string, userIdentifier: string) => Promise<string | null>;
  /** Optional static pre-loaded profile (used when mounted standalone with known data). */
  StaticProfile?: InboxPersonProfileModel | null;
  /** Invoked when the user clicks "Compose Email" inside the hover card. */
  OnComposeEmail?: (email: string, displayName?: string | null) => void;
  /** Invoked when the user clicks a MemberJunction linked record row. */
  OnRecordOpenRequested?: (args: RecordOpenRequestedEventArgs) => void;
  /** Optional callback notified whenever a contact field is copied to the clipboard. */
  OnFieldCopied?: (key: string, value: string) => void;
  /** Hover open intent delay in milliseconds (defaults to 280ms; focus opens immediately). */
  HoverDelayMs?: number;
  /** Close grace delay in milliseconds (defaults to 200ms). */
  CloseDelayMs?: number;
}

/** Registration descriptor binding one sender avatar, sender name, or participant chip to the card. */
export interface InboxPersonHoverTriggerBinding {
  /** Unique trigger key scoped to the DOM location (e.g. `msg-123::sender` or `part::alice@co.com`). */
  Key: string;
  /** Person identity seed extracted immediately from the message header or participant record. */
  Seed: InboxPersonIdentitySeed;
  /** Visible anchor element used for viewport positioning and ARIA linking. */
  AnchorEl: HTMLElement;
  /** Interactive element receiving hover, keyboard focus, and optional click-to-pin events. */
  HoverTargetEl: HTMLElement;
  /** Listener bag owned by the parent render cycle for deterministic cleanup. */
  Listeners: InboxDomListenerBag;
  /** Whether clicking the trigger pins the card open (defaults to `true`). */
  PinOnClick?: boolean;
}

interface LocalCachedProfileEntry {
  Profile: InboxPersonProfileModel;
  ExpiresAtMs: number;
}

/** Reusable L1 floating Outlook/Teams-grade Person Hover Card controller. */
export class MJInboxPersonHovercardController {
  private container: HTMLElement | null = null;
  private cardEl: HTMLElement | null = null;
  private liveRegionEl: HTMLElement | null = null;
  private readonly cardListeners = new InboxDomListenerBag();
  private readonly docListeners = new InboxDomListenerBag();
  private readonly triggersByKey = new Map<string, InboxPersonHoverTriggerBinding>();
  private readonly profileCache = new Map<string, LocalCachedProfileEntry>();
  private readonly copiedTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly activeCopiedKeys = new Map<string, number>();
  private readonly cardDomId = `mj-inbox-person-hc-${Math.random().toString(36).slice(2, 9)}`;

  private options: InboxPersonHovercardOptions;
  private activeKey: string | null = null;
  private activeAnchorEl: HTMLElement | null = null;
  private activeSeed: InboxPersonIdentitySeed | null = null;
  private activeProfile: InboxPersonProfileModel | null = null;
  private isLoadingProfile = false;
  private isPinned = false;
  private isPointerInsideCard = false;
  private isKeyboardFocusActive = false;
  private pointerDownPending = false;
  private isCopyingFallback = false;
  private suppressNextFocusOpen = false;
  private openTimer: ReturnType<typeof setTimeout> | null = null;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingOpenKey: string | null = null;
  private activeRequestSeq = 0;
  private isDestroyed = false;

  constructor(options: InboxPersonHovercardOptions = {}) {
    this.options = { ...options };
  }

  public Mount(container: HTMLElement): void {
    this.isDestroyed = false;
    this.container = container;
  }

  public Update(next: Partial<InboxPersonHovercardOptions>): void {
    this.options = { ...this.options, ...next };
    if (next.StaticProfile !== undefined && this.activeKey && this.activeSeed && this.cardEl) {
      this.activeProfile = next.StaticProfile;
      this.isLoadingProfile = false;
      this.renderActiveCard(true);
    }
  }

  public GetIsOpen(): boolean {
    return this.activeKey !== null && this.cardEl !== null;
  }

  public GetIsPinned(): boolean {
    return this.isPinned;
  }

  public GetActiveKey(): string | null {
    return this.activeKey;
  }

  public ClearRegisteredTriggers(): void {
    this.triggersByKey.clear();
  }

  /** Invalidate all cached person profiles (e.g. on workspace refresh or permission revocation). */
  public ClearCache(): void {
    this.profileCache.clear();
  }

  /** Register a sender avatar, sender name, or participant chip to open this person hover card. */
  public BindTrigger(binding: InboxPersonHoverTriggerBinding): void {
    if (!HasActionablePersonIdentity(binding.Seed)) {
      return;
    }
    const key = binding.Key.toLowerCase();
    this.triggersByKey.set(key, binding);

    const target = binding.HoverTargetEl;
    const pinOnClick = binding.PinOnClick !== false;
    target.dataset['personHoverTrigger'] = 'true';
    target.setAttribute('aria-haspopup', 'dialog');
    target.setAttribute('aria-expanded', String(this.activeKey === key));

    this.attachTriggerPointerListeners(binding, key, pinOnClick);
    this.attachTriggerKeyboardListeners(binding, key, pinOnClick);
  }

  /** Programmatically open the card for a registered trigger key (or direct seed + anchor). */
  public OpenForSeed(
    seed: InboxPersonIdentitySeed,
    anchorEl: HTMLElement,
    pinned = false,
    key = '__imperative__',
  ): void {
    if (this.isDestroyed || !this.container || !HasActionablePersonIdentity(seed)) {
      return;
    }
    this.cancelOpenTimer();
    this.cancelCloseTimer();
    if (this.activeAnchorEl && this.activeAnchorEl !== anchorEl) {
      this.clearAnchorAria(this.activeAnchorEl);
    }
    this.activeKey = key.toLowerCase();
    this.activeAnchorEl = anchorEl;
    this.activeSeed = { ...seed };
    this.isPinned = pinned;
    this.startLoadAndRender(seed, false);
  }

  /** Reconcile an open card after the parent thread detail re-renders. */
  public ReconcileActiveTrigger(): void {
    if (this.pendingOpenKey && !this.triggersByKey.has(this.pendingOpenKey)) {
      this.cancelOpenTimer();
    }
    if (!this.activeKey || this.activeKey === '__imperative__') return;
    const binding = this.triggersByKey.get(this.activeKey);
    if (!binding || !binding.AnchorEl.isConnected) {
      this.Close(false);
      return;
    }
    if (this.activeAnchorEl && this.activeAnchorEl !== binding.AnchorEl) {
      this.clearAnchorAria(this.activeAnchorEl);
    }
    this.activeAnchorEl = binding.AnchorEl;
    this.applyAnchorAria(binding.AnchorEl);
    if (this.cardEl) {
      this.positionCard(binding.AnchorEl.ownerDocument, this.cardEl, binding.AnchorEl);
    }
  }

  /** Close the hover card immediately and cancel any pending timers or in-flight fetches. */
  public Close(restoreFocus = false): void {
    this.cancelOpenTimer();
    this.cancelCloseTimer();
    this.clearCopiedTimers();
    this.activeCopiedKeys.clear();
    this.activeRequestSeq++;
    this.isPointerInsideCard = false;
    this.isKeyboardFocusActive = false;
    this.pointerDownPending = false;
    this.isPinned = false;
    this.isLoadingProfile = false;

    const prevAnchor = this.activeAnchorEl;
    const liveTrigger = this.getLiveTriggerEl();
    if (prevAnchor) {
      this.clearAnchorAria(prevAnchor);
    }
    this.cardListeners.Clear();
    this.docListeners.Clear();
    if (this.cardEl) {
      this.cardEl.remove();
      this.cardEl = null;
    }
    this.liveRegionEl = null;
    this.activeKey = null;
    this.activeAnchorEl = null;
    this.activeSeed = null;
    this.activeProfile = null;

    if (restoreFocus && liveTrigger && liveTrigger.isConnected) {
      this.suppressNextFocusOpen = true;
      try {
        liveTrigger.focus();
      } finally {
        this.suppressNextFocusOpen = false;
      }
    }
  }

  public Destroy(): void {
    this.isDestroyed = true;
    this.Close(false);
    this.triggersByKey.clear();
    this.profileCache.clear();
    if (this.container) {
      ClearEl(this.container);
      this.container = null;
    }
  }

  private attachTriggerPointerListeners(
    binding: InboxPersonHoverTriggerBinding,
    key: string,
    pinOnClick: boolean,
  ): void {
    const { HoverTargetEl: target, Listeners: listeners } = binding;
    const markPointerOrigin = (): void => {
      // Browser fires focus AFTER pointerdown/mousedown; flag pointer origin so the ensuing
      // focus event never falsely marks the trigger as keyboard-focused (even with PinOnClick=false).
      this.pointerDownPending = true;
      this.isKeyboardFocusActive = false;
    };
    listeners.Add(target, 'pointerdown', markPointerOrigin);
    listeners.Add(target, 'mousedown', markPointerOrigin);
    listeners.Add(target, 'mouseenter', () => {
      if (this.isPinned && this.activeKey !== key) return;
      this.scheduleOpen(key, this.getHoverDelayMs());
    });
    listeners.Add(target, 'mouseleave', () => {
      if (this.pendingOpenKey === key) {
        this.cancelOpenTimer();
      }
      if (this.isPinned) return;
      const activeEl = target.ownerDocument.activeElement;
      const focusInsideCard = Boolean(activeEl && this.cardEl?.contains(activeEl));
      const keyboardFocusedOnTrigger = activeEl === target && this.isKeyboardFocusActive;
      if (focusInsideCard || keyboardFocusedOnTrigger) {
        return;
      }
      if (this.activeKey === key) {
        this.scheduleClose();
      }
    });
    if (pinOnClick) {
      listeners.Add(target, 'click', (evt) => {
        evt.stopPropagation();
        this.pointerDownPending = false;
        this.isKeyboardFocusActive = false;
        if (this.activeKey === key && this.isPinned) {
          this.Close(false);
          return;
        }
        this.openForKey(key, true, false);
      });
    } else {
      listeners.Add(target, 'click', () => {
        this.pointerDownPending = false;
        this.isKeyboardFocusActive = false;
      });
    }
  }

  private attachTriggerKeyboardListeners(
    binding: InboxPersonHoverTriggerBinding,
    key: string,
    pinOnClick: boolean,
  ): void {
    const { HoverTargetEl: target, Listeners: listeners } = binding;
    listeners.Add(target, 'focus', () => {
      if (this.pointerDownPending) {
        this.pointerDownPending = false;
        this.isKeyboardFocusActive = false;
        return;
      }
      if (this.suppressNextFocusOpen) return;
      if (this.isPinned && this.activeKey !== key) return;
      this.isKeyboardFocusActive = true;
      this.scheduleOpen(key, 0);
    });
    listeners.Add(target, 'blur', (evt) => {
      this.isKeyboardFocusActive = false;
      if (this.isPinned) return;
      const related = (evt as FocusEvent).relatedTarget as Node | null;
      if (related && this.cardEl?.contains(related)) {
        return;
      }
      if (this.pendingOpenKey === key) {
        this.cancelOpenTimer();
      }
      if (this.activeKey === key) {
        this.scheduleClose();
      }
    });
    listeners.Add(target, 'keydown', (evt) => {
      const keyEvt = evt as KeyboardEvent;
      if (keyEvt.key === 'Escape' && (this.activeKey === key || this.pendingOpenKey === key)) {
        keyEvt.preventDefault();
        keyEvt.stopPropagation();
        this.Close(false);
        return;
      }
      if (keyEvt.key === 'ArrowDown' && this.activeKey === key && this.cardEl) {
        keyEvt.preventDefault();
        keyEvt.stopPropagation();
        this.isPinned = true;
        this.cancelCloseTimer();
        this.focusFirstInteractiveInCard();
        return;
      }
      if (pinOnClick && (keyEvt.key === 'Enter' || keyEvt.key === ' ')) {
        keyEvt.preventDefault();
        keyEvt.stopPropagation();
        if (this.activeKey === key && this.isPinned) {
          this.Close(false);
        } else {
          this.openForKey(key, true, true);
        }
      }
    });
  }

  private focusFirstInteractiveInCard(): void {
    if (!this.cardEl) return;
    const first =
      this.cardEl.querySelector<HTMLElement>(
        'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
      ) ?? this.cardEl;
    first.focus();
  }

  private getHoverDelayMs(): number {
    const raw = this.options.HoverDelayMs;
    return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0
      ? raw
      : DEFAULT_PERSON_HOVER_OPEN_DELAY_MS;
  }

  private getCloseDelayMs(): number {
    const raw = this.options.CloseDelayMs;
    return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0
      ? raw
      : DEFAULT_PERSON_HOVER_CLOSE_DELAY_MS;
  }

  private cancelOpenTimer(): void {
    if (this.openTimer !== null) {
      clearTimeout(this.openTimer);
      this.openTimer = null;
    }
    this.pendingOpenKey = null;
  }

  private cancelCloseTimer(): void {
    if (this.closeTimer !== null) {
      clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
  }

  private clearCopiedTimers(): void {
    for (const timer of this.copiedTimers.values()) {
      clearTimeout(timer);
    }
    this.copiedTimers.clear();
  }

  private scheduleOpen(key: string, delayMs: number): void {
    if (this.isDestroyed || !this.container) return;
    this.cancelCloseTimer();
    if (this.activeKey === key && this.cardEl) {
      return;
    }
    this.cancelOpenTimer();
    if (!this.triggersByKey.has(key)) return;

    const effectiveDelay = this.activeKey !== null ? 0 : delayMs;
    if (effectiveDelay <= 0) {
      this.openForKey(key, false, false);
      return;
    }
    this.pendingOpenKey = key;
    this.openTimer = setTimeout(() => {
      this.openTimer = null;
      this.pendingOpenKey = null;
      this.openForKey(key, false, false);
    }, effectiveDelay);
  }

  private scheduleClose(): void {
    if (this.isDestroyed || this.isPinned) return;
    this.cancelCloseTimer();
    const delayMs = this.getCloseDelayMs();
    if (delayMs <= 0) {
      if (!this.isPointerInsideCard && !this.isPinned) {
        this.Close(false);
      }
      return;
    }
    this.closeTimer = setTimeout(() => {
      this.closeTimer = null;
      if (!this.isPointerInsideCard && !this.isPinned) {
        this.Close(false);
      }
    }, delayMs);
  }

  private openForKey(key: string, pin: boolean, moveFocusIntoCard: boolean): void {
    if (this.isDestroyed || !this.container) return;
    const binding = this.triggersByKey.get(key);
    if (!binding || !binding.AnchorEl.isConnected) return;

    if (this.activeAnchorEl && this.activeAnchorEl !== binding.AnchorEl) {
      this.clearAnchorAria(this.activeAnchorEl);
    }
    const alreadySameCard = this.activeKey === key && this.cardEl !== null;
    this.activeKey = key;
    this.activeAnchorEl = binding.AnchorEl;
    this.activeSeed = { ...binding.Seed };
    if (pin) {
      this.isPinned = true;
    }
    if (alreadySameCard) {
      this.renderActiveCard(true);
    } else {
      this.activeCopiedKeys.clear();
      this.clearCopiedTimers();
      this.startLoadAndRender(binding.Seed, false);
    }
    if (moveFocusIntoCard) {
      this.focusFirstInteractiveInCard();
    }
  }

  private getLocalCachedProfile(lookupKey: string): InboxPersonProfileModel | null {
    const entry = this.profileCache.get(lookupKey);
    if (!entry) return null;
    if (entry.ExpiresAtMs <= Date.now()) {
      this.profileCache.delete(lookupKey);
      return null;
    }
    return entry.Profile;
  }

  private setLocalCachedProfile(lookupKey: string, profile: InboxPersonProfileModel): void {
    if (this.profileCache.has(lookupKey)) {
      this.profileCache.delete(lookupKey);
    } else if (this.profileCache.size >= PERSON_CARD_LOCAL_CACHE_MAX_ENTRIES) {
      const oldest = this.profileCache.keys().next().value;
      if (oldest !== undefined) {
        this.profileCache.delete(oldest);
      }
    }
    this.profileCache.set(lookupKey, {
      Profile: profile,
      ExpiresAtMs: Date.now() + PERSON_CARD_LOCAL_CACHE_TTL_MS,
    });
  }

  private startLoadAndRender(seed: InboxPersonIdentitySeed, isRefresh: boolean): void {
    const seq = ++this.activeRequestSeq;
    const lookupKey = NormalizePersonLookupKey(seed);

    if (this.options.StaticProfile) {
      this.activeProfile = this.options.StaticProfile;
      this.isLoadingProfile = false;
      this.renderActiveCard(isRefresh);
      return;
    }

    const cached = this.getLocalCachedProfile(lookupKey);
    if (cached) {
      this.activeProfile = cached;
      this.isLoadingProfile = false;
      this.renderActiveCard(isRefresh);
      return;
    }

    this.activeProfile = null;
    this.isLoadingProfile = Boolean(this.options.ResolvePersonProfile);
    this.renderActiveCard(isRefresh);

    if (!this.options.ResolvePersonProfile) {
      return;
    }

    void this.options
      .ResolvePersonProfile(seed)
      .then((resolved) => {
        if (this.isDestroyed || seq !== this.activeRequestSeq) return;
        if (resolved && (resolved.ProviderEnriched || resolved.LinkedRecords.length > 0)) {
          this.setLocalCachedProfile(lookupKey, resolved);
        }
        this.activeProfile = resolved;
        this.isLoadingProfile = false;
        this.renderActiveCard(true);
      })
      .catch(() => {
        if (this.isDestroyed || seq !== this.activeRequestSeq) return;
        this.activeProfile = null;
        this.isLoadingProfile = false;
        this.renderActiveCard(true);
      });
  }

  private renderActiveCard(isRefresh: boolean): void {
    if (!this.container || !this.activeAnchorEl || !this.activeSeed) return;
    const doc = this.container.ownerDocument;
    const vm = BuildPersonHovercardViewModel(this.activeSeed, this.activeProfile, this.isLoadingProfile);

    // Preserve keyboard focus across async hydration re-renders so Copy/Compose users never lose focus!
    const focusedTestId =
      this.cardEl && doc.activeElement && this.cardEl.contains(doc.activeElement)
        ? (doc.activeElement as HTMLElement).dataset['testid'] ?? null
        : null;
    const wasCardFocused = Boolean(this.cardEl && doc.activeElement === this.cardEl);

    this.cardListeners.Clear();
    this.docListeners.Clear();
    if (this.cardEl) {
      this.cardEl.remove();
      this.cardEl = null;
    }

    const card = CreateEl(doc, 'div', 'mj-inbox-person-hovercard');
    card.id = this.cardDomId;
    card.tabIndex = -1;
    card.dataset['testid'] = 'inbox-person-hovercard';
    card.dataset['pinned'] = String(this.isPinned);
    card.dataset['loading'] = String(vm.IsLoading);
    if (isRefresh) {
      card.dataset['refresh'] = 'true';
    }
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', `${vm.DisplayName} profile card`);

    card.appendChild(this.buildHeaderSection(doc, vm, this.activeSeed));
    const actionsStrip = this.buildQuickActionsStrip(doc, vm);
    if (actionsStrip) {
      card.appendChild(actionsStrip);
    }
    const detailsSection = this.buildContactDetailsSection(doc, vm);
    if (detailsSection) {
      card.appendChild(detailsSection);
    }
    if (vm.LinkedRecords.length > 0) {
      card.appendChild(this.buildLinkedRecordsSection(doc, vm.LinkedRecords));
    }

    const liveRegion = CreateEl(doc, 'span', 'mj-inbox-person-hc-sr-only');
    liveRegion.setAttribute('role', 'status');
    liveRegion.setAttribute('aria-live', 'polite');
    liveRegion.dataset['testid'] = 'inbox-person-hc-live-region';
    this.liveRegionEl = liveRegion;
    card.appendChild(liveRegion);

    this.cardEl = card;
    this.container.appendChild(card);
    this.applyAnchorAria(this.activeAnchorEl);
    this.positionCard(doc, card, this.activeAnchorEl);
    this.bindCardAndDocumentListeners(doc, card);

    if (focusedTestId) {
      this.findElementByDataTestId(card, focusedTestId)?.focus();
    } else if (wasCardFocused) {
      card.focus();
    }
  }

  /** Safely locate a child element by exact `data-testid` without selector interpolation injection/throws. */
  private findElementByDataTestId(root: HTMLElement | null, testId: string): HTMLElement | null {
    if (!root || !testId) return null;
    const candidates = root.querySelectorAll<HTMLElement>('[data-testid]');
    for (let i = 0; i < candidates.length; i++) {
      const el = candidates[i]!;
      if (el.dataset['testid'] === testId) {
        return el;
      }
    }
    return null;
  }

  private isKeyCurrentlyCopied(timerKey: string): boolean {
    const expiresAt = this.activeCopiedKeys.get(timerKey);
    if (!expiresAt) return false;
    if (expiresAt <= Date.now()) {
      this.activeCopiedKeys.delete(timerKey);
      return false;
    }
    return true;
  }

  private buildHeaderSection(
    doc: Document,
    vm: PersonHovercardViewModel,
    seed: InboxPersonIdentitySeed,
  ): HTMLElement {
    const header = CreateEl(doc, 'div', 'mj-inbox-person-hc-header');
    header.dataset['testid'] = 'inbox-person-hc-header';

    const avatar = this.buildLargeAvatar(doc, vm, seed);
    const identity = CreateEl(doc, 'div', 'mj-inbox-person-hc-identity');

    const nameRow = CreateEl(doc, 'div', 'mj-inbox-person-hc-name-row');
    const nameEl = CreateEl(doc, 'div', 'mj-inbox-person-hc-name', vm.DisplayName);
    nameEl.dataset['testid'] = 'inbox-person-hc-name';
    nameRow.appendChild(nameEl);

    if (vm.IsExternal !== null) {
      const badgeClass = vm.IsExternal
        ? 'mj-inbox-person-hc-badge mj-inbox-person-hc-badge-external'
        : 'mj-inbox-person-hc-badge mj-inbox-person-hc-badge-internal';
      const badge = CreateEl(doc, 'span', badgeClass, vm.IsExternal ? 'External' : 'Internal');
      badge.dataset['testid'] = 'inbox-person-hc-ext-badge';
      nameRow.appendChild(badge);
    }
    identity.appendChild(nameRow);

    if (vm.SubtitleLines.length > 0) {
      for (let i = 0; i < vm.SubtitleLines.length; i++) {
        const cls = i === 0 ? 'mj-inbox-person-hc-title' : 'mj-inbox-person-hc-org';
        const line = CreateEl(doc, 'div', cls, vm.SubtitleLines[i]!);
        line.dataset['testid'] = i === 0 ? 'inbox-person-hc-title' : 'inbox-person-hc-org';
        identity.appendChild(line);
      }
    } else if (vm.IsLoading) {
      const skelWrap = CreateEl(doc, 'div', 'mj-inbox-person-hc-skeleton-group');
      skelWrap.dataset['testid'] = 'inbox-person-hc-skeleton';
      skelWrap.setAttribute('aria-hidden', 'true');
      skelWrap.append(
        CreateEl(doc, 'div', 'mj-inbox-person-hc-shimmer mj-inbox-person-hc-shimmer-md'),
        CreateEl(doc, 'div', 'mj-inbox-person-hc-shimmer mj-inbox-person-hc-shimmer-sm'),
      );
      identity.appendChild(skelWrap);
    }

    if (vm.ProviderBadgeLabel) {
      const provBadge = CreateEl(doc, 'div', 'mj-inbox-person-hc-source', vm.ProviderBadgeLabel);
      provBadge.dataset['testid'] = 'inbox-person-hc-source';
      identity.appendChild(provBadge);
    }

    header.append(avatar, identity);

    if (this.isPinned) {
      const closeBtn = doc.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'mj-inbox-person-hc-close';
      closeBtn.setAttribute('aria-label', 'Close person card');
      closeBtn.dataset['testid'] = 'inbox-person-hc-close';
      const icon = CreateEl(doc, 'i', 'fa-solid fa-xmark');
      icon.setAttribute('aria-hidden', 'true');
      closeBtn.appendChild(icon);
      this.cardListeners.Add(closeBtn, 'click', (evt) => {
        evt.stopPropagation();
        this.Close(true);
      });
      header.appendChild(closeBtn);
    }

    return header;
  }

  private buildLargeAvatar(
    doc: Document,
    vm: PersonHovercardViewModel,
    seed: InboxPersonIdentitySeed,
  ): HTMLElement {
    const avatar = CreateEl(doc, 'div', 'mj-inbox-avatar mj-inbox-person-hc-avatar', vm.Initials);
    avatar.dataset['tone'] = String(ResolveAvatarToneIndex(vm.AvatarToneSeed));
    avatar.dataset['testid'] = 'inbox-person-hc-avatar';
    avatar.setAttribute('aria-hidden', 'true');

    const safeAvatarUrl = this.validateSafeAvatarUrl(vm.AvatarDataUrl);
    if (safeAvatarUrl) {
      const img = doc.createElement('img');
      img.className = 'mj-inbox-avatar-img';
      img.src = safeAvatarUrl;
      img.alt = vm.DisplayName;
      img.referrerPolicy = 'no-referrer';
      this.cardListeners.Add(img, 'error', () => {
        img.remove();
        avatar.textContent = vm.Initials;
        delete avatar.dataset['hasPhoto'];
      });
      avatar.textContent = '';
      avatar.dataset['hasPhoto'] = 'true';
      avatar.appendChild(img);
    } else if (seed.AccountID && this.options.ResolveParticipantAvatar) {
      const lookupId = vm.PrimaryEmail ?? seed.ExternalUserID ?? null;
      if (lookupId) {
        AttachLazyAvatarPhoto(
          avatar,
          seed.AccountID,
          lookupId,
          this.options.ResolveParticipantAvatar,
          vm.DisplayName,
        );
      }
    }
    return avatar;
  }

  private validateSafeAvatarUrl(raw: string | null | undefined): string | null {
    if (!raw || !raw.trim()) return null;
    const trimmed = raw.trim();
    if (SAFE_AVATAR_DATA_URL_RE.test(trimmed)) {
      return trimmed;
    }
    return ValidateSafeHttpsUrl(trimmed) ?? null;
  }

  private buildQuickActionsStrip(
    doc: Document,
    vm: PersonHovercardViewModel,
  ): HTMLElement | null {
    if (!vm.PrimaryEmail) return null;
    const email = vm.PrimaryEmail;
    const strip = CreateEl(doc, 'div', 'mj-inbox-person-hc-actions');
    strip.dataset['testid'] = 'inbox-person-hc-actions';

    if (this.options.OnComposeEmail) {
      const composeBtn = doc.createElement('button');
      composeBtn.type = 'button';
      composeBtn.className = 'mj-inbox-person-hc-action-btn mj-inbox-person-hc-action-primary';
      composeBtn.dataset['testid'] = 'inbox-person-hc-compose';
      const icon = CreateEl(doc, 'i', 'fa-regular fa-paper-plane');
      icon.setAttribute('aria-hidden', 'true');
      composeBtn.append(icon, CreateEl(doc, 'span', undefined, 'Compose Email'));
      this.cardListeners.Add(composeBtn, 'click', (evt) => {
        evt.stopPropagation();
        this.options.OnComposeEmail?.(email, vm.DisplayName);
        this.Close(false);
      });
      strip.appendChild(composeBtn);
    }

    const isCopied = this.isKeyCurrentlyCopied('quick-email');
    const copyBtn = doc.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'mj-inbox-person-hc-action-btn';
    copyBtn.dataset['testid'] = 'inbox-person-hc-copy-email-action';
    if (isCopied) copyBtn.dataset['copied'] = 'true';
    const copyIcon = CreateEl(doc, 'i', isCopied ? 'fa-solid fa-check' : 'fa-regular fa-copy');
    copyIcon.setAttribute('aria-hidden', 'true');
    const copyLabel = CreateEl(doc, 'span', undefined, isCopied ? 'Copied' : 'Copy Email');
    copyBtn.append(copyIcon, copyLabel);
    this.cardListeners.Add(copyBtn, 'click', (evt) => {
      evt.stopPropagation();
      void this.copyToClipboard(doc, 'quick-email', 'Email', email, copyBtn, copyIcon, copyLabel, 'Copy Email');
    });
    strip.appendChild(copyBtn);

    return strip;
  }

  private buildContactDetailsSection(
    doc: Document,
    vm: PersonHovercardViewModel,
  ): HTMLElement | null {
    if (vm.CopyableFields.length === 0 && !vm.IsLoading) {
      return null;
    }
    const section = CreateEl(doc, 'div', 'mj-inbox-person-hc-section');
    section.dataset['testid'] = 'inbox-person-hc-details';

    const list = CreateEl(doc, 'div', 'mj-inbox-person-hc-details-list');
    for (let i = 0; i < vm.CopyableFields.length; i++) {
      list.appendChild(this.buildCopyableDetailRow(doc, vm.CopyableFields[i]!, i));
    }

    if (vm.IsLoading) {
      const loadingRow = CreateEl(doc, 'div', 'mj-inbox-person-hc-detail-skeleton');
      loadingRow.dataset['testid'] = 'inbox-person-hc-details-skeleton';
      loadingRow.setAttribute('aria-hidden', 'true');
      loadingRow.appendChild(CreateEl(doc, 'div', 'mj-inbox-person-hc-shimmer mj-inbox-person-hc-shimmer-lg'));
      list.appendChild(loadingRow);
    }

    section.appendChild(list);
    return section;
  }

  private buildCopyableDetailRow(
    doc: Document,
    field: InboxPersonCopyableField,
    index: number,
  ): HTMLElement {
    const row = CreateEl(doc, 'div', 'mj-inbox-person-hc-detail-row');
    row.dataset['testid'] = `inbox-person-hc-field-${field.Key}`;
    row.dataset['fieldKey'] = field.Key;

    const iconWrap = CreateEl(doc, 'span', 'mj-inbox-person-hc-detail-icon');
    const icon = CreateEl(doc, 'i', field.IconClass);
    icon.setAttribute('aria-hidden', 'true');
    iconWrap.appendChild(icon);

    const textCol = CreateEl(doc, 'div', 'mj-inbox-person-hc-detail-text');
    textCol.append(
      CreateEl(doc, 'span', 'mj-inbox-person-hc-detail-label', field.Label),
      CreateEl(doc, 'span', 'mj-inbox-person-hc-detail-value', field.Value),
    );
    textCol.title = field.Value;

    const timerKey = `${field.Key}-${index}`;
    const isCopied = this.isKeyCurrentlyCopied(timerKey);
    const copyBtn = doc.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'mj-inbox-person-hc-copy-btn';
    copyBtn.setAttribute('aria-label', `Copy ${field.Label}: ${field.Value}`);
    copyBtn.title = `Copy ${field.Label}`;
    copyBtn.dataset['testid'] = `inbox-person-hc-copy-${field.Key}-${index}`;
    if (isCopied) copyBtn.dataset['copied'] = 'true';

    const copyIcon = CreateEl(doc, 'i', isCopied ? 'fa-solid fa-check' : 'fa-regular fa-copy');
    copyIcon.setAttribute('aria-hidden', 'true');
    const copyText = CreateEl(doc, 'span', 'mj-inbox-person-hc-copy-label', isCopied ? 'Copied' : 'Copy');
    copyBtn.append(copyIcon, copyText);

    this.cardListeners.Add(copyBtn, 'click', (evt) => {
      evt.stopPropagation();
      void this.copyToClipboard(doc, timerKey, field.Label, field.Value, copyBtn, copyIcon, copyText, 'Copy');
    });

    row.append(iconWrap, textCol, copyBtn);
    return row;
  }

  private buildLinkedRecordsSection(
    doc: Document,
    records: ReadonlyArray<InboxPersonLinkedRecord>,
  ): HTMLElement {
    const section = CreateEl(doc, 'div', 'mj-inbox-person-hc-section mj-inbox-person-hc-records-section');
    section.dataset['testid'] = 'inbox-person-hc-records';

    const head = CreateEl(doc, 'div', 'mj-inbox-person-hc-section-head');
    const headTitle = CreateEl(doc, 'span', 'mj-inbox-person-hc-section-title');
    const headIcon = CreateEl(doc, 'i', 'fa-solid fa-database');
    headIcon.setAttribute('aria-hidden', 'true');
    headTitle.append(headIcon, doc.createTextNode('MemberJunction Records'));
    const countBadge = CreateEl(doc, 'span', 'mj-inbox-person-hc-count', String(records.length));
    head.append(headTitle, countBadge);
    section.appendChild(head);

    const list = CreateEl(doc, 'div', 'mj-inbox-person-hc-records-list');
    for (const rec of records) {
      list.appendChild(this.buildLinkedRecordButton(doc, rec));
    }
    section.appendChild(list);
    return section;
  }

  private buildLinkedRecordButton(doc: Document, rec: InboxPersonLinkedRecord): HTMLButtonElement {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'mj-inbox-person-hc-record-btn';
    btn.dataset['testid'] = `inbox-person-hc-record-${rec.RecordID}`;
    btn.dataset['entityName'] = rec.EntityName;
    btn.dataset['recordId'] = rec.RecordID;

    const iconClass =
      rec.Icon && SAFE_ICON_CLASS_RE.test(rec.Icon.trim())
        ? rec.Icon.trim()
        : 'fa-solid fa-address-card';
    const iconWrap = CreateEl(doc, 'span', 'mj-inbox-person-hc-record-icon');
    const icon = CreateEl(doc, 'i', iconClass);
    icon.setAttribute('aria-hidden', 'true');
    iconWrap.appendChild(icon);

    const meta = CreateEl(doc, 'span', 'mj-inbox-person-hc-record-meta');
    meta.appendChild(CreateEl(doc, 'span', 'mj-inbox-person-hc-record-name', rec.DisplayName));
    const subText = rec.Subtitle ? `${rec.EntityName} · ${rec.Subtitle}` : rec.EntityName;
    meta.appendChild(CreateEl(doc, 'span', 'mj-inbox-person-hc-record-sub', subText));

    const openCue = CreateEl(doc, 'span', 'mj-inbox-person-hc-record-open');
    openCue.append(
      CreateEl(doc, 'span', undefined, 'Open Record'),
      CreateEl(doc, 'i', 'fa-solid fa-arrow-right'),
    );

    btn.append(iconWrap, meta, openCue);
    this.cardListeners.Add(btn, 'click', (evt) => {
      evt.stopPropagation();
      const mouseEvt = evt as MouseEvent;
      const openInNewTab = Boolean(mouseEvt.metaKey || mouseEvt.ctrlKey);
      this.options.OnRecordOpenRequested?.(
        new RecordOpenRequestedEventArgs(rec.EntityName, rec.RecordID, null, openInNewTab),
      );
      this.Close(false);
    });
    return btn;
  }

  private async copyToClipboard(
    doc: Document,
    timerKey: string,
    label: string,
    value: string,
    buttonEl: HTMLButtonElement,
    iconEl: HTMLElement,
    textEl: HTMLElement,
    defaultLabel: string,
  ): Promise<void> {
    const copied = await this.writeClipboardText(doc, value);
    if (!copied || this.isDestroyed) return;

    const prevTimer = this.copiedTimers.get(timerKey);
    if (prevTimer) clearTimeout(prevTimer);

    const testId = buttonEl.dataset['testid'] ?? null;
    this.activeCopiedKeys.set(timerKey, Date.now() + PERSON_COPY_FEEDBACK_DURATION_MS);
    buttonEl.dataset['copied'] = 'true';
    iconEl.className = 'fa-solid fa-check';
    textEl.textContent = 'Copied';
    if (this.liveRegionEl) {
      this.liveRegionEl.textContent = `Copied ${label}`;
    }
    this.options.OnFieldCopied?.(timerKey, value);

    const timer = setTimeout(() => {
      this.copiedTimers.delete(timerKey);
      this.activeCopiedKeys.delete(timerKey);
      if (this.isDestroyed) return;
      // Locate either original button or freshly refreshed button matching testId safely.
      const liveBtn = buttonEl.isConnected
        ? buttonEl
        : testId
          ? (this.findElementByDataTestId(this.cardEl, testId) as HTMLButtonElement | null)
          : null;
      if (!liveBtn) return;
      delete liveBtn.dataset['copied'];
      const liveIcon = liveBtn.querySelector('i');
      const liveText = liveBtn.querySelector('span');
      if (liveIcon) liveIcon.className = 'fa-regular fa-copy';
      if (liveText) liveText.textContent = defaultLabel;
    }, PERSON_COPY_FEEDBACK_DURATION_MS);
    this.copiedTimers.set(timerKey, timer);
  }

  private async writeClipboardText(doc: Document, value: string): Promise<boolean> {
    try {
      const nav = doc.defaultView?.navigator ?? (typeof navigator !== 'undefined' ? navigator : undefined);
      if (nav?.clipboard && typeof nav.clipboard.writeText === 'function') {
        await nav.clipboard.writeText(value);
        return true;
      }
    } catch {
      // Fall back to execCommand below.
    }
    const prevActive = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
    this.isCopyingFallback = true;
    try {
      const ta = doc.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', 'true');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      doc.body.appendChild(ta);
      ta.select();
      const ok = typeof doc.execCommand === 'function' ? doc.execCommand('copy') : false;
      ta.remove();
      return ok;
    } catch {
      return false;
    } finally {
      if (prevActive && prevActive.isConnected) {
        prevActive.focus();
      }
      this.isCopyingFallback = false;
    }
  }

  private positionCard(doc: Document, card: HTMLElement, anchorEl: HTMLElement): void {
    const win = doc.defaultView;
    const anchorRect = anchorEl.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const pos = ComputePersonHovercardPosition(
      anchorRect,
      { width: cardRect.width, height: cardRect.height },
      {
        width: win?.innerWidth ?? FALLBACK_VIEWPORT_WIDTH_PX,
        height: win?.innerHeight ?? FALLBACK_VIEWPORT_HEIGHT_PX,
      },
    );
    card.style.left = `${pos.Left}px`;
    card.style.top = `${pos.Top}px`;
    card.dataset['placement'] = pos.Placement;
    card.dataset['align'] = pos.HorizontalAlign;
  }

  private applyAnchorAria(anchorEl: HTMLElement): void {
    anchorEl.setAttribute('aria-haspopup', 'dialog');
    anchorEl.setAttribute('aria-expanded', 'true');
    anchorEl.setAttribute('aria-controls', this.cardDomId);
  }

  private clearAnchorAria(anchorEl: HTMLElement): void {
    if (anchorEl.getAttribute('aria-controls') === this.cardDomId) {
      anchorEl.removeAttribute('aria-controls');
    }
    if (anchorEl.hasAttribute('aria-expanded')) {
      anchorEl.setAttribute('aria-expanded', 'false');
    }
  }

  private getLiveTriggerEl(): HTMLElement | null {
    if (!this.activeKey) return this.activeAnchorEl;
    return this.triggersByKey.get(this.activeKey)?.HoverTargetEl ?? this.activeAnchorEl;
  }

  private bindCardAndDocumentListeners(doc: Document, card: HTMLElement): void {
    this.cardListeners.Add(card, 'mouseenter', () => {
      this.isPointerInsideCard = true;
      this.cancelCloseTimer();
    });
    this.cardListeners.Add(card, 'mouseleave', () => {
      this.isPointerInsideCard = false;
      if (!this.isPinned) {
        this.scheduleClose();
      }
    });
    this.cardListeners.Add(card, 'focusin', () => {
      this.cancelCloseTimer();
    });
    this.cardListeners.Add(card, 'focusout', (evt) => {
      if (this.isCopyingFallback) return;
      const related = (evt as FocusEvent).relatedTarget as Node | null;
      const liveTrigger = this.getLiveTriggerEl();
      if (related && (card.contains(related) || (liveTrigger && liveTrigger.contains(related)))) {
        return;
      }
      if (this.isPinned) {
        // When Tab / Shift+Tab explicitly moves focus to another element outside a pinned dialog,
        // close cleanly so keyboard users are never left with an orphaned floating dialog.
        if (related) {
          this.Close(false);
        }
        return;
      }
      this.scheduleClose();
    });
    this.cardListeners.Add(card, 'keydown', (evt) => {
      if ((evt as KeyboardEvent).key === 'Escape') {
        evt.preventDefault();
        evt.stopPropagation();
        this.Close(true);
      }
    });

    this.docListeners.Add(doc, 'keydown', (evt) => {
      if ((evt as KeyboardEvent).key === 'Escape' && this.cardEl) {
        evt.preventDefault();
        evt.stopPropagation();
        this.Close(true);
      }
    });
    this.docListeners.Add(doc, 'mousedown', (evt) => {
      const target = evt.target as Node | null;
      if (!target || !this.cardEl) return;
      const liveTrigger = this.getLiveTriggerEl();
      if (this.cardEl.contains(target) || (liveTrigger && liveTrigger.contains(target))) {
        return;
      }
      this.Close(false);
    });

    // Reposition open/pinned card on scroll & resize so it never drifts away from its anchor!
    const reposition = (): void => {
      if (this.isDestroyed || !this.cardEl || !this.activeAnchorEl) return;
      if (!this.activeAnchorEl.isConnected) {
        this.Close(false);
        return;
      }
      this.positionCard(doc, this.cardEl, this.activeAnchorEl);
    };
    const win = doc.defaultView;
    if (win) {
      this.docListeners.Add(win, 'resize', reposition, { passive: true });
      this.docListeners.Add(win, 'scroll', reposition, { capture: true, passive: true });
    } else {
      this.docListeners.Add(doc, 'scroll', reposition, { capture: true, passive: true });
    }
  }
}
