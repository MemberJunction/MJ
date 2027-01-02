/**
 * Pure L0 Left Navigation Rail helpers: primary/secondary view taxonomy, monochrome Font Awesome
 * icon mapping, account-identity channel grouping, hierarchy expansion state normalization,
 * and settings tooltip formatting. Zero framework, zero DOM, zero MJ runtime dependencies.
 */

import { IsAgentOwnedAccount } from './agent-inbox-provenance.engine.js';
import { InboxIdsEqual } from './inbox-ids.js';
import {
  IsNotificationsChannel,
  IsNotificationsChannelID,
  IsNotificationThread,
  NormalizeLeftRailExpandedState,
  NormalizeLeftRailNodeKey,
  type InboxAccountFolderModel,
  type InboxAccountModel,
  type InboxChannelTypeModel,
  type InboxLeftRailExpandedState,
  type InboxThreadModel,
  type InboxUpdateAccountSyncPolicyRequest,
  type InboxUpdateAccountSyncPolicyResult,
  type InboxViewKey,
} from '../types/inbox-models.js';

/** Primary Inbox views always shown at the top of the `VIEWS` section. */
export const INBOX_PRIMARY_VIEW_ORDER: ReadonlyArray<InboxViewKey> = [
  'inbox',
  'needsYou',
  'starred',
  'snoozed',
];

/** Secondary Inbox views tucked under the collapsible `More` / `Less` toggle (`trash` shown conditionally). */
export const INBOX_SECONDARY_VIEW_ORDER: ReadonlyArray<InboxViewKey> = [
  'needsReply',
  'sent',
  'attachments',
  'archive',
  'trash',
];

/** Crisp monochrome Font Awesome icon classes for every Inbox view row. */
export const INBOX_VIEW_ICONS: Readonly<Record<InboxViewKey, string>> = {
  inbox: 'fa-solid fa-inbox',
  needsYou: 'fa-solid fa-bolt',
  notifications: 'fa-regular fa-bell',
  unread: 'fa-regular fa-envelope',
  needsReply: 'fa-solid fa-reply',
  starred: 'fa-regular fa-star',
  snoozed: 'fa-regular fa-clock',
  archive: 'fa-solid fa-box-archive',
  sent: 'fa-regular fa-paper-plane',
  attachments: 'fa-solid fa-paperclip',
  trash: 'fa-regular fa-trash-can',
  calendar: 'fa-regular fa-calendar',
};

/** Monochrome Font Awesome icon used for custom `MJ: User Views` items in the left rail. */
export const INBOX_CUSTOM_VIEW_ICON = 'fa-regular fa-bookmark';

/** Fallback monochrome Font Awesome icon for `PROJECTS` filter rows when a project has no custom icon. */
export const INBOX_PROJECT_DEFAULT_ICON = 'fa-solid fa-folder';

/** Build the canonical persistence key for an account group node (`account:<email-or-id>`). */
export function FormatLeftRailAccountNodeKey(identity: string): string {
  const cleaned = identity.trim().toLowerCase();
  return cleaned ? `account:${cleaned}` : '';
}

/** Build the canonical persistence key for an Outlook folder tree node (`folders:<accountId>`). */
export function FormatLeftRailFoldersNodeKey(accountId: string): string {
  const cleaned = accountId.trim().toLowerCase();
  return cleaned ? `folders:${cleaned}` : '';
}

/** Resolve the default expanded state for any node in the left-rail hierarchy. */
export function GetLeftRailNodeDefaultExpanded(key: string): boolean {
  const canonical = NormalizeLeftRailNodeKey(key);
  if (canonical === 'moreViews' || canonical.startsWith('folders:')) {
    return false;
  }
  return true;
}

/** Determine whether a left-rail hierarchy node is currently expanded. */
export function IsLeftRailNodeExpanded(
  state: InboxLeftRailExpandedState | null | undefined,
  key: string,
): boolean {
  const canonical = NormalizeLeftRailNodeKey(key);
  if (!canonical) {
    return true;
  }
  if (state && typeof state[canonical] === 'boolean') {
    return state[canonical];
  }
  return GetLeftRailNodeDefaultExpanded(canonical);
}

/** Return a new normalized left-rail expansion map with one node set to `expanded`. */
export function SetLeftRailNodeExpanded(
  state: InboxLeftRailExpandedState | null | undefined,
  key: string,
  expanded: boolean,
): InboxLeftRailExpandedState {
  const next = NormalizeLeftRailExpandedState(state);
  const canonical = NormalizeLeftRailNodeKey(key);
  if (!canonical) {
    return next;
  }
  next[canonical] = Boolean(expanded);
  return NormalizeLeftRailExpandedState(next);
}

/** Return a new normalized left-rail expansion map with one node toggled from its current state. */
export function ToggleLeftRailNode(
  state: InboxLeftRailExpandedState | null | undefined,
  key: string,
): InboxLeftRailExpandedState {
  const currentlyExpanded = IsLeftRailNodeExpanded(state, key);
  return SetLeftRailNodeExpanded(state, key, !currentlyExpanded);
}

/** Compare two left-rail expansion maps for effective equality (resolving absent keys via defaults). */
export function AreLeftRailExpandedStatesEqual(
  a: InboxLeftRailExpandedState | null | undefined,
  b: InboxLeftRailExpandedState | null | undefined,
): boolean {
  const normA = NormalizeLeftRailExpandedState(a);
  const normB = NormalizeLeftRailExpandedState(b);
  const keys = new Set<string>([...Object.keys(normA), ...Object.keys(normB)]);
  for (const key of keys) {
    if (IsLeftRailNodeExpanded(normA, key) !== IsLeftRailNodeExpanded(normB, key)) {
      return false;
    }
  }
  return true;
}

/** Compute the per-key diff between two left-rail expansion maps (`null` when effectively identical). */
export function ComputeLeftRailExpandedDelta(
  previous: InboxLeftRailExpandedState | null | undefined,
  next: InboxLeftRailExpandedState | null | undefined,
): InboxLeftRailExpandedState | null {
  const normPrev = NormalizeLeftRailExpandedState(previous);
  const normNext = NormalizeLeftRailExpandedState(next);
  const keys = new Set<string>([...Object.keys(normPrev), ...Object.keys(normNext)]);
  const delta: InboxLeftRailExpandedState = {};
  let changed = false;
  for (const key of keys) {
    const prevExpanded = IsLeftRailNodeExpanded(normPrev, key);
    const nextExpanded = IsLeftRailNodeExpanded(normNext, key);
    if (prevExpanded !== nextExpanded) {
      delta[key] = nextExpanded;
      changed = true;
    }
  }
  return changed ? NormalizeLeftRailExpandedState(delta) : null;
}

/** Single indented channel entry beneath an account identity node in the `CHANNELS` tree. */
export interface InboxLeftRailChannelItem {
  Account: InboxAccountModel;
  ChannelType: InboxChannelTypeModel;
  FoldersNodeKey: string;
  IsOutlook: boolean;
  FolderCount: number;
  IncludedFolders: string[];
  UnreadCount: number;
  IsUniqueChannelType: boolean;
  IsFirstForChannelType: boolean;
}

/** Account identity group node in the `CHANNELS` tree (e.g. `alex.mercer@icf-demo.org`). */
export interface InboxLeftRailAccountGroup {
  NodeKey: string;
  IdentityKey: string;
  DisplayLabel: string;
  SecondaryLabel: string | null;
  InitialsSource: string;
  AvatarLookupEmail: string | null;
  AvatarLookupAccountID: string | null;
  ActiveChannelCount: number;
  TotalUnreadCount: number;
  Channels: InboxLeftRailChannelItem[];
}

function resolveAccountIdentity(account: InboxAccountModel): {
  IdentityKey: string;
  DisplayLabel: string;
  SecondaryLabel: string | null;
  InitialsSource: string;
  AvatarLookupEmail: string | null;
} {
  const address = (account.AddressOrHandle ?? '').trim();
  const display = (account.DisplayLabel ?? '').trim();
  if (address) {
    const secondary = display && display.toLowerCase() !== address.toLowerCase() ? display : null;
    const initialsSource = secondary ?? address.split('@')[0] ?? address;
    return {
      IdentityKey: address.toLowerCase(),
      DisplayLabel: address,
      SecondaryLabel: secondary,
      InitialsSource: initialsSource,
      AvatarLookupEmail: address.includes('@') ? address : null,
    };
  }
  if (display) {
    return {
      IdentityKey: display.toLowerCase(),
      DisplayLabel: display,
      SecondaryLabel: null,
      InitialsSource: display,
      AvatarLookupEmail: null,
    };
  }
  const fallbackId = account.ID.trim();
  return {
    IdentityKey: fallbackId.toLowerCase(),
    DisplayLabel: account.ChannelTypeName || 'Connected Account',
    SecondaryLabel: null,
    InitialsSource: account.ChannelTypeName || 'CA',
    AvatarLookupEmail: null,
  };
}

function countUnreadThreadsByAccount(
  threads: ReadonlyArray<InboxThreadModel>,
): Map<string, number> {
  const unreadByAccount = new Map<string, number>();
  for (const thread of threads) {
    if (
      IsNotificationThread(thread) ||
      thread.IsRead ||
      thread.Status === 'Archived' ||
      thread.Status === 'Trash'
    ) {
      continue;
    }
    const acctKey = thread.AccountID.trim().toLowerCase();
    unreadByAccount.set(acctKey, (unreadByAccount.get(acctKey) ?? 0) + 1);
  }
  return unreadByAccount;
}

function normalizeAuthoritativeAccountUnreadCounts(
  raw: Readonly<Record<string, number>> | null | undefined,
): Map<string, number> | null {
  if (!raw || typeof raw !== 'object') return null;
  const out = new Map<string, number>();
  for (const [key, value] of Object.entries(raw)) {
    const normalizedKey = key.trim().toLowerCase();
    if (!normalizedKey) continue;
    if (typeof value === 'number' && Number.isFinite(value)) {
      out.set(normalizedKey, Math.max(0, Math.floor(value)));
    }
  }
  return out;
}

/**
 * Group non-agent, non-notification connected accounts by account identity (`AddressOrHandle`
 * email/handle, falling back to `DisplayLabel` or `ID`) so channels sharing the same identity
 * appear indented cleanly beneath one collapsible account node.
 *
 * Groups with zero active accounts are omitted from the left rail (still visible in Accounts & Plugins);
 * muted sibling channels (`IsActive === false`) inside an active group remain visible and dimmed so
 * users can unmute them in one click.
 *
 * When `authoritativeAccountUnreadCounts` is provided (from server `ViewCounts.AccountUnreadCounts`),
 * per-account unread badges and collapsed account rollups use those authoritative counts rather than
 * deriving counts from the currently paginated/filtered `threads` slice.
 */
export function GroupLeftRailAccounts(
  accounts: ReadonlyArray<InboxAccountModel>,
  channelTypes: ReadonlyArray<InboxChannelTypeModel>,
  threads: ReadonlyArray<InboxThreadModel>,
  authoritativeAccountUnreadCounts?: Readonly<Record<string, number>> | null,
): InboxLeftRailAccountGroup[] {
  const activeChannelById = new Map<string, InboxChannelTypeModel>();
  for (const ch of channelTypes) {
    if (ch.IsActive && !IsNotificationsChannel(ch)) {
      activeChannelById.set(ch.ID.trim().toLowerCase(), ch);
    }
  }

  const eligible: Array<{ Account: InboxAccountModel; ChannelType: InboxChannelTypeModel }> = [];
  for (const account of accounts) {
    if (
      IsAgentOwnedAccount(account) ||
      account.AccountScope === 'NativeVirtual' ||
      IsNotificationsChannelID(account.ChannelTypeID)
    ) {
      continue;
    }
    const ch = activeChannelById.get(account.ChannelTypeID.trim().toLowerCase());
    if (!ch) continue;
    eligible.push({ Account: account, ChannelType: ch });
  }

  const authoritativeUnreadByAccount = normalizeAuthoritativeAccountUnreadCounts(
    authoritativeAccountUnreadCounts,
  );
  const fallbackUnreadByAccount = countUnreadThreadsByAccount(threads);
  const groupOrder: string[] = [];
  const groupMap = new Map<string, InboxLeftRailAccountGroup>();

  for (const entry of eligible) {
    const ident = resolveAccountIdentity(entry.Account);
    let group = groupMap.get(ident.IdentityKey);
    if (!group) {
      group = {
        NodeKey: FormatLeftRailAccountNodeKey(ident.IdentityKey),
        IdentityKey: ident.IdentityKey,
        DisplayLabel: ident.DisplayLabel,
        SecondaryLabel: ident.SecondaryLabel,
        InitialsSource: ident.InitialsSource,
        AvatarLookupEmail: ident.AvatarLookupEmail,
        AvatarLookupAccountID: entry.Account.IsActive ? entry.Account.ID : null,
        ActiveChannelCount: 0,
        TotalUnreadCount: 0,
        Channels: [],
      };
      groupMap.set(ident.IdentityKey, group);
      groupOrder.push(ident.IdentityKey);
    } else {
      if (!group.SecondaryLabel && ident.SecondaryLabel) {
        group.SecondaryLabel = ident.SecondaryLabel;
        group.InitialsSource = ident.InitialsSource;
      }
      if (!group.AvatarLookupAccountID && entry.Account.IsActive) {
        group.AvatarLookupAccountID = entry.Account.ID;
      }
    }

    const isOutlook = entry.Account.DriverClass === 'OutlookGraph';
    const includedFolders =
      entry.Account.IncludedFolders && entry.Account.IncludedFolders.length > 0
        ? [...entry.Account.IncludedFolders]
        : ['Inbox'];
    const acctKey = entry.Account.ID.trim().toLowerCase();
    const unreadCount = !entry.Account.IsActive
      ? 0
      : authoritativeUnreadByAccount && authoritativeUnreadByAccount.has(acctKey)
        ? authoritativeUnreadByAccount.get(acctKey)!
        : (fallbackUnreadByAccount.get(acctKey) ?? 0);

    if (entry.Account.IsActive) {
      group.ActiveChannelCount += 1;
      group.TotalUnreadCount += unreadCount;
    }

    group.Channels.push({
      Account: entry.Account,
      ChannelType: entry.ChannelType,
      FoldersNodeKey: FormatLeftRailFoldersNodeKey(entry.Account.ID),
      IsOutlook: isOutlook,
      FolderCount: includedFolders.length,
      IncludedFolders: includedFolders,
      UnreadCount: unreadCount,
      IsUniqueChannelType: true,
      IsFirstForChannelType: true,
    });
  }

  const visibleGroups = groupOrder
    .map((key) => groupMap.get(key)!)
    .filter((group) => group.ActiveChannelCount > 0);

  // Compute per-channel-type uniqueness across visible groups so clicking filters accurately.
  const channelTypeCounts = new Map<string, number>();
  for (const group of visibleGroups) {
    for (const item of group.Channels) {
      const chKey = item.ChannelType.ID.trim().toLowerCase();
      channelTypeCounts.set(chKey, (channelTypeCounts.get(chKey) ?? 0) + 1);
    }
  }
  const seenChannelTypes = new Set<string>();
  for (const group of visibleGroups) {
    for (const item of group.Channels) {
      const chKey = item.ChannelType.ID.trim().toLowerCase();
      const count = channelTypeCounts.get(chKey) ?? 1;
      item.IsUniqueChannelType = count <= 1;
      item.IsFirstForChannelType = !seenChannelTypes.has(chKey);
      seenChannelTypes.add(chKey);
    }
  }

  return visibleGroups;
}

/** Return true when `channelItem` matches the active stream channel/account filter. */
export function IsLeftRailChannelItemSelected(
  item: Pick<InboxLeftRailChannelItem, 'Account' | 'ChannelType' | 'IsUniqueChannelType'>,
  activeChannelTypeId: string | null | undefined,
  activeAccountId: string | null | undefined,
): boolean {
  if (!activeChannelTypeId || !InboxIdsEqual(activeChannelTypeId, item.ChannelType.ID)) {
    return false;
  }
  if (item.IsUniqueChannelType) {
    return !activeAccountId || InboxIdsEqual(activeAccountId, item.Account.ID);
  }
  return Boolean(activeAccountId && InboxIdsEqual(activeAccountId, item.Account.ID));
}

/** Format the hover tooltip and accessible label for the compact icon-only footer Settings gear button. */
export function FormatLeftRailSettingsTooltip(activeAccountCount: number, rulesCount: number): string {
  const safeAccounts = Math.max(0, Math.floor(activeAccountCount));
  const safeRules = Math.max(0, Math.floor(rulesCount));
  const accountsText = `${safeAccounts} active ${safeAccounts === 1 ? 'account' : 'accounts'}`;
  const rulesText = `${safeRules} ${safeRules === 1 ? 'rule' : 'rules'}`;
  return `Settings — ${accountsText} · ${rulesText}`;
}

/**
 * Count distinct Outlook folders currently selected in `includedFolders` against the loaded folder
 * catalog, collapsing equivalent `Name` + `ID` entries for the same folder into a single selection.
 */
export function CountDistinctSelectedOutlookFolders(
  includedFolders: ReadonlyArray<string>,
  folders: ReadonlyArray<Pick<InboxAccountFolderModel, 'ID' | 'Name'>>,
): number {
  const rawSet = new Set(
    includedFolders.map((entry) => entry.trim().toLowerCase()).filter((entry) => entry.length > 0),
  );
  if (rawSet.size === 0) return 0;

  const knownKeys = new Set<string>();
  let count = 0;
  for (const folder of folders) {
    const nameKey = folder.Name.trim().toLowerCase();
    const idKey = folder.ID.trim().toLowerCase();
    if (nameKey) knownKeys.add(nameKey);
    if (idKey) knownKeys.add(idKey);
    if ((nameKey && rawSet.has(nameKey)) || (idKey && rawSet.has(idKey))) {
      count += 1;
    }
  }
  for (const entry of rawSet) {
    if (!knownKeys.has(entry)) {
      count += 1;
    }
  }
  return count;
}

/**
 * Toggle a single Outlook folder selection in `currentIncluded`, recognizing both `Name` and `ID`
 * representations (e.g. `['Inbox', 'id-VIP Clients']`), removing both representations when
 * unchecking, and normalizing/deduplicating known catalog folders to their canonical `Name`.
 */
export function ToggleOutlookIncludedFolders(
  currentIncluded: ReadonlyArray<string>,
  folders: ReadonlyArray<Pick<InboxAccountFolderModel, 'ID' | 'Name'>>,
  targetFolder: Pick<InboxAccountFolderModel, 'ID' | 'Name'>,
  checked: boolean,
): string[] {
  const normalizedCurrent = currentIncluded.length > 0 ? currentIncluded : ['Inbox'];
  const nextLowerSet = new Set(
    normalizedCurrent.map((entry) => entry.trim().toLowerCase()).filter((entry) => entry.length > 0),
  );
  const targetNameLower = targetFolder.Name.trim().toLowerCase();
  const targetIdLower = targetFolder.ID.trim().toLowerCase();

  if (checked) {
    if (targetNameLower) {
      nextLowerSet.add(targetNameLower);
    }
    if (targetIdLower && targetIdLower !== targetNameLower) {
      nextLowerSet.delete(targetIdLower);
    }
  } else {
    if (targetNameLower) {
      nextLowerSet.delete(targetNameLower);
    }
    if (targetIdLower) {
      nextLowerSet.delete(targetIdLower);
    }
  }

  const knownFolderKeys = new Set<string>();
  const emittedKeys = new Set<string>();
  const nextIncluded: string[] = [];

  for (const folder of folders) {
    const nameLower = folder.Name.trim().toLowerCase();
    const idLower = folder.ID.trim().toLowerCase();
    if (nameLower) knownFolderKeys.add(nameLower);
    if (idLower) knownFolderKeys.add(idLower);

    const isSelected = (nameLower && nextLowerSet.has(nameLower)) || (idLower && nextLowerSet.has(idLower));
    if (isSelected && nameLower && !emittedKeys.has(nameLower)) {
      nextIncluded.push(folder.Name);
      emittedKeys.add(nameLower);
      if (idLower) emittedKeys.add(idLower);
    }
  }

  for (const existing of normalizedCurrent) {
    const trimmed = existing.trim();
    const lower = trimmed.toLowerCase();
    if (lower && nextLowerSet.has(lower) && !emittedKeys.has(lower) && !knownFolderKeys.has(lower)) {
      nextIncluded.push(trimmed);
      emittedKeys.add(lower);
    }
  }

  return nextIncluded;
}

/** Account sync-policy fields reconciled per-field against out-of-order concurrent writes. */
export type InboxAccountPolicyTrackedField =
  | 'IsActive'
  | 'IncludedFolders'
  | 'SyncTagsToSource'
  | 'WriteCorrelationIdToSource'
  | 'SyncLookbackDays'
  | 'BackgroundSyncIntervalMinutes';

const INBOX_TRACKED_POLICY_FIELDS: ReadonlyArray<InboxAccountPolicyTrackedField> = [
  'IsActive',
  'IncludedFolders',
  'SyncTagsToSource',
  'WriteCorrelationIdToSource',
  'SyncLookbackDays',
  'BackgroundSyncIntervalMinutes',
];

/** Snapshot captured when a sync-policy write starts so stale responses cannot overwrite newer writes. */
export interface InboxAccountPolicyWriteTicket {
  AccountKey: string;
  FieldSeqByField: Readonly<Record<InboxAccountPolicyTrackedField, number>>;
  RequestedFields: ReadonlySet<InboxAccountPolicyTrackedField>;
}

/**
 * Pure L0 per-account, per-field revision reconciler for concurrent `UpdateAccountSyncPolicy`
 * writes (e.g. toggling an Outlook folder while simultaneously muting/hiding the same account).
 * Restricts mutable-field reconciliation strictly to fields explicitly requested by each write
 * and discards stale responses superseded by a newer write to the same field, so overlapping
 * writes can never overwrite each other regardless of start or completion order.
 */
export class InboxAccountPolicyReconciler {
  private readonly fieldSeq = new Map<string, number>();

  private fieldKey(accountKey: string, field: InboxAccountPolicyTrackedField): string {
    return `${accountKey}:${field}`;
  }

  public BeginWrite(request: InboxUpdateAccountSyncPolicyRequest): InboxAccountPolicyWriteTicket {
    const accountKey = request.AccountID.trim().toLowerCase();
    const requestedFields = new Set<InboxAccountPolicyTrackedField>();
    const fieldSeqSnapshot = {} as Record<InboxAccountPolicyTrackedField, number>;

    for (const field of INBOX_TRACKED_POLICY_FIELDS) {
      const k = this.fieldKey(accountKey, field);
      const isRequested = request[field] !== undefined;
      if (isRequested) {
        requestedFields.add(field);
        const nextSeq = (this.fieldSeq.get(k) ?? 0) + 1;
        this.fieldSeq.set(k, nextSeq);
        fieldSeqSnapshot[field] = nextSeq;
      } else {
        fieldSeqSnapshot[field] = this.fieldSeq.get(k) ?? 0;
      }
    }

    return {
      AccountKey: accountKey,
      FieldSeqByField: fieldSeqSnapshot,
      RequestedFields: requestedFields,
    };
  }

  public FinishWrite(_ticket: InboxAccountPolicyWriteTicket): void {
    // Field sequence monotonicity alone governs reconciliation; method retained for symmetric lifecycle.
  }

  public CanApplyField(
    ticket: InboxAccountPolicyWriteTicket,
    field: InboxAccountPolicyTrackedField,
  ): boolean {
    if (!ticket.RequestedFields.has(field)) {
      return false;
    }
    const k = this.fieldKey(ticket.AccountKey, field);
    return (this.fieldSeq.get(k) ?? 0) === ticket.FieldSeqByField[field];
  }

  public ApplyResponse(
    account: InboxAccountModel,
    request: InboxUpdateAccountSyncPolicyRequest,
    res: InboxUpdateAccountSyncPolicyResult,
    ticket: InboxAccountPolicyWriteTicket,
  ): InboxAccountModel {
    const next: InboxAccountModel = { ...account };

    if (this.CanApplyField(ticket, 'IsActive')) {
      if (typeof res.IsActive === 'boolean') {
        next.IsActive = res.IsActive;
      } else if (typeof request.IsActive === 'boolean') {
        next.IsActive = request.IsActive;
      }
    }
    if (this.CanApplyField(ticket, 'IncludedFolders')) {
      if (Array.isArray(res.IncludedFolders)) {
        next.IncludedFolders = [...res.IncludedFolders];
      } else if (Array.isArray(request.IncludedFolders)) {
        next.IncludedFolders = [...request.IncludedFolders];
      }
    }
    if (this.CanApplyField(ticket, 'SyncTagsToSource')) {
      if (typeof res.SyncTagsToSource === 'boolean') {
        next.SyncTagsToSource = res.SyncTagsToSource;
      } else if (typeof request.SyncTagsToSource === 'boolean') {
        next.SyncTagsToSource = request.SyncTagsToSource;
      }
    }
    if (this.CanApplyField(ticket, 'WriteCorrelationIdToSource')) {
      if (typeof res.WriteCorrelationIdToSource === 'boolean') {
        next.WriteCorrelationIdToSource = res.WriteCorrelationIdToSource;
      } else if (typeof request.WriteCorrelationIdToSource === 'boolean') {
        next.WriteCorrelationIdToSource = request.WriteCorrelationIdToSource;
      }
    }
    if (this.CanApplyField(ticket, 'SyncLookbackDays')) {
      if (typeof res.SyncLookbackDays === 'number') {
        next.SyncLookbackDays = res.SyncLookbackDays;
      } else if (typeof request.SyncLookbackDays === 'number') {
        next.SyncLookbackDays = request.SyncLookbackDays;
      }
    }
    if (typeof res.MaxSyncLookbackDays === 'number') {
      next.MaxSyncLookbackDays = res.MaxSyncLookbackDays;
    }
    if (this.CanApplyField(ticket, 'BackgroundSyncIntervalMinutes')) {
      if (res.BackgroundSyncIntervalMinutes !== undefined) {
        next.BackgroundSyncIntervalMinutes = res.BackgroundSyncIntervalMinutes;
      } else if (request.BackgroundSyncIntervalMinutes !== undefined) {
        next.BackgroundSyncIntervalMinutes = request.BackgroundSyncIntervalMinutes;
      }
    }
    if (typeof res.BackgroundSyncMinIntervalMinutes === 'number') {
      next.BackgroundSyncMinIntervalMinutes = res.BackgroundSyncMinIntervalMinutes;
    }
    if (typeof res.BackgroundSyncDefaultIntervalMinutes === 'number') {
      next.BackgroundSyncDefaultIntervalMinutes = res.BackgroundSyncDefaultIntervalMinutes;
    }
    if (typeof res.BackgroundSyncAllowUserOverride === 'boolean') {
      next.BackgroundSyncAllowUserOverride = res.BackgroundSyncAllowUserOverride;
    }

    return next;
  }

  public Clear(): void {
    this.fieldSeq.clear();
  }
}
