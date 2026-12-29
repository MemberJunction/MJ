/**
 * Shared L1 Smart Recipient Autocomplete Listbox & Keyboard Navigation Controller.
 * Used identically by `MJInboxComposeModalController` (`To`/`CC`/`BCC`) and
 * `MJInboxComposerController` (`To`/`Cc`/`Forward To`) for:
 * - Avatar initials circle + Display Name + Email/Handle + Source hint pill (`Recent` / `Directory`)
 * - Full ARIA listbox keyboard navigation (`ArrowDown`, `ArrowUp`, `Enter`, `Tab`, `Escape`)
 * - Exact preservation of existing `data-testid` contracts
 */

import { ExtractRecipientInitials } from '../engines/compose-reply.engine.js';
import type { InboxRecipientCandidate } from '../types/inbox-models.js';
import {
  ClearEl,
  CreateBtn,
  CreateEl,
  FormatFriendlyEntityName,
  type InboxDomListenerBag,
} from './dom-helpers.js';

/** Mutable UI state tracked per recipient autocomplete input. */
export interface RecipientAutocompleteState {
  ActiveIndex: number;
  VisibleMatches: InboxRecipientCandidate[];
  IsDismissed: boolean;
}

/** Create a clean initial {@link RecipientAutocompleteState}. */
export function CreateRecipientAutocompleteState(): RecipientAutocompleteState {
  return {
    ActiveIndex: -1,
    VisibleMatches: [],
    IsDismissed: false,
  };
}

/** Configuration for rendering a smart recipient autocomplete dropdown. */
export interface RenderRecipientAutocompleteOptions {
  Document: Document;
  Host: HTMLElement;
  InputEl: HTMLInputElement | null;
  Listeners: InboxDomListenerBag;
  State: RecipientAutocompleteState;
  Matches: ReadonlyArray<InboxRecipientCandidate>;
  ListboxId: string;
  ListTestId: string;
  BuildItemTestId: (candidate: InboxRecipientCandidate) => string;
  OnSelect: (candidate: InboxRecipientCandidate) => void;
}

/**
 * Render the smart recipient autocomplete dropdown (`role="listbox"`) with avatar initials,
 * display name, email/handle, and `Recent` / `Directory` source hint pill.
 */
export function RenderRecipientAutocompleteList(
  options: RenderRecipientAutocompleteOptions,
): void {
  const { Document: doc, Host, InputEl, Listeners, State, Matches } = options;
  Listeners.Clear();
  ClearEl(Host);

  if (State.IsDismissed || Matches.length === 0) {
    State.VisibleMatches = [];
    State.ActiveIndex = -1;
    updateInputAria(InputEl, false, options.ListboxId, null);
    return;
  }

  State.VisibleMatches = [...Matches];
  if (State.ActiveIndex >= Matches.length) {
    State.ActiveIndex = 0;
  }
  if (State.ActiveIndex < 0) {
    State.ActiveIndex = 0;
  }

  const list = CreateEl(doc, 'div', 'mj-inbox-recipient-suggestions');
  list.id = options.ListboxId;
  list.setAttribute('role', 'listbox');
  list.dataset['testid'] = options.ListTestId;

  for (let i = 0; i < Matches.length; i++) {
    const candidate = Matches[i]!;
    const isActive = i === State.ActiveIndex;
    const optionId = `${options.ListboxId}-opt-${i}`;
    const btn = buildSuggestionOptionButton(doc, candidate, optionId, isActive, options.BuildItemTestId(candidate));

    Listeners.Add(btn, 'mouseenter', () => {
      if (State.ActiveIndex !== i) {
        State.ActiveIndex = i;
        syncActiveOptionHighlight(list, InputEl, i, options.ListboxId);
      }
    });
    Listeners.Add(btn, 'mousedown', (evt) => {
      evt.preventDefault();
      options.OnSelect(candidate);
    });
    Listeners.Add(btn, 'click', () => {
      options.OnSelect(candidate);
    });
    list.appendChild(btn);
  }

  Host.appendChild(list);
  updateInputAria(
    InputEl,
    true,
    options.ListboxId,
    State.ActiveIndex >= 0 ? `${options.ListboxId}-opt-${State.ActiveIndex}` : null,
  );
}

/**
 * Handle `ArrowDown`, `ArrowUp`, `Enter`, `Tab`, and `Escape` for a smart recipient input.
 * Returns `true` when the keydown event was fully handled by the autocomplete dropdown.
 */
export function HandleRecipientAutocompleteKeyDown(
  keyEvt: KeyboardEvent,
  state: RecipientAutocompleteState,
  host: HTMLElement | null,
  inputEl: HTMLInputElement | null,
  listboxId: string,
  callbacks: {
    OnSelect: (candidate: InboxRecipientCandidate) => void;
    OnDismiss: () => void;
  },
): boolean {
  const count = state.VisibleMatches.length;
  if (count === 0 || state.IsDismissed) {
    return false;
  }
  const listEl = host?.querySelector<HTMLElement>('[role="listbox"]') ?? null;

  if (keyEvt.key === 'ArrowDown') {
    keyEvt.preventDefault();
    state.ActiveIndex = state.ActiveIndex < 0 ? 0 : (state.ActiveIndex + 1) % count;
    if (listEl) syncActiveOptionHighlight(listEl, inputEl, state.ActiveIndex, listboxId);
    return true;
  }
  if (keyEvt.key === 'ArrowUp') {
    keyEvt.preventDefault();
    state.ActiveIndex = state.ActiveIndex <= 0 ? count - 1 : state.ActiveIndex - 1;
    if (listEl) syncActiveOptionHighlight(listEl, inputEl, state.ActiveIndex, listboxId);
    return true;
  }
  if (keyEvt.key === 'Escape') {
    keyEvt.preventDefault();
    keyEvt.stopPropagation();
    state.IsDismissed = true;
    state.VisibleMatches = [];
    state.ActiveIndex = -1;
    updateInputAria(inputEl, false, listboxId, null);
    callbacks.OnDismiss();
    return true;
  }
  if (keyEvt.key === 'Enter' || keyEvt.key === 'Tab') {
    const activeIdx = state.ActiveIndex >= 0 && state.ActiveIndex < count ? state.ActiveIndex : 0;
    const activeCandidate = state.VisibleMatches[activeIdx];
    const typed = (inputEl?.value ?? '').trim();
    // If user typed a comma/semicolon multi-address string or an explicit exact email not matching
    // the active candidate's address, allow freeform commit on Enter (while Tab still accepts suggestion).
    const looksLikeExplicitEmail = typed.includes('@') && typed.includes('.') && !typed.includes(' ');
    const exactMatch = activeCandidate && activeCandidate.Address.trim().toLowerCase() === typed.toLowerCase();
    if (activeCandidate && (keyEvt.key === 'Tab' || !looksLikeExplicitEmail || exactMatch)) {
      keyEvt.preventDefault();
      callbacks.OnSelect(activeCandidate);
      return true;
    }
  }
  return false;
}

function buildSuggestionOptionButton(
  doc: Document,
  candidate: InboxRecipientCandidate,
  optionId: string,
  isActive: boolean,
  testId: string,
): HTMLButtonElement {
  const btn = CreateBtn(doc, 'mj-inbox-suggestion-btn', '', testId);
  btn.id = optionId;
  btn.setAttribute('role', 'option');
  btn.setAttribute('aria-selected', String(isActive));
  if (isActive) {
    btn.dataset['active'] = 'true';
  }

  const avatar = CreateEl(
    doc,
    'span',
    'mj-inbox-suggest-avatar',
    ExtractRecipientInitials(candidate.Name, candidate.Address),
  );
  avatar.setAttribute('aria-hidden', 'true');

  const main = CreateEl(doc, 'span', 'mj-inbox-suggest-main');
  const displayName = candidate.Name.trim() || candidate.Address;
  main.appendChild(CreateEl(doc, 'span', 'mj-inbox-suggest-name', displayName));

  const friendlyEntity = candidate.EntityName ? FormatFriendlyEntityName(candidate.EntityName) : '';
  const org = candidate.Organization?.trim() ?? '';
  const metaParts: string[] = [candidate.Address];
  if (org && org.toLowerCase() !== 'directory') {
    metaParts.push(org);
  } else if (friendlyEntity && !org.toLowerCase().includes(friendlyEntity.toLowerCase())) {
    metaParts.push(friendlyEntity);
  }
  main.appendChild(CreateEl(doc, 'span', 'mj-inbox-suggest-email', metaParts.join(' · ')));

  const badges = CreateEl(doc, 'span', 'mj-inbox-suggest-badges');
  const sourceLabel = candidate.Source ?? (candidate.EntityName || candidate.Organization ? 'Directory' : null);
  if (sourceLabel) {
    const pill = CreateEl(doc, 'span', 'mj-inbox-suggest-source', sourceLabel);
    pill.dataset['source'] = sourceLabel;
    badges.appendChild(pill);
  }
  if (candidate.IsExternal) {
    const ext = CreateEl(doc, 'span', 'mj-inbox-suggest-ext', 'External');
    badges.appendChild(ext);
  }

  btn.append(avatar, main, badges);
  return btn;
}

function syncActiveOptionHighlight(
  listEl: HTMLElement,
  inputEl: HTMLInputElement | null,
  activeIndex: number,
  listboxId: string,
): void {
  const options = listEl.querySelectorAll<HTMLElement>('[role="option"]');
  for (let i = 0; i < options.length; i++) {
    const el = options[i]!;
    const active = i === activeIndex;
    el.setAttribute('aria-selected', String(active));
    if (active) {
      el.dataset['active'] = 'true';
    } else {
      delete el.dataset['active'];
    }
  }
  updateInputAria(
    inputEl,
    options.length > 0,
    listboxId,
    activeIndex >= 0 && activeIndex < options.length ? `${listboxId}-opt-${activeIndex}` : null,
  );
}

function updateInputAria(
  inputEl: HTMLInputElement | null,
  expanded: boolean,
  listboxId: string,
  activeDescendantId: string | null,
): void {
  if (!inputEl) return;
  inputEl.setAttribute('role', 'combobox');
  inputEl.setAttribute('aria-autocomplete', 'list');
  inputEl.setAttribute('aria-expanded', String(expanded));
  inputEl.setAttribute('aria-controls', listboxId);
  if (activeDescendantId) {
    inputEl.setAttribute('aria-activedescendant', activeDescendantId);
  } else {
    inputEl.removeAttribute('aria-activedescendant');
  }
}
