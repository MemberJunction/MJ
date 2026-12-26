/**
 * Pure L0 adapter mapping Inbox's RLS/FLS-verified entity link preview payload
 * to `@memberjunction/record-preview-core`'s universal `RecordPreviewData`.
 *
 * All hover-intent timing (`RecordPreviewHoverIntentMachine`), viewport clamping
 * (`ComputePopoverPosition`), Quick Edit diffing (`ComputeQuickEditDiff`), and
 * popover DOM rendering (`MJRecordPreviewPopoverController`) live solely in
 * `@memberjunction/record-preview-core`.
 */

import {
  BalancePreviewFieldGrid,
  FormatPreviewTitle,
  IsUuidString,
  type RecordPreviewData,
  type RecordPreviewFieldItemCore,
} from '@memberjunction/record-preview-core';
import type {
  InboxEntityLinkModel,
  InboxHovercardModel,
} from '../types/inbox-models.js';

const MJ_PREFIX_PATTERN = /^MJ:\s+/i;
const STATUS_FIELD_PATTERN = /^(status|state|stage|priority|health)$/i;
const WIDE_FIELD_NAME_PATTERN =
  /(email|url|website|uri|address|street|description|notes|summary|title|subject|headline|path)/i;
const WIDE_VALUE_LENGTH_THRESHOLD = 22; // matches record-preview-core wide-column heuristic

/** Strip the internal `"MJ: "` catalog prefix for user-facing entity badges. */
export function FormatFriendlyInboxEntityDisplayName(entityName: string): string {
  const trimmed = entityName.trim();
  if (!trimmed) {
    return 'Record';
  }
  return trimmed.replace(MJ_PREFIX_PATTERN, '');
}

function matchEntityKey(a: string, b: string): boolean {
  const left = a.trim();
  const right = b.trim();
  if (!left || !right) {
    return false;
  }
  return left.toLowerCase() === right.toLowerCase();
}

function matchRecordKey(a: string, b: string): boolean {
  const left = a.trim();
  const right = b.trim();
  if (!left || !right) {
    return false;
  }
  if (IsUuidString(left) && IsUuidString(right)) {
    return left.toLowerCase() === right.toLowerCase();
  }
  return left === right;
}

/**
 * Security invariant: verify a resolved hovercard payload targets the exact
 * EntityID and RecordID of the active link before rendering it.
 */
export function DoesInboxHovercardMatchLink(
  link: InboxEntityLinkModel,
  data: InboxHovercardModel,
): boolean {
  return (
    matchEntityKey(link.EntityID, data.EntityID) &&
    matchRecordKey(link.RecordID, data.RecordID)
  );
}

/** Build the loading-state `RecordPreviewData` skeleton shown while RLS/FLS verification is in flight. */
export function BuildLoadingInboxRecordPreview(link: InboxEntityLinkModel): RecordPreviewData {
  const friendlyEntity = FormatFriendlyInboxEntityDisplayName(link.EntityName);
  const rawTitle = link.DisplayName.trim() || link.RecordID;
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
    const restrictedTitle = FormatPreviewTitle(
      link.DisplayName.trim() || recordID,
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

  if (resolved.Preview) {
    return {
      Allowed: true,
      Summary: {
        ...resolved.Preview,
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
    const trimmedVal = String(rawVal ?? '').trim();
    if (!trimmedVal) continue;
    const isStatus = STATUS_FIELD_PATTERN.test(key.trim());
    if (isStatus) {
      statusValue ??= trimmedVal;
    }
    rawItems.push({
      FieldName: key,
      Label: key,
      Value: trimmedVal,
      RawValue: rawVal,
      IsStatusField: isStatus,
      IsWide:
        WIDE_FIELD_NAME_PATTERN.test(key) ||
        trimmedVal.includes('@') ||
        /^https?:\/\//.test(trimmedVal) ||
        trimmedVal.length > WIDE_VALUE_LENGTH_THRESHOLD,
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
      Title: FormatPreviewTitle(titleSource, recordID, friendlyEntity),
      StatusValue: statusValue,
      Fields: BalancePreviewFieldGrid(rawItems),
      CanEditRecord: false,
    },
    ErrorMessage: null,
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
