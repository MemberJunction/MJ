/**
 * Pure L0 adapter mapping Inbox's RLS/FLS-verified entity link preview payload
 * to `@memberjunction/record-preview-core`'s universal `RecordPreviewData`.
 *
 * All hover-intent timing (`RecordPreviewHoverIntentMachine`), viewport clamping
 * (`ComputePopoverPosition`), wide/status field heuristics (`IsPreviewFieldWide`,
 * `IsPreviewStatusField`), Quick Edit diffing (`ComputeQuickEditDiff`), and
 * popover DOM rendering (`MJRecordPreviewPopoverController`) live solely in
 * `@memberjunction/record-preview-core`.
 */

import {
  BalancePreviewFieldGrid,
  FormatPreviewTitle,
  IsPreviewFieldWide,
  IsPreviewStatusField,
  type RecordPreviewData,
  type RecordPreviewFieldItemCore,
} from '@memberjunction/record-preview-core';
import type {
  InboxEntityLinkModel,
  InboxHovercardModel,
} from '../types/inbox-models.js';

import { ResolveInboxMentionDecoration } from './semantic-mention-decoration.engine.js';
import { NormalizeInboxRecordKey } from './inbox-ids.js';

const MJ_PREFIX_PATTERN = /^MJ:\s+/i;

/** Strip the internal `"MJ: "` catalog prefix for user-facing entity badges. */
export function FormatFriendlyInboxEntityDisplayName(entityName: string): string {
  const trimmed = entityName.trim();
  if (!trimmed) {
    return 'Record';
  }
  return trimmed.replace(MJ_PREFIX_PATTERN, '');
}

/** Compare two entity IDs/names case-insensitively after trimming. */
export function InboxEntityKeysEqual(a: string, b: string): boolean {
  const left = a.trim();
  const right = b.trim();
  if (!left || !right) {
    return false;
  }
  return left.toLowerCase() === right.toLowerCase();
}

/**
 * Compare two record IDs: UUIDs compare case-insensitively (SQL Server uppercase
 * vs. PostgreSQL lowercase); non-UUID keys compare with exact case sensitivity.
 */
export function InboxRecordKeysEqual(a: string, b: string): boolean {
  const left = NormalizeInboxRecordKey(a);
  const right = NormalizeInboxRecordKey(b);
  return Boolean(left && right) && left === right;
}

/**
 * Security invariant: verify BOTH the outer hovercard payload AND any nested
 * `Preview` object target the exact EntityID, EntityName, and RecordID of `link`.
 */
export function DoesInboxHovercardMatchLink(
  link: InboxEntityLinkModel,
  data: InboxHovercardModel,
): boolean {
  if (!InboxEntityKeysEqual(link.EntityID, data.EntityID)) {
    return false;
  }
  if (!InboxRecordKeysEqual(link.RecordID, data.RecordID)) {
    return false;
  }
  const linkEntityName = link.EntityName.trim();
  const dataEntityName = data.EntityName.trim();
  if (
    linkEntityName &&
    dataEntityName &&
    !InboxEntityKeysEqual(
      FormatFriendlyInboxEntityDisplayName(linkEntityName),
      FormatFriendlyInboxEntityDisplayName(dataEntityName),
    )
  ) {
    return false;
  }
  if (data.Preview) {
    if (!InboxRecordKeysEqual(link.RecordID, data.Preview.RecordID)) {
      return false;
    }
    const expectedEntityName = dataEntityName || linkEntityName;
    if (
      expectedEntityName &&
      !InboxEntityKeysEqual(
        FormatFriendlyInboxEntityDisplayName(expectedEntityName),
        FormatFriendlyInboxEntityDisplayName(data.Preview.EntityName),
      )
    ) {
      return false;
    }
  }
  return true;
}

/** Build the loading-state `RecordPreviewData` skeleton shown while RLS/FLS verification is in flight. */
export function BuildLoadingInboxRecordPreview(
  link: InboxEntityLinkModel,
  maskDisplayName: boolean = false,
): RecordPreviewData {
  const friendlyEntity = FormatFriendlyInboxEntityDisplayName(link.EntityName);
  const rawTitle = maskDisplayName ? friendlyEntity : link.DisplayName.trim() || link.RecordID;
  return {
    EntityName: link.EntityName,
    EntityDisplayName: friendlyEntity,
    EntityIcon: 'fa-solid fa-table',
    RecordID: link.RecordID,
    Title: FormatPreviewTitle(rawTitle, link.RecordID, friendlyEntity),
    StatusValue: null,
    Fields: [],
    CanEditRecord: false,
  };
}

/** Resolved universal preview projection for `MJRecordPreviewPopoverController`. */
export interface InboxResolvedRecordPreview {
  Allowed: boolean;
  Summary: RecordPreviewData;
  ErrorMessage: string | null;
}

/**
 * Project a live RLS/FLS-verified `InboxHovercardModel` into `RecordPreviewData`.
 * When `resolved.Allowed` is false, fails closed with zero entity fields and `CanEditRecord: false`.
 */
export function BuildResolvedInboxRecordPreview(
  link: InboxEntityLinkModel,
  resolved: InboxHovercardModel,
): InboxResolvedRecordPreview {
  const entityName = resolved.EntityName.trim() || link.EntityName;
  const friendlyEntity = FormatFriendlyInboxEntityDisplayName(entityName);
  const recordID = resolved.RecordID.trim() || link.RecordID;

  if (!resolved.Allowed) {
    // Fail closed: NEVER fall back to stale pre-revocation link.DisplayName when access is denied.
    const restrictedTitle = FormatPreviewTitle(
      resolved.DisplayName.trim() || 'Restricted record',
      recordID,
      friendlyEntity,
    );
    return {
      Allowed: false,
      Summary: {
        EntityName: entityName,
        EntityDisplayName: friendlyEntity,
        EntityIcon: 'fa-solid fa-lock',
        RecordID: recordID,
        Title: restrictedTitle,
        StatusValue: 'Restricted',
        Fields: [],
        CanEditRecord: false,
      },
      ErrorMessage: resolved.Reason?.trim() || 'Access denied by Row-Level Security.',
    };
  }

  const presentation = mentionPresentation(link, resolved);
  if (resolved.Preview) {
    return {
      Allowed: true,
      Summary: {
        ...resolved.Preview,
        ...presentation,
        Fields: resolved.Preview.Fields.filter(field => field.FieldName !== 'Mention'),
        CanEditRecord: presentation.BadgeTone === 'document' ? false : resolved.Preview.CanEditRecord,
        EntityDisplayName: FormatFriendlyInboxEntityDisplayName(
          resolved.Preview.EntityDisplayName || entityName,
        ),
      },
      ErrorMessage: null,
    };
  }

  const titleSource = resolved.DisplayName.trim() || link.DisplayName.trim() || recordID;
  let statusValue: string | null = null;
  const rawItems: RecordPreviewFieldItemCore[] = [];
  for (const [key, rawVal] of Object.entries(resolved.Fields)) {
    if (key === 'Mention') continue;
    const trimmedVal = String(rawVal ?? '').trim();
    if (!trimmedVal) continue;
    const isStatus = IsPreviewStatusField(key);
    if (isStatus) {
      statusValue ??= trimmedVal;
    }
    rawItems.push({
      FieldName: key,
      Label: key === 'Size' && presentation.BadgeTone === 'document' ? 'Size (bytes)' : key,
      Value: trimmedVal,
      RawValue: rawVal,
      IsStatusField: isStatus,
      IsWide: IsPreviewFieldWide({ Name: key }, trimmedVal),
      IsEditable: false,
    });
  }

  return {
    Allowed: true,
    Summary: {
      EntityName: entityName,
      EntityDisplayName: friendlyEntity,
      EntityIcon: 'fa-solid fa-table',
      RecordID: recordID,
      ...presentation,
      Title: FormatPreviewTitle(titleSource, recordID, friendlyEntity),
      StatusValue: statusValue,
      Fields: BalancePreviewFieldGrid(rawItems),
      CanEditRecord: false,
    },
    ErrorMessage: null,
  };
}

/** Hovercards are resolved by target. Never borrow another occurrence's relation or rationale. */
function mentionPresentation(link: InboxEntityLinkModel, resolved: InboxHovercardModel): Partial<RecordPreviewData> {
  const sameOccurrence = !resolved.LinkID || InboxEntityKeysEqual(link.ID, resolved.LinkID);
  const mention = sameOccurrence ? resolved : undefined;
  const merged = {
    ...link,
    SourceOrigin: link.SourceOrigin ?? mention?.SourceOrigin,
    VisualCategory: link.VisualCategory ?? mention?.VisualCategory,
    TargetKind: link.TargetKind ?? mention?.TargetKind,
    RelationType: link.RelationType ?? mention?.RelationType,
    IsAIMatched: link.IsAIMatched ?? mention?.IsAIMatched,
    TargetTypeLabel: mention?.TargetTypeLabel ?? link.TargetTypeLabel,
    TargetIcon: link.TargetIcon ?? mention?.TargetIcon,
    StoragePath: mention?.StoragePath ?? link.StoragePath,
  };
  // Keep the compact universal preview for older hosts without a mention contract.
  if (!merged.SourceOrigin && !merged.VisualCategory && !merged.TargetKind && !merged.IsAIMatched) return {};
  const decoration = ResolveInboxMentionDecoration(merged);
  const ai = merged.IsAIMatched || merged.SourceOrigin === 'SemanticSpan';
  return {
    EntityIcon: decoration.IconClass,
    BadgeLabel: decoration.TargetTypeLabel,
    BadgeTone: decoration.BadgeTone,
    VerificationLabel: decoration.VerificationLabel,
    VerificationState: link.State === 'Confirmed' ? 'confirmed' : decoration.Verification,
    RationaleText: link.Rationale ?? mention?.Rationale,
    // The wire contract does not guarantee which Decision model handled this occurrence.
    RationaleSourceLabel: ai ? 'AI Match' : 'Verified T0',
    SubtitlePath: merged.StoragePath,
  };
}

/**
 * Apply saved Quick Edit field changes locally to a `RecordPreviewData` snapshot
 * when the host save handler does not return a freshly re-fetched summary.
 */
export function ApplyQuickEditUpdatesToPreview(
  summary: RecordPreviewData,
  updatedFields: Record<string, string | number | boolean | null>,
): RecordPreviewData {
  let nextTitle = summary.Title;
  if (summary.NameFieldName && Object.hasOwn(updatedFields, summary.NameFieldName)) {
    const rawName = updatedFields[summary.NameFieldName];
    if (rawName !== null && rawName !== undefined && String(rawName).trim()) {
      nextTitle = FormatPreviewTitle(
        String(rawName).trim(),
        summary.RecordID,
        summary.EntityDisplayName,
      );
    }
  }

  let nextStatus = summary.StatusValue;
  const nextFields = summary.Fields.map((field) => {
    if (!Object.hasOwn(updatedFields, field.FieldName)) {
      return field;
    }
    const rawValue = updatedFields[field.FieldName];
    const formatted =
      field.InputType === 'boolean'
        ? rawValue === true || rawValue === 1 || rawValue === 'true'
          ? 'Yes'
          : 'No'
        : rawValue === null || rawValue === undefined
          ? ''
          : String(rawValue).trim();
    if (field.IsStatusField && formatted) {
      nextStatus = formatted;
    }
    return {
      ...field,
      Value: formatted,
      RawValue: rawValue,
    };
  });

  return {
    ...summary,
    Title: nextTitle,
    StatusValue: nextStatus,
    Fields: nextFields,
  };
}
