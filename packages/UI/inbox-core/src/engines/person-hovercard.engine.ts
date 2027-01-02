/**
 * Pure L0 headless models, view-model builders, and viewport positioning math for
 * Unified Inbox Person Hover Cards (Outlook/Teams-style profile cards).
 *
 * Zero DOM, zero Angular/React, zero MemberJunction runtime dependencies.
 */

/** Minimal identity seed available immediately from a message header or participant chip. */
export interface InboxPersonIdentitySeed {
  Email?: string | null;
  DisplayName?: string | null;
  ExternalUserID?: string | null;
  AccountID?: string | null;
  ProviderType?: string | null;
  IsExternal?: boolean | null;
  AvatarDataUrl?: string | null;
}

/** A single MemberJunction entity record linked to a person (honoring caller RLS/FLS). */
export interface InboxPersonLinkedRecord {
  EntityName: string;
  RecordID: string;
  DisplayName: string;
  Subtitle?: string | null;
  Icon?: string | null;
}

/** Provider-enriched person profile plus caller-visible MemberJunction linked records. */
export interface InboxPersonProfileModel {
  DisplayName: string;
  Email?: string | null;
  JobTitle?: string | null;
  Department?: string | null;
  CompanyName?: string | null;
  BusinessPhones: string[];
  MobilePhone?: string | null;
  OfficeLocation?: string | null;
  AvatarDataUrl?: string | null;
  IsExternal?: boolean | null;
  ProviderSource?: string | null;
  ProviderEnriched: boolean;
  LinkedRecords: InboxPersonLinkedRecord[];
}

/** Copyable contact detail row displayed inside the person hover card. */
export interface InboxPersonCopyableField {
  Key: 'email' | 'work-phone' | 'mobile-phone' | 'office';
  Label: string;
  Value: string;
  IconClass: string;
}

/** Fully shaped L0 view model rendered by the L1 person hover card controller. */
export interface PersonHovercardViewModel {
  DisplayName: string;
  Initials: string;
  AvatarToneSeed: string;
  AvatarDataUrl: string | null;
  PrimaryEmail: string | null;
  SubtitleLines: string[];
  IsExternal: boolean | null;
  ProviderBadgeLabel: string | null;
  CopyableFields: InboxPersonCopyableField[];
  LinkedRecords: InboxPersonLinkedRecord[];
  IsLoading: boolean;
}

/** Viewport geometry calculation result for deterministic person hover card positioning. */
export interface PersonHovercardPosition {
  Left: number;
  Top: number;
  Placement: 'top' | 'bottom';
  HorizontalAlign: 'left' | 'right';
}

/** Minimum viewport edge padding (px) keeping the floating person card inside visible bounds. */
const PERSON_HOVERCARD_VIEWPORT_MARGIN_PX = 12; // prevents card clipping on left, right, top, or bottom viewport edges

/** Gap (px) separating the floating person card from its anchor trigger element. */
const PERSON_HOVERCARD_ANCHOR_GAP_PX = 8; // crisp visual separation between trigger and card

/** Fallback card width (px) used when layout measurements return zero (e.g. jsdom). */
const PERSON_HOVERCARD_FALLBACK_WIDTH_PX = 332; // matches standard desktop person hover card width

/** Fallback card height (px) used when layout measurements return zero (e.g. jsdom). */
const PERSON_HOVERCARD_FALLBACK_HEIGHT_PX = 248; // matches typical rendered card height for deterministic flip math

/** Fallback viewport width (px) used when window dimensions are unavailable (e.g. headless DOM). */
const PERSON_HOVERCARD_FALLBACK_VIEWPORT_WIDTH_PX = 1024; // standard desktop viewport width fallback

/** Fallback viewport height (px) used when window dimensions are unavailable (e.g. headless DOM). */
const PERSON_HOVERCARD_FALLBACK_VIEWPORT_HEIGHT_PX = 768; // standard desktop viewport height fallback

/** Cleanly normalize a string by trimming whitespace and returning `null` when empty. */
function cleanText(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Extract crisp 1-2 letter uppercase initials for an avatar fallback. */
export function ExtractPersonInitials(nameOrEmail: string | null | undefined): string {
  const cleaned = cleanText(nameOrEmail);
  if (!cleaned) return '?';
  const base = cleaned.includes('@') ? cleaned.split('@')[0] ?? cleaned : cleaned;
  const parts = base
    .replace(/[._-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((p) => p.length > 0);
  if (parts.length === 0) return '?';
  if (parts.length === 1) {
    return parts[0]!.slice(0, 2).toUpperCase();
  }
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
}

/** Build a stable, case-insensitive lookup/cache key for a person seed. */
export function NormalizePersonLookupKey(seed: InboxPersonIdentitySeed): string {
  const account = (cleanText(seed.AccountID) ?? '').toLowerCase();
  const provider = (cleanText(seed.ProviderType) ?? '').toLowerCase();
  const email = (cleanText(seed.Email) ?? '').toLowerCase();
  const externalId = (cleanText(seed.ExternalUserID) ?? '').toLowerCase();
  const name = (cleanText(seed.DisplayName) ?? '').toLowerCase();
  const primary = email || externalId || name;
  return `${account}|${provider}|${primary}|${externalId}`;
}

/** Build a clean, normalized {@link InboxPersonIdentitySeed} from message/participant fields. */
export function BuildInboxPersonSeed(params: {
  Address?: string | null;
  DisplayName?: string | null;
  ExternalUserID?: string | null;
  AccountID?: string | null;
  ProviderType?: string | null;
  IsExternal?: boolean | null;
  IsUuidAddress?: boolean;
}): InboxPersonIdentitySeed {
  const rawAddr = cleanText(params.Address);
  const email = rawAddr && !params.IsUuidAddress ? rawAddr : null;
  return {
    Email: email,
    DisplayName: cleanText(params.DisplayName) ?? email,
    ExternalUserID: cleanText(params.ExternalUserID),
    AccountID: cleanText(params.AccountID),
    ProviderType: cleanText(params.ProviderType),
    ...(typeof params.IsExternal === 'boolean' ? { IsExternal: params.IsExternal } : {}),
  };
}

/** Return `true` if the seed carries at least one email, external ID, or meaningful display name. */
export function HasActionablePersonIdentity(seed: InboxPersonIdentitySeed | null | undefined): boolean {
  if (!seed) return false;
  const email = cleanText(seed.Email);
  const externalId = cleanText(seed.ExternalUserID);
  const displayName = cleanText(seed.DisplayName);
  if (email || externalId) return true;
  if (!displayName) return false;
  const lower = displayName.toLowerCase();
  return lower !== 'unknown' && lower !== 'draft';
}

/** Format deduplicated Job Title and Department/Company subtitle lines. */
export function BuildPersonSubtitleLines(
  profile: Pick<InboxPersonProfileModel, 'JobTitle' | 'Department' | 'CompanyName'> | null | undefined,
): string[] {
  if (!profile) return [];
  const lines: string[] = [];
  const title = cleanText(profile.JobTitle);
  const dept = cleanText(profile.Department);
  const company = cleanText(profile.CompanyName);
  if (title) {
    lines.push(title);
  }
  const orgParts: string[] = [];
  if (dept) orgParts.push(dept);
  if (company && company.toLowerCase() !== (dept ?? '').toLowerCase()) {
    orgParts.push(company);
  }
  if (orgParts.length > 0) {
    const orgLine = orgParts.join(' · ');
    if (orgLine.toLowerCase() !== (title ?? '').toLowerCase()) {
      lines.push(orgLine);
    }
  }
  return lines;
}

/** Collect deduplicated copyable contact detail rows from the seed and hydrated profile. */
export function CollectPersonCopyableFields(
  seed: InboxPersonIdentitySeed,
  profile: InboxPersonProfileModel | null | undefined,
): InboxPersonCopyableField[] {
  const fields: InboxPersonCopyableField[] = [];
  const seenPhoneDigits = new Set<string>();

  const email = cleanText(profile?.Email) ?? cleanText(seed.Email);
  if (email && email.includes('@')) {
    fields.push({
      Key: 'email',
      Label: 'Email',
      Value: email,
      IconClass: 'fa-regular fa-envelope',
    });
  }

  const normalizePhoneKey = (raw: string): string => raw.replace(/\D/g, '');
  const businessPhones = profile?.BusinessPhones ?? [];
  for (const rawPhone of businessPhones) {
    const phone = cleanText(rawPhone);
    if (!phone) continue;
    const phoneKey = normalizePhoneKey(phone);
    if (!phoneKey || seenPhoneDigits.has(phoneKey)) continue;
    seenPhoneDigits.add(phoneKey);
    fields.push({
      Key: 'work-phone',
      Label: 'Work',
      Value: phone,
      IconClass: 'fa-solid fa-phone',
    });
  }

  const mobile = cleanText(profile?.MobilePhone);
  if (mobile) {
    const mobileKey = normalizePhoneKey(mobile);
    if (mobileKey && !seenPhoneDigits.has(mobileKey)) {
      seenPhoneDigits.add(mobileKey);
      fields.push({
        Key: 'mobile-phone',
        Label: 'Mobile',
        Value: mobile,
        IconClass: 'fa-solid fa-mobile-screen-button',
      });
    }
  }

  const office = cleanText(profile?.OfficeLocation);
  if (office) {
    fields.push({
      Key: 'office',
      Label: 'Office',
      Value: office,
      IconClass: 'fa-solid fa-location-dot',
    });
  }

  return fields;
}

/** Map a raw provider source key into a concise, human-friendly badge label when enriched. */
function formatProviderSourceBadge(
  providerSource: string | null | undefined,
  enriched: boolean,
): string | null {
  if (!enriched || !providerSource) return null;
  const lower = providerSource.trim().toLowerCase();
  if (lower.includes('microsoft') || lower.includes('graph') || lower.includes('outlook') || lower.includes('teams')) {
    return 'Microsoft 365';
  }
  if (lower.includes('google') || lower.includes('gmail')) {
    return 'Google Workspace';
  }
  if (lower.includes('slack')) {
    return 'Slack';
  }
  return null;
}

/**
 * Merge immediate message-header seed fields with optional async provider enrichment
 * into a ready-to-render view model so the card is informative on frame 0.
 */
export function BuildPersonHovercardViewModel(
  seed: InboxPersonIdentitySeed,
  profile: InboxPersonProfileModel | null | undefined,
  isLoading: boolean,
): PersonHovercardViewModel {
  const email = cleanText(profile?.Email) ?? cleanText(seed.Email);
  const displayName =
    cleanText(profile?.DisplayName) ??
    cleanText(seed.DisplayName) ??
    email ??
    'Unknown Person';
  const avatarDataUrl = cleanText(profile?.AvatarDataUrl) ?? cleanText(seed.AvatarDataUrl);
  const isExternal =
    typeof profile?.IsExternal === 'boolean'
      ? profile.IsExternal
      : typeof seed.IsExternal === 'boolean'
        ? seed.IsExternal
        : null;

  return {
    DisplayName: displayName,
    Initials: ExtractPersonInitials(displayName),
    AvatarToneSeed: email ?? cleanText(seed.ExternalUserID) ?? displayName,
    AvatarDataUrl: avatarDataUrl,
    PrimaryEmail: email && email.includes('@') ? email : null,
    SubtitleLines: BuildPersonSubtitleLines(profile),
    IsExternal: isExternal,
    ProviderBadgeLabel: formatProviderSourceBadge(profile?.ProviderSource, Boolean(profile?.ProviderEnriched)),
    CopyableFields: CollectPersonCopyableFields(seed, profile),
    LinkedRecords: profile?.LinkedRecords ? [...profile.LinkedRecords] : [],
    IsLoading: isLoading,
  };
}

/**
 * Pure viewport-aware positioning math for the floating person hover card.
 * Prefers below-anchor left-aligned placement, flipping above when bottom space is tight
 * and aligning right/clamping horizontally so the card never clips off-screen.
 */
export function ComputePersonHovercardPosition(
  anchorRect: { left: number; top: number; right: number; bottom: number; width: number; height: number },
  cardSize: { width: number; height: number },
  viewport: { width: number; height: number },
): PersonHovercardPosition {
  const margin = PERSON_HOVERCARD_VIEWPORT_MARGIN_PX;
  const gap = PERSON_HOVERCARD_ANCHOR_GAP_PX;
  const cardW = cardSize.width > 0 ? cardSize.width : PERSON_HOVERCARD_FALLBACK_WIDTH_PX;
  const cardH = cardSize.height > 0 ? cardSize.height : PERSON_HOVERCARD_FALLBACK_HEIGHT_PX;
  const vw = viewport.width > 0 ? viewport.width : PERSON_HOVERCARD_FALLBACK_VIEWPORT_WIDTH_PX;
  const vh = viewport.height > 0 ? viewport.height : PERSON_HOVERCARD_FALLBACK_VIEWPORT_HEIGHT_PX;

  const spaceBelow = vh - anchorRect.bottom - margin;
  const spaceAbove = anchorRect.top - margin;
  const fitsBelow = spaceBelow >= cardH + gap;
  const fitsAbove = spaceAbove >= cardH + gap;
  const placement: 'top' | 'bottom' =
    fitsBelow || (!fitsAbove && spaceBelow >= spaceAbove) ? 'bottom' : 'top';

  const rawTop = placement === 'bottom' ? anchorRect.bottom + gap : anchorRect.top - cardH - gap;
  const maxTop = Math.max(margin, vh - cardH - margin);
  const top = Math.min(Math.max(margin, rawTop), maxTop);

  // Prefer left-aligned with the trigger; flip to right-aligned if extending past right viewport edge.
  const fitsLeftAligned = anchorRect.left + cardW <= vw - margin;
  const rightAlignedLeft = anchorRect.right - cardW;
  const fitsRightAligned = rightAlignedLeft >= margin;
  const horizontalAlign: 'left' | 'right' =
    !fitsLeftAligned && fitsRightAligned ? 'right' : 'left';

  const rawLeft = horizontalAlign === 'right' ? rightAlignedLeft : anchorRect.left;
  const maxLeft = Math.max(margin, vw - cardW - margin);
  const left = Math.min(Math.max(margin, rawLeft), maxLeft);

  return {
    Left: Math.round(left),
    Top: Math.round(top),
    Placement: placement,
    HorizontalAlign: horizontalAlign,
  };
}
