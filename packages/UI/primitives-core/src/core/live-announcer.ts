/**
 * Shared singleton live-region announcer across all MJ UI Primitives and L1-L3 Display Widgets (A1-A4).
 *
 * Guarantees at most ONE polite and ONE assertive visually-hidden live region per `Document`.
 * Clears and writes across animation frame / microtask timer boundaries so repeated identical
 * announcements are never dropped by NVDA, JAWS, or VoiceOver.
 *
 * Zero framework dependencies; uses the P1 `document-seam.ts` abstraction so core and React Native
 * remain completely DOM-free.
 */

import {
  ResolveDocument,
  type StructuralDocument,
  type StructuralElement,
} from './document-seam.js';

/** Supported ARIA live politeness channels. */
export type LivePoliteness = 'polite' | 'assertive';

/** Payload delivered to announcement subscribers (e.g., React `OnAnnouncement` bridges and tests). */
export interface LiveAnnouncementEvent {
  readonly Message: string;
  readonly Politeness: LivePoliteness;
  readonly Source?: object;
}

/** Callback invoked whenever an announcement is issued on a document. */
export type LiveAnnouncementListener = (event: LiveAnnouncementEvent) => void;

interface GlobalWithAnimationFrame {
  requestAnimationFrame?: (cb: () => void) => number;
  cancelAnimationFrame?: (id: number) => void;
}

const POLITE_REGION_ID = 'mj-live-announcer-polite';
const ASSERTIVE_REGION_ID = 'mj-live-announcer-assertive';
const ANNOUNCE_WRITE_DELAY_MS = 16; // Single-frame delay ensuring AT detects text clearing before re-writing identical text

interface ChannelState {
  Region: StructuralElement | null;
  LastMessage: string;
  PendingMessages: string[];
  PendingTimer: ReturnType<typeof setTimeout> | null;
  PendingRafId: number | null;
}

interface DocumentAnnouncerState {
  Channels: Record<LivePoliteness, ChannelState>;
  Listeners: Set<LiveAnnouncementListener>;
}

const documentStates = new WeakMap<StructuralDocument, DocumentAnnouncerState>();
const headlessListeners = new Set<LiveAnnouncementListener>();
const headlessLastMessage: Record<LivePoliteness, string> = { polite: '', assertive: '' };

function createChannelState(): ChannelState {
  return {
    Region: null,
    LastMessage: '',
    PendingMessages: [],
    PendingTimer: null,
    PendingRafId: null,
  };
}

function getDocumentState(doc: StructuralDocument): DocumentAnnouncerState {
  let state = documentStates.get(doc);
  if (!state) {
    state = {
      Channels: {
        polite: createChannelState(),
        assertive: createChannelState(),
      },
      Listeners: new Set(),
    };
    documentStates.set(doc, state);
  }
  return state;
}

function applySrOnlyInlineStyles(el: StructuralElement): void {
  if (!el.style) return;
  el.style.position = 'absolute';
  el.style.width = '1px';
  el.style.height = '1px';
  el.style.padding = '0';
  el.style.margin = '-1px';
  el.style.overflow = 'hidden';
  el.style.clip = 'rect(0, 0, 0, 0)';
  el.style.clipPath = 'inset(50%)';
  el.style.whiteSpace = 'nowrap';
  el.style.border = '0';
}

function cancelScheduledWrite(channel: ChannelState): void {
  if (channel.PendingTimer !== null) {
    clearTimeout(channel.PendingTimer);
    channel.PendingTimer = null;
  }
  const rafHost = globalThis as GlobalWithAnimationFrame;
  if (channel.PendingRafId !== null && typeof rafHost.cancelAnimationFrame === 'function') {
    rafHost.cancelAnimationFrame(channel.PendingRafId);
    channel.PendingRafId = null;
  }
}

/**
 * Ensures the singleton visually-hidden live region for `politeness` exists on `doc.body`
 * (at most one polite and one assertive region per Document). Returns `null` when DOM is unavailable.
 */
export function EnsureLiveAnnouncerRegion(
  politeness: LivePoliteness = 'polite',
  providedDoc?: StructuralDocument | null,
): StructuralElement | null {
  const doc = ResolveDocument(providedDoc);
  if (!doc || !doc.body) {
    return null;
  }
  const state = getDocumentState(doc);
  const channel = state.Channels[politeness];
  if (channel.Region && channel.Region.isConnected !== false) {
    return channel.Region;
  }

  const regionId = politeness === 'assertive' ? ASSERTIVE_REGION_ID : POLITE_REGION_ID;
  const existing = doc.getElementById(regionId) as StructuralElement | null;
  if (existing && existing.isConnected !== false) {
    channel.Region = existing;
    return existing;
  }

  const region = doc.createElement('div');
  region.id = regionId;
  region.setAttribute?.('role', politeness === 'assertive' ? 'alert' : 'status');
  region.setAttribute?.('aria-live', politeness);
  region.setAttribute?.('aria-atomic', 'true');
  region.setAttribute?.('data-mj-live-announcer', politeness);
  applySrOnlyInlineStyles(region);
  doc.body.appendChild(region);
  channel.Region = region;
  return region;
}

/**
 * Announces a status or alert message via the document-level singleton live region.
 * Clears existing text and writes across an animation-frame / timeout boundary so repeated
 * identical announcements are reliably spoken by screen readers (NVDA, JAWS, VoiceOver).
 */
export function AnnounceLive(
  message: string,
  politeness: LivePoliteness = 'polite',
  providedDoc?: StructuralDocument | null,
  source?: object,
): void {
  const normalized = message.trim();
  if (!normalized) {
    return;
  }

  const doc = ResolveDocument(providedDoc);
  const event: LiveAnnouncementEvent = source !== undefined
    ? { Message: normalized, Politeness: politeness, Source: source }
    : { Message: normalized, Politeness: politeness };

  if (!doc || !doc.body) {
    headlessLastMessage[politeness] = normalized;
    for (const listener of headlessListeners) {
      listener(event);
    }
    return;
  }

  const state = getDocumentState(doc);
  const channel = state.Channels[politeness];
  const region = EnsureLiveAnnouncerRegion(politeness, doc);
  channel.LastMessage = normalized;

  for (const listener of state.Listeners) {
    listener(event);
  }

  if (!region) {
    return;
  }

  cancelScheduledWrite(channel);
  // Step 1: Clear so screen readers treat an identical follow-up message as a fresh mutation.
  region.textContent = '';
  // Queue distinct messages arriving in the same flush window so none (e.g. CancelReason) are dropped.
  if (channel.PendingMessages[channel.PendingMessages.length - 1] !== normalized) {
    channel.PendingMessages.push(normalized);
  }
  const combined = channel.PendingMessages.join('. ');
  channel.LastMessage = combined;

  const commitWrite = (): void => {
    channel.PendingTimer = null;
    channel.PendingRafId = null;
    if (channel.PendingMessages.length > 0 && channel.Region) {
      channel.Region.textContent = channel.PendingMessages.join('. ');
      channel.PendingMessages = [];
    }
  };

  const rafHost = globalThis as GlobalWithAnimationFrame;
  if (typeof rafHost.requestAnimationFrame === 'function') {
    channel.PendingRafId = rafHost.requestAnimationFrame(() => {
      channel.PendingRafId = null;
      channel.PendingTimer = setTimeout(commitWrite, ANNOUNCE_WRITE_DELAY_MS);
    });
  } else {
    channel.PendingTimer = setTimeout(commitWrite, ANNOUNCE_WRITE_DELAY_MS);
  }
}

/**
 * Synchronously flushes any queued live-region text write for deterministic testing.
 */
export function FlushLiveAnnouncements(providedDoc?: StructuralDocument | null): void {
  const doc = ResolveDocument(providedDoc);
  if (!doc) return;
  const state = documentStates.get(doc);
  if (!state) return;
  for (const politeness of ['polite', 'assertive'] as const) {
    const channel = state.Channels[politeness];
    cancelScheduledWrite(channel);
    if (channel.PendingMessages.length > 0 && channel.Region) {
      channel.Region.textContent = channel.PendingMessages.join('. ');
      channel.PendingMessages = [];
    }
  }
}

/**
 * Returns the most recent announced message for the given politeness channel.
 */
export function GetLastLiveAnnouncement(
  politeness: LivePoliteness = 'polite',
  providedDoc?: StructuralDocument | null,
): string {
  const doc = ResolveDocument(providedDoc);
  if (!doc) {
    return headlessLastMessage[politeness];
  }
  const state = documentStates.get(doc);
  return state ? state.Channels[politeness].LastMessage : '';
}

/**
 * Subscribes to announcements issued on `providedDoc` (or the ambient document).
 * Returns an unsubscribe function.
 */
export function SubscribeAnnouncements(
  listener: LiveAnnouncementListener,
  providedDoc?: StructuralDocument | null,
): () => void {
  const doc = ResolveDocument(providedDoc);
  if (!doc || !doc.body) {
    headlessListeners.add(listener);
    return () => {
      headlessListeners.delete(listener);
    };
  }
  const state = getDocumentState(doc);
  state.Listeners.add(listener);
  return () => {
    state.Listeners.delete(listener);
  };
}

/**
 * Clears any active text and cancels pending writes on the document's live regions.
 */
export function ClearLiveAnnouncements(providedDoc?: StructuralDocument | null): void {
  const doc = ResolveDocument(providedDoc);
  if (!doc) {
    headlessLastMessage.polite = '';
    headlessLastMessage.assertive = '';
    return;
  }
  const state = documentStates.get(doc);
  if (!state) return;
  for (const politeness of ['polite', 'assertive'] as const) {
    const channel = state.Channels[politeness];
    cancelScheduledWrite(channel);
    channel.PendingMessages = [];
    channel.LastMessage = '';
    if (channel.Region) {
      channel.Region.textContent = '';
    }
  }
}

/**
 * Removes the singleton live-region nodes created for `doc` and resets internal state (mainly for test teardown).
 */
export function DisposeLiveAnnouncer(providedDoc?: StructuralDocument | null): void {
  const doc = ResolveDocument(providedDoc);
  if (!doc) return;
  const state = documentStates.get(doc);
  if (!state) return;
  for (const politeness of ['polite', 'assertive'] as const) {
    const channel = state.Channels[politeness];
    cancelScheduledWrite(channel);
    channel.Region?.remove?.();
    channel.Region = null;
    channel.PendingMessages = [];
    channel.LastMessage = '';
  }
  state.Listeners.clear();
  documentStates.delete(doc);
}
