import { CompositeKey, Metadata, RunView, type IMetadataProvider } from '@memberjunction/core';
import { EscapeSQLString, RegisterClassEx } from '@memberjunction/global';
import { BaseEntityRecordOpener, type NavigationOptions, type NavigationService } from '@memberjunction/ng-shared';

/** Well-known Application ID for Unified Inbox (`metadata/applications/.inbox-application.json`). */
export const INBOX_APPLICATION_ID = '78B0C46C-2E66-4956-9FBF-71B204FEFB68';

const INBOX_NAV_ITEM_NAME = 'Inbox';
const INBOX_MESSAGES_ENTITY = 'MJ: Inbox Messages';

/**
 * Default priority for built-in Unified Inbox record openers.
 * Downstream OpenApps can register a higher priority (e.g., 200+) to override.
 */
const BUILTIN_INBOX_OPENER_PRIORITY = 100; // Standard built-in app opener priority below downstream OpenApp overrides

/**
 * Extracts the single `ID` primary-key value from `compositeKey`.
 * Both `MJ: Inbox Threads` and `MJ: Inbox Messages` use a single-column `ID` primary key;
 * wrong-field or multi-column keys are rejected cleanly so malformed keys never misroute.
 */
function extractSingleIdPrimaryKey(compositeKey: CompositeKey | null | undefined): string | null {
  if (!compositeKey || !Array.isArray(compositeKey.KeyValuePairs) || compositeKey.KeyValuePairs.length !== 1) {
    return null;
  }
  const pair = compositeKey.KeyValuePairs[0];
  if (!pair || pair.FieldName?.trim().toLowerCase() !== 'id' || pair.Value == null) {
    return null;
  }
  const trimmed = String(pair.Value).trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Resolves the Inbox application ID via `ApplicationManager` when loaded, else the shipped UUID. */
function resolveInboxApplicationId(navigationService: NavigationService): string {
  const appManager = navigationService.AppManager;
  const byPath = appManager?.GetAppByPath?.('inbox');
  if (byPath?.ID) {
    return byPath.ID;
  }
  const byName = appManager?.GetAppByName?.('Inbox');
  if (byName?.ID) {
    return byName.ID;
  }
  return INBOX_APPLICATION_ID;
}

/** Extract `ThreadID` from opaque search result routing metadata JSON when present. */
function extractThreadIdFromMetadata(rawMetadata?: string): string | null {
  if (!rawMetadata) {
    return null;
  }
  try {
    const parsed = JSON.parse(rawMetadata) as Record<string, unknown>;
    const threadId = parsed['ThreadID'];
    if (typeof threadId === 'string' && threadId.trim().length > 0) {
      return threadId.trim();
    }
  } catch {
    // Ignore malformed metadata and fall back to RunView lookup
  }
  return null;
}

/**
 * Navigates to Unified Inbox focused on `threadId`, explicitly clearing any stale view/channel/
 * scheduling query params (such as `view=calendar` or `view=scheduling`) that would otherwise
 * suppress `SelectedThreadID` when Inbox's cached tab reattaches.
 */
async function openInboxThread(
  navigationService: NavigationService,
  threadId: string,
  options?: NavigationOptions
): Promise<boolean> {
  if (options?.CancelSignal?.aborted) {
    return false;
  }
  const appId = resolveInboxApplicationId(navigationService);
  const params = {
    view: null,
    schedView: null,
    channel: null,
    thread: threadId,
  };
  return options?.CancelSignal
    ? navigationService.SwitchToApp(appId, INBOX_NAV_ITEM_NAME, params, { CancelSignal: options.CancelSignal })
    : navigationService.SwitchToApp(appId, INBOX_NAV_ITEM_NAME, params);
}

/**
 * Built-in record opener for `MJ: Inbox Threads`.
 *
 * Redirects `NavigationService.OpenEntityRecord('MJ: Inbox Threads', key)` directly into
 * the Unified Inbox application zoomed to `?thread=<threadID>` instead of opening the raw
 * Entity Form. Callers needing the raw Entity Form (e.g., Data Explorer) pass
 * `{ ForceEntityForm: true }`.
 */
@RegisterClassEx(BaseEntityRecordOpener, {
  key: 'MJ: Inbox Threads',
  priority: BUILTIN_INBOX_OPENER_PRIORITY,
})
export class InboxThreadRecordOpener extends BaseEntityRecordOpener {
  public override CanOpen(_entityName: string, compositeKey: CompositeKey): boolean {
    return extractSingleIdPrimaryKey(compositeKey) !== null;
  }

  public override async Open(
    navigationService: NavigationService,
    _entityName: string,
    compositeKey: CompositeKey,
    options?: NavigationOptions
  ): Promise<boolean> {
    const threadId = extractSingleIdPrimaryKey(compositeKey);
    if (!threadId) {
      return false;
    }
    return openInboxThread(navigationService, threadId, options);
  }
}

/**
 * Built-in record opener for `MJ: Inbox Messages`.
 *
 * Looks up the message's parent `ThreadID` using a minimal, RLS/FLS-enforced `RunView`
 * projection (`ResultType: 'simple'`, `Fields: ['ThreadID']`) against the originating
 * metadata provider and navigates directly into Unified Inbox zoomed to `?thread=<threadID>`.
 * Cleanly returns `false` (falling back to the standard Entity Form) if `ThreadID` is null
 * or the record is inaccessible to the user.
 */
@RegisterClassEx(BaseEntityRecordOpener, {
  key: 'MJ: Inbox Messages',
  priority: BUILTIN_INBOX_OPENER_PRIORITY,
})
export class InboxMessageRecordOpener extends BaseEntityRecordOpener {
  public override CanOpen(_entityName: string, compositeKey: CompositeKey): boolean {
    return extractSingleIdPrimaryKey(compositeKey) !== null;
  }

  public override async Open(
    navigationService: NavigationService,
    _entityName: string,
    compositeKey: CompositeKey,
    options?: NavigationOptions
  ): Promise<boolean> {
    const messageId = extractSingleIdPrimaryKey(compositeKey);
    if (!messageId || options?.CancelSignal?.aborted) {
      return false;
    }

    const threadId =
      extractThreadIdFromMetadata(options?.SearchResultMetadata) ??
      (await this.lookupMessageThreadId(messageId, options?.Provider ?? null));
    if (!threadId || options?.CancelSignal?.aborted) {
      return false;
    }

    return openInboxThread(navigationService, threadId, options);
  }

  private async lookupMessageThreadId(
    messageId: string,
    originProvider: IMetadataProvider | null
  ): Promise<string | null> {
    try {
      const provider = originProvider ?? Metadata.Provider;
      const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
      const result = await rv.RunView<{ ThreadID?: string | null }>({
        EntityName: INBOX_MESSAGES_ENTITY,
        Fields: ['ThreadID'],
        ExtraFilter: `ID='${EscapeSQLString(messageId)}'`,
        MaxRows: 1,
        ResultType: 'simple',
      });
      if (!result.Success || !result.Results || result.Results.length === 0) {
        return null;
      }
      const rawThreadId = result.Results[0]?.ThreadID;
      return typeof rawThreadId === 'string' && rawThreadId.trim().length > 0
        ? rawThreadId.trim()
        : null;
    } catch {
      return null;
    }
  }
}

/** Tree-shaking anchor called by `InboxDashboardsModule` to ensure both openers register. */
export function LoadInboxRecordOpeners(): void {
  // Importing this module executes @RegisterClassEx(BaseEntityRecordOpener, ...) decorators.
}
